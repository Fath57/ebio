import type { Buffer } from 'node:buffer'
import type { StatusCounts } from '../../common/status-counts'
import type { TemplateName } from '../email/email-template.service'
import type { BuyerUnreachablePolicy, CourierPickupPolicy, OrderAttachmentPolicy } from '../settings/platform-settings.service'
import type {
  BroadcastNotification,
  CommissionOrderList,
  CommissionRates,
  CommissionSummary,
  DisputeResolutionInput,
  ResolveReportInput,
  ValidationActionInput,
} from './contracts/admin.contract'
import type { OrderFilters } from './order-filters'
import type { ProductAdvancedFilters } from './product-filters'
import type { SupplierFilters } from './supplier-filters'
import { EntityManager } from '@mikro-orm/postgresql'
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common'
import { csvDateTime, toCsv } from '../../common/csv'
import { thumbnailUrlFor } from '../../common/media-urls'
import { toStatusCounts } from '../../common/status-counts'
import { config } from '../../config/env.config'
import { s3Config } from '../../config/s3.config'
import { User, UserRole } from '../auth/auth.entity'
import { cardPlace } from '../business-cards/business-card-text'
import { isStorageUrl } from '../business-cards/business-cards.service'
import { EmailService } from '../email/email.service'
import { MediaService } from '../media/media.service'
import { NotificationChannel, NotificationType } from '../notifications/notification.entity'
import { NotificationsService } from '../notifications/notifications.service'
import { Dispute, DisputeStatus } from '../orders/entities/dispute.entity'
import { CommissionService } from '../payments/commission.service'
import { PlatformSettingsService } from '../settings/platform-settings.service'
import { Supplier, ValidationStatus } from '../suppliers/supplier.entity'
import { ContentReport, ReportStatus, ReportTargetType } from './entities/content-report.entity'
import { buildOrderConditions } from './order-filters'
import { buildProductConditions, PRODUCT_SALES_JOIN } from './product-filters'
import { renderSupplierWorkbook } from './supplier-export-workbook'
import { buildSupplierConditions, SUPPLIER_LIST_FROM } from './supplier-filters'

/** Colonnes triables, liste fermée, aucune valeur de requête n'atteint le SQL. */
const ORDER_SORT_COLUMNS: Record<string, string> = {
  createdAt: 'o."createdAt"',
  orderNumber: 'o.order_number',
  status: 'o.status',
  totalAmount: 'o.total_amount',
  commissionAmount: 'o.commission_amount',
  buyer: 'bu.name',
  supplier: 's.shop_name',
}

const ORDER_LIST_FROM = `FROM orders o
       LEFT JOIN users bu ON o.buyer_id = bu.id
       LEFT JOIN suppliers s ON o.supplier_id = s.id`

/** Whether the order's cart goes to a relative (009), as a selected column. */
const IS_GIFT_COLUMN = `EXISTS (SELECT 1 FROM checkouts gc WHERE gc.id = o.checkout_id AND gc.recipient_phone IS NOT NULL) AS is_gift`

/** Hand-over photos are shown through a URL signed for an hour. */
const PROOF_PHOTO_TTL_SECONDS = 3600

/** A spreadsheet export, not a dump of the table: past this, narrow the filters. */
const ORDER_EXPORT_MAX = 20000
const SUPPLIER_EXPORT_MAX = 20000

/** French labels for the CSV, matching the back office. */
const ORDER_STATUS_LABELS: Record<string, string> = {
  PENDING_PAYMENT: 'En attente de paiement',
  PLACED: 'Passée',
  ACCEPTED: 'Acceptée',
  PREPARING: 'En préparation',
  READY: 'Prête',
  IN_DELIVERY: 'En livraison',
  DELIVERED: 'Livrée',
  CANCELLED: 'Annulée',
  DISPUTED: 'Litige',
}
const PICKUP_MODE_LABELS: Record<string, string> = { DELIVERY: 'Livraison', ON_SITE: 'Retrait sur place' }
const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH_ON_DELIVERY: 'Espèces',
  FEDAPAY: 'Paiement en ligne',
  WALLET: 'Portefeuille',
}

const SUPPLIER_SORT_COLUMNS: Record<string, string> = {
  createdAt: 's."createdAt"',
  shopName: 's.shop_name',
  validationStatus: 's.validation_status',
  rating: 's.global_rating',
  productCount: 'product_count',
  orderCount: 'order_count',
  walletBalance: 'wallet_balance',
  lastOrderAt: 'last_order_at',
}

const USER_SORT_COLUMNS: Record<string, string> = {
  createdAt: 'u."createdAt"',
  name: 'u.name',
  email: 'u.email',
  role: 'u.role',
}

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name)

  constructor(
    private readonly em: EntityManager,
    private readonly notificationsService: NotificationsService,
    private readonly emailService: EmailService,
    private readonly mediaService: MediaService,
    private readonly commissionService: CommissionService,
    private readonly platformSettings: PlatformSettingsService,
  ) {}

  async getValidationQueue(params: {
    status?: string
    page: number
    limit: number
  }): Promise<{ items: unknown[], total: number, page: number, limit: number }> {
    const where: Record<string, unknown> = {}

    if (params.status) {
      where.validationStatus = params.status.toUpperCase()
    }
    else {
      where.validationStatus = {
        $in: [ValidationStatus.PENDING, ValidationStatus.COMPLEMENT_REQUESTED],
      }
    }

    const [suppliers, total] = await this.em.findAndCount(
      Supplier,
      where,
      {
        populate: ['user'],
        orderBy: { createdAt: 'ASC' },
        limit: params.limit,
        offset: (params.page - 1) * params.limit,
      },
    )

    const productCounts = await this.em.getConnection().execute(
      `SELECT supplier_id, COUNT(*) as count FROM products
       WHERE supplier_id = ANY(?)
       GROUP BY supplier_id`,
      [suppliers.map(s => s.id)],
    ).catch(() => [] as Array<{ supplier_id: string, count: string }>)

    const countMap = new Map(
      (productCounts as Array<{ supplier_id: string, count: string }>).map(r => [r.supplier_id, Number(r.count)]),
    )

    const items = await Promise.all(suppliers.map(async s => ({
      id: s.id,
      fullName: s.user?.name ?? '',
      email: s.user?.email ?? null,
      phone: s.user?.phone ?? null,
      shopName: s.shopName,
      type: s.type,
      address: s.address ?? null,
      submittedAt: s.createdAt.toISOString(),
      validationStatus: s.validationStatus,
      productCount: countMap.get(s.id) ?? 0,
      identityDocumentUrl: await this.resolveDocumentUrl(s.identityDocument),
      businessProofUrl: await this.resolveDocumentUrl(s.businessProof),
      profilePhoto: s.profilePhoto ?? null,
    })))

    return { items, total, page: params.page, limit: params.limit }
  }

  /**
   * The documents live in a private S3 prefix, referenced by their media id.
   * The reviewer gets a short-lived signed URL; a legacy full URL, if any,
   * passes through untouched.
   */
  private async resolveDocumentUrl(value: string | undefined | null): Promise<string | null> {
    if (!value) {
      return null
    }
    if (value.startsWith('http')) {
      return value
    }
    try {
      return await this.mediaService.getSignedUrl(value, 3600)
    }
    catch {
      // The media row is gone: the reviewer sees no link rather than a 500.
      return null
    }
  }

  async validateSupplier(
    supplierId: string,
    input: ValidationActionInput,
    adminId: string,
  ): Promise<void> {
    const supplier = await this.em.findOne(Supplier, { id: supplierId }, { populate: ['user'] })
    if (!supplier) {
      throw new NotFoundException('Fournisseur non trouvé')
    }

    switch (input.action) {
      case 'VALIDATE':
        supplier.validationStatus = ValidationStatus.VALIDATED
        supplier.validatedAt = new Date()
        supplier.validatedBy = adminId
        await this.sendSupplierNotification(
          supplier.user,
          NotificationType.SUPPLIER_VALIDATED,
          'Compte validé',
          'Votre compte fournisseur a été validé. Vous pouvez maintenant vendre sur eBio.',
        )
        break

      case 'REJECT':
        if (!input.message) {
          throw new BadRequestException('Un message est requis pour le rejet')
        }
        supplier.validationStatus = ValidationStatus.REJECTED
        await this.sendSupplierNotification(
          supplier.user,
          NotificationType.SUPPLIER_REJECTED,
          'Compte rejeté',
          `Votre demande a été rejetée : ${input.message}`,
        )
        break

      case 'REQUEST_COMPLEMENT':
        if (!input.message) {
          throw new BadRequestException('Un message est requis pour la demande de complément')
        }
        supplier.validationStatus = ValidationStatus.COMPLEMENT_REQUESTED
        await this.sendSupplierNotification(
          supplier.user,
          NotificationType.SUPPLIER_COMPLEMENT,
          'Complément requis',
          `Des informations complémentaires sont nécessaires : ${input.message}`,
        )
        break
    }

    await this.em.flush()
  }

  async getReports(params: {
    targetType?: string
    status?: string
    page: number
    limit: number
  }): Promise<{ items: unknown[], total: number, page: number, limit: number, statusCounts: StatusCounts }> {
    const where: Record<string, unknown> = {}

    if (params.targetType) {
      where.targetType = params.targetType as ReportTargetType
    }

    const statusCounts = toStatusCounts(await this.em.getConnection().execute(
      `SELECT status, COUNT(*) AS count FROM content_reports ${params.targetType ? 'WHERE target_type = ?' : ''} GROUP BY status`,
      params.targetType ? [params.targetType] : [],
    ))
    if (params.status) {
      where.status = params.status as ReportStatus
    }

    const [reports, total] = await this.em.findAndCount(
      ContentReport,
      where,
      {
        populate: ['reporter'],
        orderBy: { createdAt: 'DESC' },
        limit: params.limit,
        offset: (params.page - 1) * params.limit,
      },
    )

    const items = reports.map(r => ({
      id: r.id,
      targetType: r.targetType,
      targetId: r.targetId,
      reporterName: r.reporter?.name ?? 'Inconnu',
      reason: r.reason,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
    }))

    return { items, total, page: params.page, limit: params.limit, statusCounts }
  }

  async resolveReport(
    reportId: string,
    input: ResolveReportInput,
    adminId: string,
  ): Promise<void> {
    const report = await this.em.findOne(ContentReport, { id: reportId })
    if (!report) {
      throw new NotFoundException('Signalement non trouvé')
    }

    const admin = await this.em.findOneOrFail(User, { id: adminId })

    switch (input.action) {
      case 'DELETE_CONTENT':
      case 'WARN_AUTHOR':
        report.status = ReportStatus.RESOLVED
        break
      case 'DISMISS':
        report.status = ReportStatus.DISMISSED
        break
    }

    report.resolvedBy = admin
    report.resolvedAt = new Date()
    report.adminNote = input.adminNote

    await this.em.flush()
  }

  async getDisputes(params: {
    status?: string
    page: number
    limit: number
  }): Promise<{ items: unknown[], total: number, page: number, limit: number }> {
    const where: Record<string, unknown> = {}
    if (params.status) {
      where.status = params.status as DisputeStatus
    }

    const [disputes, total] = await this.em.findAndCount(
      Dispute,
      where,
      {
        populate: ['order', 'order.buyer', 'order.supplier', 'order.supplier.user', 'openedBy'],
        orderBy: { createdAt: 'DESC' },
        limit: params.limit,
        offset: (params.page - 1) * params.limit,
      },
    )

    const items = disputes.map(d => ({
      id: d.id,
      orderNumber: d.order?.orderNumber ?? '',
      buyerName: d.order?.buyer?.name ?? 'Inconnu',
      supplierName: d.order?.supplier?.shopName ?? 'Inconnu',
      reason: d.reason,
      amount: d.order?.totalAmount ?? 0,
      status: d.status,
      createdAt: d.createdAt.toISOString(),
    }))

    return { items, total, page: params.page, limit: params.limit }
  }

  async resolveDispute(
    disputeId: string,
    input: DisputeResolutionInput,
    adminId: string,
  ): Promise<void> {
    const dispute = await this.em.findOne(
      Dispute,
      { id: disputeId },
      { populate: ['order', 'order.buyer', 'order.supplier', 'order.supplier.user'] },
    )
    if (!dispute) {
      throw new NotFoundException('Litige non trouvé')
    }

    const admin = await this.em.findOneOrFail(User, { id: adminId })

    dispute.status = DisputeStatus.RESOLVED
    dispute.resolvedAt = new Date()
    dispute.resolvedBy = admin
    dispute.adminNotes = input.adminNote ?? `Résolution: ${input.resolution}`

    const buyerNotifBody = input.resolution === 'REFUND_BUYER'
      ? 'Le litige a été résolu en votre faveur. Le remboursement est en cours.'
      : input.resolution === 'PARTIAL_REFUND'
        ? `Le litige a été résolu avec un remboursement partiel de ${input.partialAmount} FCFA.`
        : 'Le litige a été résolu. Le paiement a été versé au fournisseur.'

    if (dispute.order?.buyer) {
      await this.sendSupplierNotification(
        dispute.order.buyer,
        NotificationType.DISPUTE_RESOLVED,
        'Litige résolu',
        buyerNotifBody,
      )
    }

    await this.em.flush()
  }

  async suspendSupplier(
    supplierId: string,
    reason: string,
    adminId: string,
  ): Promise<void> {
    const supplier = await this.em.findOne(Supplier, { id: supplierId }, { populate: ['user'] })
    if (!supplier) {
      throw new NotFoundException('Fournisseur non trouvé')
    }

    supplier.validationStatus = ValidationStatus.SUSPENDED

    await this.sendSupplierNotification(
      supplier.user,
      NotificationType.SYSTEM,
      'Compte suspendu',
      `Votre compte a été suspendu : ${reason}`,
    )
    await this.sendSupplierEmail(supplier, 'supplier-suspended', 'Votre compte eBio a été suspendu', { reason })

    this.logger.warn(`Supplier ${supplierId} suspended by admin ${adminId}: ${reason}`)

    await this.em.flush()
  }

  /**
   * Lève une suspension et remet le fournisseur en ligne. Refuse d'agir sur un
   * compte qui n'est pas suspendu, pour ne pas valider par erreur un dossier
   * en attente ou rejeté.
   */
  async reinstateSupplier(supplierId: string, adminId: string): Promise<void> {
    const supplier = await this.em.findOne(Supplier, { id: supplierId }, { populate: ['user'] })
    if (!supplier) {
      throw new NotFoundException('Fournisseur non trouvé')
    }
    if (supplier.validationStatus !== ValidationStatus.SUSPENDED) {
      throw new BadRequestException('Ce fournisseur n\'est pas suspendu')
    }

    supplier.validationStatus = ValidationStatus.VALIDATED

    await this.sendSupplierNotification(
      supplier.user,
      NotificationType.SYSTEM,
      'Compte réactivé',
      'La suspension de votre compte a été levée.',
    )
    await this.sendSupplierEmail(supplier, 'supplier-reinstated', 'Votre compte eBio est réactivé', {})

    this.logger.warn(`Supplier ${supplierId} reinstated by admin ${adminId}`)

    await this.em.flush()
  }

  /**
   * Envoi d'e-mail best-effort : un échec SMTP ne doit pas annuler la décision
   * administrative, qui reste tracée en base et dans les journaux.
   */
  private async sendSupplierEmail(
    supplier: Supplier,
    template: TemplateName,
    subject: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const email = supplier.user?.email
    if (!email) {
      this.logger.warn(`Supplier ${supplier.id} has no email address, skipping notification`)
      return
    }

    try {
      await this.emailService.sendTemplatedEmail({
        to: email,
        subject,
        template,
        data: {
          userName: supplier.user?.name ?? '',
          shopName: supplier.shopName,
          dashboardUrl: `${config.clients.webApp.url}/catalogue`,
          ...data,
        },
      })
    }
    catch (error) {
      this.logger.error(`Failed to email supplier ${supplier.id}`, error)
    }
  }

  async getTransactions(params: {
    from?: string
    to?: string
    page: number
    limit: number
  }): Promise<{ items: unknown[], total: number, page: number, limit: number }> {
    const conditions: string[] = ['1=1']
    const queryParams: unknown[] = []

    if (params.from) {
      conditions.push(`o."createdAt" >= ?`)
      queryParams.push(new Date(params.from))
    }
    if (params.to) {
      conditions.push(`o."createdAt" <= ?`)
      queryParams.push(new Date(params.to))
    }

    const whereClause = conditions.join(' AND ')

    const countResult = await this.em.getConnection().execute(
      `SELECT COUNT(*) as count FROM orders o WHERE ${whereClause}`,
      queryParams,
    )
    const total = Number(countResult[0]?.count ?? 0)

    queryParams.push(params.limit, (params.page - 1) * params.limit)

    const rows = await this.em.getConnection().execute(
      `SELECT o.id, o."createdAt" as date, o.order_number, o.total_amount,
              o.commission_amount, o.status,
              bu.name as buyer_name, s.shop_name as supplier_name
       FROM orders o
       LEFT JOIN users bu ON o.buyer_id = bu.id
       LEFT JOIN suppliers s ON o.supplier_id = s.id
       WHERE ${whereClause}
       ORDER BY o."createdAt" DESC
       LIMIT ? OFFSET ?`,
      queryParams,
    )

    const items = rows.map((r: Record<string, unknown>) => ({
      id: r.id as string,
      date: this.toIso(r.date) ?? '',
      orderNumber: r.order_number as string,
      buyerName: (r.buyer_name as string) ?? 'Inconnu',
      supplierName: (r.supplier_name as string) ?? 'Inconnu',
      amount: Number(r.total_amount ?? 0),
      commission: Number(r.commission_amount ?? 0),
      status: r.status as string,
    }))

    return { items, total, page: params.page, limit: params.limit }
  }

  async exportTransactionsCsv(from?: string, to?: string): Promise<string> {
    const result = await this.getTransactions({ from, to, page: 1, limit: 10000 })
    return toCsv(
      ['Date', 'N° commande', 'Acheteur', 'Fournisseur', 'Montant', 'Commission', 'Statut'],
      (result.items as Array<Record<string, unknown>>).map(item => [
        csvDateTime(item.date),
        item.orderNumber as string,
        item.buyerName as string,
        item.supplierName as string,
        item.amount as number,
        item.commission as number,
        item.status as string,
      ]),
    )
  }

  async getSettings() {
    // Driven by the categories table so a freshly created category shows up
    // immediately, at the default rate, instead of silently missing.
    const commissions = await this.em.getConnection().execute(
      `SELECT c.slug AS category, c.name AS label, COALESCE(cr.rate, 0.04) AS rate
       FROM categories c
       LEFT JOIN commission_rates cr ON cr.category_slug = c.slug
       ORDER BY c.name`,
    )
    const deliveryCommissionRate = await this.platformSettings.getDeliveryCommissionRate()
    const cashOnDeliveryMaxAmount = await this.platformSettings.getCashOnDeliveryMaxAmount()
    const courierMaxDebt = await this.platformSettings.getCourierMaxDebt()
    const supplierMaxDebt = await this.platformSettings.getSupplierMaxDebt()
    const courierOfferTimeoutSeconds = await this.platformSettings.getCourierOfferTimeoutSeconds()
    const courierPickupPolicy = await this.platformSettings.getCourierPickupPolicy()
    const buyerUnreachablePolicy = await this.platformSettings.getBuyerUnreachablePolicy()
    const orderAttachmentPolicy = await this.platformSettings.getOrderAttachmentPolicy()
    return {
      commissions,
      deliveryCommissionRate,
      cashOnDeliveryMaxAmount,
      courierMaxDebt,
      supplierMaxDebt,
      courierOfferTimeoutSeconds,
      courierPickupPolicy,
      buyerUnreachablePolicy,
      orderAttachmentPolicy,
    }
  }

  async updateBuyerUnreachablePolicy(policy: BuyerUnreachablePolicy): Promise<void> {
    await this.platformSettings.setBuyerUnreachablePolicy(policy)
  }

  async updateOrderAttachmentPolicy(policy: OrderAttachmentPolicy): Promise<void> {
    await this.platformSettings.setOrderAttachmentPolicy(policy)
  }

  async updateCourierOfferTimeout(seconds: number): Promise<void> {
    await this.platformSettings.setCourierOfferTimeoutSeconds(seconds)
  }

  async updateCourierPickupPolicy(policy: CourierPickupPolicy): Promise<void> {
    await this.platformSettings.setCourierPickupPolicy(policy)
  }

  async updateCourierMaxDebt(amount: number): Promise<void> {
    await this.platformSettings.setCourierMaxDebt(amount)
  }

  async updateSupplierMaxDebt(amount: number): Promise<void> {
    await this.platformSettings.setSupplierMaxDebt(amount)
  }

  async updateCashOnDeliveryMaxAmount(amount: number): Promise<void> {
    await this.platformSettings.setCashOnDeliveryMaxAmount(amount)
  }

  async updateDeliveryCommissionRate(rate: number): Promise<void> {
    await this.platformSettings.setDeliveryCommissionRate(rate)
  }

  async updateCommissionRates(input: CommissionRates): Promise<void> {
    for (const { category, rate } of input.rates) {
      await this.em.getConnection().execute(
        `INSERT INTO commission_rates (category_slug, rate, updated_at)
         VALUES (?, ?, NOW())
         ON CONFLICT (category_slug) DO UPDATE SET rate = EXCLUDED.rate, updated_at = NOW()`,
        [category, rate],
      )
    }
    this.commissionService.invalidateCache()
  }

  async updateSupplierCommissionRate(supplierId: string, rate: number | null): Promise<void> {
    const supplier = await this.em.findOne(Supplier, { id: supplierId })
    if (!supplier) {
      throw new NotFoundException('Fournisseur introuvable')
    }
    supplier.commissionRate = rate
    await this.em.flush()
  }

  /**
   * Sets the shop's own payment delay. Orders already delivered follow it
   * from the next hourly run; a delay of zero pays them at that run.
   */
  async updateSupplierEscrowRelease(supplierId: string, hours: number | null): Promise<void> {
    const supplier = await this.em.findOne(Supplier, { id: supplierId })
    if (!supplier) {
      throw new NotFoundException('Fournisseur introuvable')
    }
    supplier.escrowReleaseHours = hours
    await this.em.flush()
  }

  /** WHERE fragment + params shared by the commission queries. */
  private commissionFilter(filters: { from?: string, to?: string, supplierId?: string }) {
    const conditions: string[] = [`o.status NOT IN ('CANCELLED', 'PENDING_PAYMENT')`]
    const params: unknown[] = []
    if (filters.from) {
      conditions.push(`o."createdAt" >= ?`)
      params.push(filters.from)
    }
    if (filters.to) {
      conditions.push(`o."createdAt" < ?`)
      params.push(filters.to)
    }
    if (filters.supplierId) {
      conditions.push(`o.supplier_id = ?`)
      params.push(filters.supplierId)
    }
    return { where: conditions.join(' AND '), params }
  }

  async getCommissions(filters: {
    from?: string
    to?: string
    supplierId?: string
    page: number
    limit: number
  }): Promise<CommissionSummary> {
    const db = this.em.getConnection()
    const { where, params } = this.commissionFilter(filters)

    // Realized = delivered orders; pending = everything still in flight.
    const [totals] = await db.execute(
      `SELECT
         COALESCE(SUM(o.commission_amount) FILTER (WHERE o.status = 'DELIVERED'), 0) AS realized_commission,
         COALESCE(SUM(o.total_amount - o.delivery_fee) FILTER (WHERE o.status = 'DELIVERED'), 0) AS realized_base,
         COUNT(*) FILTER (WHERE o.status = 'DELIVERED') AS delivered_orders,
         COALESCE(SUM(o.commission_amount) FILTER (WHERE o.status <> 'DELIVERED'), 0) AS pending_commission,
         COUNT(*) FILTER (WHERE o.status <> 'DELIVERED') AS pending_orders
       FROM orders o WHERE ${where}`,
      params,
    )

    const offset = (filters.page - 1) * filters.limit
    const rows = await db.execute(
      `SELECT s.id AS supplier_id, s.shop_name, s.commission_rate,
              COUNT(*) FILTER (WHERE o.status = 'DELIVERED') AS delivered_orders,
              COALESCE(SUM(o.total_amount - o.delivery_fee) FILTER (WHERE o.status = 'DELIVERED'), 0) AS realized_base,
              COALESCE(SUM(o.commission_amount) FILTER (WHERE o.status = 'DELIVERED'), 0) AS realized_commission,
              COALESCE(SUM(o.commission_amount) FILTER (WHERE o.status <> 'DELIVERED'), 0) AS pending_commission,
              COUNT(*) OVER () AS full_count
       FROM orders o
       JOIN suppliers s ON s.id = o.supplier_id
       WHERE ${where}
       GROUP BY s.id, s.shop_name, s.commission_rate
       ORDER BY realized_commission DESC, s.shop_name
       LIMIT ? OFFSET ?`,
      [...params, filters.limit, offset],
    )

    return {
      totals: {
        realizedCommission: Number(totals.realized_commission),
        realizedBase: Number(totals.realized_base),
        deliveredOrders: Number(totals.delivered_orders),
        pendingCommission: Number(totals.pending_commission),
        pendingOrders: Number(totals.pending_orders),
      },
      suppliers: rows.map((r: Record<string, unknown>) => ({
        supplierId: r.supplier_id as string,
        shopName: r.shop_name as string,
        negotiatedRate: r.commission_rate !== null ? Number(r.commission_rate) : null,
        deliveredOrders: Number(r.delivered_orders),
        realizedBase: Number(r.realized_base),
        realizedCommission: Number(r.realized_commission),
        pendingCommission: Number(r.pending_commission),
      })),
      total: rows.length > 0 ? Number((rows[0] as Record<string, unknown>).full_count) : 0,
      page: filters.page,
      limit: filters.limit,
    }
  }

  private commissionOrdersQuery(filters: { from?: string, to?: string, supplierId?: string }) {
    const { where, params } = this.commissionFilter(filters)
    const sql = `SELECT o.id, o."createdAt" AS date, o.order_number, s.shop_name,
              o.status, o.total_amount - o.delivery_fee AS base,
              o.commission_rate, o.commission_amount
       FROM orders o
       JOIN suppliers s ON s.id = o.supplier_id
       WHERE ${where}
       ORDER BY o."createdAt" DESC`
    return { sql, params }
  }

  async getCommissionOrders(filters: {
    from?: string
    to?: string
    supplierId?: string
    page: number
    limit: number
  }): Promise<CommissionOrderList> {
    const { sql, params } = this.commissionOrdersQuery(filters)
    const offset = (filters.page - 1) * filters.limit
    const rows = await this.em.getConnection().execute(
      `SELECT q.*, COUNT(*) OVER () AS full_count FROM (${sql}) q LIMIT ? OFFSET ?`,
      [...params, filters.limit, offset],
    )

    return {
      items: rows.map((r: Record<string, unknown>) => ({
        id: r.id as string,
        date: this.toIso(r.date) ?? '',
        orderNumber: r.order_number as string,
        supplierName: r.shop_name as string,
        status: r.status as string,
        base: Number(r.base),
        rate: Number(r.commission_rate),
        commission: Number(r.commission_amount),
      })),
      total: rows.length > 0 ? Number((rows[0] as Record<string, unknown>).full_count) : 0,
      page: filters.page,
      limit: filters.limit,
    }
  }

  async exportCommissionsCsv(filters: { from?: string, to?: string, supplierId?: string }): Promise<string> {
    const { sql, params } = this.commissionOrdersQuery(filters)
    const rows = await this.em.getConnection().execute(sql, params)

    return toCsv(
      ['Date', 'Commande', 'Boutique', 'Statut', 'Base', 'Taux', 'Commission'],
      rows.map((r: Record<string, unknown>) => [
        csvDateTime(r.date),
        r.order_number as string,
        r.shop_name as string,
        ORDER_STATUS_LABELS[r.status as string] ?? (r.status as string),
        Number(r.base).toFixed(2),
        Number(r.commission_rate).toFixed(4),
        Number(r.commission_amount).toFixed(2),
      ]),
    )
  }

  async broadcastNotification(input: BroadcastNotification): Promise<{ sent: number }> {
    const where: Record<string, unknown> = {}

    if (input.targetRole !== 'ALL') {
      where.role = input.targetRole as UserRole
    }

    const users = await this.em.find(User, where)

    const channel = input.channel as NotificationChannel

    let sent = 0
    for (const user of users) {
      try {
        await this.notificationsService.send({
          user,
          type: NotificationType.SYSTEM,
          title: input.title,
          body: input.body,
          channels: [channel],
        })
        sent++
      }
      catch (error) {
        this.logger.error(`Failed to send broadcast to user ${user.id}`, error)
      }
    }

    return { sent }
  }

  private async sendSupplierNotification(
    user: User,
    type: NotificationType,
    title: string,
    body: string,
  ): Promise<void> {
    try {
      await this.notificationsService.send({
        user,
        type,
        title,
        body,
        channels: [NotificationChannel.IN_APP, NotificationChannel.PUSH],
      })
    }
    catch (error) {
      this.logger.error(`Failed to send notification to user ${user.id}`, error)
    }
  }

  /**
   * Traduit un couple (champ, sens) en clause ORDER BY. La colonne est prise
   * dans une liste fermée : elle est concaténée au SQL, jamais liée.
   */
  private buildOrderBy(
    allowed: Record<string, string>,
    fallback: string,
    sortBy?: string,
    sortDir?: string,
  ): string {
    const column = (sortBy && allowed[sortBy]) ?? allowed[fallback]
    const direction = sortDir?.toLowerCase() === 'asc' ? 'ASC' : 'DESC'
    return `ORDER BY ${column} ${direction} NULLS LAST`
  }

  // ===========================================================================
  // Vues transverses, l'admin n'a pas de profil fournisseur, il ne peut donc
  // pas passer par les endpoints `me`-scopés. Ces lectures couvrent le support
  // client : retrouver une commande, un fournisseur, un compte.
  // ===========================================================================

  async getOrders(params: {
    status?: string
    q?: string
    filters?: OrderFilters
    sortBy?: string
    sortDir?: string
    page: number
    limit: number
  }): Promise<{ items: unknown[], total: number, page: number, limit: number, statusCounts: StatusCounts }> {
    const { conditions, queryParams } = this.orderListConditions(params.q, params.filters)
    const from = ORDER_LIST_FROM

    // The tabs count every status under the other filters, so the status itself is left out here.
    const statusCounts = toStatusCounts(await this.em.getConnection().execute(
      `SELECT o.status AS status, COUNT(*) AS count ${from} WHERE ${conditions.join(' AND ')} GROUP BY o.status`,
      [...queryParams],
    ))

    if (params.status) {
      conditions.push(`o.status = ?`)
      queryParams.push(params.status)
    }
    const whereClause = conditions.join(' AND ')

    const countResult = await this.em.getConnection().execute(
      `SELECT COUNT(*) as count ${from} WHERE ${whereClause}`,
      queryParams,
    )
    const total = Number(countResult[0]?.count ?? 0)

    queryParams.push(params.limit, (params.page - 1) * params.limit)

    const rows = await this.em.getConnection().execute(
      `SELECT o.id, o.order_number, o.status, o.total_amount, o.commission_amount,
              o."createdAt" as created_at, o.pickup_mode, o.payment_method,
              bu.id as buyer_id, bu.name as buyer_name,
              s.id as supplier_id, s.shop_name as supplier_name,
              ${IS_GIFT_COLUMN}
       ${from}
       WHERE ${whereClause}
       ${this.buildOrderBy(ORDER_SORT_COLUMNS, 'createdAt', params.sortBy, params.sortDir)}
       LIMIT ? OFFSET ?`,
      queryParams,
    )

    return {
      items: rows.map((r: Record<string, unknown>) => this.mapOrderRow(r)),
      total,
      page: params.page,
      limit: params.limit,
      statusCounts,
    }
  }

  /**
   * Every order matching the list's filters, status and sort included, the
   * file says what the screen says, without the pagination.
   */
  async exportOrdersCsv(params: {
    status?: string
    q?: string
    filters?: OrderFilters
    sortBy?: string
    sortDir?: string
  }): Promise<string> {
    const { conditions, queryParams } = this.orderListConditions(params.q, params.filters)
    if (params.status) {
      conditions.push(`o.status = ?`)
      queryParams.push(params.status)
    }

    const rows = await this.em.getConnection().execute(
      `SELECT o.order_number, o."createdAt" AS created_at, o.status, o.pickup_mode, o.payment_method,
              o.total_amount, o.delivery_fee, o.discount_amount, o.commission_amount, o.delivery_sponsor,
              o.delivery_address, o.delivery_slot, o.delivered_at,
              bu.name AS buyer_name, bu.phone AS buyer_phone, bu.email AS buyer_email,
              s.shop_name AS supplier_name,
              (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
              (SELECT cp.full_name FROM deliveries d JOIN courier_profiles cp ON cp.id = d.courier_id
               WHERE d.order_id = o.id ORDER BY d."createdAt" DESC LIMIT 1) AS courier_name
       ${ORDER_LIST_FROM}
       WHERE ${conditions.join(' AND ')}
       ${this.buildOrderBy(ORDER_SORT_COLUMNS, 'createdAt', params.sortBy, params.sortDir)}
       LIMIT ${ORDER_EXPORT_MAX}`,
      queryParams,
    ) as Array<Record<string, unknown>>

    return toCsv(
      ['N° commande', 'Date', 'Statut', 'Acheteur', 'Téléphone', 'Email', 'Boutique', 'Mode', 'Paiement', 'Articles', 'Total (FCFA)', 'Frais de livraison (FCFA)', 'Remise (FCFA)', 'Commission (FCFA)', 'Livraison offerte par', 'Livreur', 'Adresse', 'Créneau', 'Livrée le'],
      rows.map(r => [
        r.order_number as string,
        csvDateTime(r.created_at),
        ORDER_STATUS_LABELS[r.status as string] ?? (r.status as string),
        r.buyer_name as string,
        r.buyer_phone as string,
        r.buyer_email as string,
        r.supplier_name as string,
        PICKUP_MODE_LABELS[r.pickup_mode as string] ?? (r.pickup_mode as string),
        PAYMENT_METHOD_LABELS[r.payment_method as string] ?? (r.payment_method as string),
        Number(r.item_count ?? 0),
        Number(r.total_amount ?? 0),
        Number(r.delivery_fee ?? 0),
        Number(r.discount_amount ?? 0),
        Number(r.commission_amount ?? 0),
        r.delivery_sponsor === 'PLATFORM' ? 'eBio' : r.delivery_sponsor === 'SUPPLIER' ? 'Boutique' : '',
        r.courier_name as string,
        r.delivery_address as string,
        r.delivery_slot as string,
        csvDateTime(r.delivered_at),
      ]),
    )
  }

  /** Search and filters of the order list, without the status (the tabs count across it). */
  private orderListConditions(q?: string, filters: OrderFilters = {}): { conditions: string[], queryParams: unknown[] } {
    const built = buildOrderConditions(filters)
    const conditions: string[] = ['1=1', ...built.conditions]
    const queryParams: unknown[] = [...built.values]
    if (q) {
      // Distinct placeholders: knex binds positionally, with no reuse.
      conditions.push(`(o.order_number ILIKE ? OR bu.name ILIKE ? OR bu.phone ILIKE ? OR s.shop_name ILIKE ?)`)
      queryParams.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`)
    }
    return { conditions, queryParams }
  }

  async getOrderById(orderId: string): Promise<unknown> {
    const rows = await this.em.getConnection().execute(
      `SELECT o.id, o.order_number, o.status, o.total_amount, o.commission_amount,
              o.commission_rate, o."createdAt" as created_at, o.pickup_mode,
              o.payment_method, o.delivery_address, o.delivery_slot, o.delivery_window_start, o.delivery_window_end,
              o.accepted_at, o.delivered_at, o.estimated_ready_at,
              o.delivery_sponsor, o.sponsored_delivery_fee, o.platform_promo_compensation,
              bu.id as buyer_id, bu.name as buyer_name, bu.email as buyer_email,
              bu.phone as buyer_phone,
              s.id as supplier_id, s.shop_name as supplier_name,
              c.recipient_name, c.recipient_phone, c.display_currency, c.fx_rate, c.display_total,
              ${IS_GIFT_COLUMN}
       FROM orders o
       LEFT JOIN users bu ON o.buyer_id = bu.id
       LEFT JOIN suppliers s ON o.supplier_id = s.id
       LEFT JOIN checkouts c ON c.id = o.checkout_id
       WHERE o.id = ?`,
      [orderId],
    )

    const row = rows[0] as Record<string, unknown> | undefined
    if (!row) {
      throw new NotFoundException('Commande introuvable')
    }

    const items = await this.em.getConnection().execute(
      `SELECT oi.id, oi.quantity, oi.unit_price, oi.total_price, oi.is_gift,
              p.name as product_name, p.photos->>0 AS product_photo
       FROM order_items oi
       LEFT JOIN products p ON oi.product_id = p.id
       WHERE oi.order_id = ?`,
      [orderId],
    )

    // Latest courier run of the order, so the back office can jump straight
    // to the assignment page (null when the order is picked up on site).
    const deliveryRows = await this.em.getConnection().execute(
      `SELECT d.id, d.status, d.courier_id, cp.full_name AS courier_name, d."updatedAt" AS updated_at,
              d.proof_type, d.proof_media_id, d.proof_taken_at, d.proof_distance_m, d.proof_far
       FROM deliveries d
       LEFT JOIN courier_profiles cp ON cp.id = d.courier_id
       WHERE d.order_id = ?
       ORDER BY d."createdAt" DESC
       LIMIT 1`,
      [orderId],
    ) as Array<Record<string, unknown>>
    const deliveryRow = deliveryRows[0]

    const isGift = row.recipient_phone != null
    return {
      ...this.mapOrderRow(row),
      // A cart sent to a relative (009): who paid, who receives.
      gift: isGift
        ? {
            payer: { id: (row.buyer_id as string) ?? null, name: (row.buyer_name as string) ?? 'Inconnu' },
            recipient: { name: (row.recipient_name as string) ?? '', phone: row.recipient_phone as string },
          }
        : null,
      // The amount in the payer's currency, frozen at checkout; null in FCFA.
      display: row.fx_rate != null && row.display_total != null
        ? {
            currency: row.display_currency as string,
            rate: Number(row.fx_rate),
            total: Number(row.display_total),
          }
        : null,
      proof: deliveryRow?.proof_type === 'CODE_AND_PHOTO'
        ? {
            photoUrl: await this.signedProofPhoto(deliveryRow.proof_media_id as string | null),
            takenAt: this.toIso(deliveryRow.proof_taken_at),
            distanceM: deliveryRow.proof_distance_m == null ? null : Number(deliveryRow.proof_distance_m),
            far: deliveryRow.proof_far === true,
          }
        : null,
      delivery: deliveryRow
        ? {
            id: deliveryRow.id as string,
            status: deliveryRow.status as string,
            courierId: (deliveryRow.courier_id as string) ?? null,
            courierName: (deliveryRow.courier_name as string) ?? null,
            updatedAt: this.toIso(deliveryRow.updated_at),
          }
        : null,
      commissionRate: Number(row.commission_rate ?? 0),
      paymentMethod: row.payment_method as string,
      deliveryAddress: (row.delivery_address as string) ?? null,
      deliverySlot: (row.delivery_slot as string) ?? null,
      deliveryWindowStart: this.toIso(row.delivery_window_start),
      deliveryWindowEnd: this.toIso(row.delivery_window_end),
      acceptedAt: this.toIso(row.accepted_at),
      deliveredAt: this.toIso(row.delivered_at),
      estimatedReadyAt: this.toIso(row.estimated_ready_at),
      buyerEmail: (row.buyer_email as string) ?? null,
      buyerPhone: (row.buyer_phone as string) ?? null,
      // Who paid the delivery on the buyer's behalf (null = the buyer did),
      // and what eBio owes the shop for its platform-funded promotions.
      deliverySponsor: (row.delivery_sponsor as 'SUPPLIER' | 'PLATFORM' | null) ?? null,
      sponsoredDeliveryFee: Number(row.sponsored_delivery_fee ?? 0),
      platformPromoCompensation: Number(row.platform_promo_compensation ?? 0),
      items: items.map((i: Record<string, unknown>) => ({
        id: i.id as string,
        productName: (i.product_name as string) ?? 'Produit supprimé',
        productPhoto: (i.product_photo as string) ?? null,
        productThumbnail: thumbnailUrlFor(i.product_photo as string | null),
        quantity: Number(i.quantity ?? 0),
        unitPrice: Number(i.unit_price ?? 0),
        totalPrice: Number(i.total_price ?? 0),
        isGift: i.is_gift === true,
      })),
    }
  }

  async getSuppliers(params: SupplierFilters & {
    status?: string
    sortBy?: string
    sortDir?: string
    page: number
    limit: number
  }): Promise<{ items: unknown[], total: number, page: number, limit: number, statusCounts: StatusCounts }> {
    const { conditions, values } = buildSupplierConditions(params)
    const connection = this.em.getConnection()

    // The tabs count every status under the other filters, so the status itself is left out here.
    const statusCounts = toStatusCounts(await connection.execute(
      `SELECT s.validation_status AS status, COUNT(*) AS count ${SUPPLIER_LIST_FROM} WHERE ${conditions.join(' AND ')} GROUP BY s.validation_status`,
      [...values],
    ))

    if (params.status) {
      conditions.push(`s.validation_status = ?`)
      values.push(params.status)
    }
    const whereClause = conditions.join(' AND ')

    const countResult = await connection.execute(
      `SELECT COUNT(*) as count ${SUPPLIER_LIST_FROM} WHERE ${whereClause}`,
      values,
    )
    const total = Number(countResult[0]?.count ?? 0)

    const rows = await connection.execute(
      `SELECT s.id, s.shop_name, s.type, s.mode, s.validation_status, s.timezone,
              s.address, s.neighborhood, s.global_rating, s.total_reviews, s.commission_rate,
              s.profile_photo, s."createdAt" as created_at,
              ST_Y(s.location::geometry) as latitude,
              ST_X(s.location::geometry) as longitude,
              u.id as user_id, u.name as owner_name, u.email as owner_email,
              u.phone as owner_phone,
              COALESCE(ps.product_count, 0) as product_count,
              COALESCE(os.order_count, 0) as order_count,
              os.last_order_at,
              COALESCE(w.balance, 0) as wallet_balance
       ${SUPPLIER_LIST_FROM}
       WHERE ${whereClause}
       ${this.buildOrderBy(SUPPLIER_SORT_COLUMNS, 'createdAt', params.sortBy, params.sortDir)}
       LIMIT ? OFFSET ?`,
      [...values, params.limit, (params.page - 1) * params.limit],
    )

    return {
      items: rows.map((r: Record<string, unknown>) => this.mapSupplierRow(r)),
      total,
      page: params.page,
      limit: params.limit,
      statusCounts,
    }
  }

  /** Every shop matching the list's filters, status and sort included, without the pagination. */
  async exportSuppliersWorkbook(params: SupplierFilters & {
    status?: string
    sortBy?: string
    sortDir?: string
  }): Promise<Buffer> {
    const { conditions, values } = buildSupplierConditions(params)
    if (params.status) {
      conditions.push(`s.validation_status = ?`)
      values.push(params.status)
    }

    const rows = await this.em.getConnection().execute(
      `SELECT s.shop_name, s.type, s.mode, s.validation_status, s.address, s.neighborhood,
              s.global_rating, s.total_reviews, s.commission_rate, s.mobile_money_number,
              s."createdAt" AS created_at, s.validated_at,
              ST_Y(s.location::geometry) AS latitude,
              ST_X(s.location::geometry) AS longitude,
              u.name AS owner_name, u.email AS owner_email, u.phone AS owner_phone,
              COALESCE(ps.product_count, 0) AS product_count,
              COALESCE(os.order_count, 0) AS order_count,
              os.last_order_at,
              COALESCE(w.balance, 0) AS wallet_balance,
              (SELECT COALESCE(SUM(o.total_amount), 0) FROM orders o WHERE o.supplier_id = s.id AND o.status = 'DELIVERED') AS revenue
       ${SUPPLIER_LIST_FROM}
       WHERE ${conditions.join(' AND ')}
       ${this.buildOrderBy(SUPPLIER_SORT_COLUMNS, 'createdAt', params.sortBy, params.sortDir)}
       LIMIT ${SUPPLIER_EXPORT_MAX}`,
      values,
    ) as Array<Record<string, unknown>>

    const toNumber = (value: unknown) => (value === null || value === undefined ? null : Number(value))
    const toDate = (value: unknown) => (value ? new Date(value as string | Date) : null)
    return renderSupplierWorkbook(rows.map(r => ({
      shopName: r.shop_name as string,
      validationStatus: r.validation_status as string,
      type: r.type as string,
      mode: r.mode as string,
      ownerName: (r.owner_name as string) ?? null,
      ownerPhone: (r.owner_phone as string) ?? null,
      ownerEmail: (r.owner_email as string) ?? null,
      neighborhood: (r.neighborhood as string) ?? null,
      address: (r.address as string) ?? null,
      latitude: toNumber(r.latitude),
      longitude: toNumber(r.longitude),
      productCount: Number(r.product_count ?? 0),
      orderCount: Number(r.order_count ?? 0),
      lastOrderAt: toDate(r.last_order_at),
      deliveredRevenue: Number(r.revenue ?? 0),
      walletBalance: Number(r.wallet_balance ?? 0),
      mobileMoneyNumber: (r.mobile_money_number as string) ?? null,
      commissionRate: toNumber(r.commission_rate),
      rating: toNumber(r.global_rating),
      reviewCount: Number(r.total_reviews ?? 0),
      createdAt: toDate(r.created_at),
      validatedAt: toDate(r.validated_at),
    })))
  }

  /**
   * Products an editor can pick from, searched by name or shop.
   *
   * Deliberately unbounded by location and by supplier status: the back office
   * needs to see the whole catalogue, including a shop that is only pending.
   */
  async getProducts(params: { q?: string, supplierId?: string, limit: number }): Promise<{ items: unknown[] }> {
    const conditions: string[] = [`p.status = 'ACTIVE'`, `p.moderation_status = 'APPROVED'`]
    const queryParams: unknown[] = []

    if (params.q) {
      conditions.push(`(p.name ILIKE ? OR s.shop_name ILIKE ?)`)
      queryParams.push(`%${params.q}%`, `%${params.q}%`)
    }

    if (params.supplierId) {
      conditions.push(`p.supplier_id = ?`)
      queryParams.push(params.supplierId)
    }

    // Capped rather than paginated: this feeds a picker, where scrolling past a
    // few dozen results means the search terms were the wrong tool.
    const limit = Math.min(Math.max(params.limit, 1), 50)
    queryParams.push(limit)

    const rows = await this.em.getConnection().execute(
      `SELECT p.id, p.name, p.price_per_unit, p.promotional_price, p.unit,
              p.photos->>0 AS photo,
              s.id AS supplier_id, s.shop_name
       FROM products p
       JOIN suppliers s ON s.id = p.supplier_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY p.name ASC
       LIMIT ?`,
      queryParams,
    )

    return {
      items: (rows as Array<Record<string, unknown>>).map(r => ({
        id: r.id as string,
        name: r.name as string,
        photo: (r.photo as string) ?? null,
        pricePerUnit: Number(r.price_per_unit ?? 0),
        promotionalPrice: r.promotional_price != null ? Number(r.promotional_price) : null,
        unit: (r.unit as string) ?? null,
        supplierId: r.supplier_id as string,
        supplierName: r.shop_name as string,
      })),
    }
  }

  /**
   * The whole platform's catalogue, filtered and paginated.
   *
   * Counted and read in two queries rather than one windowed count: the count
   * has no need of the joins that only serve the display, and a filtered list
   * whose total lies is worse than no total at all.
   */
  async getCatalogue(params: ProductAdvancedFilters & {
    q?: string
    supplierId?: string
    categoryId?: string
    status?: string
    moderation?: string
    stock?: string
    promo?: boolean
    sortBy?: string
    sortDir?: string
    page: number
    limit: number
  }): Promise<{ items: unknown[], total: number, page: number, limit: number }> {
    const conditions: string[] = ['TRUE']
    const values: unknown[] = []

    if (params.q) {
      conditions.push('(p.name ILIKE ? OR s.shop_name ILIKE ?)')
      values.push(`%${params.q}%`, `%${params.q}%`)
    }
    if (params.supplierId) {
      conditions.push('p.supplier_id = ?')
      values.push(params.supplierId)
    }
    if (params.categoryId) {
      conditions.push('p.category_id = ?')
      values.push(params.categoryId)
    }
    if (params.status && ['ACTIVE', 'OUT_OF_STOCK', 'HIDDEN'].includes(params.status)) {
      conditions.push('p.status = ?')
      values.push(params.status)
    }
    if (params.moderation && ['APPROVED', 'PENDING', 'REJECTED', 'WITHDRAWN'].includes(params.moderation)) {
      conditions.push('p.moderation_status = ?')
      values.push(params.moderation)
    }

    // "Low" means low for this product: a threshold the shop sets itself, not
    // a number chosen here for everyone.
    if (params.stock === 'out') {
      conditions.push('p.stock = 0')
    }
    else if (params.stock === 'low') {
      conditions.push('p.stock > 0 AND p.stock <= p.stock_alert_threshold')
    }
    else if (params.stock === 'in') {
      conditions.push('p.stock > p.stock_alert_threshold')
    }

    // The column form of a discount, mirroring `livePromotionalPrice` in
    // `products.mapper.ts`: a price that has not started or has run out is not
    // a price. Read straight from the column, the list would strike through
    // prices whose promotion ended weeks ago.
    const LEGACY_DISCOUNT = `(CASE
      WHEN p.promotional_price IS NOT NULL
       AND p.promotional_price < p.price_per_unit
       AND (p.promotion_starts_at IS NULL OR p.promotion_starts_at <= NOW())
       AND (p.promotion_expires_at IS NULL OR p.promotion_expires_at > NOW())
      THEN p.promotional_price
    END)`

    // A promotion counts as live only while it runs, an expired row would
    // otherwise keep the product in the list forever.
    //
    // Two mechanisms coexist: the `product_promotions` rows, and the older
    // `promotional_price` column still written by the legacy endpoint. Both
    // are checked, because both are what the price column shows struck
    // through, a filter that ignored one would contradict the list under it.
    const LIVE_PROMOTION = `(
      EXISTS (
        SELECT 1 FROM product_promotions pp
        WHERE pp.product_id = p.id
          AND pp.is_active
          AND pp.starts_at <= NOW()
          AND (pp.ends_at IS NULL OR pp.ends_at > NOW())
      )
      OR ${LEGACY_DISCOUNT} IS NOT NULL
    )`
    if (params.promo) {
      conditions.push(LIVE_PROMOTION)
    }

    const advanced = buildProductConditions(params)
    conditions.push(...advanced.conditions)
    values.push(...advanced.values)

    const where = conditions.join(' AND ')
    const connection = this.em.getConnection()

    const [counted] = await connection.execute<Array<{ total: string }>>(
      `SELECT COUNT(*)::text AS total
       FROM products p
       JOIN suppliers s ON s.id = p.supplier_id
       ${PRODUCT_SALES_JOIN}
       WHERE ${where}`,
      [...values],
    )
    const total = Number(counted?.total ?? 0)

    // Whitelisted: the sort column reaches the SQL text itself, so it can never
    // come from the query string as written.
    const SORTS: Record<string, string> = {
      name: 'p.name',
      price: 'p.price_per_unit',
      stock: 'p.stock',
      shop: 's.shop_name',
      created: 'p."createdAt"',
      sold: 'sales.units_sold',
    }
    const sortColumn = SORTS[params.sortBy ?? ''] ?? 'p."createdAt"'
    const sortDirection = params.sortDir === 'asc' ? 'ASC' : 'DESC'

    const limit = Math.min(Math.max(params.limit, 1), 100)
    const page = Math.max(params.page, 1)

    const rows = await connection.execute<Array<Record<string, unknown>>>(
      // The photo travels with the name: a list of product names alone is not
      // a list anyone reads. `photos` is jsonb, so `->>0`, never a subscript.
      `SELECT p.id, p.name, p.photos->>0 AS photo, p.price_per_unit,
              ${LEGACY_DISCOUNT} AS promotional_price,
              p.unit, p.stock, p.stock_alert_threshold,
              p.status, p.moderation_status, p.moderation_reason, p."createdAt",
              c.id AS category_id, c.name AS category_name,
              s.id AS supplier_id, s.shop_name, s.validation_status,
              ${LIVE_PROMOTION} AS has_promotion,
              sales.units_sold, sales.order_count, p.rating_avg, p.rating_count
       FROM products p
       JOIN suppliers s ON s.id = p.supplier_id
       JOIN categories c ON c.id = p.category_id
       ${PRODUCT_SALES_JOIN}
       WHERE ${where}
       ORDER BY ${sortColumn} ${sortDirection}
       LIMIT ? OFFSET ?`,
      [...values, limit, (page - 1) * limit],
    )

    return {
      items: rows.map(r => ({
        id: r.id as string,
        name: r.name as string,
        photo: (r.photo as string) ?? null,
        pricePerUnit: Number(r.price_per_unit ?? 0),
        promotionalPrice: r.promotional_price != null ? Number(r.promotional_price) : null,
        hasPromotion: Boolean(r.has_promotion),
        unitsSold: Number(r.units_sold ?? 0),
        orderCount: Number(r.order_count ?? 0),
        ratingAvg: r.rating_avg != null ? Number(r.rating_avg) : null,
        ratingCount: Number(r.rating_count ?? 0),
        unit: (r.unit as string) ?? null,
        stock: Number(r.stock ?? 0),
        stockAlertThreshold: Number(r.stock_alert_threshold ?? 0),
        status: r.status as string,
        moderationStatus: r.moderation_status as string,
        moderationReason: (r.moderation_reason as string | null) ?? null,
        categoryId: r.category_id as string,
        categoryName: r.category_name as string,
        supplierId: r.supplier_id as string,
        supplierName: r.shop_name as string,
        supplierValidationStatus: r.validation_status as string,
        createdAt: r.createdAt as Date,
      })),
      total,
      page,
      limit,
    }
  }

  async getSupplierById(supplierId: string): Promise<unknown> {
    const rows = await this.em.getConnection().execute(
      `SELECT s.id, s.shop_name, s.type, s.mode, s.validation_status, s.timezone,
              s.address, s.neighborhood, s.global_rating, s.total_reviews,
              s.opening_hours, s.cover_photo, s.profile_photo,
              s.mobile_money_number, s.commission_rate, s.escrow_release_hours, s."createdAt" as created_at,
              ST_Y(s.location::geometry) as latitude,
              ST_X(s.location::geometry) as longitude,
              u.id as user_id, u.name as owner_name, u.email as owner_email,
              u.phone as owner_phone,
              (SELECT COUNT(*) FROM products p WHERE p.supplier_id = s.id AND p.status = 'ACTIVE') as product_count,
              (SELECT COUNT(*) FROM orders o WHERE o.supplier_id = s.id) as order_count,
              (SELECT COALESCE(SUM(o.total_amount), 0) FROM orders o WHERE o.supplier_id = s.id AND o.status = 'DELIVERED') as revenue
       FROM suppliers s
       LEFT JOIN users u ON s.user_id = u.id
       WHERE s.id = ?`,
      [supplierId],
    )

    const row = rows[0] as Record<string, unknown> | undefined
    if (!row) {
      throw new NotFoundException('Fournisseur introuvable')
    }

    return {
      ...this.mapSupplierRow(row),
      openingHours: row.opening_hours ?? null,
      coverPhoto: (row.cover_photo as string) ?? null,
      profilePhoto: (row.profile_photo as string) ?? null,
      mobileMoneyNumber: (row.mobile_money_number as string) ?? null,
      commissionRate: row.commission_rate !== null ? Number(row.commission_rate) : null,
      escrowReleaseHours: row.escrow_release_hours !== null ? Number(row.escrow_release_hours) : null,
      revenue: Number(row.revenue ?? 0),
    }
  }

  async getUsers(params: {
    role?: string
    status?: string
    q?: string
    sortBy?: string
    sortDir?: string
    page: number
    limit: number
  }): Promise<{ items: unknown[], total: number, page: number, limit: number }> {
    const conditions: string[] = ['1=1']
    const queryParams: unknown[] = []

    if (params.role) {
      conditions.push(`u.role = ?`)
      queryParams.push(params.role)
    }
    if (params.status === 'BLOCKED') {
      // Effective standing: a suspension past its end date is active again.
      conditions.push(`(u.status = 'BANNED' OR (u.status = 'SUSPENDED' AND (u.suspended_until IS NULL OR u.suspended_until > NOW())))`)
    }
    else if (params.status === 'ACTIVE') {
      conditions.push(`(u.status = 'ACTIVE' OR (u.status = 'SUSPENDED' AND u.suspended_until IS NOT NULL AND u.suspended_until <= NOW()))`)
    }
    if (params.q) {
      conditions.push(`(u.name ILIKE ? OR u.email ILIKE ? OR u.phone ILIKE ?)`)
      queryParams.push(`%${params.q}%`, `%${params.q}%`, `%${params.q}%`)
    }

    const whereClause = conditions.join(' AND ')

    const countResult = await this.em.getConnection().execute(
      `SELECT COUNT(*) as count FROM users u WHERE ${whereClause}`,
      queryParams,
    )
    const total = Number(countResult[0]?.count ?? 0)

    queryParams.push(params.limit, (params.page - 1) * params.limit)

    const rows = await this.em.getConnection().execute(
      `SELECT u.id, u.name, u.email, u.phone, u.role, u."emailVerified" as email_verified,
              u."createdAt" as created_at, u."lastLoginAt" as last_login_at,
              u.status, u.suspended_until, u.status_reason,
              CASE WHEN u.role = 'ADMIN' THEN r.name END as staff_role_name,
              s.id as supplier_id, s.shop_name as supplier_shop_name,
              cp.id as courier_id
       FROM users u
       LEFT JOIN suppliers s ON s.user_id = u.id
       LEFT JOIN courier_profiles cp ON cp.user_id = u.id
       LEFT JOIN roles r ON r.id = u.role_id
       WHERE ${whereClause}
       ${this.buildOrderBy(USER_SORT_COLUMNS, 'createdAt', params.sortBy, params.sortDir)}
       LIMIT ? OFFSET ?`,
      queryParams,
    )

    return {
      items: rows.map((r: Record<string, unknown>) => ({
        id: r.id as string,
        name: (r.name as string) ?? '',
        email: (r.email as string) ?? null,
        phone: (r.phone as string) ?? null,
        role: r.role as string,
        emailVerified: Boolean(r.email_verified),
        createdAt: this.toIso(r.created_at) ?? '',
        supplierId: (r.supplier_id as string) ?? null,
        supplierShopName: (r.supplier_shop_name as string) ?? null,
        courierId: (r.courier_id as string) ?? null,
        staffRoleName: (r.staff_role_name as string) ?? null,
        lastLoginAt: this.toIso(r.last_login_at),
        status: r.status as string,
        isBlocked: r.status === 'BANNED'
          || (r.status === 'SUSPENDED' && (!r.suspended_until || new Date(r.suspended_until as string).getTime() > Date.now())),
        suspendedUntil: this.toIso(r.suspended_until),
        statusReason: (r.status_reason as string) ?? null,
      })),
      total,
      page: params.page,
      limit: params.limit,
    }
  }

  /**
   * Vue financière : les paiements, et non les commandes.
   *
   * La distinction est comptable. Une commande annulée ou jamais réglée n'a
   * donné lieu à aucun mouvement d'argent ; l'additionner à une commande livrée
   * produit un total dépourvu de sens. On part donc de `payments`.
   */
  async getPayments(params: {
    status?: string
    provider?: string
    q?: string
    from?: string
    to?: string
    page: number
    limit: number
  }): Promise<{
    items: unknown[]
    total: number
    page: number
    limit: number
    totals: Record<string, number>
  }> {
    const conditions: string[] = ['1=1']
    const queryParams: unknown[] = []

    if (params.status) {
      conditions.push(`p.status = ?`)
      queryParams.push(params.status)
    }
    if (params.provider) {
      conditions.push(`p.provider = ?`)
      queryParams.push(params.provider)
    }
    if (params.from) {
      conditions.push(`p."createdAt" >= ?`)
      queryParams.push(new Date(params.from))
    }
    if (params.to) {
      conditions.push(`p."createdAt" <= ?`)
      queryParams.push(new Date(params.to))
    }
    if (params.q) {
      conditions.push(`(o.order_number ILIKE ? OR bu.name ILIKE ? OR s.shop_name ILIKE ? OR p.provider_reference ILIKE ?)`)
      const like = `%${params.q}%`
      queryParams.push(like, like, like, like)
    }

    const from = `FROM payments p
       LEFT JOIN orders o ON p.order_id = o.id
       LEFT JOIN users bu ON o.buyer_id = bu.id
       LEFT JOIN suppliers s ON o.supplier_id = s.id`
    const whereClause = conditions.join(' AND ')

    const [countRow] = await this.em.getConnection().execute(
      `SELECT COUNT(*) as count ${from} WHERE ${whereClause}`,
      queryParams,
    ) as Array<{ count: string }>

    // Les agrégats portent sur l'ensemble filtré, pas sur la page affichée.
    const [totalsRow] = await this.em.getConnection().execute(
      `SELECT
         COALESCE(SUM(p.amount) FILTER (WHERE p.status IN ('CAPTURED','ESCROW','RELEASED')), 0) AS collected,
         COALESCE(SUM(p.amount) FILTER (WHERE p.status IN ('CAPTURED','ESCROW')), 0) AS in_escrow,
         COALESCE(SUM(o.commission_amount) FILTER (WHERE p.status = 'RELEASED'), 0) AS commission_earned,
         COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'REFUNDED'), 0) AS refunded
       ${from} WHERE ${whereClause}`,
      queryParams,
    ) as Array<Record<string, unknown>>

    const dataParams = [...queryParams, params.limit, (params.page - 1) * params.limit]
    const rows = await this.em.getConnection().execute(
      `SELECT p.id, p.amount, p.provider, p.provider_reference, p.payment_method,
              p.operator, p.status, p.paid_at, p.released_at, p.refunded_at,
              p."createdAt" as created_at,
              o.id as order_id, o.order_number, o.commission_amount,
              bu.name as buyer_name, s.shop_name as supplier_name
       ${from}
       WHERE ${whereClause}
       ORDER BY p."createdAt" DESC
       LIMIT ? OFFSET ?`,
      dataParams,
    )

    return {
      items: rows.map((r: Record<string, unknown>) => ({
        id: r.id as string,
        orderId: (r.order_id as string) ?? null,
        orderNumber: (r.order_number as string) ?? null,
        buyerName: (r.buyer_name as string) ?? 'Inconnu',
        supplierName: (r.supplier_name as string) ?? 'Inconnu',
        amount: Number(r.amount ?? 0),
        // La commission n'est acquise qu'une fois le séquestre libéré.
        commission: r.status === 'RELEASED' ? Number(r.commission_amount ?? 0) : 0,
        provider: r.provider as string,
        providerReference: (r.provider_reference as string) ?? null,
        paymentMethod: (r.payment_method as string) ?? null,
        operator: (r.operator as string) ?? null,
        status: r.status as string,
        paidAt: this.toIso(r.paid_at),
        releasedAt: this.toIso(r.released_at),
        refundedAt: this.toIso(r.refunded_at),
        createdAt: this.toIso(r.created_at) ?? '',
      })),
      total: Number(countRow?.count ?? 0),
      page: params.page,
      limit: params.limit,
      totals: {
        collected: Number(totalsRow?.collected ?? 0),
        inEscrow: Number(totalsRow?.in_escrow ?? 0),
        commissionEarned: Number(totalsRow?.commission_earned ?? 0),
        refunded: Number(totalsRow?.refunded ?? 0),
      },
    }
  }

  async exportPaymentsCsv(params: {
    status?: string
    provider?: string
    q?: string
    from?: string
    to?: string
  }): Promise<string> {
    const result = await this.getPayments({ ...params, page: 1, limit: 10000 })
    return toCsv(
      ['Date', 'Référence', 'N° commande', 'Acheteur', 'Fournisseur', 'Montant', 'Commission', 'Prestataire', 'Réf. prestataire', 'Statut'],
      (result.items as Array<Record<string, unknown>>).map(item => [
        csvDateTime(item.createdAt),
        item.id as string,
        (item.orderNumber as string) ?? '',
        item.buyerName as string,
        item.supplierName as string,
        item.amount as number,
        item.commission as number,
        item.provider as string,
        (item.providerReference as string) ?? '',
        item.status as string,
      ]),
    )
  }

  /** Le driver renvoie les timestamps tantôt en `Date`, tantôt en chaîne. */
  private toIso(value: unknown): string | null {
    if (!value)
      return null
    return value instanceof Date ? value.toISOString() : new Date(value as string).toISOString()
  }

  /**
   * The hand-over photo of a cart sent to a relative, signed for an hour.
   * Null once purged (90 days) or when storage does not answer: the page
   * shows without it.
   */
  async signedProofPhoto(mediaId: string | null | undefined): Promise<string | null> {
    if (!mediaId) {
      return null
    }
    try {
      return await this.mediaService.getSignedUrl(mediaId, PROOF_PHOTO_TTL_SECONDS)
    }
    catch {
      return null
    }
  }

  private mapOrderRow(r: Record<string, unknown>) {
    return {
      id: r.id as string,
      orderNumber: r.order_number as string,
      status: r.status as string,
      isGift: r.is_gift === true,
      pickupMode: r.pickup_mode as string,
      paymentMethod: (r.payment_method as string) ?? null,
      totalAmount: Number(r.total_amount ?? 0),
      commissionAmount: Number(r.commission_amount ?? 0),
      createdAt: this.toIso(r.created_at) ?? '',
      buyer: {
        id: (r.buyer_id as string) ?? null,
        name: (r.buyer_name as string) ?? 'Inconnu',
      },
      supplier: {
        id: (r.supplier_id as string) ?? null,
        shopName: (r.supplier_name as string) ?? 'Inconnu',
      },
    }
  }

  private mapSupplierRow(r: Record<string, unknown>) {
    return {
      id: r.id as string,
      shopName: r.shop_name as string,
      type: r.type as string,
      mode: r.mode as string,
      validationStatus: r.validation_status as string,
      timezone: r.timezone as string,
      address: (r.address as string) ?? null,
      neighborhood: (r.neighborhood as string) ?? null,
      // The line a business card would print, so the back office shows it before generating.
      cardPlace: cardPlace(r.neighborhood as string | null, r.address as string | null),
      // A photo outside our storage is never fetched: that card prints initials instead.
      cardHasLogo: Boolean(r.profile_photo) && isStorageUrl(r.profile_photo as string, s3Config.publicUrl),
      profilePhoto: (r.profile_photo as string) ?? null,
      latitude: r.latitude !== null ? Number(r.latitude) : null,
      longitude: r.longitude !== null ? Number(r.longitude) : null,
      rating: r.global_rating !== null ? Number(r.global_rating) : null,
      reviewCount: Number(r.total_reviews ?? 0),
      productCount: Number(r.product_count ?? 0),
      orderCount: Number(r.order_count ?? 0),
      walletBalance: Number(r.wallet_balance ?? 0),
      lastOrderAt: this.toIso(r.last_order_at),
      commissionRate: r.commission_rate !== null && r.commission_rate !== undefined ? Number(r.commission_rate) : null,
      createdAt: this.toIso(r.created_at) ?? '',
      owner: {
        id: (r.user_id as string) ?? null,
        name: (r.owner_name as string) ?? '',
        email: (r.owner_email as string) ?? null,
        phone: (r.owner_phone as string) ?? null,
      },
    }
  }
}
