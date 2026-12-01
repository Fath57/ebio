import type { Checkout } from '../payments/entities/checkout.entity'
import type { CourierProfileResponse, DeliveryOffer, DeliveryResponse } from './contracts/delivery.contract'
import type { DispatchBlock } from './deliveries.service'
import type { CourierProfile } from './entities/courier-profile.entity'
import type { CourierRating } from './entities/courier-rating.entity'
import type { DeliveryEvent } from './entities/delivery-event.entity'
import type { Delivery, ExportHubSnapshot } from './entities/delivery.entity'
import { wrap } from '@mikro-orm/core'
import { thumbnailUrlFor } from '../../common/media-urls'
import { firstName } from '../gift/gift-texts'
import { OrderStatus } from '../orders/entities/order.entity'
import { DeliveryEventType } from './entities/delivery-event.entity'
import { DeliveryPurpose, DeliveryStatus } from './entities/delivery.entity'

/** Who is looking at the delivery, shapes contacts and the confirmation code. */
/** `recipient`: the relative a cart was sent to (009), sees the delivery, never its amounts. */
export type DeliveryAudience = 'courier' | 'supplier' | 'buyer' | 'recipient' | 'admin'

/** One order line of an offer, as aggregated by the offers query. */
export interface OfferItemRow {
  name: string
  variantLabel: string | null
  quantity: number
  isGift: boolean
  photo: string | null
}

export interface OfferRow {
  id: string
  purpose: string
  export_hub: ExportHubSnapshot | null
  order_number: string
  pickup_address: string
  dropoff_address: string
  distance_km: string | number | null
  route_km: string | number | null
  dropoff_latitude: number | null
  dropoff_longitude: number | null
  delivery_fee: number | null
  /** What the buyer pays for delivery: 0 on a sponsored (free-delivery promotion) run. */
  buyer_delivery_fee: number | null
  courier_fee: number | null
  shop_name: string
  items_count: string | number
  items: OfferItemRow[] | null
  total_amount: number
  payment_method: string
  offered_at: Date
  is_targeted: boolean | null
  offer_expires_at: Date | string | null
  pickup_ready_at: Date | string | null
  /** Orders travelling with this run and what they add to the earning (012). */
  attached_count?: string | number | null
  attached_courier_fee?: string | number | null
}

/**
 * The deliveries travelling together (012): the main one this delivery
 * follows, or the ones following it. Both need `order` (and its items for
 * the attached ones) populated.
 */
export interface DeliveryGroupView {
  main: Delivery | null
  attached: Delivery[]
}

const LONE_DELIVERY: DeliveryGroupView = { main: null, attached: [] }

/** One pickup of a run, as the courier sees it. */
export interface RunStopRow {
  deliveryId: string
  shopName: string
  pickupAddress: string
  orderNumber: string
}

/**
 * An offered run. Unlike `OfferRow`, nothing in it is per order: one earning,
 * one drop-off address, a sequence of pickups, exactly what the courier
 * decides to accept or not.
 */
export interface RunOfferRow {
  id: string
  shop_count: number
  courier_earning: number | string
  delivery_fee: number | string
  total_distance_km: number | string | null
  distance_km: string | number | null
  dropoff_address: string | null
  dropoff_latitude: number | null
  dropoff_longitude: number | null
  payment_method: string
  total_amount: number | string
  offered_at: Date
  is_targeted: boolean | null
  offer_expires_at: Date | string | null
  stops: RunStopRow[] | null
}

/** One pickup of a run in progress, with its progress. */
export interface ActiveRunStopRow {
  deliveryId: string
  orderId: string
  orderNumber: string
  shopName: string
  pickupAddress: string
  pickupLatitude: number | null
  pickupLongitude: number | null
  status: string
  itemsCount: number | string
  /** Visiting rank, two digits, so the database can sort on it. */
  position: string
}

/** The run the courier is currently riding. */
export interface ActiveRunRow {
  id: string
  status: string
  shop_count: number
  courier_earning: number | string
  delivery_fee: number | string
  total_distance_km: number | string | null
  confirmation_code: string | null
  dropoff_address: string | null
  dropoff_latitude: number | null
  dropoff_longitude: number | null
  payment_method: string
  total_amount: number | string
  stops: ActiveRunStopRow[] | null
}

/**
 * Cash run: the courier fronts the goods to the shop at pickup and collects
 * the whole total at the door, keeping the delivery fee as their own.
 */
function cashAmounts(paymentMethod: string, totalAmount: number, deliveryFee: number): { cashToCollect: number | null, cashToShop: number | null } {
  if (paymentMethod !== 'CASH_ON_DELIVERY') {
    return { cashToCollect: null, cashToShop: null }
  }
  const total = Math.round(totalAmount)
  return { cashToCollect: total, cashToShop: Math.max(0, total - Math.round(deliveryFee)) }
}

/** The hub snapshot of a collection, never missing a name. */
function hubOf(hub: ExportHubSnapshot | null): DeliveryResponse['exportHub'] {
  return {
    name: hub?.name ?? 'Point de regroupement eBio',
    address: hub?.address ?? '',
    phone: hub?.phone ?? null,
    hours: hub?.hours ?? null,
  }
}

/** The order's checkout when the cart goes to a relative; needs `order.checkout` populated. */
function giftCheckoutOf(order: Delivery['order']): Checkout | null {
  const checkout = order.checkout
  if (!checkout || !wrap(checkout).isInitialized()) {
    return null
  }
  return checkout.recipientPhone ? checkout : null
}

/** The person to hand the parcel to: the relative for a gift, the buyer otherwise. */
function buyerContactOf(order: Delivery['order']): NonNullable<DeliveryResponse['buyerContact']> {
  const gift = giftCheckoutOf(order)
  if (gift) {
    return {
      name: gift.recipientName ?? '',
      phone: gift.recipientPhone ?? null,
      role: 'RECIPIENT',
      payerFirstName: firstName(order.buyer.name),
    }
  }
  return { name: order.buyer.name, phone: order.buyer.phone ?? null, role: 'BUYER', payerFirstName: null }
}

export class DeliveriesMapper {
  static toCourierProfileResponse(profile: CourierProfile, dispatchBlock: DispatchBlock | null = null): CourierProfileResponse {
    return {
      id: profile.id,
      userId: profile.user.id,
      fullName: profile.fullName,
      phone: profile.phone,
      vehicleType: profile.vehicleType,
      zone: profile.zone,
      zoneLatitude: profile.zoneLatitude ?? null,
      zoneLongitude: profile.zoneLongitude ?? null,
      zoneRadiusKm: profile.zoneRadiusKm ?? null,
      identityDocument: profile.identityDocument ?? null,
      validationStatus: profile.validationStatus,
      rejectionReason: profile.rejectionReason ?? null,
      isAvailable: profile.isAvailable,
      ratingAvg: profile.ratingAvg ?? null,
      ratingCount: profile.ratingCount ?? 0,
      dispatchBlock,
      validatedAt: profile.validatedAt?.toISOString() ?? null,
      createdAt: profile.createdAt.toISOString(),
    }
  }

  /**
   * The current run: the pickups in visiting order, and the single handover
   * that closes them all.
   */
  static toActiveRun(row: ActiveRunRow) {
    const total = Number(row.total_amount)
    return {
      id: row.id,
      status: row.status,
      shopCount: Number(row.shop_count),
      courierFee: Number(row.courier_earning),
      deliveryFee: Number(row.delivery_fee),
      routeKm: row.total_distance_km === null ? null : Number(row.total_distance_km),
      confirmationCode: row.confirmation_code,
      dropoffAddress: row.dropoff_address ?? '',
      dropoffPosition: row.dropoff_latitude != null && row.dropoff_longitude != null
        ? { latitude: Number(row.dropoff_latitude), longitude: Number(row.dropoff_longitude) }
        : null,
      paymentMethod: row.payment_method,
      totalAmount: total,
      ...cashAmounts(row.payment_method, total, Number(row.delivery_fee)),
      stops: (row.stops ?? []).map(stop => ({
        deliveryId: stop.deliveryId,
        orderId: stop.orderId,
        orderNumber: stop.orderNumber,
        shopName: stop.shopName,
        pickupAddress: stop.pickupAddress,
        pickupPosition: stop.pickupLatitude != null && stop.pickupLongitude != null
          ? { latitude: Number(stop.pickupLatitude), longitude: Number(stop.pickupLongitude) }
          : null,
        status: stop.status,
        itemsCount: Number(stop.itemsCount),
      })),
    }
  }

  /**
   * A run offered to the courier. The earning is the whole run's, that is
   * FR-019: we pay for a ride, not for a number of orders.
   */
  static toRunOffer(row: RunOfferRow) {
    const total = Number(row.total_amount)
    return {
      id: row.id,
      shopCount: Number(row.shop_count),
      courierFee: Number(row.courier_earning),
      deliveryFee: Number(row.delivery_fee),
      dropoffAddress: row.dropoff_address ?? '',
      dropoffPosition: row.dropoff_latitude != null && row.dropoff_longitude != null
        ? { latitude: Number(row.dropoff_latitude), longitude: Number(row.dropoff_longitude) }
        : null,
      distanceKm: row.distance_km === null ? null : Number(row.distance_km),
      routeKm: row.total_distance_km === null ? null : Number(row.total_distance_km),
      paymentMethod: row.payment_method,
      totalAmount: total,
      ...cashAmounts(row.payment_method, total, Number(row.delivery_fee)),
      stops: row.stops ?? [],
      isTargeted: row.is_targeted === true,
      expiresAt: row.offer_expires_at ? new Date(row.offer_expires_at).toISOString() : null,
      offeredAt: new Date(row.offered_at).toISOString(),
    }
  }

  static toOffer(row: OfferRow): DeliveryOffer {
    const isCollection = row.purpose === DeliveryPurpose.EXPORT_COLLECTION
    return {
      id: row.id,
      purpose: isCollection ? DeliveryPurpose.EXPORT_COLLECTION : DeliveryPurpose.STANDARD,
      exportHub: isCollection ? hubOf(row.export_hub) : null,
      orderNumber: row.order_number,
      pickupAddress: row.pickup_address,
      dropoffAddress: row.dropoff_address,
      distanceKm: row.distance_km === null ? null : Number(row.distance_km),
      routeKm: row.route_km === null ? null : Number(row.route_km),
      dropoffPosition: row.dropoff_latitude != null && row.dropoff_longitude != null
        ? { latitude: Number(row.dropoff_latitude), longitude: Number(row.dropoff_longitude) }
        : null,
      deliveryFee: Number(row.delivery_fee ?? 0),
      courierFee: Number(row.courier_fee ?? 0),
      supplierShopName: row.shop_name,
      itemsCount: Number(row.items_count),
      items: (row.items ?? []).map(item => ({
        name: item.name,
        variantLabel: item.variantLabel ?? null,
        quantity: Number(item.quantity),
        isGift: item.isGift === true,
        photo: thumbnailUrlFor(item.photo) ?? item.photo ?? null,
      })),
      totalAmount: row.total_amount,
      paymentMethod: row.payment_method,
      ...cashAmounts(row.payment_method, Number(row.total_amount), Number(row.buyer_delivery_fee ?? 0)),
      isTargeted: row.is_targeted === true,
      expiresAt: row.offer_expires_at ? new Date(row.offer_expires_at).toISOString() : null,
      pickupReadyAt: row.pickup_ready_at ? new Date(row.pickup_ready_at).toISOString() : null,
      offeredAt: new Date(row.offered_at).toISOString(),
      attachedOrdersCount: Number(row.attached_count ?? 0),
      totalCourierFee: Number(row.courier_fee ?? 0) + Number(row.attached_courier_fee ?? 0),
    }
  }

  /**
   * Audience shaping: the buyer phone is only for the assigned courier, the
   * confirmation code only for the buyer (and admin), courier identity for
   * everyone once assigned.
   */
  static toResponse(
    delivery: Delivery,
    audience: DeliveryAudience,
    events: DeliveryEvent[],
    buyerRating: CourierRating | null = null,
    run: DeliveryResponse['run'] = null,
    group: DeliveryGroupView = LONE_DELIVERY,
  ): DeliveryResponse {
    const order = delivery.order
    const isCollection = delivery.purpose === DeliveryPurpose.EXPORT_COLLECTION
    const showBuyerContact = (audience === 'courier' || audience === 'admin') && !isCollection
    // A collection's code is the hub's: it proves the hand-over, so only the
    // back office reads it.
    const showCode = audience === 'admin' || (audience === 'buyer' && !isCollection)
    // The buyer abroad follows the parcel, not the courier crossing Cotonou.
    const hideCourier = isCollection && (audience === 'buyer' || audience === 'recipient')
    // Live position: only while the courier is actually on the road, and never
    // echoed back to the courier themself.
    const inProgress = delivery.status === DeliveryStatus.ACCEPTED
      || delivery.status === DeliveryStatus.PICKED_UP
      || delivery.status === DeliveryStatus.IN_TRANSIT
    const courier = hideCourier ? null : delivery.courier
    const showPosition = inProgress && audience !== 'courier'
      && courier?.lastLatitude != null && courier?.lastLongitude != null

    const dropoffLatitude = delivery.dropoffLatitude ?? order.deliveryLatitude
    const dropoffLongitude = delivery.dropoffLongitude ?? order.deliveryLongitude
    const response: DeliveryResponse = {
      id: delivery.id,
      purpose: isCollection ? DeliveryPurpose.EXPORT_COLLECTION : DeliveryPurpose.STANDARD,
      exportHub: isCollection ? hubOf(delivery.exportHub ?? null) : null,
      exportShipmentId: isCollection ? delivery.exportShipmentId ?? null : null,
      orderId: order.id,
      orderNumber: order.orderNumber,
      status: delivery.status,
      pickupAddress: delivery.pickupAddress,
      dropoffAddress: delivery.dropoffAddress,
      supplierShopName: order.supplier.shopName,
      run,
      buyerContact: showBuyerContact ? buyerContactOf(order) : null,
      requiresGiftProof: giftCheckoutOf(order) !== null,
      // Same audience as the buyer contact: the assigned courier (and support).
      supplierContact: showBuyerContact
        ? {
            name: order.supplier.shopName,
            phone: wrap(order.supplier.user).isInitialized() ? order.supplier.user.phone ?? null : null,
          }
        : null,
      courier: courier
        ? {
            name: courier.fullName,
            phone: courier.phone,
            ratingAvg: courier.ratingAvg ?? null,
            ratingCount: courier.ratingCount ?? 0,
          }
        : null,
      courierVehicleType: courier?.vehicleType ?? null,
      courierPosition: showPosition && courier
        ? {
            latitude: courier.lastLatitude as number,
            longitude: courier.lastLongitude as number,
            updatedAt: courier.lastLocationAt?.toISOString() ?? null,
          }
        : null,
      pickupPosition: delivery.pickupLatitude != null && delivery.pickupLongitude != null
        ? { latitude: delivery.pickupLatitude, longitude: delivery.pickupLongitude }
        : null,
      dropoffPosition: dropoffLatitude != null && dropoffLongitude != null
        ? { latitude: dropoffLatitude, longitude: dropoffLongitude }
        : null,
      confirmationCode: showCode ? delivery.confirmationCode ?? null : null,
      proofType: delivery.proofType ?? null,
      failReason: delivery.failReason ?? null,
      failComment: delivery.failComment ?? null,
      itemsCount: order.items.isInitialized() ? order.items.count() : 0,
      items: deliveryItems(delivery),
      totalAmount: order.totalAmount,
      paymentMethod: order.paymentMethod,
      // The buyer-paid fee (0 when sponsored) is what the courier keeps in hand.
      ...cashAmounts(order.paymentMethod, order.totalAmount, order.deliveryFee ?? 0),
      deliveryFee: delivery.deliveryFee ?? 0,
      courierFee: delivery.courierFee ?? 0,
      tipAmount: delivery.tipAmount ?? 0,
      totalCourierFee: (delivery.courierFee ?? 0) + group.attached.reduce((sum, attached) => sum + (attached.courierFee ?? 0), 0),
      attachedTo: group.main ? { deliveryId: group.main.id, orderNumber: group.main.order.orderNumber } : null,
      attachedOrders: group.attached.map(attachedOrderOf),
      buyerWait: audience === 'supplier' ? null : buyerWaitOf(delivery, events),
      goodsRefund: audience !== 'buyer' && audience !== 'recipient' && delivery.goodsRefundStatus
        ? { status: delivery.goodsRefundStatus, amount: Number(delivery.goodsRefundAmount ?? 0) }
        : null,
      buyerRating: buyerRating
        ? { rating: buyerRating.rating, comment: buyerRating.comment ?? null, createdAt: buyerRating.createdAt.toISOString() }
        : null,
      pickupReadyAt: delivery.pickupReadyAt?.toISOString() ?? null,
      dispatchAt: delivery.dispatchAt?.toISOString() ?? null,
      dispatchStartedAt: delivery.dispatchStartedAt?.toISOString() ?? null,
      acceptedAt: delivery.acceptedAt?.toISOString() ?? null,
      pickedUpAt: delivery.pickedUpAt?.toISOString() ?? null,
      inTransitAt: delivery.inTransitAt?.toISOString() ?? null,
      deliveredAt: delivery.deliveredAt?.toISOString() ?? null,
      failedAt: delivery.failedAt?.toISOString() ?? null,
      events: events.map(event => ({
        type: event.type,
        occurredAt: event.occurredAt.toISOString(),
        payload: event.payload ?? null,
      })),
      createdAt: delivery.createdAt.toISOString(),
    }
    return audience === 'recipient' ? withoutAmounts(response) : response
  }
}

/**
 * The relative's view of a delivery: enough to follow and rate the courier,
 * nothing of what the payer paid (FR-031), amounts zeroed, events without
 * their payloads.
 */
function withoutAmounts(response: DeliveryResponse): DeliveryResponse {
  return {
    ...response,
    totalAmount: 0,
    cashToCollect: null,
    cashToShop: null,
    deliveryFee: 0,
    courierFee: 0,
    tipAmount: 0,
    totalCourierFee: 0,
    attachedOrders: response.attachedOrders.map(order => ({ ...order, totalAmount: 0, cashToCollect: null, cashToShop: null, courierFee: 0 })),
    goodsRefund: null,
    events: response.events.map(event => ({ ...event, payload: null })),
  }
}

/**
 * The lines of the order, for the courier to prepare the pickup. Empty when
 * the caller did not load the products (lists that only need a count).
 */
function deliveryItems(delivery: Delivery): DeliveryResponse['items'] {
  const items = delivery.order.items
  if (!items.isInitialized())
    return []
  return items.getItems()
    .filter(item => wrap(item.product).isInitialized())
    .map((item) => {
      const photo = item.product.photos?.[0] ?? null
      return {
        name: item.product.name,
        variantLabel: item.variant && wrap(item.variant).isInitialized() ? item.variant.label : null,
        quantity: item.quantity,
        isGift: item.isGift,
        photo: thumbnailUrlFor(photo) ?? photo,
      }
    })
}

/** The buyer-unreachable procedure as the apps show it; null until a first call. */
function buyerWaitOf(delivery: Delivery, events: DeliveryEvent[]): DeliveryResponse['buyerWait'] {
  const callAttempts = events.filter(event => event.type === DeliveryEventType.CALL_ATTEMPTED).length
  if (callAttempts === 0 && !delivery.buyerAlertedAt) {
    return null
  }
  return {
    callAttempts,
    alertedAt: delivery.buyerAlertedAt?.toISOString() ?? null,
    waitEndsAt: delivery.waitEndsAt?.toISOString() ?? null,
  }
}

/** An order travelling with the main one; its order and items must be populated. */
function attachedOrderOf(attached: Delivery): DeliveryResponse['attachedOrders'][number] {
  const order = attached.order
  return {
    deliveryId: attached.id,
    orderId: order.id,
    orderNumber: order.orderNumber,
    itemsCount: order.items.isInitialized() ? order.items.count() : 0,
    items: deliveryItems(attached),
    ready: order.status === OrderStatus.READY || order.status === OrderStatus.IN_DELIVERY || order.status === OrderStatus.DELIVERED,
    totalAmount: order.totalAmount,
    ...cashAmounts(order.paymentMethod, order.totalAmount, order.deliveryFee ?? 0),
    courierFee: attached.courierFee ?? 0,
  }
}
