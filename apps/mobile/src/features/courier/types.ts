export type CourierValidationStatus = 'PENDING' | 'VALIDATED' | 'REJECTED' | 'COMPLEMENT_REQUESTED' | 'SUSPENDED'

export type VehicleType = 'MOTO' | 'BICYCLE' | 'CAR' | 'ON_FOOT'

export type DeliveryStatus = 'AWAITING_COURIER' | 'ACCEPTED' | 'PICKED_UP' | 'IN_TRANSIT' | 'DELIVERED' | 'FAILED' | 'CANCELLED'

export type DeliveryFailReason = 'CUSTOMER_ABSENT' | 'ADDRESS_NOT_FOUND' | 'CUSTOMER_REFUSED' | 'OTHER' | 'CUSTOMER_UNREACHABLE'

/** Failures that blame the buyer: only after « Client introuvable » and the wait. */
export const BUYER_RELATED_FAIL_REASONS: DeliveryFailReason[] = ['CUSTOMER_ABSENT', 'ADDRESS_NOT_FOUND']

/** Calls, alert and wait of the courier who cannot find the buyer; absent with an older API. */
export interface BuyerWait {
  callAttempts: number
  alertedAt: string | null
  waitEndsAt: string | null
}

/** An order of the same buyer and shop travelling with the main one. */
export interface AttachedOrder {
  deliveryId: string
  orderId: string
  orderNumber: string
  itemsCount: number
  items: DeliveryItem[]
  ready: boolean
  totalAmount: number
  cashToCollect: number | null
  cashToShop: number | null
  courierFee: number
}

/** Goods the shop owes back to the courier for a returned cash parcel. */
export interface GoodsRefund {
  status: 'PENDING' | 'CONFIRMED' | 'DISPUTED' | 'CANCELLED'
  amount: number
}

/** Why the platform withholds runs from the courier, null when dispatch is open. */
export interface CourierDispatchBlock {
  reason: 'DEBT'
  /** Wallet balance in FCFA, negative while in debt. */
  balance: number
  /** Maximum debt the platform tolerates, in FCFA (positive). */
  limit: number
}

export interface CourierProfile {
  id: string
  userId: string
  fullName: string
  phone: string
  vehicleType: VehicleType
  zone: string
  zoneLatitude: number | null
  zoneLongitude: number | null
  zoneRadiusKm: number | null
  identityDocument: string | null
  validationStatus: CourierValidationStatus
  rejectionReason: string | null
  isAvailable: boolean
  /** Average of the buyers' ratings, null until the first one. */
  ratingAvg: number | null
  ratingCount: number
  /** Set while the platform stops proposing runs (wallet debt past the limit). */
  dispatchBlock: CourierDispatchBlock | null
  validatedAt: string | null
  createdAt: string
}

/** STANDARD: to the buyer. EXPORT_COLLECTION: a terroir order from the shop to the eBio hub. */
export type DeliveryPurpose = 'STANDARD' | 'EXPORT_COLLECTION'

/** The eBio consolidation point a collection run ends at. */
export interface ExportHub {
  name: string
  address: string
  phone: string | null
  hours: string | null
}

export interface DeliveryOffer {
  id: string
  /** Absent with an API older than the « La Valise du pays » collections. */
  purpose?: DeliveryPurpose
  /** The hub to drop at, on a collection run; null otherwise. */
  exportHub?: ExportHub | null
  orderNumber: string
  pickupAddress: string
  dropoffAddress: string
  distanceKm: number | null
  /** Shop → pinned drop-off point; null when the buyer gave no GPS point. */
  routeKm: number | null
  dropoffPosition: { latitude: number, longitude: number } | null
  supplierShopName: string
  itemsCount: number
  /** The lines to collect, with a thumbnail; empty with an older API. */
  items?: DeliveryItem[]
  totalAmount: number
  /** What the buyer paid for delivery. */
  deliveryFee: number
  /** The courier's net earning once eBio's commission is taken. */
  courierFee: number
  /** Orders of the same buyer and shop travelling with this run; absent with an older API. */
  attachedOrdersCount?: number
  /** courierFee plus the attached orders' supplements. */
  totalCourierFee?: number
  paymentMethod: string
  /** Cash orders: what to collect from the buyer at the door, null otherwise. */
  cashToCollect: number | null
  /** Cash orders: what the courier hands the shop at pickup, null otherwise. */
  cashToShop: number | null
  offeredAt: string
  /** True while the run is offered to this courier alone (sequential dispatch). */
  isTargeted: boolean
  /** End of the exclusive window (ISO), null on broadcast offers. */
  expiresAt: string | null
  /** When the shop expects the parcel to be ready (early dispatch), null when unknown. */
  pickupReadyAt: string | null
}

export interface DeliveryContact {
  name: string
  phone: string | null
  /** `RECIPIENT` when the basket goes to a relative of the payer. */
  role?: 'BUYER' | 'RECIPIENT'
  /** Gift deliveries: the payer's first name, to introduce the courier at the door. */
  payerFirstName?: string | null
}

export interface BuyerRating {
  rating: number
  comment: string | null
  createdAt: string
}

export interface DeliveryEventDto {
  type: string
  occurredAt: string
  payload: Record<string, unknown> | null
}

export interface Delivery {
  id: string
  /** Absent with an API older than the « La Valise du pays » collections. */
  purpose?: DeliveryPurpose
  /** The hub to drop at, on a collection run; null otherwise. */
  exportHub?: ExportHub | null
  /** The terroir parcel a collection run feeds; null otherwise. */
  exportShipmentId?: string | null
  orderId: string
  orderNumber: string
  status: DeliveryStatus
  pickupAddress: string
  dropoffAddress: string
  supplierShopName: string
  buyerContact: DeliveryContact | null
  /** The shop to call about the pickup; absent with an older API. */
  supplierContact?: DeliveryContact | null
  courier: DeliveryContact | null
  courierVehicleType: VehicleType | null
  courierPosition: { latitude: number, longitude: number, updatedAt: string | null } | null
  pickupPosition: { latitude: number, longitude: number } | null
  dropoffPosition: { latitude: number, longitude: number } | null
  confirmationCode: string | null
  proofType: 'CODE' | 'PHOTO' | 'CODE_AND_PHOTO' | null
  /** Gift delivery: code, photo and position are all required at the door. */
  requiresGiftProof?: boolean
  failReason: DeliveryFailReason | null
  failComment: string | null
  itemsCount: number
  /** The lines to collect at the shop; empty from an API older than the list. */
  items?: DeliveryItem[]
  totalAmount: number
  /** What the buyer paid for delivery. */
  deliveryFee: number
  /** The courier's net earning once eBio's commission is taken. */
  courierFee: number
  paymentMethod: string
  /** Cash orders: what to collect from the buyer at the door, null otherwise. */
  cashToCollect: number | null
  /** Cash orders: what the courier hands the shop at pickup, null otherwise. */
  cashToShop: number | null
  /** When the shop expects the parcel to be ready (early dispatch), null when unknown. */
  pickupReadyAt: string | null
  /** When the courier search is scheduled to start (10 min before `pickupReadyAt`). */
  dispatchAt: string | null
  /** When the courier search actually started. */
  dispatchStartedAt: string | null
  acceptedAt: string | null
  pickedUpAt: string | null
  inTransitAt: string | null
  deliveredAt: string | null
  failedAt: string | null
  events: DeliveryEventDto[]
  /** Rating left by the buyer once delivered, null otherwise. */
  buyerRating?: BuyerRating | null
  /** Tip received from the buyer, in FCFA (0 when none). */
  tipAmount?: number
  /** courierFee plus the attached orders' supplements; absent with an older API. */
  totalCourierFee?: number
  /** The main run this one travels with; null on a main or lone run. */
  attachedTo?: { deliveryId: string, orderNumber: string } | null
  /** Orders travelling with this run. */
  attachedOrders?: AttachedOrder[]
  buyerWait?: BuyerWait | null
  goodsRefund?: GoodsRefund | null
  createdAt: string
}

export const VEHICLE_LABELS: Record<VehicleType, string> = {
  MOTO: 'Moto',
  BICYCLE: 'Vélo',
  CAR: 'Voiture',
  ON_FOOT: 'À pied',
}

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  AWAITING_COURIER: 'En attente de livreur',
  ACCEPTED: 'Acceptée',
  PICKED_UP: 'Récupérée',
  IN_TRANSIT: 'En livraison',
  DELIVERED: 'Livrée',
  FAILED: 'Échec',
  CANCELLED: 'Annulée',
}

export const FAIL_REASON_LABELS: Record<DeliveryFailReason, string> = {
  CUSTOMER_ABSENT: 'Client absent',
  ADDRESS_NOT_FOUND: 'Adresse introuvable',
  CUSTOMER_REFUSED: 'Refus du client',
  OTHER: 'Autre motif',
  CUSTOMER_UNREACHABLE: 'Client injoignable',
}

/** The fail reasons as they read on a collection: there is no buyer, only the eBio hub. */
export const COLLECTION_FAIL_LABELS: Record<DeliveryFailReason, string> = {
  CUSTOMER_ABSENT: 'Point eBio fermé',
  ADDRESS_NOT_FOUND: 'Point eBio introuvable',
  CUSTOMER_REFUSED: 'Colis refusé au point eBio',
  OTHER: 'Autre motif',
  CUSTOMER_UNREACHABLE: 'Point eBio injoignable',
}

/**
 * One offer in the feed.
 *
 * The `kind` survives a second shape that no longer exists, grouped rounds,
 * and is kept so the screens read as they did; a cart holds one shop, so a
 * delivery is the only thing there is to offer.
 */
export type CourierOffer = { kind: 'DELIVERY' } & DeliveryOffer

/** One line of what the courier carries. */
export interface DeliveryItem {
  name: string
  /** Format bought (« Pack de 6 »…), null for the plain product. */
  variantLabel: string | null
  quantity: number
  /** Free unit of a promotion: carried, not charged. */
  isGift: boolean
  photo: string | null
}

/** « Pour Afiavi Kossou, de la part d'Awa », the line a gift delivery opens with, null otherwise. */
export function giftContactLine(contact: DeliveryContact | null): string | null {
  if (!contact || contact.role !== 'RECIPIENT') {
    return null
  }
  const payer = contact.payerFirstName?.trim()
  if (!payer) {
    return `Pour ${contact.name}`
  }
  // Elision before a vowel or a mute h: « d'Awa », « de Kofi ».
  const from = /^[aeiouyhàâéèêëîïôöûü]/i.test(payer) ? `d'${payer}` : `de ${payer}`
  return `Pour ${contact.name}, de la part ${from}`
}

/** A run from the shop to the eBio hub (« La Valise du pays »), paid by eBio. */
export function isExportCollection(delivery: { purpose?: DeliveryPurpose }): boolean {
  return delivery.purpose === 'EXPORT_COLLECTION'
}

/** « Collecte eBio, Ferme Adjoa », the line a collection reads as in the history and the wallet. */
export function collectionLabel(shopName: string | null | undefined): string {
  const shop = shopName?.trim()
  return shop ? `Collecte eBio, ${shop}` : 'Collecte eBio'
}

/** The hub's code: six digits, read to the courier by the eBio staff. */
export const HUB_CODE_LENGTH = 6

/** The buyer's confirmation code: four digits (six accepted, as the API does). */
export const BUYER_CODE_PATTERN = /^\d{4}(?:\d{2})?$/
