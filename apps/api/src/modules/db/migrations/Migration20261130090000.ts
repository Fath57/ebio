import { Migration } from '@mikro-orm/migrations'

/** Every delivery event type, in full: the CHECK is rebuilt, never patched. */
const DELIVERY_EVENT_TYPES = [
  'CREATED',
  'BROADCAST',
  'ACCEPTED',
  'PICKED_UP',
  'IN_TRANSIT',
  'DELIVERED',
  'FAILED',
  'REASSIGNED',
  'ORDER_CANCELLED',
  'SELF_DELIVERED',
  'ASSIGNED_BY_ADMIN',
  'OFFERED',
  'OFFER_DECLINED',
  'OFFER_EXPIRED',
  'PICKUP_REMINDER',
  'WINDOW_CHANGED',
  'CALL_ATTEMPTED',
  'BUYER_ALERTED',
  'UNREACHABLE_CLOSED',
  'ATTACHED',
  'DETACHED',
  'GOODS_REFUND_CONFIRMED',
  'GOODS_REFUND_DISPUTED',
]

const WALLET_TRANSACTION_TYPES = [
  'TOPUP',
  'ORDER_PAYMENT',
  'SALE_CREDIT',
  'COMMISSION_DEBIT',
  'WITHDRAWAL',
  'WITHDRAWAL_REFUND',
  'REFUND',
  'ADJUSTMENT',
  'PROMO_COMPENSATION',
  'DELIVERY_EARNING',
  'DELIVERY_COMMISSION',
  'TIP_PAYMENT',
  'TIP_EARNING',
  'DELIVERY_SPONSORSHIP',
  'BANNER_PAYMENT',
  'BANNER_REFUND',
  'REFERRAL_REWARD',
  'PLATFORM_COMMISSION',
  'PLATFORM_DELIVERY_SHARE',
  'PLATFORM_BANNER',
  'PLATFORM_MARKETING',
  'FAMILY_TRANSFER_OUT',
  'FAMILY_TRANSFER_IN',
  'FAMILY_CLOSURE_OUT',
  'FAMILY_CLOSURE_IN',
  'EXPORT_SHIPPING_INCOME',
  'EXPORT_INSURANCE_INCOME',
  'EXPORT_LOSS',
  'EXPORT_PACK_COMPENSATION',
  'EXPORT_COLLECTION_COST',
  'COURIER_GOODS_REFUND',
  'DELIVERY_UNREACHABLE_COST',
]

const NOTIFICATION_TYPES = [
  'ORDER_PLACED',
  'ORDER_ACCEPTED',
  'ORDER_REJECTED',
  'ORDER_READY',
  'ORDER_DELIVERED',
  'ORDER_CANCELLED',
  'PAYMENT_RECEIVED',
  'PAYMENT_RELEASED',
  'DISPUTE_OPENED',
  'DISPUTE_RESOLVED',
  'SUPPLIER_VALIDATED',
  'SUPPLIER_REJECTED',
  'SUPPLIER_COMPLEMENT',
  'STOCK_ALERT',
  'STOCK_AVAILABLE',
  'NEW_MESSAGE',
  'NEW_REVIEW',
  'PRODUCT_REVIEW_INVITE',
  'CART_REMINDER',
  'ESCROW_REMINDER',
  'PROMOTIONAL',
  'SYSTEM',
  'DELIVERY_OFFER',
  'DELIVERY_ASSIGNED',
  'DELIVERY_PICKED_UP',
  'DELIVERY_FAILED',
  'DELIVERY_REASSIGNED',
  'DELIVERY_PICKUP_REMINDER',
  'DELIVERY_WINDOW_CHANGED',
  'COURIER_VALIDATED',
  'COURIER_REJECTED',
  'COURIER_SUSPENDED',
  'COURIER_EARNING',
  'COURIER_PAYOUT',
  'COURIER_RATED',
  'COURIER_TIP',
  'REFERRAL_REWARD',
  'BANNER_APPROVED',
  'BANNER_REJECTED',
  'GIFT_DELIVERED',
  'GIFT_DELIVERY_FAILED',
  'FAMILY_WALLET_TOPUP',
  'FAMILY_WALLET_PURCHASE',
  'FAMILY_WALLET_LOW_BALANCE',
  'FAMILY_WALLET_MEMBER_JOINED',
  'FAMILY_WALLET_MEMBER_PENDING',
  'FAMILY_WALLET_STATUS',
  'EXPORT_SHIPMENT_UPDATE',
  'EXPORT_DEPARTURE_OPEN',
  'EXPORT_DEADLINE_REMINDER',
  'EXPORT_WEIGHT_SUPPLEMENT',
  'EXPORT_PRODUCT_REVIEWED',
  'EXPORT_DEPARTURE_FILL',
  'COURIER_WAITING',
  'DELIVERY_ORDER_ATTACHED',
  'PARCEL_RETURN_PENDING',
]

const NEW_EVENT_TYPES = new Set(['CALL_ATTEMPTED', 'BUYER_ALERTED', 'UNREACHABLE_CLOSED', 'ATTACHED', 'DETACHED', 'GOODS_REFUND_CONFIRMED', 'GOODS_REFUND_DISPUTED'])
const NEW_WALLET_TYPES = new Set(['COURIER_GOODS_REFUND', 'DELIVERY_UNREACHABLE_COST'])
const NEW_NOTIFICATION_TYPES = new Set(['COURIER_WAITING', 'DELIVERY_ORDER_ATTACHED', 'PARCEL_RETURN_PENDING'])

function quoteList(values: string[]): string {
  return values.map(value => `'${value}'`).join(', ')
}

/**
 * 012: no wasted trip. A delivery can travel with an earlier one of the same
 * buyer and shop (`attached_to_id`); the courier who cannot find the buyer
 * follows a call / alert / wait procedure (`buyer_alerted_at`,
 * `wait_ends_at`); a cash parcel brought back is refunded to the courier by
 * the shop (`goods_refund_*`). Additive and idempotent: replayed by the prod
 * SQL script, ignored by the running code until deployed.
 */
export class Migration20261130090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`ALTER TABLE "deliveries" ADD COLUMN IF NOT EXISTS "attached_to_id" uuid NULL;`)
    this.addSql(`ALTER TABLE "deliveries" DROP CONSTRAINT IF EXISTS "deliveries_attached_to_id_foreign";`)
    this.addSql(`ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_attached_to_id_foreign" FOREIGN KEY ("attached_to_id") REFERENCES "deliveries" ("id") ON UPDATE CASCADE ON DELETE SET NULL;`)
    this.addSql(`CREATE INDEX IF NOT EXISTS "deliveries_attached_to_id_index" ON "deliveries" ("attached_to_id");`)
    this.addSql(`ALTER TABLE "deliveries" ADD COLUMN IF NOT EXISTS "buyer_alerted_at" timestamptz NULL;`)
    this.addSql(`ALTER TABLE "deliveries" ADD COLUMN IF NOT EXISTS "wait_ends_at" timestamptz NULL;`)
    this.addSql(`ALTER TABLE "deliveries" ADD COLUMN IF NOT EXISTS "goods_refund_status" varchar(20) NULL;`)
    this.addSql(`ALTER TABLE "deliveries" ADD COLUMN IF NOT EXISTS "goods_refund_amount" numeric(12, 2) NULL;`)
    this.addSql(`ALTER TABLE "deliveries" DROP CONSTRAINT IF EXISTS "deliveries_goods_refund_status_check";`)
    this.addSql(`ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_goods_refund_status_check" CHECK ("goods_refund_status" IS NULL OR "goods_refund_status" IN ('PENDING', 'CONFIRMED', 'DISPUTED', 'CANCELLED'));`)

    this.addSql(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "attached_to_order_id" uuid NULL;`)
    this.addSql(`ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "orders_attached_to_order_id_foreign";`)
    this.addSql(`ALTER TABLE "orders" ADD CONSTRAINT "orders_attached_to_order_id_foreign" FOREIGN KEY ("attached_to_order_id") REFERENCES "orders" ("id") ON UPDATE CASCADE ON DELETE SET NULL;`)

    this.addSql(`ALTER TABLE "delivery_events" DROP CONSTRAINT IF EXISTS "delivery_events_type_check";`)
    this.addSql(`ALTER TABLE "delivery_events" ADD CONSTRAINT "delivery_events_type_check" CHECK ("type" IN (${quoteList(DELIVERY_EVENT_TYPES)}));`)
    this.addSql(`ALTER TABLE "wallet_transactions" DROP CONSTRAINT IF EXISTS "wallet_transactions_type_check";`)
    this.addSql(`ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_type_check" CHECK ("type" IN (${quoteList(WALLET_TRANSACTION_TYPES)}));`)
    this.addSql(`ALTER TABLE "notifications" DROP CONSTRAINT IF EXISTS "notifications_type_check";`)
    this.addSql(`ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("type" IN (${quoteList(NOTIFICATION_TYPES)}));`)
  }

  override async down(): Promise<void> {
    this.addSql(`ALTER TABLE "notifications" DROP CONSTRAINT IF EXISTS "notifications_type_check";`)
    this.addSql(`ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("type" IN (${quoteList(NOTIFICATION_TYPES.filter(type => !NEW_NOTIFICATION_TYPES.has(type)))}));`)
    this.addSql(`ALTER TABLE "wallet_transactions" DROP CONSTRAINT IF EXISTS "wallet_transactions_type_check";`)
    this.addSql(`ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_type_check" CHECK ("type" IN (${quoteList(WALLET_TRANSACTION_TYPES.filter(type => !NEW_WALLET_TYPES.has(type)))}));`)
    this.addSql(`ALTER TABLE "delivery_events" DROP CONSTRAINT IF EXISTS "delivery_events_type_check";`)
    this.addSql(`ALTER TABLE "delivery_events" ADD CONSTRAINT "delivery_events_type_check" CHECK ("type" IN (${quoteList(DELIVERY_EVENT_TYPES.filter(type => !NEW_EVENT_TYPES.has(type)))}));`)

    this.addSql(`ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "orders_attached_to_order_id_foreign";`)
    this.addSql(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "attached_to_order_id";`)

    this.addSql(`ALTER TABLE "deliveries" DROP CONSTRAINT IF EXISTS "deliveries_goods_refund_status_check";`)
    this.addSql(`ALTER TABLE "deliveries" DROP COLUMN IF EXISTS "goods_refund_amount";`)
    this.addSql(`ALTER TABLE "deliveries" DROP COLUMN IF EXISTS "goods_refund_status";`)
    this.addSql(`ALTER TABLE "deliveries" DROP COLUMN IF EXISTS "wait_ends_at";`)
    this.addSql(`ALTER TABLE "deliveries" DROP COLUMN IF EXISTS "buyer_alerted_at";`)
    this.addSql(`DROP INDEX IF EXISTS "deliveries_attached_to_id_index";`)
    this.addSql(`ALTER TABLE "deliveries" DROP CONSTRAINT IF EXISTS "deliveries_attached_to_id_foreign";`)
    this.addSql(`ALTER TABLE "deliveries" DROP COLUMN IF EXISTS "attached_to_id";`)
  }
}
