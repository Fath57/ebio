import {
  adminCouriersControllerAssignDelivery,
  adminCouriersControllerGetDelivery,
  adminCouriersControllerListCandidates,
  adminCouriersControllerListDeliveries,
  adminCouriersControllerListFarProofs,
  adminCouriersControllerRebroadcastDelivery,
  adminCouriersControllerResolveGoodsRefund,
} from '@boilerstone/openapi-generator/client/sdk.gen'

export type DeliveryStatus = 'AWAITING_COURIER' | 'ACCEPTED' | 'PICKED_UP' | 'IN_TRANSIT' | 'DELIVERED' | 'FAILED' | 'CANCELLED'
export type VehicleType = 'MOTO' | 'BICYCLE' | 'CAR' | 'ON_FOOT'

export const DELIVERY_STATUSES: DeliveryStatus[] = [
  'AWAITING_COURIER',
  'ACCEPTED',
  'PICKED_UP',
  'IN_TRANSIT',
  'DELIVERED',
  'FAILED',
  'CANCELLED',
]

/** Statuses in which the back office may still choose the courier. */
export const ASSIGNABLE_STATUSES: DeliveryStatus[] = ['AWAITING_COURIER', 'ACCEPTED']

export interface GeoPoint {
  latitude: number
  longitude: number
}

export interface DeliveryEvent {
  type: string
  occurredAt: string
  payload: Record<string, unknown> | null
}

export interface BuyerRating {
  rating: number
  comment: string | null
  createdAt: string
}

export interface AdminDelivery {
  id: string
  orderId: string
  orderNumber: string
  status: DeliveryStatus
  pickupAddress: string
  dropoffAddress: string
  supplierShopName: string
  buyerContact: { name: string, phone: string | null } | null
  courier: { name: string, phone: string, ratingAvg: number | null, ratingCount: number } | null
  courierVehicleType: VehicleType | null
  courierPosition: (GeoPoint & { updatedAt: string }) | null
  pickupPosition: GeoPoint | null
  dropoffPosition: GeoPoint | null
  itemsCount: number
  totalAmount: number
  paymentMethod: string
  deliveryFee: number
  courierFee: number
  /** Buyer tip in FCFA, 0 when none. */
  tipAmount: number
  /** Buyer rating of the courier, null until rated (or not exposed). */
  buyerRating: BuyerRating | null
  /** courierFee plus the attached orders' supplements (012). */
  totalCourierFee?: number
  /** The run this delivery travels with (its main order), null on a main or lone run. */
  attachedTo?: { deliveryId: string, orderNumber: string } | null
  attachedOrders?: Array<{ deliveryId: string, orderId: string, orderNumber: string, courierFee: number }>
  failReason?: string | null
  /** Goods the shop owes back to the courier for a returned cash parcel (012). */
  goodsRefund?: { status: 'PENDING' | 'CONFIRMED' | 'DISPUTED' | 'CANCELLED', amount: number } | null
  acceptedAt: string | null
  pickedUpAt: string | null
  deliveredAt: string | null
  failedAt: string | null
  /** Shop estimate of when the parcel is ready, null for legacy rows. */
  pickupReadyAt: string | null
  /** When the courier search starts (may be in the future for early dispatch). */
  dispatchAt: string | null
  /** Null until the courier search has actually started. */
  dispatchStartedAt: string | null
  events: DeliveryEvent[]
  createdAt: string
}

export interface AdminDeliveryDetail extends AdminDelivery {
  courierId: string | null
  reassignmentCount: number
  offeredAt: string
}

export interface AdminDeliveriesData {
  deliveries: AdminDelivery[]
  total: number
  /** Rows per status under the other filters, for the tabs. */
  statusCounts: Record<string, number>
}

export interface CourierCandidate {
  id: string
  fullName: string
  phone: string
  vehicleType: VehicleType
  zone: string
  isAvailable: boolean
  positionSource: 'GPS' | 'ZONE' | null
  position: GeoPoint | null
  lastLocationAt: string | null
  distanceKm: number | null
  activeDeliveries: number
  deliveredCount: number
  ratingAvg: number | null
  ratingCount: number
  isCurrent: boolean
}

export interface CandidateFilters {
  q?: string
  radiusKm?: number
  availableOnly?: boolean
  vehicleType?: VehicleType
}

export const DELIVERIES_PAGE_SIZE = 20

export function fetchAdminDeliveriesQueryOptions(params: { status?: string, page?: number }) {
  return {
    queryKey: ['admin', 'deliveries', params.status ?? 'ALL', params.page ?? 1],
    queryFn: async () => {
      // Generated query params are all required strings; the API ignores empty ones.
      const response = await adminCouriersControllerListDeliveries({
        query: {
          status: params.status ?? '',
          courierId: '',
          page: String(params.page ?? 1),
          limit: String(DELIVERIES_PAGE_SIZE),
        },
      })
      if (response.error)
        throw new Error('Failed to fetch deliveries')
      return response.data as unknown as AdminDeliveriesData
    },
  }
}

export function fetchAdminDeliveryQueryOptions(deliveryId: string) {
  return {
    queryKey: ['admin', 'deliveries', 'detail', deliveryId],
    queryFn: async () => {
      const response = await adminCouriersControllerGetDelivery({ path: { id: deliveryId } })
      if (response.error)
        throw new Error('Failed to fetch delivery')
      return response.data as unknown as AdminDeliveryDetail
    },
  }
}

export function fetchCandidatesQueryOptions(deliveryId: string, filters: CandidateFilters) {
  return {
    queryKey: ['admin', 'deliveries', deliveryId, 'candidates', filters],
    queryFn: async () => {
      const response = await adminCouriersControllerListCandidates({
        path: { id: deliveryId },
        query: {
          q: filters.q ?? '',
          radiusKm: filters.radiusKm ? String(filters.radiusKm) : '',
          availableOnly: filters.availableOnly ? 'true' : '',
          vehicleType: filters.vehicleType ?? '',
        },
      })
      if (response.error)
        throw new Error('Failed to fetch candidates')
      return response.data as unknown as CourierCandidate[]
    },
  }
}

export const assignDeliveryMutationOptions = {
  mutationFn: async ({ deliveryId, courierId, note }: { deliveryId: string, courierId: string, note?: string }) => {
    const response = await adminCouriersControllerAssignDelivery({
      path: { id: deliveryId },
      body: { courierId, ...(note ? { note } : {}) },
    })
    if (response.error) {
      const message = (response.error as { message?: string }).message
      throw new Error(message ?? 'Failed to assign delivery')
    }
    return response.data as unknown as AdminDelivery
  },
}

export const rebroadcastDeliveryMutationOptions = {
  mutationFn: async (deliveryId: string) => {
    const response = await adminCouriersControllerRebroadcastDelivery({ path: { id: deliveryId } })
    if (response.error)
      throw new Error('Failed to rebroadcast delivery')
    return response.data as unknown as AdminDelivery
  },
}

/** A hand-over photo taken far from the drop-off point (FR-036). */
export interface FarProof {
  deliveryId: string
  orderId: string
  orderNumber: string
  courierId: string | null
  courierName: string | null
  /** Signed for one hour; null once purged (90 days). */
  photoUrl: string | null
  distanceM: number | null
  takenAt: string | null
  deliveredAt: string | null
}

export interface FarProofsPage {
  items: FarProof[]
  total: number
  page: number
  limit: number
}

export const FAR_PROOFS_PAGE_SIZE = 20

export function fetchFarProofsQueryOptions(page: number) {
  return {
    queryKey: ['admin', 'deliveries', 'far-proofs', page],
    queryFn: async () => {
      const response = await adminCouriersControllerListFarProofs({
        query: { page: String(page), limit: String(FAR_PROOFS_PAGE_SIZE) },
      })
      if (response.error)
        throw new Error('Failed to fetch far proofs')
      return response.data as FarProofsPage
    },
  }
}

/** « 450 m » under a kilometre, « 1,2 km » above, in the UI language. */
export function formatDistance(metres: number | string, locale: string): string {
  const value = Number(metres)
  if (value < 1000)
    return `${Math.round(value).toLocaleString(locale)} m`
  return `${(value / 1000).toLocaleString(locale, { maximumFractionDigits: 1 })} km`
}

/** "il y a 3 min" style label, in the UI language. */
export function formatRelative(iso: string | null, locale: string): string | null {
  if (!iso)
    return null
  const diffMs = new Date(iso).getTime() - Date.now()
  const abs = Math.abs(diffMs)
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const minutes = Math.round(diffMs / 60_000)
  if (abs < 60 * 60_000)
    return rtf.format(minutes, 'minute')
  const hours = Math.round(diffMs / 3_600_000)
  if (abs < 24 * 3_600_000)
    return rtf.format(hours, 'hour')
  return rtf.format(Math.round(diffMs / 86_400_000), 'day')
}

/** "14:05" style clock time of an ISO date, in the UI language. */
export function formatClock(iso: string, locale: string): string {
  return new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
}

/**
 * ISO date at which the courier search is scheduled to start, or null once the
 * search is running (early dispatch: the run exists before couriers are asked).
 */
export function getPlannedSearchAt(delivery: Pick<AdminDelivery, 'status' | 'dispatchAt' | 'dispatchStartedAt'>): string | null {
  if (delivery.status !== 'AWAITING_COURIER' || delivery.dispatchStartedAt !== null)
    return null
  return delivery.dispatchAt
}

/** "14 min" / "2 h 05" elapsed since an ISO date. */
export function formatElapsed(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
  if (minutes < 60)
    return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return `${hours} h ${String(rest).padStart(2, '0')}`
}

/** Events that close an exclusive one-courier offer (decline, timeout, fallback broadcast or acceptance). */
const OFFER_CLOSING_EVENTS = ['OFFER_DECLINED', 'OFFER_EXPIRED', 'BROADCAST', 'ACCEPTED']

/**
 * Returns the exclusive offer currently waiting for a courier answer, i.e. the last
 * `OFFERED` event that no later closing event has resolved. The detail payload does
 * not expose a dispatch phase yet, so it is derived from the event log.
 */
export function getActiveOffer(events: DeliveryEvent[]): { round: number, courierId: string | null } | null {
  const lastOfferIndex = events.map(event => event.type).lastIndexOf('OFFERED')
  if (lastOfferIndex === -1)
    return null
  const closed = events.slice(lastOfferIndex + 1).some(event => OFFER_CLOSING_EVENTS.includes(event.type))
  if (closed)
    return null
  const payload = events[lastOfferIndex].payload ?? {}
  return {
    round: typeof payload.round === 'number' ? payload.round : 1,
    courierId: typeof payload.courierId === 'string' ? payload.courierId : null,
  }
}

/** Back office decision on the goods a courier advanced on a returned cash parcel (012). */
export async function resolveGoodsRefund(deliveryId: string, decision: 'CONFIRM' | 'CANCEL', note?: string): Promise<void> {
  const response = await adminCouriersControllerResolveGoodsRefund({
    path: { id: deliveryId },
    body: { decision, note },
  })
  if (response.error) {
    const message = (response.error as { message?: string }).message
    throw new Error(message ?? 'Failed to resolve goods refund')
  }
}
