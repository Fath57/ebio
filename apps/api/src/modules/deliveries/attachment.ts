import type { EntityManager } from '@mikro-orm/postgresql'
import type { OrderAttachmentPolicy } from '../settings/platform-settings.service'

/** An earlier order a new one can travel with (012). */
export interface AttachableOrder {
  orderId: string
  orderNumber: string
  /** Its delivery, when the shop has started preparing it. */
  deliveryId: string | null
}

export interface AttachmentQuery {
  buyerId: string
  supplierId: string
  latitude: number
  longitude: number
}

/**
 * Order statuses a main order can be in: placed and not yet on the road.
 * Its delivery, when there is one, must not be picked up either.
 */
const OPEN_ORDER_STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY']
const OPEN_DELIVERY_STATUSES = ['AWAITING_COURIER', 'ACCEPTED']

/**
 * The order a new cart of the same buyer, from the same shop, to the same
 * place can travel with: not picked up, not for a relative, and with room
 * left on its run. A main order only, never one already attached (no chains).
 *
 * An online order must be paid: an abandoned payment would otherwise lend
 * its reduced fee to the next cart and leave eBio paying the difference.
 * Plain SQL with PostGIS, like every distance in the API.
 */
export async function findAttachableOrder(
  em: EntityManager,
  query: AttachmentQuery,
  policy: OrderAttachmentPolicy,
): Promise<AttachableOrder | null> {
  const rows = await em.getConnection().execute(
    `SELECT o.id AS order_id, o.order_number, d.id AS delivery_id
     FROM orders o
     LEFT JOIN deliveries d ON d.order_id = o.id
     LEFT JOIN checkouts c ON c.id = o.checkout_id
     WHERE o.buyer_id = ?
       AND o.supplier_id = ?
       AND o.pickup_mode = 'DELIVERY'
       AND o.status IN (${OPEN_ORDER_STATUSES.map(() => '?').join(', ')})
       AND o.attached_to_order_id IS NULL
       AND (c.id IS NULL OR c.recipient_phone IS NULL)
       AND (o.payment_method = 'CASH_ON_DELIVERY' OR c.id IS NULL OR c.status = 'PAID')
       AND (d.id IS NULL OR (d.attached_to_id IS NULL AND d.status IN (${OPEN_DELIVERY_STATUSES.map(() => '?').join(', ')})))
       AND o.delivery_latitude IS NOT NULL
       AND o.delivery_longitude IS NOT NULL
       AND ST_DWithin(
         ST_SetSRID(ST_MakePoint(o.delivery_longitude, o.delivery_latitude), 4326)::geography,
         ST_SetSRID(ST_MakePoint(?, ?), 4326)::geography,
         ?
       )
       AND (SELECT COUNT(*) FROM orders a WHERE a.attached_to_order_id = o.id AND a.status <> 'CANCELLED') < ?
     ORDER BY o."createdAt" DESC
     LIMIT 1`,
    [
      query.buyerId,
      query.supplierId,
      ...OPEN_ORDER_STATUSES,
      ...OPEN_DELIVERY_STATUSES,
      query.longitude,
      query.latitude,
      policy.radiusMeters,
      // The main order counts in the run's maximum.
      policy.maxOrders - 1,
    ],
  ) as Array<{ order_id: string, order_number: string, delivery_id: string | null }>
  const row = rows[0]
  return row ? { orderId: row.order_id, orderNumber: row.order_number, deliveryId: row.delivery_id } : null
}
