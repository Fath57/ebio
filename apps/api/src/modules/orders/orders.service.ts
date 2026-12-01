import type { OrderDeliveryHooks } from '../deliveries/deliveries.tokens'
import type { EmailAttachment } from '../email/email.service'
import type { CreateDispute, CreateOrder, OrderDeliverySummary, OrderPreview, PreviewOrder } from './contracts/order.contract'
import type { InvoiceItemData } from './order-format'
import { EnsureRequestContext } from '@mikro-orm/core'
import { EntityManager } from '@mikro-orm/postgresql'
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { formatDeliveryWindow, parseDeliverySlot } from '../../common/delivery-window'
import { User, UserRole } from '../auth/auth.entity'
import { SingleInstance } from '../db/cron-lock'
import { ORDER_DELIVERY_HOOKS } from '../deliveries/deliveries.tokens'
import { VehicleType } from '../deliveries/entities/courier-profile.entity'
import { Delivery, DeliveryPurpose, DeliveryStatus } from '../deliveries/entities/delivery.entity'
import { EmailService } from '../email/email.service'
import { RouteMapService } from '../email/route-map.service'
import { GiftNotifierService } from '../gift/gift-notifier.service'
import { NotificationChannel, NotificationType } from '../notifications/notification.entity'
import { NotificationsService } from '../notifications/notifications.service'
import { CommissionService } from '../payments/commission.service'
import { CompensationService } from '../payments/compensation.service'
import { Checkout } from '../payments/entities/checkout.entity'
import { EscrowSchedulerService } from '../payments/escrow-scheduler.service'
import { Payment, PaymentProvider, PaymentStatus } from '../payments/payment.entity'
import { ProductPromotion, PromotionType } from '../products/entities/product-promotion.entity'
import { ProductVariant } from '../products/entities/product-variant.entity'
import { Product, ProductModeration, ProductStatus } from '../products/entities/product.entity'
import { PromotionsService } from '../products/promotions.service'
import { PromoCode } from '../promo-codes/entities/promo-code.entity'
import { PromoCodesService } from '../promo-codes/promo-codes.service'
import { ReferralsService } from '../referrals/referrals.service'
import { DeliveryPricingService } from '../settings/delivery-pricing.service'
import { PlatformSettingsService } from '../settings/platform-settings.service'
import { Supplier, SupplierMode } from '../suppliers/supplier.entity'
import { WalletTransactionType } from '../wallet/entities/wallet-transaction.entity'
import { PlatformAccount } from '../wallet/entities/wallet.entity'
import { SupplierCashBlockService } from '../wallet/supplier-cash-block.service'
import { WalletService } from '../wallet/wallet.service'
import { assertBuyerVerified } from './account-verification'
import { Dispute } from './entities/dispute.entity'
import { OrderItem } from './entities/order-item.entity'
import { Order, OrderStatus, PaymentMethod, PickupMode } from './entities/order.entity'
import { OrderEmailsService } from './order-emails.service'
import { buildInvoiceItems, formatFcfa, formatInvoiceDate, PAYMENT_LABELS } from './order-format'
import { availableQuantity, returnStock, stockDraw, takeStock } from './order-stock'

interface OrderFilters {
  /** One status or several: a tab of the app can group a few of them. */
  statuses?: OrderStatus[]
  page?: number
  limit?: number
}

const VALID_TRANSITIONS: Record<string, OrderStatus[]> = {
  [OrderStatus.ACCEPTED]: [OrderStatus.PREPARING],
  [OrderStatus.PREPARING]: [OrderStatus.READY],
  [OrderStatus.READY]: [OrderStatus.IN_DELIVERY],
  [OrderStatus.IN_DELIVERY]: [OrderStatus.DELIVERED],
}

/** Refusal for a shop or buyer action that does not apply to a terroir order. */
function exportOrderRefusal(): BadRequestException {
  return new BadRequestException({
    statusCode: 400,
    code: 'EXPORT_ORDER',
    message: 'Cette commande part à l\'étranger : eBio la collecte et le client suit son colis.',
  })
}

const TWO_MINUTES_MS = 2 * 60 * 1000
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000
const _FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000

const ROUTE_MAP_CID = 'route-map'
const VEHICLE_LABELS: Record<VehicleType, string> = {
  [VehicleType.MOTO]: 'Moto',
  [VehicleType.BICYCLE]: 'Vélo',
  [VehicleType.CAR]: 'Voiture',
  [VehicleType.ON_FOOT]: 'À pied',
}

export interface InvoiceData extends Record<string, unknown> {
  invoiceNumber: string
  orderNumber: string
  orderDate: string
  deliveryDate: string
  buyer: { name: string, email: string | null }
  seller: { shopName: string, address: string | null }
  items: InvoiceItemData[]
  subtotal: string
  discount: string | null
  deliveryFee: string | null
  total: string
  paymentLabel: string
  isDelivery: boolean
  deliveryAddress: string | null
  deliverySlot: string | null
  courier: { name: string, vehicleLabel: string } | null
  mapSrc: string | null
  orderUrl: string
  legalLine: string
}

interface RenderedInvoice {
  subject: string
  html: string
  text: string
  attachments: EmailAttachment[]
}

/** Applied when the shop starts preparing without giving an estimate. */
const DEFAULT_PREP_MINUTES = 20

interface BasketLine {
  product: Product
  variant?: ProductVariant
  quantity: number
  unitPrice: number
  regularPrice: number
  totalPrice: number
  promotion: ProductPromotion | null
  isGift: boolean
}

/**
 * Passed by the checkout service when the order is part of a unified cart.
 * See `create`.
 */
export interface CheckoutOrderContext {
  checkout: Checkout
  /** The earlier order this one travels with, priced at the checkout (012). */
  attachedToOrderId?: string | null
  /**
   * Number allocated by the checkout. The in-house computation counts the
   * day's orders with a raw query, which does not see inserts still inside the
   * transaction: without this supplied number, the orders of one cart all get
   * the same and the unique constraint breaks the whole checkout.
   */
  orderNumber: string
  /**
   * The delivery fee this order carries, when it carries one.
   *
   * A cart holds one shop now, so the checkout wraps a single order and the
   * fee belongs on that order, exactly as it did before carts were grouped,
   * which is what lets the courier be paid per order rather than per round,
   * and the cash to collect be read off the order. It stays at zero for a
   * checkout that still groups several shops, where one fee covers a road no
   * single order paid for.
   */
  deliveryFee?: number
}

interface BasketPricing {
  itemEntities: BasketLine[]
  totalAmount: number
  discount: number
  discountedItemsTotal: number
  commission: { rate: number, commissionAmount: number }
  appliedPromo: PromoCode | null
  promoCodeMessage: string | null
  /** What the buyer pays for delivery (0 when sponsored or offered). */
  deliveryFee: number
  deliveryPriceable: boolean
  deliveryReason: string
  deliveryDistanceKm: number | null
  deliveryMaxKm: number
  sponsoredDeliveryFee: number
  deliverySponsor: 'SUPPLIER' | 'PLATFORM' | null
  platformPromoCompensation: number
}

/** Until the courier leaves with the parcel, the window can still move. */
const WINDOW_EDITABLE_STATUSES = new Set<OrderStatus>([
  OrderStatus.PENDING_PAYMENT,
  OrderStatus.PLACED,
  OrderStatus.ACCEPTED,
  OrderStatus.PREPARING,
  OrderStatus.READY,
])

export interface AdminDeliveryWindowInput {
  start: string | null
  end: string | null
  slotText?: string
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name)
  private readonly exportCancelledListeners: Array<(orderId: string) => Promise<void>> = []

  constructor(
    private readonly em: EntityManager,
    private readonly notificationsService: NotificationsService,
    private readonly commissionService: CommissionService,
    private readonly walletService: WalletService,
    private readonly promoCodesService: PromoCodesService,
    private readonly emailService: EmailService,
    private readonly routeMapService: RouteMapService,
    private readonly platformSettings: PlatformSettingsService,
    private readonly deliveryPricing: DeliveryPricingService,
    private readonly promotionsService: PromotionsService,
    private readonly orderEmails: OrderEmailsService,
    private readonly compensationService: CompensationService,
    private readonly referralsService: ReferralsService,
    private readonly supplierCashBlock: SupplierCashBlockService,
    private readonly escrowScheduler: EscrowSchedulerService,
    @Inject(ORDER_DELIVERY_HOOKS)
    private readonly deliveriesService: OrderDeliveryHooks,
    @Inject(forwardRef(() => GiftNotifierService))
    private readonly giftNotifier: GiftNotifierService,
  ) {}

  /**
   * The window the app sent, or the one read from the slot text for app
   * versions that still type it. A pickup on site has none.
   */
  private resolveDeliveryWindow(data: CreateOrder): { deliveryWindowStart: Date | null, deliveryWindowEnd: Date | null } {
    if (data.pickupMode !== PickupMode.DELIVERY) {
      return { deliveryWindowStart: null, deliveryWindowEnd: null }
    }
    if (data.deliveryWindowStart && data.deliveryWindowEnd) {
      const start = new Date(data.deliveryWindowStart)
      const end = new Date(data.deliveryWindowEnd)
      if (end.getTime() <= start.getTime()) {
        throw new BadRequestException('Le créneau de livraison doit finir après son début')
      }
      if (end.getTime() <= Date.now()) {
        throw new BadRequestException('Ce créneau de livraison est déjà passé, choisissez-en un autre')
      }
      return { deliveryWindowStart: start, deliveryWindowEnd: end }
    }
    const parsed = parseDeliverySlot(data.deliverySlot, new Date())
    return { deliveryWindowStart: parsed?.start ?? null, deliveryWindowEnd: parsed?.end ?? null }
  }

  /**
   * What a unified checkout imposes on order creation.
   *
   * Without this context, `create` prices its own delivery and checks its own
   * cash cap, both right for a lone order, both wrong as soon as several
   * shops share a run and a payment: the fee would be charged N times, and the
   * cap, which bounds the courier's advance, would apply per order instead of
   * per run.
   */
  async create(buyerId: string, data: CreateOrder, checkoutContext?: CheckoutOrderContext): Promise<Order> {
    const buyer = await this.em.findOneOrFail(User, { id: buyerId })
    // The unified checkout checked it already, once for the whole cart.
    if (!checkoutContext) {
      assertBuyerVerified(buyer)
    }
    // A family wallet pays a whole cart, under its limits, at checkout only:
    // a lone order has no member to check them against.
    if (!checkoutContext && data.paymentMethod === PaymentMethod.FAMILY_WALLET) {
      throw new BadRequestException('Le portefeuille famille se choisit au passage en caisse.')
    }

    const supplier = await this.em.findOne(Supplier, { id: data.supplierId }, { populate: ['user'] })
    if (!supplier) {
      throw new NotFoundException('Fournisseur introuvable')
    }

    if (supplier.mode !== SupplierMode.ORDER) {
      throw new BadRequestException('Ce fournisseur ne prend pas de commande en ligne. Contactez-le directement.')
    }

    const products = await this.validateAndLoadItems(data.items)

    await this.checkDuplicateOrder(buyerId, data.supplierId, data.items)

    const orderNumber = checkoutContext?.orderNumber ?? await this.generateOrderNumber()
    const pricing = await this.priceBasket(buyer, supplier, products, data)
    const { itemEntities, discount, discountedItemsTotal, commission, appliedPromo } = pricing
    // Grouped across shops, the delivery is charged once at checkout level and
    // the orders carry no share of it. A checkout of a single shop hands the
    // fee down, so everything downstream reads it off the order as it always
    // did.
    const deliveryFee = checkoutContext ? checkoutContext.deliveryFee ?? 0 : pricing.deliveryFee
    if (!checkoutContext && !pricing.deliveryPriceable) {
      if (pricing.deliveryReason === 'OUT_OF_RANGE') {
        const km = (pricing.deliveryDistanceKm ?? 0).toLocaleString('fr-FR', { maximumFractionDigits: 1 })
        throw new BadRequestException(`Adresse hors zone de livraison (${km} km, maximum ${pricing.deliveryMaxKm} km). Choisissez le retrait sur place ou une autre adresse.`)
      }
      throw new BadRequestException('Choisissez votre point de livraison sur la carte pour calculer les frais de livraison')
    }

    // Cash: eBio's commission becomes a debt on the shop wallet. Past the
    // platform limit the shop is paid online only, on every route, lone
    // order or checkout alike.
    if (data.paymentMethod === PaymentMethod.CASH_ON_DELIVERY) {
      await this.supplierCashBlock.assertCashAllowed(supplier.id, supplier.shopName)
    }

    // Cash: the courier fronts the goods and collects the total at the door,
    // so the platform caps what one order may put in a courier's hands. In a
    // unified cart that advance covers the run: the check already happened on
    // the checkout total.
    if (!checkoutContext && data.paymentMethod === PaymentMethod.CASH_ON_DELIVERY) {
      const cashLimit = await this.platformSettings.getCashOnDeliveryMaxAmount()
      if (cashLimit <= 0) {
        throw new BadRequestException('Le paiement en espèces n\'est pas disponible pour le moment')
      }
      if (discountedItemsTotal + deliveryFee > cashLimit) {
        throw new BadRequestException(
          `Le paiement en espèces est limité à ${cashLimit.toLocaleString('fr-FR')} FCFA par commande. Payez en ligne ou réduisez votre panier.`,
        )
      }
    }

    const order = this.em.create(Order, {
      orderNumber,
      buyer,
      supplier,
      checkout: checkoutContext?.checkout,
      attachedToOrder: checkoutContext?.attachedToOrderId ? this.em.getReference(Order, checkoutContext.attachedToOrderId) : null,
      // An online payment may never come: until FedaPay confirms it, the
      // order stays PENDING_PAYMENT and the shop does not see it.
      status: data.paymentMethod === PaymentMethod.FEDAPAY
        ? OrderStatus.PENDING_PAYMENT
        : OrderStatus.PLACED,
      pickupMode: data.pickupMode as PickupMode,
      paymentMethod: data.paymentMethod as PaymentMethod,
      deliveryAddress: data.deliveryAddress,
      deliverySlot: data.deliverySlot || undefined,
      ...this.resolveDeliveryWindow(data),
      deliveryLatitude: data.deliveryLatitude,
      deliveryLongitude: data.deliveryLongitude,
      deliveryFee,
      sponsoredDeliveryFee: pricing.sponsoredDeliveryFee,
      deliverySponsor: pricing.deliverySponsor,
      platformPromoCompensation: pricing.platformPromoCompensation,
      totalAmount: discountedItemsTotal + deliveryFee,
      commissionRate: commission.rate,
      commissionAmount: commission.commissionAmount,
      promoCodeId: appliedPromo?.id ?? null,
      discountAmount: discount,
      discountFundedBy: appliedPromo ? (appliedPromo.supplier ? 'SUPPLIER' : 'PLATFORM') : null,
    })

    for (const itemData of itemEntities) {
      this.em.create(OrderItem, {
        order,
        product: itemData.product,
        variant: itemData.variant,
        quantity: itemData.quantity,
        unitPrice: itemData.unitPrice,
        totalPrice: itemData.totalPrice,
        promotion: itemData.promotion ?? null,
        isGift: itemData.isGift,
      })
    }

    await this.em.flush()

    if (appliedPromo) {
      try {
        await this.promoCodesService.redeem(appliedPromo, order.id, buyer.id, discount)
      }
      catch (error) {
        // Lost the last slot to a concurrent buyer: the order must not keep
        // a discount that was never granted.
        await this.em.nativeDelete(OrderItem, { order: order.id })
        await this.em.nativeDelete(Order, { id: order.id })
        throw error
      }
    }

    // Wallet checkout: the buyer's money is already on the platform account,
    // so the debit is immediate and the payment starts straight in escrow.
    // In a unified cart the wallet is debited once, of the total, by the
    // checkout service: debiting here would do it N times and leave N traces
    // where the buyer made a single gesture.
    if (!checkoutContext && order.paymentMethod === PaymentMethod.WALLET) {
      const wallet = await this.walletService.getOrCreate({ userId: buyer.id })
      try {
        await this.walletService.debit(wallet.id, {
          type: WalletTransactionType.ORDER_PAYMENT,
          amount: order.totalAmount,
          description: `Commande ${order.orderNumber}`,
          orderId: order.id,
        })
      }
      catch (error) {
        // Insufficient balance: the order must not survive its failed
        // payment. Items first, they hold the FK.
        await this.em.nativeDelete(OrderItem, { order: order.id })
        await this.em.nativeDelete(Order, { id: order.id })
        throw error
      }
      // This path only runs outside a unified cart, so the payment has no
      // checkout to attach to.
      this.em.create(Payment, {
        order,
        amount: order.totalAmount,
        provider: PaymentProvider.FEDAPAY,
        paymentMethod: 'WALLET',
        status: PaymentStatus.ESCROW,
        paidAt: new Date(),
      })
      await this.em.flush()
    }

    // For online payments (FedaPay), notifications are sent after payment confirmation.
    // Cash and wallet orders have no pending payment step: notify at once.
    // Inside a checkout the order is not committed yet, the payment may still
    // fail and roll it back, and a pack may still adjust its total, so the
    // checkout announces it after its transaction (notifyOrderPlaced).
    if (order.paymentMethod !== PaymentMethod.FEDAPAY && !checkoutContext) {
      await this.sendOrderPlacedNotifications(order)
      void this.orderEmails.sendOrderPlaced(order.id)
    }

    return order
  }

  /**
   * Push + in-app « order placed » to the shop and the buyer, then the e-mail,
   * for an order created inside a checkout that has now committed. Never
   * throws: a missed notification must not fail a paid order.
   */
  async notifyOrderPlaced(orderId: string): Promise<void> {
    try {
      const order = await this.em.fork().findOneOrFail(Order, { id: orderId })
      await this.sendOrderPlacedNotifications(order)
    }
    catch (error) {
      this.logger.warn(`Order placed notification failed for ${orderId}: ${error instanceof Error ? error.message : String(error)}`)
    }
    void this.orderEmails.sendOrderPlaced(orderId)
  }

  private async sendOrderPlacedNotifications(order: Order): Promise<void> {
    const populated = await this.em.findOneOrFail(Order, { id: order.id }, {
      populate: ['buyer', 'supplier', 'supplier.user'],
    })
    await Promise.all([
      this.notificationsService.send({
        user: populated.supplier.user,
        type: NotificationType.ORDER_PLACED,
        title: 'Nouvelle commande',
        body: `Commande ${populated.orderNumber} reçue pour ${populated.totalAmount} FCFA`,
        data: { orderId: populated.id, orderNumber: populated.orderNumber },
        channels: [NotificationChannel.PUSH, NotificationChannel.IN_APP],
      }),
      this.notificationsService.send({
        user: populated.buyer,
        type: NotificationType.ORDER_PLACED,
        title: 'Commande confirmée',
        body: `Votre commande ${populated.orderNumber} a été envoyée au fournisseur`,
        data: { orderId: populated.id, orderNumber: populated.orderNumber },
        channels: [NotificationChannel.PUSH, NotificationChannel.IN_APP],
      }),
    ])
  }

  /**
   * Live courier runs for a set of orders, keyed by order id, one query,
   * entity-only access to the deliveries module (no service dependency).
   */
  /**
   * `forBuyer`: a terroir order's run to the eBio hub is left out, the buyer
   * abroad follows the parcel, not the courier crossing Cotonou (011).
   */
  async deliverySummaries(orderIds: string[], options: { forBuyer?: boolean } = {}): Promise<Map<string, OrderDeliverySummary>> {
    const summaries = new Map<string, OrderDeliverySummary>()
    if (orderIds.length === 0) {
      return summaries
    }
    const deliveries = await this.em.find(Delivery, {
      order: { $in: orderIds },
      ...(options.forBuyer ? { purpose: DeliveryPurpose.STANDARD } : {}),
    }, { populate: ['courier', 'deliveryRun'] })

    // Progress of the runs involved: how many of their shops are already
    // collected. The buyer follows one progression, not two.
    const runIds = [...new Set(deliveries.map(d => d.deliveryRun?.id).filter((id): id is string => id != null))]
    const progress = new Map<string, { shopCount: number, collectedCount: number, awaitingBuyerDecision: boolean }>()
    if (runIds.length > 0) {
      const rows = await this.em.getConnection().execute(
        `SELECT r.id, r.shop_count, r.status,
                COUNT(*) FILTER (WHERE d.status <> 'ACCEPTED' AND d.status <> 'AWAITING_COURIER') AS collected
         FROM delivery_runs r
         JOIN deliveries d ON d.delivery_run_id = r.id
         WHERE r.id IN (${runIds.map(() => '?').join(', ')})
         GROUP BY r.id, r.shop_count, r.status`,
        runIds,
      ) as Array<{ id: string, shop_count: number | string, status: string, collected: number | string }>
      for (const row of rows) {
        progress.set(row.id, {
          shopCount: Number(row.shop_count),
          collectedCount: Number(row.collected),
          awaitingBuyerDecision: row.status === 'BUYER_DECISION',
        })
      }
    }

    for (const delivery of deliveries) {
      const runId = delivery.deliveryRun?.id ?? null
      const runProgress = runId ? progress.get(runId) : undefined
      summaries.set(delivery.order.id, {
        status: delivery.status,
        courierName: delivery.courier?.fullName ?? null,
        courierVehicleType: delivery.courier?.vehicleType ?? null,
        run: runId && runProgress ? { id: runId, ...runProgress } : null,
        updatedAt: delivery.updatedAt.toISOString(),
      })
    }
    return summaries
  }

  async findById(id: string): Promise<Order> {
    const order = await this.em.findOne(Order, { id }, {
      populate: ['buyer', 'supplier', 'supplier.user', 'checkout', 'items', 'items.product', 'items.variant'],
    })
    if (!order) {
      throw new NotFoundException('Commande introuvable')
    }
    return order
  }

  /**
   * The order as its buyer, its shop or the back-office may read it.
   *
   * `read Order` is granted to every buyer by CASL without a condition on the
   * row, so the ownership check lives here, same rule as the invoice. Anyone
   * else gets the not-found answer: a refusal would confirm the id exists.
   */
  async findViewableById(id: string, userId: string, role: string): Promise<Order> {
    const order = await this.findById(id)
    const isBuyer = order.buyer.id === userId
    const isSupplier = order.supplier.user.id === userId
    if (!isBuyer && !isSupplier && role !== UserRole.ADMIN) {
      throw new NotFoundException('Commande introuvable')
    }
    return order
  }

  async findByBuyer(buyerId: string, filters: OrderFilters = {}): Promise<{ orders: Order[], total: number }> {
    const where: Record<string, unknown> = { buyer: { id: buyerId } }
    if (filters.statuses?.length) {
      where.status = { $in: filters.statuses }
    }

    const limit = filters.limit ?? 20
    const offset = ((filters.page ?? 1) - 1) * limit

    const [orders, total] = await this.em.findAndCount(Order, where, {
      // The checkout carries the frozen display currency the list shows.
      populate: ['supplier', 'checkout', 'items', 'items.product'],
      orderBy: { createdAt: 'DESC' },
      limit,
      offset,
    })

    return { orders, total }
  }

  /**
   * A shop's orders, the ones it is meant to act on.
   *
   * An order awaiting an online payment is not one of them. It may never be
   * paid, and the shop was seeing it anyway: a line appeared in the list, was
   * counted, and sometimes prepared, for money that never arrived. Creation
   * already says as much (« the shop does not see it »); the list simply
   * never enforced it.
   */
  async findBySupplier(supplierId: string, filters: OrderFilters = {}): Promise<{ orders: Order[], total: number }> {
    // Asking for the awaiting-payment ones answers none, rather than silently
    // returning everything else: from the shop's side they do not exist.
    const statuses = filters.statuses?.filter(status => status !== OrderStatus.PENDING_PAYMENT)
    if (filters.statuses?.length && !statuses?.length) {
      return { orders: [], total: 0 }
    }

    const where: Record<string, unknown> = {
      supplier: { id: supplierId },
      status: statuses?.length ? { $in: statuses } : { $ne: OrderStatus.PENDING_PAYMENT },
    }

    const limit = filters.limit ?? 20
    const offset = ((filters.page ?? 1) - 1) * limit

    const [orders, total] = await this.em.findAndCount(Order, where, {
      populate: ['buyer', 'items', 'items.product'],
      orderBy: { createdAt: 'DESC' },
      limit,
      offset,
    })

    return { orders, total }
  }

  async accept(orderId: string, supplierId: string): Promise<Order> {
    const order = await this.findById(orderId)
    this.verifySupplierOwnership(order, supplierId)

    if (order.status !== OrderStatus.PLACED) {
      throw new BadRequestException('Seule une commande en attente peut être acceptée')
    }

    // A pack takes its units from the product: the unit and a pack of the
    // same product are counted together before anything moves.
    const short = takeStock(order.items.getItems(), item => item.variant
      ? `format ${item.variant.label} de ${item.product.name}`
      : item.product.name)
    if (short) {
      throw new BadRequestException(`Stock insuffisant pour ${short}`)
    }

    order.status = OrderStatus.ACCEPTED
    order.acceptedAt = new Date()
    await this.em.flush()

    await this.notificationsService.send({
      user: order.buyer,
      type: NotificationType.ORDER_ACCEPTED,
      title: 'Commande acceptée',
      body: `Votre commande ${order.orderNumber} a été acceptée`,
      data: { orderId: order.id },
      channels: [NotificationChannel.PUSH, NotificationChannel.IN_APP],
    })

    return order
  }

  async reject(orderId: string, supplierId: string, reason: string): Promise<Order> {
    const order = await this.findById(orderId)
    this.verifySupplierOwnership(order, supplierId)

    if (order.status !== OrderStatus.PLACED) {
      throw new BadRequestException('Seule une commande en attente peut être refusée')
    }

    order.status = OrderStatus.CANCELLED

    await this.em.flush()
    await this.onOrderCancelled(order)

    await this.notificationsService.send({
      user: order.buyer,
      type: NotificationType.ORDER_REJECTED,
      title: 'Commande refusée',
      body: `Votre commande ${order.orderNumber} a été refusée : ${reason}`,
      data: { orderId: order.id, reason },
      channels: [NotificationChannel.PUSH, NotificationChannel.IN_APP],
    })

    return order
  }

  async updateStatus(orderId: string, supplierId: string, newStatus: OrderStatus, prepMinutes?: number): Promise<Order> {
    const order = await this.findById(orderId)
    this.verifySupplierOwnership(order, supplierId)

    const allowedTransitions = VALID_TRANSITIONS[order.status]
    if (!allowedTransitions?.includes(newStatus)) {
      throw new BadRequestException(
        'Ce changement de statut n’est pas possible pour cette commande',
      )
    }

    // A terroir order stops at READY (« Prête pour la collecte ») on the
    // shop's side: only eBio's collection moves it on (011).
    if (order.pickupMode === PickupMode.EXPORT && newStatus !== OrderStatus.PREPARING && newStatus !== OrderStatus.READY) {
      throw exportOrderRefusal()
    }

    // Manual READY → IN_DELIVERY while a courier delivery exists means the
    // supplier self-delivers: an unclaimed delivery is withdrawn, a claimed
    // one blocks the move (a courier is already on it).
    if (newStatus === OrderStatus.IN_DELIVERY && order.pickupMode === PickupMode.DELIVERY) {
      await this.deliveriesService.handleSupplierTakeover(order)
    }

    // Preparation time declared by the shop: the run is created right away
    // and the courier search is timed to the estimate (see DeliveriesService).
    if (newStatus === OrderStatus.PREPARING && order.pickupMode === PickupMode.DELIVERY) {
      order.estimatedReadyAt = new Date(Date.now() + (prepMinutes ?? DEFAULT_PREP_MINUTES) * 60_000)
    }

    await this.applyStatus(order, newStatus)

    if (newStatus === OrderStatus.PREPARING && order.pickupMode === PickupMode.DELIVERY) {
      await this.deliveriesService.scheduleForOrder(order)
    }
    return order
  }

  /**
   * Delivery-driven transitions (pickup → IN_DELIVERY, proof → DELIVERED)
   * bypass the supplier ownership check: the courier module already verified
   * the actor, and the buyer notifications must stay identical.
   */
  async applyStatusFromDelivery(orderId: string, newStatus: OrderStatus): Promise<Order> {
    const order = await this.findById(orderId)
    if (order.status !== newStatus) {
      await this.applyStatus(order, newStatus)
    }
    return order
  }

  /**
   * The back-office path: an admin resolves stuck orders, so every status is
   * reachable, without the supplier-side transition rules. The buyer gets the
   * same notifications as when the supplier moves the order.
   */
  async adminUpdateStatus(orderId: string, newStatus: OrderStatus, options: { silent?: boolean } = {}): Promise<Order> {
    const order = await this.findById(orderId)
    await this.applyStatus(order, newStatus, options)
    return order
  }

  /**
   * When each terroir order must be handed to eBio (011, T036): the
   * departure's deposit deadline minus eBio's collection days. Only EXPORT
   * orders whose parcel is known appear in the map.
   */
  async exportCollectBefore(orderIds: string[]): Promise<Map<string, Date>> {
    if (orderIds.length === 0) {
      return new Map()
    }
    const rows = await this.em.getConnection().execute(
      `SELECT o.id AS order_id, d.deposit_deadline
       FROM orders o
       JOIN export_shipments s ON s.checkout_id = o.checkout_id
       JOIN export_departures d ON d.id = s.departure_id
       WHERE o.pickup_mode = ? AND o.id IN (${orderIds.map(() => '?').join(', ')})`,
      [PickupMode.EXPORT, ...orderIds],
    ) as Array<{ order_id: string, deposit_deadline: Date | string }>
    if (rows.length === 0) {
      return new Map()
    }
    // The buyer's deadline is the deposit minus the collection days; the shop
    // has until one day before the deposit, which leaves eBio a day to pack
    // and weigh, an order placed at the buyer's last minute still gets the
    // collection days to be prepared.
    return new Map(rows.map(row => [row.order_id, new Date(new Date(row.deposit_deadline).getTime() - TWENTY_FOUR_HOURS_MS)]))
  }

  /**
   * Warns the shop the moment its eBio debt crosses the limit: from now on it
   * is paid online only, until sales or a top-up bring the wallet back. Never
   * throws, a missed push must not fail a delivered order.
   */
  private async notifyIfCashBlocked(supplierId: string): Promise<void> {
    try {
      const block = await this.supplierCashBlock.getSupplierCashBlock(supplierId)
      if (!block) {
        return
      }
      const supplier = await this.em.findOneOrFail(Supplier, { id: supplierId }, { populate: ['user'] })
      await this.notificationsService.send({
        user: supplier.user,
        type: NotificationType.SYSTEM,
        title: 'Paiement en espèces suspendu',
        body: `Votre portefeuille est à ${block.balance.toLocaleString('fr-FR')} FCFA, au-delà de la dette autorisée (${block.limit.toLocaleString('fr-FR')} FCFA). Rechargez-le pour recevoir à nouveau des commandes payées en espèces.`,
        data: { reason: 'SUPPLIER_CASH_BLOCKED' },
        channels: [NotificationChannel.PUSH, NotificationChannel.IN_APP],
      })
    }
    catch (error) {
      this.logger.error(`Cash block notification failed for supplier ${supplierId}`, error instanceof Error ? error.stack : String(error))
    }
  }

  /**
   * Back office (admin or support) sets the delivery window an order should
   * follow, a buyer on the phone, a slot the app could not read. A unified
   * cart shares one courier run, so every open order of the checkout moves
   * together. A null window means « as soon as ready ».
   */
  async adminUpdateDeliveryWindow(orderId: string, input: AdminDeliveryWindowInput, actorUserId: string): Promise<Order[]> {
    const order = await this.findById(orderId)
    if (order.pickupMode !== PickupMode.DELIVERY) {
      throw new BadRequestException('Cette commande est retirée sur place : elle n\'a pas de créneau de livraison')
    }
    if (!WINDOW_EDITABLE_STATUSES.has(order.status)) {
      throw new BadRequestException('Le créneau ne peut plus changer : la commande est déjà partie ou close')
    }
    const window = input.start && input.end ? { start: new Date(input.start), end: new Date(input.end) } : null
    if (window && window.end.getTime() <= window.start.getTime()) {
      throw new BadRequestException('Le créneau doit finir après son début')
    }
    if (window && window.end.getTime() <= Date.now()) {
      throw new BadRequestException('Ce créneau est déjà passé')
    }
    const slotText = input.slotText?.trim() || (window ? formatDeliveryWindow(window, new Date()) : 'Dès que possible')

    const orders = order.checkout
      ? (await this.em.find(Order, { checkout: { id: order.checkout.id }, pickupMode: PickupMode.DELIVERY }, { populate: ['buyer', 'supplier'] }))
          .filter(sibling => WINDOW_EDITABLE_STATUSES.has(sibling.status))
      : [order]
    for (const target of orders) {
      target.deliveryWindowStart = window?.start ?? null
      target.deliveryWindowEnd = window?.end ?? null
      target.deliverySlot = slotText
    }
    await this.em.flush()

    for (const target of orders) {
      await this.deliveriesService.applyWindowChange(target, actorUserId)
    }

    const numbers = orders.map(target => target.orderNumber).join(', ')
    await this.notificationsService.send({
      user: order.buyer,
      type: NotificationType.DELIVERY_WINDOW_CHANGED,
      title: 'Créneau de livraison modifié',
      body: `Votre commande ${numbers} sera livrée : ${slotText}`,
      data: { orderId: order.id },
      channels: [NotificationChannel.PUSH, NotificationChannel.IN_APP],
    })
    return orders
  }

  /**
   * Writes the status and sends the buyer-facing notifications it triggers.
   * `silent` skips the buyer notification when the buyer is the actor.
   */
  private async applyStatus(order: Order, newStatus: OrderStatus, options: { silent?: boolean } = {}): Promise<void> {
    // The invoice goes out once: only when this call is the actual move to DELIVERED.
    const becomesDelivered = newStatus === OrderStatus.DELIVERED && order.status !== OrderStatus.DELIVERED
    // Acceptance took the stock; an accepted order cancelled afterwards gives
    // it back, once, in the same flush as the status. One never accepted took
    // nothing (`acceptedAt` is only set where the decrement happens).
    if (newStatus === OrderStatus.CANCELLED && order.status !== OrderStatus.CANCELLED && order.acceptedAt) {
      returnStock(order.items.getItems())
    }
    order.status = newStatus

    if (newStatus === OrderStatus.DELIVERED) {
      order.deliveredAt = new Date()
    }

    await this.em.flush()

    // Whoever marked the order delivered, an open courier run is closed and
    // the courier paid; a run nobody claimed is withdrawn (self-delivery).
    if (newStatus === OrderStatus.DELIVERED && order.pickupMode === PickupMode.DELIVERY) {
      await this.deliveriesService.closeForOrder(order)
    }
    // A terroir order collected by eBio (« Collecté ») while a courier was
    // bringing it: the run closes, paid if the parcel was on board (011).
    if (newStatus === OrderStatus.DELIVERED && order.pickupMode === PickupMode.EXPORT) {
      await this.deliveriesService.closeExportCollection(order)
    }

    // A shop paid at delivery (its delay, or the platform's, is zero) gets its
    // money now rather than at the next hourly run. After the run closure:
    // the release reads whether a courier delivered.
    if (becomesDelivered) {
      await this.escrowScheduler.releaseIfDue(order.id)
    }

    if (newStatus === OrderStatus.CANCELLED) {
      await this.onOrderCancelled(order)
      await this.deliveriesService.cancelForOrder(order)
    }

    // A DELIVERY order turning READY starts the courier dispatch.
    if (newStatus === OrderStatus.READY && order.pickupMode === PickupMode.DELIVERY) {
      await this.deliveriesService.createForOrder(order)
    }
    // A terroir order turning READY: in COURIER mode a courier brings it from
    // the shop to the eBio hub (011). Never blocks the shop's READY.
    if (newStatus === OrderStatus.READY && order.pickupMode === PickupMode.EXPORT) {
      try {
        await this.deliveriesService.createExportCollection(order)
      }
      catch (error) {
        this.logger.error(`Export collection not created for order ${order.id}`, error instanceof Error ? error.stack : String(error))
      }
    }

    // Cash order: eBio never touches the money, so its commission is
    // collected as a wallet debit, the shop balance may go negative and the
    // debt is absorbed by future sale credits.
    if (
      newStatus === OrderStatus.DELIVERED
      && order.paymentMethod === PaymentMethod.CASH_ON_DELIVERY
      && order.commissionAmount > 0
    ) {
      const alreadyDebited = await this.em.getConnection().execute(
        `SELECT 1 FROM wallet_transactions WHERE order_id = ? AND type = 'COMMISSION_DEBIT' LIMIT 1`,
        [order.id],
      )
      if (alreadyDebited.length === 0) {
        const blockedBefore = await this.supplierCashBlock.getSupplierCashBlock(order.supplier.id)
        const wallet = await this.walletService.getOrCreate({ supplierId: order.supplier.id })
        await this.walletService.debit(wallet.id, {
          type: WalletTransactionType.COMMISSION_DEBIT,
          amount: order.commissionAmount,
          description: `Commission eBio, commande ${order.orderNumber} (espèces)`,
          orderId: order.id,
          allowNegative: true,
        })
        // Cash + platform promo: the buyer paid less in hand, eBio owes the
        // shop the difference.
        if (order.discountFundedBy === 'PLATFORM' && order.discountAmount > 0) {
          await this.walletService.credit(wallet.id, {
            type: WalletTransactionType.PROMO_COMPENSATION,
            amount: order.discountAmount,
            description: `Compensation code promo, ${order.orderNumber}`,
            orderId: order.id,
          })
        }
        if (order.platformPromoCompensation > 0) {
          await this.walletService.credit(wallet.id, {
            type: WalletTransactionType.PROMO_COMPENSATION,
            amount: order.platformPromoCompensation,
            description: `Compensation promotion eBio, ${order.orderNumber}`,
            orderId: order.id,
          })
        }

        // eBio's own books, cash side: the commission it just collected from
        // the shop, and the cost of its own promotions on this order.
        await this.walletService.post(PlatformAccount.SALES_COMMISSION, 'credit', {
          type: WalletTransactionType.PLATFORM_COMMISSION,
          amount: order.commissionAmount,
          description: `Commission, commande ${order.orderNumber} (espèces)`,
          orderId: order.id,
        })
        await this.walletService.post(PlatformAccount.MARKETING, 'debit', {
          type: WalletTransactionType.PLATFORM_MARKETING,
          amount: order.platformPromoCompensation + (order.discountFundedBy === 'PLATFORM' ? order.discountAmount : 0),
          description: `Promotions eBio, commande ${order.orderNumber}`,
          orderId: order.id,
        })

        if (!blockedBefore) {
          await this.notifyIfCashBlocked(order.supplier.id)
        }
      }
    }

    if (newStatus === OrderStatus.READY) {
      await this.notificationsService.send({
        user: order.buyer,
        type: NotificationType.ORDER_READY,
        title: 'Commande prête',
        body: `Votre commande ${order.orderNumber} est prête`,
        data: { orderId: order.id },
        channels: [NotificationChannel.PUSH, NotificationChannel.IN_APP],
      })
    }

    if (newStatus === OrderStatus.DELIVERED && !options.silent) {
      const handedOver = order.pickupMode === PickupMode.ON_SITE
      await this.notificationsService.send({
        user: order.buyer,
        type: NotificationType.ORDER_DELIVERED,
        title: handedOver ? 'Commande remise' : 'Commande livrée',
        body: `Votre commande ${order.orderNumber} ${handedOver ? 'vous a été remise' : 'a été livrée'}. Confirmez la réception dans l'app.`,
        data: { orderId: order.id },
        channels: [NotificationChannel.PUSH, NotificationChannel.IN_APP],
      })
    }

    if (becomesDelivered) {
      // Fire-and-forget: the e-mail must never delay or fail the transition.
      void this.sendInvoiceEmail(order.id)
      // A referee's first delivered order: the referral is paid here and
      // nowhere else. The service swallows its own errors, a missed reward
      // must not hold back a delivered order.
      void this.referralsService.onOrderDelivered(order.id, order.buyer.id, order.totalAmount)
    }
  }

  /**
   * E-mails the buyer their invoice for a delivered order, with the route map
   * attached inline. Never throws: failures are logged and the order flow
   * carries on.
   */
  private async sendInvoiceEmail(orderId: string): Promise<void> {
    try {
      const em = this.em.fork()
      const order = await em.findOneOrFail(Order, { id: orderId }, {
        populate: ['buyer', 'supplier', 'items', 'items.product', 'items.variant'],
      })
      if (!order.buyer.email) {
        this.logger.debug(`Invoice for ${order.orderNumber} skipped: buyer has no e-mail`)
        return
      }

      const invoice = await this.renderInvoice(em, order, { inlineMap: true })
      await this.emailService.sendEmail({
        to: order.buyer.email,
        subject: invoice.subject,
        content: invoice.text,
        html: invoice.html,
        attachments: invoice.attachments,
      })
    }
    catch (error) {
      this.logger.error(`Failed to send the invoice e-mail for order ${orderId}`, error)
    }
  }

  /**
   * Invoice HTML for the buyer or the shop of the order (and admins), used to
   * re-open the invoice later. The map is embedded as a data URI here since
   * there is no mail to attach it to.
   */
  async renderInvoiceHtml(orderId: string, userId: string, role: string): Promise<string> {
    const order = await this.em.findOne(Order, { id: orderId }, {
      populate: ['buyer', 'supplier', 'supplier.user', 'items', 'items.product', 'items.variant'],
    })
    if (!order) {
      throw new NotFoundException('Commande introuvable')
    }
    const isBuyer = order.buyer.id === userId
    const isSupplier = order.supplier.user.id === userId
    if (!isBuyer && !isSupplier && role !== UserRole.ADMIN) {
      throw new ForbiddenException('Vous n’avez pas accès à cette facture')
    }
    if (order.status !== OrderStatus.DELIVERED) {
      throw new BadRequestException('La facture n’est disponible qu’une fois la commande livrée')
    }
    const invoice = await this.renderInvoice(this.em, order, { inlineMap: false })
    return invoice.html
  }

  /**
   * Builds the invoice (subject, HTML, plain-text fallback, attachments) from
   * a fully populated order. `inlineMap` attaches the route snapshot as a
   * `cid:` part for e-mails; otherwise it is embedded as a data URI.
   */
  private async renderInvoice(em: EntityManager, order: Order, options: { inlineMap: boolean }): Promise<RenderedInvoice> {
    const delivery = order.pickupMode === PickupMode.DELIVERY
      ? await em.findOne(Delivery, { order: order.id }, { populate: ['courier'] })
      : null
    const courier = delivery?.courier && delivery.status === DeliveryStatus.DELIVERED ? delivery.courier : null

    const attachments: EmailAttachment[] = []
    let mapSrc: string | null = null
    if (delivery) {
      const pickup = delivery.pickupLatitude != null && delivery.pickupLongitude != null
        ? { latitude: delivery.pickupLatitude, longitude: delivery.pickupLongitude }
        : null
      const dropoff = order.deliveryLatitude != null && order.deliveryLongitude != null
        ? { latitude: order.deliveryLatitude, longitude: order.deliveryLongitude }
        : null
      const png = await this.routeMapService.render(pickup, dropoff)
      if (png) {
        if (options.inlineMap) {
          attachments.push({ filename: 'trajet-livraison.png', content: png, contentType: 'image/png', cid: ROUTE_MAP_CID })
          mapSrc = `cid:${ROUTE_MAP_CID}`
        }
        else {
          mapSrc = `data:image/png;base64,${png.toString('base64')}`
        }
      }
    }

    const items = buildInvoiceItems(order)
    const subtotal = order.items.getItems().reduce((sum, item) => sum + item.totalPrice, 0)

    const data: InvoiceData = {
      invoiceNumber: `FAC-${order.orderNumber}`,
      orderNumber: order.orderNumber,
      orderDate: formatInvoiceDate(order.createdAt),
      deliveryDate: formatInvoiceDate(order.deliveredAt ?? new Date()),
      buyer: { name: order.buyer.name, email: order.buyer.email ?? null },
      seller: { shopName: order.supplier.shopName, address: order.supplier.address ?? null },
      items,
      subtotal: formatFcfa(subtotal),
      discount: order.discountAmount > 0 ? formatFcfa(order.discountAmount) : null,
      deliveryFee: order.deliveryFee > 0 ? formatFcfa(order.deliveryFee) : null,
      total: formatFcfa(order.totalAmount),
      paymentLabel: PAYMENT_LABELS[order.paymentMethod],
      isDelivery: order.pickupMode === PickupMode.DELIVERY,
      deliveryAddress: order.deliveryAddress ?? delivery?.dropoffAddress ?? null,
      deliverySlot: order.deliverySlot ?? null,
      courier: courier ? { name: courier.fullName, vehicleLabel: VEHICLE_LABELS[courier.vehicleType] } : null,
      mapSrc,
      // The web app only has supplier/admin order pages: the buyer lands in the mobile app.
      orderUrl: `ebio-mobile://orders/${order.id}`,
      legalLine: 'eBio, facture émise pour le compte du vendeur ; TVA non applicable.',
    }

    const subject = `Votre facture eBio, commande ${order.orderNumber}`
    const html = await this.emailService.renderTemplate('order-invoice', data, subject)
    const text = this.invoicePlainText(data)
    return { subject, html, text, attachments }
  }

  private invoicePlainText(data: InvoiceData): string {
    const lines = [
      `Votre facture eBio ${data.invoiceNumber}`,
      `Commande ${data.orderNumber}, commandée le ${data.orderDate}, livrée le ${data.deliveryDate}`,
      `Vendeur : ${data.seller.shopName}${data.seller.address ? `, ${data.seller.address}` : ''}`,
      '',
      ...data.items.map(item => `- ${item.name}${item.variant ? ` (${item.variant})` : ''} × ${item.quantity} : ${item.totalPrice}`),
      '',
      `Sous-total : ${data.subtotal}`,
      ...(data.discount ? [`Remise : − ${data.discount}`] : []),
      ...(data.deliveryFee ? [`Livraison : ${data.deliveryFee}`] : []),
      `Total TTC : ${data.total}`,
      `Paiement : ${data.paymentLabel}`,
      data.isDelivery
        ? `Livraison à domicile${data.deliveryAddress ? ` : ${data.deliveryAddress}` : ''}${data.deliverySlot ? ` (${data.deliverySlot})` : ''}`
        : `Retrait sur place : ${data.seller.shopName}`,
      ...(data.courier ? [`Livreur : ${data.courier.name} (${data.courier.vehicleLabel})`] : []),
      '',
      data.legalLine,
    ]
    return lines.join('\n')
  }

  async confirmDelivery(orderId: string, userId: string): Promise<Order> {
    const order = await this.findById(orderId)

    // A terroir order is delivered when eBio collects it, and the buyer
    // follows the parcel instead (011).
    if (order.pickupMode === PickupMode.EXPORT) {
      throw exportOrderRefusal()
    }

    const isBuyer = order.buyer.id === userId
    const isSupplier = order.supplier.user?.id === userId

    if (!isBuyer && !isSupplier) {
      throw new ForbiddenException('Seuls l’acheteur ou le fournisseur peuvent confirmer la livraison')
    }

    // An on-site order never goes through IN_DELIVERY: the shop hands it over
    // from READY. Only the shop can say so, the buyer confirms once it is done.
    const isOnSiteHandover = isSupplier
      && order.status === OrderStatus.READY
      && order.pickupMode === PickupMode.ON_SITE

    if (order.status !== OrderStatus.DELIVERED && order.status !== OrderStatus.IN_DELIVERY && !isOnSiteHandover) {
      throw new BadRequestException('La commande doit être en cours de livraison ou livrée pour être confirmée')
    }

    if (isBuyer) {
      order.deliveryConfirmedByBuyer = true
    }

    if (isSupplier) {
      order.deliveryConfirmedBySupplier = true
    }

    // Same machinery as every other path to DELIVERED (cash commission,
    // courier run closure and payout); the buyer confirming their own parcel
    // does not need the « confirmez la réception » push.
    if (order.status !== OrderStatus.DELIVERED) {
      await this.applyStatus(order, OrderStatus.DELIVERED, { silent: isBuyer })
    }
    else {
      await this.em.flush()
      // The second confirmation may make the money due at once.
      await this.escrowScheduler.releaseIfDue(order.id)
    }

    return order
  }

  async createDispute(orderId: string, buyerId: string, data: CreateDispute): Promise<Dispute> {
    const order = await this.findById(orderId)

    if (order.buyer.id !== buyerId) {
      throw new ForbiddenException('Seul l’acheteur peut ouvrir un litige')
    }

    if (order.status !== OrderStatus.DELIVERED) {
      throw new BadRequestException('Un litige ne peut être ouvert que sur une commande livrée')
    }

    if (order.deliveredAt) {
      const hoursSinceDelivery = (Date.now() - order.deliveredAt.getTime()) / (1000 * 60 * 60)
      if (hoursSinceDelivery > 48) {
        throw new BadRequestException('Un litige doit être ouvert dans les 48 heures suivant la livraison')
      }
    }

    const existingDispute = await this.em.findOne(Dispute, { order: { id: orderId } })
    if (existingDispute) {
      throw new ConflictException('Un litige existe déjà pour cette commande')
    }

    order.status = OrderStatus.DISPUTED

    const dispute = this.em.create(Dispute, {
      order,
      openedBy: order.buyer,
      reason: data.reason,
    })

    await this.em.flush()

    await this.notificationsService.send({
      user: order.supplier.user,
      type: NotificationType.DISPUTE_OPENED,
      title: 'Litige ouvert',
      body: `Un litige a été ouvert sur la commande ${order.orderNumber}`,
      data: { orderId: order.id, disputeId: dispute.id },
      channels: [NotificationChannel.PUSH, NotificationChannel.IN_APP],
    })

    return dispute
  }

  @Cron(CronExpression.EVERY_HOUR)
  @SingleInstance()
  @EnsureRequestContext()
  async autoCancelUnaccepted(): Promise<void> {
    const cutoff = new Date(Date.now() - TWENTY_FOUR_HOURS_MS)

    const staleOrders = await this.em.find(Order, {
      status: { $in: [OrderStatus.PLACED, OrderStatus.PENDING_PAYMENT] },
      createdAt: { $lt: cutoff },
    }, { populate: ['buyer', 'supplier', 'supplier.user'] })

    for (const order of staleOrders) {
      order.status = OrderStatus.CANCELLED
      await this.onOrderCancelled(order)

      await this.notificationsService.send({
        user: order.buyer,
        type: NotificationType.ORDER_CANCELLED,
        title: 'Commande annulée',
        body: `Votre commande ${order.orderNumber} a été annulée car le fournisseur n'a pas répondu dans les 24h`,
        data: { orderId: order.id },
        channels: [NotificationChannel.PUSH, NotificationChannel.IN_APP],
      })

      this.logger.log(`Auto-cancelled order ${order.orderNumber} (no response within 24h)`)
    }

    if (staleOrders.length > 0) {
      await this.em.flush()
    }
  }

  /**
   * What the basket would cost, without creating anything: the checkout shows
   * exactly what create() will charge.
   */
  async preview(buyerId: string, data: PreviewOrder): Promise<OrderPreview> {
    const buyer = await this.em.findOneOrFail(User, { id: buyerId })
    const supplier = await this.em.findOne(Supplier, { id: data.supplierId })
    if (!supplier) {
      throw new NotFoundException('Fournisseur introuvable')
    }
    const products = await this.validateAndLoadItems(data.items)
    const pricing = await this.priceBasket(buyer, supplier, products, { ...data, promoCodeSoft: true })
    return {
      lines: pricing.itemEntities.map(line => ({
        productId: line.product.id,
        variantId: line.variant?.id ?? null,
        name: line.variant ? `${line.product.name}, ${line.variant.label}` : line.product.name,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        regularPrice: line.regularPrice,
        totalPrice: line.totalPrice,
        isGift: line.isGift,
        promotionType: line.promotion?.type ?? null,
      })),
      itemsTotal: pricing.totalAmount,
      discount: pricing.discount,
      promoCodeMessage: pricing.promoCodeMessage,
      deliveryFee: pricing.deliveryFee,
      sponsoredDeliveryFee: pricing.sponsoredDeliveryFee,
      deliverySponsor: pricing.deliverySponsor,
      deliveryReason: pricing.deliveryReason,
      deliveryDistanceKm: pricing.deliveryDistanceKm,
      total: pricing.discountedItemsTotal + pricing.deliveryFee,
    }
  }

  /**
   * Single pricing path for preview and create: promotions first (price cut on
   * the base product, free units for buy-X-get-Y, free delivery sponsored by
   * whoever created the promotion), then the promo code on the discounted
   * items, then commission and delivery.
   */
  private async priceBasket(
    buyer: User,
    supplier: Supplier,
    products: Map<string, Product>,
    data: PreviewOrder & { promoCodeSoft?: boolean },
  ): Promise<BasketPricing> {
    const promotions = await this.promotionsService.liveByProduct([...products.keys()])
    const itemEntities: BasketLine[] = []
    let totalAmount = 0
    let platformPromoCompensation = 0
    let freeDelivery: ProductPromotion | null = null

    for (const itemInput of data.items) {
      const product = products.get(itemInput.productId)!
      const live = promotions.get(product.id) ?? []
      let unitPrice = product.pricePerUnit
      let variant: ProductVariant | undefined

      if (itemInput.variantId) {
        variant = await this.em.findOne(ProductVariant, { id: itemInput.variantId, product: { id: product.id } }) ?? undefined
        if (!variant) {
          throw new NotFoundException(`Format introuvable pour ${product.name}`)
        }
        unitPrice = variant.pricePerUnit
      }
      const regularPrice = unitPrice

      // A price promotion is set on the base product: variants keep their own price.
      const pricePromo = variant ? undefined : live.find(p => p.type === PromotionType.PRICE && p.promoPrice != null)
      if (pricePromo && pricePromo.promoPrice! < unitPrice) {
        unitPrice = pricePromo.promoPrice!
        if (pricePromo.createdBy === 'PLATFORM') {
          platformPromoCompensation += (regularPrice - unitPrice) * itemInput.quantity
        }
      }

      const totalPrice = Math.round(unitPrice * itemInput.quantity * 100) / 100
      totalAmount += totalPrice
      itemEntities.push({ product, variant, quantity: itemInput.quantity, unitPrice, regularPrice, totalPrice, promotion: pricePromo ?? null, isGift: false })

      const bogo = live.find(p => p.type === PromotionType.BOGO)
      const gifts = bogo ? PromotionsService.giftUnits(bogo, itemInput.quantity) : 0
      if (bogo && gifts > 0) {
        itemEntities.push({ product, variant, quantity: gifts, unitPrice: 0, regularPrice, totalPrice: 0, promotion: bogo, isGift: true })
        if (bogo.createdBy === 'PLATFORM') {
          platformPromoCompensation += regularPrice * gifts
        }
      }

      const free = live.find(p => p.type === PromotionType.FREE_DELIVERY)
      if (free && !freeDelivery) {
        freeDelivery = free
      }
    }

    // Promo code, checked against the items subtotal. At checkout preview a
    // refused code is reported; at creation it fails loudly.
    let appliedPromo: PromoCode | null = null
    let discount = 0
    let promoCodeMessage: string | null = null
    if (data.promoCode) {
      const promoCheck = await this.promoCodesService.check(data.promoCode, supplier.id, totalAmount, buyer.id)
      if (!promoCheck.valid) {
        if (!data.promoCodeSoft) {
          throw new BadRequestException(promoCheck.message)
        }
        promoCodeMessage = promoCheck.message ?? 'Code promo refusé'
      }
      else {
        appliedPromo = promoCheck.promo
        discount = promoCheck.discount
      }
    }
    const discountedItemsTotal = Math.round((totalAmount - discount) * 100) / 100

    // Each paid item pays its own category's rate, unless the shop negotiated a
    // flat rate. Gifts weigh nothing. Delivery is outside the commission base.
    const paidLines = itemEntities.filter(line => !line.isGift)
    const commissionItems = await Promise.all(paidLines.map(async item => ({
      categorySlug: await this.getCategorySlug(item.product),
      totalPrice: totalAmount > 0 ? item.totalPrice * (discountedItemsTotal / totalAmount) : 0,
    })))
    const commission = await this.commissionService.calculateForItems(commissionItems, supplier.commissionRate)

    const isDelivery = data.pickupMode === PickupMode.DELIVERY
    const quote = await this.deliveryPricing.quote({
      supplierId: supplier.id,
      itemsTotal: totalAmount,
      isDelivery,
      latitude: data.deliveryLatitude,
      longitude: data.deliveryLongitude,
    })
    const realFee = quote.fee
    let deliveryFee = realFee ?? 0
    let sponsoredDeliveryFee = 0
    let deliverySponsor: 'SUPPLIER' | 'PLATFORM' | null = null
    let deliveryReason: string = quote.reason
    if (isDelivery && freeDelivery && realFee !== null && realFee > 0) {
      sponsoredDeliveryFee = realFee
      deliverySponsor = freeDelivery.createdBy
      deliveryFee = 0
      deliveryReason = 'FREE_PROMO'
    }

    return {
      itemEntities,
      totalAmount,
      discount,
      discountedItemsTotal,
      commission,
      appliedPromo,
      promoCodeMessage,
      deliveryFee,
      deliveryPriceable: !isDelivery || realFee !== null,
      deliveryReason,
      deliveryDistanceKm: quote.distanceKm,
      deliveryMaxKm: quote.maxDistanceKm,
      sponsoredDeliveryFee,
      deliverySponsor,
      platformPromoCompensation: Math.round(platformPromoCompensation * 100) / 100,
    }
  }

  private async validateAndLoadItems(
    items: Array<{ productId: string, variantId?: string, quantity: number }>,
  ): Promise<Map<string, Product>> {
    const productIds = items.map(i => i.productId)
    const products = await this.em.find(Product, { id: { $in: productIds } }, { populate: ['category'] })

    const productMap = new Map<string, Product>()
    for (const product of products) {
      productMap.set(product.id, product)
    }

    // Units each stock holder must supply across the whole basket: the unit
    // and a pack of one product draw from the same shelf.
    const needed = new Map<{ stock: number }, number>()
    const lines: Array<{ product: Product, variant: ProductVariant | null, quantity: number }> = []
    for (const item of items) {
      const product = productMap.get(item.productId)
      if (!product) {
        throw new NotFoundException('Produit introuvable')
      }
      // Off the apps for buyers, withdrawn by its shop or by eBio, or still
      // waiting for review, so not orderable from an old basket either.
      if (product.status === ProductStatus.HIDDEN || product.moderationStatus !== ProductModeration.APPROVED) {
        throw new BadRequestException(`${product.name} n’est plus disponible`)
      }
      const variant = item.variantId
        ? await this.em.findOne(ProductVariant, { id: item.variantId, product: { id: product.id } })
        : null
      if (item.variantId && !variant) {
        throw new NotFoundException(`Format introuvable pour ${product.name}`)
      }
      const draw = stockDraw({ quantity: item.quantity, product, variant })
      needed.set(draw.holder, (needed.get(draw.holder) ?? 0) + draw.units)
      lines.push({ product, variant, quantity: item.quantity })
    }

    for (const line of lines) {
      const draw = stockDraw(line)
      if (draw.holder.stock < (needed.get(draw.holder) ?? 0)) {
        const available = availableQuantity(line.product.stock, line.variant)
        throw new BadRequestException(`Stock insuffisant pour ${line.product.name} : ${available} disponible(s), ${line.quantity} demandé(s)`)
      }
    }

    return productMap
  }

  private async checkDuplicateOrder(
    buyerId: string,
    supplierId: string,
    items: Array<{ productId: string, quantity: number }>,
  ): Promise<void> {
    const twoMinutesAgo = new Date(Date.now() - TWO_MINUTES_MS)

    const recentOrders = await this.em.find(Order, {
      buyer: { id: buyerId },
      supplier: { id: supplierId },
      createdAt: { $gte: twoMinutesAgo },
      status: { $in: [OrderStatus.PLACED, OrderStatus.PENDING_PAYMENT] },
    }, { populate: ['items'] })

    for (const recent of recentOrders) {
      const recentItems = recent.items.getItems()
      if (recentItems.length !== items.length)
        continue

      const isMatch = items.every(input =>
        recentItems.some(ri =>
          ri.product.id === input.productId && ri.quantity === input.quantity,
        ),
      )

      if (isMatch) {
        throw new ConflictException(
          `Une commande identique a été passée il y a moins de 2 minutes (${recent.orderNumber})`,
        )
      }
    }
  }

  /**
   * Allocates `count` consecutive numbers at once, for the orders of one
   * cart. A single read of the counter, then a sequence in memory: inserts
   * inside a transaction are invisible to the raw counting query, so asking
   * for them one by one would make them all identical.
   */
  /**
   * `count` consecutive order numbers for today, reserved atomically.
   *
   * The day's counter row is created on first use, seeded with the highest
   * number already given that day (orders placed before the counter existed),
   * then bumped in the same statement: two concurrent callers get disjoint
   * ranges. It runs outside any transaction so the row is never held while an
   * order is being built.
   */
  async allocateOrderNumbers(count: number): Promise<string[]> {
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    const prefix = `EB-${day}-`
    const rows = await this.em.getConnection().execute<{ last: number }[]>(
      `INSERT INTO order_number_counters (day, last)
       SELECT ?, COALESCE(MAX(split_part(order_number, '-', 3)::int), 0) + ?
       FROM orders
       WHERE order_number LIKE ? AND split_part(order_number, '-', 3) ~ '^[0-9]+$'
       ON CONFLICT (day) DO UPDATE SET last = order_number_counters.last + ?
       RETURNING last`,
      [day, count, `${prefix}%`, count],
    )
    const last = Number(rows[0]?.last ?? count)
    return Array.from({ length: count }, (_, index) =>
      `${prefix}${(last - count + 1 + index).toString().padStart(3, '0')}`)
  }

  private async generateOrderNumber(): Promise<string> {
    const [number] = await this.allocateOrderNumbers(1)
    return number
  }

  /**
   * Whatever cancels an order (supplier reject, admin, auto-cancel), the
   * promo use returns to the pool and what the buyer paid comes back on their
   * eBio wallet, never through the aggregator, whichever one took the money.
   * A unified-cart order also adjusts the fee of the shortened run.
   */
  /**
   * Told of every cancelled EXPORT order (shop refusal, admin cancellation),
   * after the products were refunded. Lets the terroir module shrink or
   * cancel the parcel without this module importing it back (011).
   */
  onExportOrderCancelled(listener: (orderId: string) => Promise<void>): void {
    this.exportCancelledListeners.push(listener)
  }

  private async onOrderCancelled(order: Order): Promise<void> {
    await this.promoCodesService.release(order.id)
    await this.compensationService.compensateOrder(order.id, 'commande annulée')
    // A relative told a cart was coming is told it is not, once every order
    // of the checkout is cancelled (the notifier checks both).
    if (order.checkout) {
      await this.giftNotifier.announceCancellation(order.checkout.id)
    }
    if (order.pickupMode === PickupMode.EXPORT) {
      for (const listener of this.exportCancelledListeners) {
        try {
          await listener(order.id)
        }
        catch (error) {
          this.logger.error(`Terroir parcel not updated after cancelling ${order.id}`, error instanceof Error ? error.stack : String(error))
        }
      }
    }
  }

  /** The rate button disappears once the order carries a review. */
  async hasReview(orderId: string): Promise<boolean> {
    const rows = await this.em.getConnection().execute(
      `SELECT 1 FROM reviews WHERE order_id = ? LIMIT 1`,
      [orderId],
    )
    return rows.length > 0
  }

  /**
   * True while at least one delivered line still has no product review.
   *
   * Without it the rate button vanished as soon as the shop and the courier
   * were rated, and the products step became unreachable, the buyer could
   * never rate what they actually bought.
   */
  async hasUnratedProducts(orderId: string): Promise<boolean> {
    const rows = await this.em.getConnection().execute(
      `SELECT 1 FROM order_items oi
       LEFT JOIN product_reviews pr ON pr.order_item_id = oi.id
       WHERE oi.order_id = ? AND pr.id IS NULL LIMIT 1`,
      [orderId],
    )
    return rows.length > 0
  }

  private verifySupplierOwnership(order: Order, supplierId: string): void {
    if (order.supplier.id !== supplierId) {
      throw new ForbiddenException('Cette commande n’appartient pas à votre boutique')
    }
  }

  private async getCategorySlug(product: Product): Promise<string> {
    if (product.category?.slug) {
      return product.category.slug
    }
    const loaded = await this.em.findOneOrFail(Product, { id: product.id }, { populate: ['category'] })
    return loaded.category.slug
  }
}
