import { z } from 'zod'

export const validationActionEnum = z.enum([
  'VALIDATE',
  'REJECT',
  'REQUEST_COMPLEMENT',
]).meta({
  title: 'ValidationAction',
  description: 'Action to take on a supplier validation request',
})

export const reportTargetTypeEnum = z.enum([
  'PRODUCT',
  'REVIEW',
  'PUBLICATION',
  'MESSAGE',
]).meta({
  title: 'ReportTargetType',
  description: 'Type of content being reported',
})

export const reportStatusEnum = z.enum([
  'PENDING',
  'RESOLVED',
  'DISMISSED',
]).meta({
  title: 'ReportStatus',
  description: 'Current status of a content report',
})

export const disputeResolutionEnum = z.enum([
  'REFUND_BUYER',
  'PAY_SUPPLIER',
  'PARTIAL_REFUND',
]).meta({
  title: 'DisputeResolution',
  description: 'Resolution outcome for a dispute',
})

export const reportResolveActionEnum = z.enum([
  'DELETE_CONTENT',
  'WARN_AUTHOR',
  'DISMISS',
]).meta({
  title: 'ReportResolveAction',
  description: 'Action to take when resolving a content report',
})

export const validationQueueSchema = z.object({
  id: z.string().uuid(),
  shopName: z.string(),
  type: z.string(),
  phone: z.string().nullable(),
  submittedAt: z.string().datetime(),
  validationStatus: z.string(),
  productCount: z.number().int(),
  identityDocument: z.string().nullable(),
  businessProof: z.string().nullable(),
}).meta({
  title: 'ValidationQueueItem',
  description: 'Supplier in the validation queue',
})

export const validationQueueResponseSchema = z.object({
  items: z.array(validationQueueSchema),
  total: z.number().int(),
  page: z.number().int(),
  limit: z.number().int(),
}).meta({
  title: 'ValidationQueueResponse',
  description: 'Paginated validation queue',
})

export const validationActionSchema = z.object({
  action: validationActionEnum,
  message: z.string().optional(),
}).meta({
  title: 'ValidationActionInput',
  description: 'Action to perform on a supplier validation',
})

export const contentReportSchema = z.object({
  id: z.string().uuid(),
  targetType: reportTargetTypeEnum,
  targetId: z.string().uuid(),
  reporterName: z.string(),
  reason: z.string(),
  status: reportStatusEnum,
  createdAt: z.string().datetime(),
}).meta({
  title: 'ContentReport',
  description: 'A content report submitted by a user',
})

export const contentReportListSchema = z.object({
  items: z.array(contentReportSchema),
  total: z.number().int(),
  page: z.number().int(),
  limit: z.number().int(),
}).meta({
  title: 'ContentReportList',
  description: 'Paginated list of content reports',
})

export const resolveReportSchema = z.object({
  action: reportResolveActionEnum,
  adminNote: z.string().optional(),
}).meta({
  title: 'ResolveReportInput',
  description: 'Action to resolve a content report',
})

export const disputeResponseSchema = z.object({
  id: z.string().uuid(),
  orderNumber: z.string(),
  buyerName: z.string(),
  supplierName: z.string(),
  reason: z.string(),
  amount: z.number(),
  status: z.string(),
  createdAt: z.string().datetime(),
}).meta({
  title: 'DisputeResponse',
  description: 'A dispute in the admin view',
})

export const disputeListSchema = z.object({
  items: z.array(disputeResponseSchema),
  total: z.number().int(),
  page: z.number().int(),
  limit: z.number().int(),
}).meta({
  title: 'DisputeList',
  description: 'Paginated list of disputes',
})

export const disputeResolutionSchema = z.object({
  resolution: disputeResolutionEnum,
  partialAmount: z.number().optional(),
  adminNote: z.string().optional(),
}).meta({
  title: 'DisputeResolutionInput',
  description: 'Data to resolve a dispute',
})

export const broadcastNotificationSchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(2000),
  targetRole: z.enum(['BUYER', 'SUPPLIER', 'ALL']),
  targetZone: z.string().optional(),
  channel: z.enum(['PUSH', 'SMS', 'IN_APP']),
}).meta({
  title: 'BroadcastNotification',
  description: 'Send a notification to a group of users',
})

// Rates are fractions (0.04 = 4%), matching what orders store.
export const commissionRateSchema = z.object({
  rates: z.array(z.object({
    category: z.string(),
    rate: z.number().min(0).max(1),
  })),
}).meta({
  title: 'CommissionRates',
  description: 'Commission rates per product category, as fractions',
})

export const deliveryCommissionSchema = z.object({
  rate: z.number().min(0).max(0.5),
}).meta({
  title: 'DeliveryCommissionRate',
  description: 'eBio\'s share of the delivery fee, as a fraction (0.10 = 10 %); the rest goes to the courier',
})

export const cashOnDeliveryLimitSchema = z.object({
  /** Integer FCFA; 0 disables cash on delivery altogether. */
  amount: z.number().int().min(0).max(10_000_000),
}).meta({
  title: 'CashOnDeliveryLimit',
  description: 'Largest order total payable in cash at the door',
})

export const supplierCommissionRateSchema = z.object({
  rate: z.number().min(0).max(0.5).nullable(),
}).meta({
  title: 'SupplierCommissionRate',
  description: 'Negotiated commission rate for one supplier; null falls back to the category grid',
})

export const supplierEscrowReleaseSchema = z.object({
  hours: z.number().int().min(0).max(1440).nullable(),
}).meta({
  title: 'SupplierEscrowRelease',
  description: 'Hours between delivery and payment of one shop\'s online sales (0 = at delivery); null follows the platform delay',
})

export const commissionSummarySchema = z.object({
  totals: z.object({
    realizedCommission: z.number(),
    realizedBase: z.number(),
    deliveredOrders: z.number().int(),
    pendingCommission: z.number(),
    pendingOrders: z.number().int(),
  }),
  suppliers: z.array(z.object({
    supplierId: z.string().uuid(),
    shopName: z.string(),
    negotiatedRate: z.number().nullable(),
    deliveredOrders: z.number().int(),
    realizedBase: z.number(),
    realizedCommission: z.number(),
    pendingCommission: z.number(),
  })),
  total: z.number().int(),
  page: z.number().int(),
  limit: z.number().int(),
}).meta({
  title: 'CommissionSummary',
  description: 'Commission KPIs and per-supplier totals for a period',
})

export const commissionOrderListSchema = z.object({
  items: z.array(z.object({
    id: z.string().uuid(),
    date: z.string().datetime(),
    orderNumber: z.string(),
    supplierName: z.string(),
    status: z.string(),
    base: z.number(),
    rate: z.number(),
    commission: z.number(),
  })),
  total: z.number().int(),
  page: z.number().int(),
  limit: z.number().int(),
}).meta({
  title: 'CommissionOrderList',
  description: 'Paginated commission detail per order',
})

export const suspendSupplierSchema = z.object({
  reason: z.string().min(1),
}).meta({
  title: 'SuspendSupplier',
  description: 'Reason for suspending a supplier',
})

export const transactionListSchema = z.object({
  items: z.array(z.object({
    id: z.string().uuid(),
    date: z.string().datetime(),
    orderNumber: z.string(),
    buyerName: z.string(),
    supplierName: z.string(),
    amount: z.number(),
    commission: z.number(),
    status: z.string(),
  })),
  total: z.number().int(),
  page: z.number().int(),
  limit: z.number().int(),
}).meta({
  title: 'TransactionList',
  description: 'Paginated list of transactions',
})

export type ValidationQueueItem = z.infer<typeof validationQueueSchema>
export type ValidationQueueResponse = z.infer<typeof validationQueueResponseSchema>
export type ValidationActionInput = z.infer<typeof validationActionSchema>
export type ContentReportResponse = z.infer<typeof contentReportSchema>
export type ContentReportList = z.infer<typeof contentReportListSchema>
export type ResolveReportInput = z.infer<typeof resolveReportSchema>
export type DisputeResponse = z.infer<typeof disputeResponseSchema>
export type DisputeList = z.infer<typeof disputeListSchema>
export type DisputeResolutionInput = z.infer<typeof disputeResolutionSchema>
export type BroadcastNotification = z.infer<typeof broadcastNotificationSchema>
export type CommissionRates = z.infer<typeof commissionRateSchema>
export type DeliveryCommissionRateInput = z.infer<typeof deliveryCommissionSchema>
export type CashOnDeliveryLimitInput = z.infer<typeof cashOnDeliveryLimitSchema>

export const courierDebtLimitSchema = z.object({
  /** Integer FCFA of negative balance tolerated; 0 disables the block. */
  amount: z.number().int().min(0).max(10_000_000),
}).meta({
  title: 'CourierDebtLimit',
  description: 'Deepest negative courier wallet balance before offers and acceptance are suspended',
})
export type CourierDebtLimitInput = z.infer<typeof courierDebtLimitSchema>

export const supplierDebtLimitSchema = z.object({
  /** Integer FCFA of negative balance tolerated; 0 disables the block. */
  amount: z.number().int().min(0).max(10_000_000),
}).meta({
  title: 'SupplierDebtLimit',
  description: 'Deepest negative shop wallet balance before cash orders are refused',
})
export type SupplierDebtLimitInput = z.infer<typeof supplierDebtLimitSchema>

export const courierOfferTimeoutSchema = z.object({
  /** Seconds a targeted courier has to accept before the run moves on. */
  seconds: z.number().int().min(20).max(600),
}).meta({
  title: 'CourierOfferTimeout',
  description: 'Exclusive window of a run offered to one courier, in seconds',
})
export type CourierOfferTimeoutInput = z.infer<typeof courierOfferTimeoutSchema>

export const courierPickupPolicySchema = z.object({
  /** Minutes to pick the run up, from the latest of acceptance, readiness and window. */
  timeoutMinutes: z.number().int().min(10).max(180),
  /** Minutes before the release at which the courier is reminded. */
  warningMinutes: z.number().int().min(1).max(179),
}).refine(policy => policy.warningMinutes < policy.timeoutMinutes, {
  message: 'Le rappel doit partir avant la fin du délai de retrait',
  path: ['warningMinutes'],
}).meta({
  title: 'CourierPickupPolicy',
  description: 'Time a courier has to pick a run up before it is offered again, and when they are reminded',
})
export type CourierPickupPolicyInput = z.infer<typeof courierPickupPolicySchema>

/** The courier who cannot find the buyer (012): the wait, and whether it is enforced. */
export const buyerUnreachablePolicySchema = z.object({
  /** Minutes the courier waits after alerting the buyer. */
  waitMinutes: z.number().int().min(3).max(15),
  /** Refuse « client absent » and « adresse introuvable » before the wait is over. */
  gateEnforced: z.boolean(),
}).meta({
  title: 'BuyerUnreachablePolicy',
  description: 'Wait of the courier who cannot find the buyer, and whether customer-related failures need it first',
})
export type BuyerUnreachablePolicyInput = z.infer<typeof buyerUnreachablePolicySchema>

/** A second order of the same buyer and shop travelling with the first (012). */
export const orderAttachmentPolicySchema = z.object({
  /** Distance between the two drop-off points, in metres. */
  radiusMeters: z.number().int().min(30).max(500),
  /** Delivery fee of the attached order, all of it the courier's (FCFA). */
  supplement: z.number().int().min(0).max(1000),
  /** Orders per trip, the first one included. */
  maxOrders: z.number().int().min(2).max(10),
}).meta({
  title: 'OrderAttachmentPolicy',
  description: 'When a new order travels with an earlier one, and what its delivery costs',
})
export type OrderAttachmentPolicyInput = z.infer<typeof orderAttachmentPolicySchema>
export type SupplierCommissionRateInput = z.infer<typeof supplierCommissionRateSchema>
export type SupplierEscrowReleaseInput = z.infer<typeof supplierEscrowReleaseSchema>
export type CommissionSummary = z.infer<typeof commissionSummarySchema>
export type CommissionOrderList = z.infer<typeof commissionOrderListSchema>
export type SuspendSupplierInput = z.infer<typeof suspendSupplierSchema>
export type TransactionList = z.infer<typeof transactionListSchema>

export const adminOrderStatusSchema = z.object({
  status: z.enum(['PENDING_PAYMENT', 'PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'IN_DELIVERY', 'DELIVERED', 'CANCELLED', 'DISPUTED']),
}).meta({
  title: 'AdminOrderStatus',
  description: 'Status forced by an admin, without the supplier-side transition rules',
})

export type AdminOrderStatusInput = z.infer<typeof adminOrderStatusSchema>

export const adminOrderDeliveryWindowSchema = z.object({
  /** Null with `end` null: delivered as soon as the parcel is ready. */
  start: z.string().datetime({ offset: true }).nullable(),
  end: z.string().datetime({ offset: true }).nullable(),
  /** Text shown to the buyer, shop and courier; generated from the window when empty. */
  slotText: z.string().trim().max(200).optional(),
  /** Why the window moved, kept in the audit trail. */
  reason: z.string().trim().max(500).optional(),
}).refine(input => (input.start === null) === (input.end === null), {
  message: 'Indiquez le début et la fin du créneau, ou aucun des deux',
  path: ['end'],
}).meta({
  title: 'AdminOrderDeliveryWindow',
  description: 'Delivery window set by the back office; the courier search and pickup clock follow it',
})

export type AdminOrderDeliveryWindowInput = z.infer<typeof adminOrderDeliveryWindowSchema>
