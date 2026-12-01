import type { FamilyWalletOption } from '../../family-wallet/family-wallet-api'
import { useEffect, useState } from 'react'
import { apiFetch } from '../../../utils/api-client'
import { parseFamilyWalletOption } from '../../family-wallet/family-wallet-api'

export type PreviewPromotionType = 'PRICE' | 'BOGO' | 'FREE_DELIVERY'

export type PreviewDeliveryReason
  = | 'PICKUP'
    | 'FREE_THRESHOLD'
    | 'FLAT'
    | 'DISTANCE'
    | 'ZONE'
    | 'NO_POSITION'
    | 'NO_SHOP_POSITION'
    | 'OUT_OF_RANGE'
    | 'FREE_PROMO'

export interface OrderPreviewLine {
  productId: string
  variantId: string | null
  name: string
  quantity: number
  unitPrice: number
  regularPrice: number
  totalPrice: number
  /** Free unit added by a buy-X-get-Y promotion; never sent back to the API. */
  isGift: boolean
  promotionType: PreviewPromotionType | null
}

export interface OrderPreview {
  lines: OrderPreviewLine[]
  itemsTotal: number
  discount: number
  /** Why a promo code was refused (discount is then 0). */
  promoCodeMessage: string | null
  deliveryFee: number
  sponsoredDeliveryFee: number
  deliverySponsor: 'SUPPLIER' | 'PLATFORM' | null
  deliveryReason: PreviewDeliveryReason
  deliveryDistanceKm: number | null
  /**
   * Number of runs this cart yields. Past one, the fee shown is the
   * sum of several deliveries: the buyer must know they will be
   * delivered more than once, without having to understand why the split
   * falls where it does.
   */
  deliveryRunCount: number
  /**
   * The shop is closed right now, `null` when it is open.
   *
   * Read above the order button: ordering from a closed shop is still
   * possible, but no longer unknowingly.
   */
  closedShop: { shopName: string, opensAt: string | null } | null
  /**
   * The earlier order of the same shop, to the same place, this cart
   * travels with: one trip, `deliveryFee` is the reduced fee (012).
   */
  attachment: { orderNumber: string, supplement: number, normalFee: number } | null
  /**
   * Name of a shop that cannot be paid in cash right now (its eBio debt is
   * past the limit), or `null`. Online and wallet stay open.
   */
  cashBlockedShop: string | null
  total: number
  /** The amounts in the payer's display currency; null for FCFA. */
  display: OrderPreviewDisplay | null
  /** Gift order under the card minimum (1 000 FCFA): it cannot be paid. */
  cardMinimumNotMet: boolean
  /** Family wallets the buyer is a member of, each with whether it can pay this basket. */
  familyWallets: FamilyWalletOption[]
}

export interface OrderPreviewDisplay {
  currency: 'EUR' | 'USD' | 'CAD'
  /** FCFA per unit, margin included. */
  rate: number
  total: number
  itemsTotal: number
  deliveryFee: number
  discount: number
}

/** The person a gift order is delivered to (contracts/diaspora.md §2). */
export interface PreviewRecipient {
  name: string
  phone: string
  savedRelativeId?: string
}

export interface OrderPreviewInput {
  pickupMode: 'DELIVERY' | 'ON_SITE'
  position: { latitude: number, longitude: number } | null
  promoCode: string | null
  items: Array<{ productId: string, variantId?: string, quantity: number }>
  /** Absent for « Me livrer ». */
  recipient?: PreviewRecipient | null
  displayCurrency?: 'XOF' | 'EUR' | 'USD' | 'CAD'
  payerTimeZone?: string | null
}

export interface OrderPreviewState {
  preview: OrderPreview | null
  loading: boolean
  /** Server message when the basket cannot be priced (400) or the call failed. */
  error: string | null
}

// Inputs change on every map drag and keystroke: a short debounce keeps the
// API from being hit for intermediate values.
const DEBOUNCE_MS = 300

const DELIVERY_REASONS: PreviewDeliveryReason[] = [
  'PICKUP',
  'FREE_THRESHOLD',
  'FLAT',
  'DISTANCE',
  'ZONE',
  'NO_POSITION',
  'NO_SHOP_POSITION',
  'OUT_OF_RANGE',
  'FREE_PROMO',
]

function readNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' ? value : fallback
}

function parseLine(data: Record<string, unknown>): OrderPreviewLine {
  const promotionType = data.promotionType
  return {
    productId: String(data.productId ?? ''),
    variantId: typeof data.variantId === 'string' ? data.variantId : null,
    name: typeof data.name === 'string' ? data.name : '',
    quantity: readNumber(data.quantity),
    unitPrice: readNumber(data.unitPrice),
    regularPrice: readNumber(data.regularPrice),
    totalPrice: readNumber(data.totalPrice),
    isGift: data.isGift === true,
    promotionType: promotionType === 'PRICE' || promotionType === 'BOGO' || promotionType === 'FREE_DELIVERY'
      ? promotionType
      : null,
  }
}

function parsePreview(data: Record<string, unknown>): OrderPreview {
  const reason = data.deliveryReason
  const sponsor = data.deliverySponsor
  return {
    lines: Array.isArray(data.lines)
      ? (data.lines as Array<Record<string, unknown>>).map(parseLine)
      : [],
    itemsTotal: readNumber(data.itemsTotal),
    discount: readNumber(data.discount),
    promoCodeMessage: typeof data.promoCodeMessage === 'string' ? data.promoCodeMessage : null,
    deliveryFee: readNumber(data.deliveryFee),
    sponsoredDeliveryFee: readNumber(data.sponsoredDeliveryFee),
    deliverySponsor: sponsor === 'SUPPLIER' || sponsor === 'PLATFORM' ? sponsor : null,
    deliveryReason: typeof reason === 'string' && (DELIVERY_REASONS as string[]).includes(reason)
      ? reason as PreviewDeliveryReason
      : 'NO_POSITION',
    deliveryDistanceKm: typeof data.deliveryDistanceKm === 'number' ? data.deliveryDistanceKm : null,
    deliveryRunCount: Array.isArray(data.runs) ? data.runs.length : 1,
    closedShop: parseClosedShop(data.closedShop),
    attachment: parseAttachment(data.attachment),
    cashBlockedShop: typeof data.cashBlockedShop === 'string' ? data.cashBlockedShop : null,
    total: readNumber(data.total),
    display: parseDisplay(data.display),
    cardMinimumNotMet: data.cardMinimumNotMet === true,
    familyWallets: Array.isArray(data.familyWallets)
      ? data.familyWallets
          .map(parseFamilyWalletOption)
          .filter((option): option is FamilyWalletOption => option !== null)
      : [],
  }
}

function parseDisplay(raw: unknown): OrderPreviewDisplay | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const data = raw as Record<string, unknown>
  const currency = data.currency
  if (currency !== 'EUR' && currency !== 'USD' && currency !== 'CAD') {
    return null
  }
  return {
    currency,
    rate: readNumber(data.rate),
    total: readNumber(data.total),
    itemsTotal: readNumber(data.itemsTotal),
    deliveryFee: readNumber(data.deliveryFee),
    discount: readNumber(data.discount),
  }
}

function parseAttachment(raw: unknown): OrderPreview['attachment'] {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const data = raw as Record<string, unknown>
  if (typeof data.orderNumber !== 'string') {
    return null
  }
  return {
    orderNumber: data.orderNumber,
    supplement: readNumber(data.supplement),
    normalFee: readNumber(data.normalFee),
  }
}

function parseClosedShop(raw: unknown): OrderPreview['closedShop'] {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const closed = raw as { shopName?: unknown, opensAt?: unknown }
  if (typeof closed.shopName !== 'string') {
    return null
  }
  return {
    shopName: closed.shopName,
    opensAt: typeof closed.opensAt === 'string' ? closed.opensAt : null,
  }
}

/**
 * Basket as the API would charge it: promotions, gifts, promo code and
 * delivery fee, computed server-side so the summary never invents an amount.
 *
 * Pass `null` to idle (no call, no state). The server recomputes everything at
 * order creation and stays the authority, this mirrors it for display.
 */
export function useOrderPreview(input: OrderPreviewInput | null): OrderPreviewState {
  const [preview, setPreview] = useState<OrderPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Serialised so the effect re-runs on content changes only, not on a fresh
  // object built each render by the caller.
  const inputKey = input === null ? null : JSON.stringify(input)

  useEffect(() => {
    if (inputKey === null) {
      setPreview(null)
      setLoading(false)
      setError(null)
      return
    }
    const body = JSON.parse(inputKey) as OrderPreviewInput
    let cancelled = false
    setLoading(true)
    const timer = setTimeout(async () => {
      try {
        // The whole cart, every shop together: the server splits it
        // and announces a single delivery fee.
        const res = await apiFetch('/api/orders/checkout/preview', {
          method: 'POST',
          body: JSON.stringify({
            pickupMode: body.pickupMode,
            ...(body.position ? { deliveryLatitude: body.position.latitude, deliveryLongitude: body.position.longitude } : {}),
            ...(body.promoCode ? { promoCode: body.promoCode } : {}),
            ...(body.recipient ? { recipient: body.recipient } : {}),
            ...(body.displayCurrency ? { displayCurrency: body.displayCurrency } : {}),
            ...(body.payerTimeZone ? { payerTimeZone: body.payerTimeZone } : {}),
            items: body.items,
          }),
        })
        if (cancelled) {
          return
        }
        if (!res.ok) {
          const payload = await res.json().catch(() => null) as { message?: unknown, aggregateErrors?: Array<{ message?: unknown }> } | null
          const message = payload?.aggregateErrors?.[0]?.message ?? payload?.message
          if (!cancelled) {
            setPreview(null)
            setError(typeof message === 'string' ? message : 'Impossible de calculer le montant de la commande.')
          }
          return
        }
        const data = await res.json() as Record<string, unknown>
        if (!cancelled) {
          setPreview(parsePreview(data))
          setError(null)
        }
      }
      catch {
        if (!cancelled) {
          setPreview(null)
          setError('Impossible de calculer le montant de la commande.')
        }
      }
      finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }, DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [inputKey])

  return { preview, loading, error }
}
