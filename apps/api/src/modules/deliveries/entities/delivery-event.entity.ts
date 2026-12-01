import type { Rel } from '@mikro-orm/core'
import {
  Entity,
  Enum,
  Index,
  ManyToOne,
  OptionalProps,
  PrimaryKey,
  Property,
} from '@mikro-orm/core'
import { Delivery } from './delivery.entity'

export enum DeliveryEventType {
  CREATED = 'CREATED',
  BROADCAST = 'BROADCAST',
  ACCEPTED = 'ACCEPTED',
  PICKED_UP = 'PICKED_UP',
  IN_TRANSIT = 'IN_TRANSIT',
  DELIVERED = 'DELIVERED',
  FAILED = 'FAILED',
  REASSIGNED = 'REASSIGNED',
  ORDER_CANCELLED = 'ORDER_CANCELLED',
  /** Supplier advanced the order manually while the delivery was unclaimed. */
  SELF_DELIVERED = 'SELF_DELIVERED',
  /** Back-office forced the courier, bypassing the offer/accept loop. */
  ASSIGNED_BY_ADMIN = 'ASSIGNED_BY_ADMIN',
  /** Targeted offer sent to one ranked courier. */
  OFFERED = 'OFFERED',
  OFFER_DECLINED = 'OFFER_DECLINED',
  OFFER_EXPIRED = 'OFFER_EXPIRED',
  /** The courier was warned that the run will be taken back without a pickup. */
  PICKUP_REMINDER = 'PICKUP_REMINDER',
  /** The back office changed the buyer's delivery window. */
  WINDOW_CHANGED = 'WINDOW_CHANGED',
  /** The courier tried to call the buyer from the app (012). */
  CALL_ATTEMPTED = 'CALL_ATTEMPTED',
  /** The courier could not find the buyer: buyer alerted, wait started. */
  BUYER_ALERTED = 'BUYER_ALERTED',
  /** Wait over without the buyer: run closed as unreachable, courier paid. */
  UNREACHABLE_CLOSED = 'UNREACHABLE_CLOSED',
  /** An order of the same buyer and shop joined this run. */
  ATTACHED = 'ATTACHED',
  /** An attached order left the run and became a delivery of its own. */
  DETACHED = 'DETACHED',
  GOODS_REFUND_CONFIRMED = 'GOODS_REFUND_CONFIRMED',
  GOODS_REFUND_DISPUTED = 'GOODS_REFUND_DISPUTED',
}

/** Append-only transition log, the traceable per-step history (SC-002). */
@Entity({ tableName: 'delivery_events' })
export class DeliveryEvent {
  [OptionalProps]?: 'id' | 'occurredAt' | 'createdAt'

  @PrimaryKey({ type: 'uuid', defaultRaw: 'gen_random_uuid()' })
  id!: string

  @ManyToOne(() => Delivery, { fieldName: 'delivery_id' })
  @Index()
  delivery!: Rel<Delivery>

  @Enum({ items: () => DeliveryEventType })
  type!: DeliveryEventType

  /** Courier/supplier/admin user id; null when the system (cron) acted. */
  @Property({ fieldName: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId?: string

  @Property({ type: 'jsonb', nullable: true })
  payload?: Record<string, unknown>

  /**
   * Real-world timestamp. May come from an offline courier replay, bounded
   * server-side: never in the future, never before the previous event.
   */
  @Property({ fieldName: 'occurred_at' })
  occurredAt: Date = new Date()

  @Property({ fieldName: 'createdAt' })
  createdAt: Date = new Date()
}
