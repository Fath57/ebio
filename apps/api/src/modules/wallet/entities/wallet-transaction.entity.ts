import type { Rel } from '@mikro-orm/core'
import { Entity, Enum, Index, ManyToOne, OptionalProps, PrimaryKey, Property } from '@mikro-orm/core'
import { FamilyWalletMember } from '../../family-wallet/entities/family-wallet-member.entity'
import { Order } from '../../orders/entities/order.entity'
import { Payment } from '../../payments/payment.entity'
import { Wallet } from './wallet.entity'

export enum WalletTransactionType {
  TOPUP = 'TOPUP',
  ORDER_PAYMENT = 'ORDER_PAYMENT',
  SALE_CREDIT = 'SALE_CREDIT',
  COMMISSION_DEBIT = 'COMMISSION_DEBIT',
  WITHDRAWAL = 'WITHDRAWAL',
  WITHDRAWAL_REFUND = 'WITHDRAWAL_REFUND',
  REFUND = 'REFUND',
  ADJUSTMENT = 'ADJUSTMENT',
  /** eBio pays the shop back for a platform-funded promo discount. */
  PROMO_COMPENSATION = 'PROMO_COMPENSATION',
  /** Courier's share of the delivery fee on an online-paid order. */
  DELIVERY_EARNING = 'DELIVERY_EARNING',
  /** eBio's cut on a cash delivery fee the courier kept in hand. */
  DELIVERY_COMMISSION = 'DELIVERY_COMMISSION',
  /** Buyer's personal wallet debited for a courier tip. */
  TIP_PAYMENT = 'TIP_PAYMENT',
  /** Courier wallet credited with a buyer's tip, in full. */
  TIP_EARNING = 'TIP_EARNING',
  /** Shop pays the delivery of a free-delivery promotion it created. */
  DELIVERY_SPONSORSHIP = 'DELIVERY_SPONSORSHIP',
  /** Shop pays a sponsored banner slot when filing the request. */
  BANNER_PAYMENT = 'BANNER_PAYMENT',
  /** Banner request rejected or cancelled: the slot price comes back. */
  BANNER_REFUND = 'BANNER_REFUND',
  /** Referral: paid to sponsor and referee on the first delivery. */
  REFERRAL_REWARD = 'REFERRAL_REWARD',
  /** eBio books: commission on the items of a delivered order. */
  PLATFORM_COMMISSION = 'PLATFORM_COMMISSION',
  /** eBio books: its share of a delivery fee. */
  PLATFORM_DELIVERY_SHARE = 'PLATFORM_DELIVERY_SHARE',
  /** eBio books: a sponsored banner paid (or refunded). */
  PLATFORM_BANNER = 'PLATFORM_BANNER',
  /** eBio books: a promotion or a delivery offered by the platform. */
  PLATFORM_MARKETING = 'PLATFORM_MARKETING',
  /** Payer's personal wallet debited to fund their family wallet. */
  FAMILY_TRANSFER_OUT = 'FAMILY_TRANSFER_OUT',
  /** Family wallet credited from the payer's personal wallet. */
  FAMILY_TRANSFER_IN = 'FAMILY_TRANSFER_IN',
  /** Family wallet closed: its whole balance leaves… */
  FAMILY_CLOSURE_OUT = 'FAMILY_CLOSURE_OUT',
  /** …and lands on the payer's personal wallet. */
  FAMILY_CLOSURE_IN = 'FAMILY_CLOSURE_IN',
  /** eBio books (EXPORT): shipping and home delivery of a terroir parcel. */
  EXPORT_SHIPPING_INCOME = 'EXPORT_SHIPPING_INCOME',
  /** eBio books (EXPORT): insurance of a terroir parcel, tracked apart. */
  EXPORT_INSURANCE_INCOME = 'EXPORT_INSURANCE_INCOME',
  /** eBio books (EXPORT): a parcel lost, a weight gap absorbed, a reassignment surcharge. */
  EXPORT_LOSS = 'EXPORT_LOSS',
  /** eBio books (EXPORT): an eBio pack sold below the sum of its lines, or its margin above. */
  EXPORT_PACK_COMPENSATION = 'EXPORT_PACK_COMPENSATION',
  /** eBio books (EXPORT): what a courier earned carrying a shop's terroir order to the eBio hub. */
  EXPORT_COLLECTION_COST = 'EXPORT_COLLECTION_COST',
  /**
   * Cash order brought back undelivered: the shop pays the courier back the
   * goods they advanced at pickup (debit shop, credit courier).
   */
  COURIER_GOODS_REFUND = 'COURIER_GOODS_REFUND',
  /** eBio books: a cash run closed buyer-unreachable, the courier's share paid by eBio. */
  DELIVERY_UNREACHABLE_COST = 'DELIVERY_UNREACHABLE_COST',
}

/**
 * Append-only ledger. `amount` is signed (credit > 0, debit < 0) and
 * `balanceAfter` snapshots the wallet right after the movement, so any
 * balance can be audited and rebuilt from history.
 */
@Entity({ tableName: 'wallet_transactions' })
@Index({ properties: ['wallet', 'createdAt'] })
export class WalletTransaction {
  [OptionalProps]?: 'id' | 'createdAt'

  @PrimaryKey({ type: 'uuid', defaultRaw: 'gen_random_uuid()' })
  id!: string

  @ManyToOne(() => Wallet, { fieldName: 'wallet_id' })
  wallet!: Rel<Wallet>

  @Enum({ items: () => WalletTransactionType })
  type!: WalletTransactionType

  @Property({ columnType: 'numeric(12,2)' })
  amount!: string

  @Property({ fieldName: 'balance_after', columnType: 'numeric(12,2)' })
  balanceAfter!: string

  @ManyToOne(() => Order, { fieldName: 'order_id', nullable: true })
  order?: Rel<Order> | null

  @ManyToOne(() => Payment, { fieldName: 'payment_id', nullable: true })
  payment?: Rel<Payment> | null

  /** Not a FK relation on purpose: avoids an import cycle with withdrawals. */
  @Property({ fieldName: 'withdrawal_id', type: 'uuid', nullable: true })
  withdrawalId?: string | null

  /** Same rationale: plain uuid, no FK, so the wallet module never imports deliveries. */
  @Property({ fieldName: 'delivery_id', type: 'uuid', nullable: true })
  deliveryId?: string | null

  /**
   * The run this entry settles. A run is settled once, on
   * its own fee: the orders of a unified cart carry none.
   */
  @Property({ fieldName: 'delivery_run_id', type: 'uuid', nullable: true })
  deliveryRunId?: string | null

  /**
   * The member behind a purchase or its refund on a family wallet: their
   * spending of the month is read from these lines.
   */
  @ManyToOne(() => FamilyWalletMember, { fieldName: 'family_member_id', nullable: true })
  familyMember?: Rel<FamilyWalletMember> | null

  @Property()
  description!: string

  @Property({ fieldName: 'createdAt' })
  createdAt: Date = new Date()
}
