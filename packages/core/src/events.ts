import { z } from "zod";

export const EVENT_TYPES = [
  "payment.authorized", "payment.captured", "payment.failed",
  "refund.pending", "refund.processed", "refund.failed",
  "settlement.processed", "settlement.failed",
  "dispute.created", "dispute.updated", "dispute.closed",
  "other",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

const minor = z.string().regex(/^-?\d+$/);
const positiveMinor = z.string().regex(/^\d+$/);
const timestamp = z.iso.datetime();

const paymentSchema = z.object({
  gatewayPaymentId: z.string().min(1),
  gatewayOrderId: z.string().nullable(),
  orderRef: z.string().nullable(),
  status: z.enum(["CREATED", "AUTHORIZED", "CAPTURED", "FAILED"]),
  amountMinor: positiveMinor,
  currency: z.string().length(3),
  method: z.string().nullable(),
  /** Fee excluding tax. */
  feeMinor: positiveMinor.nullable(),
  taxMinor: positiveMinor.nullable(),
  occurredAt: timestamp,
});

const refundSchema = z.object({
  gatewayRefundId: z.string().min(1),
  gatewayPaymentId: z.string().nullable(),
  status: z.enum(["PENDING", "PROCESSED", "FAILED"]),
  amountMinor: positiveMinor,
  currency: z.string().length(3),
  occurredAt: timestamp,
});

const settlementSchema = z.object({
  gatewaySettlementId: z.string().min(1),
  currency: z.string().length(3),
  reportedNetMinor: minor.nullable(),
  utr: z.string().nullable(),
  settledAt: timestamp.nullable(),
});

/** A report ready for download. Kept for the sync, never applied to the ledger directly. */
const reportSchema = z.object({ name: z.string().min(1).max(255), url: z.url().max(2000) });

export interface NormalizedSettlementItem {
  kind: "PAYMENT" | "REFUND" | "ADJUSTMENT" | "CHARGEBACK";
  gatewayRef: string;
  gatewayPaymentId: string | null;
  /** Signed: credits positive, debits negative. */
  amountMinor: string;
  feeMinor: string;
  taxMinor: string;
}

/** Provider-neutral event. Money is an integer string so it survives JSON exactly. */
export const normalizedEventSchema = z.object({
  gatewayEventId: z.string().min(1).max(255),
  providerEventType: z.string().max(255),
  eventType: z.enum(EVENT_TYPES),
  occurredAt: timestamp,
  payment: paymentSchema.optional(),
  refund: refundSchema.optional(),
  settlement: settlementSchema.optional(),
  report: reportSchema.optional(),
});

export type NormalizedEvent = z.infer<typeof normalizedEventSchema>;
export type NormalizedPayment = z.infer<typeof paymentSchema>;
export type NormalizedRefund = z.infer<typeof refundSchema>;
export type NormalizedSettlement = z.infer<typeof settlementSchema>;

export const QUEUES = { events: "events", deliveries: "deliveries", reconciliation: "reconciliation", sync: "sync", notifications: "notifications" } as const;
export type QueueName = keyof typeof QUEUES;
