import { z } from "zod";
import { hmacSha256, safeEqual } from "../crypto.js";
import type { EventType, NormalizedPayment, NormalizedRefund } from "../events.js";
import { parseCurrency } from "../money.js";
import {
  apiGet, basicAuth, derivedId, fromUnix, GatewayApiError, parseJson, PayloadError, SignatureError, text, wholeNumber,
  type Credentials, type GatewayAdapter, type SettlementReport, type SyncRequest,
} from "./types.js";

const API = "https://api.razorpay.com/v1";

const paymentSchema = z.object({
  id: z.string(),
  amount: wholeNumber,
  currency: z.string(),
  status: z.string(),
  order_id: text,
  method: text,
  // `fee` includes the GST reported separately in `tax`.
  fee: wholeNumber.nullish(),
  tax: wholeNumber.nullish(),
  notes: z.unknown(),
  created_at: z.number(),
});

const refundSchema = z.object({ id: z.string(), payment_id: text, amount: wholeNumber, currency: z.string(), created_at: z.number() });

const eventSchema = z.object({
  event: z.string(),
  created_at: z.number(),
  payload: z.object({
    payment: z.object({ entity: paymentSchema }).optional(),
    refund: z.object({ entity: refundSchema }).optional(),
    settlement: z.object({
      entity: z.object({ id: z.string(), amount: z.number().int(), utr: text, created_at: z.number() }),
    }).optional(),
  }).loose(),
});

const EVENT_MAP: Record<string, EventType> = {
  "payment.authorized": "payment.authorized",
  "payment.captured": "payment.captured",
  "payment.failed": "payment.failed",
  "refund.created": "refund.pending",
  "refund.processed": "refund.processed",
  "refund.failed": "refund.failed",
  "settlement.processed": "settlement.processed",
};
const REFUND_STATUS = { "refund.pending": "PENDING", "refund.processed": "PROCESSED", "refund.failed": "FAILED" } as const;

function paymentStatus(status: string): NormalizedPayment["status"] {
  switch (status) {
    case "captured":
    case "refunded":
      return "CAPTURED";
    case "authorized":
      return "AUTHORIZED";
    case "failed":
      return "FAILED";
    default:
      return "CREATED";
  }
}

const notesSchema = z.object({ order_ref: text, order_id: text });

function normalizeRefund(entity: z.infer<typeof refundSchema>, status: NormalizedRefund["status"], occurredAt: string): NormalizedRefund {
  return { gatewayRefundId: entity.id, gatewayPaymentId: entity.payment_id, status, amountMinor: String(entity.amount), currency: parseCurrency(entity.currency), occurredAt };
}

function normalizePayment(entity: z.infer<typeof paymentSchema>, occurredAt: string): NormalizedPayment {
  const notes = notesSchema.safeParse(entity.notes);
  const hasFee = typeof entity.fee === "number";
  const tax = BigInt(entity.tax ?? 0);
  return {
    gatewayPaymentId: entity.id,
    gatewayOrderId: entity.order_id,
    orderRef: notes.success ? (notes.data.order_ref ?? notes.data.order_id) : null,
    status: paymentStatus(entity.status),
    amountMinor: String(entity.amount),
    currency: parseCurrency(entity.currency),
    method: entity.method,
    feeMinor: hasFee ? String(BigInt(entity.fee ?? 0) - tax) : null,
    taxMinor: hasFee ? String(tax) : null,
    occurredAt,
  };
}

const reconItemSchema = z.object({
  entity_id: z.string(),
  type: z.string(),
  debit: z.number().int(),
  credit: z.number().int(),
  fee: z.number().int().nullish(),
  tax: z.number().int().nullish(),
  currency: z.string(),
  settled: z.boolean(),
  settled_at: z.number().nullish(),
  settlement_id: text,
  settlement_utr: text,
  payment_id: text,
});

function apiAuth(credentials: Credentials) {
  if (!credentials.keyId || !credentials.keySecret) throw new GatewayApiError("Add the API key ID and secret to use the Razorpay API");
  return basicAuth(credentials.keyId, credentials.keySecret);
}

const PAGE = 100;

/** Lists everything created in the period from an endpoint that pages with count and skip. */
async function* listCreated<T extends z.ZodType>(path: string, item: T, { credentials, from, to }: SyncRequest): AsyncGenerator<z.infer<T>> {
  const schema = z.object({ items: z.array(item) });
  for (let skip = 0; ; skip += PAGE) {
    const query = new URLSearchParams({ from: String(Math.floor(from.getTime() / 1000)), to: String(Math.floor(to.getTime() / 1000)), count: String(PAGE), skip: String(skip) });
    const { items } = await apiGet(`${API}${path}?${query}`, apiAuth(credentials), schema);
    yield* items;
    if (items.length < PAGE) return;
  }
}
const REFUND_STATES: Record<string, NormalizedRefund["status"]> = { processed: "PROCESSED", failed: "FAILED" };

export const razorpay: GatewayAdapter = {
  label: "Razorpay",
  docsUrl: "https://razorpay.com/docs/webhooks/validate-test/",
  signsBody: true,
  credentialFields: [
    { key: "webhookSecret", label: "Webhook secret", help: "The secret you set when creating the webhook in the Razorpay dashboard.", secret: true, required: true },
    { key: "keyId", label: "API key ID", help: "Needed for API sync. Starts with rzp_.", secret: false, required: false },
    { key: "keySecret", label: "API key secret", help: "Needed for API sync.", secret: true, required: false },
  ],
  verify({ rawBody, headers }, credentials) {
    const signature = headers["x-razorpay-signature"];
    const expected = hmacSha256(credentials.webhookSecret ?? "", rawBody).toString("hex");
    if (!signature || !safeEqual(signature, expected)) throw new SignatureError("X-Razorpay-Signature does not match");
  },
  parse({ rawBody, headers }) {
    const body = parseJson(rawBody, eventSchema);
    const eventType = EVENT_MAP[body.event] ?? (body.event.startsWith("payment.dispute.") ? "dispute.updated" : "other");
    const occurredAt = fromUnix(body.created_at);
    const { payment, refund, settlement } = body.payload;
    if (eventType.startsWith("payment.") && !payment) throw new PayloadError("Payment event has no payment entity");
    const refundStatus = eventType in REFUND_STATUS ? REFUND_STATUS[eventType as keyof typeof REFUND_STATUS] : null;
    if (refundStatus && !refund) throw new PayloadError("Refund event has no refund entity");
    return [{
      gatewayEventId: headers["x-razorpay-event-id"] ?? derivedId(rawBody.toString("utf8")),
      providerEventType: body.event,
      eventType,
      occurredAt,
      ...(payment && { payment: normalizePayment(payment.entity, occurredAt) }),
      ...(refund && refundStatus && {
        refund: normalizeRefund(refund.entity, refundStatus, occurredAt),
      }),
      ...(settlement && eventType === "settlement.processed" && {
        settlement: {
          gatewaySettlementId: settlement.entity.id,
          currency: "INR",
          reportedNetMinor: String(settlement.entity.amount),
          utr: settlement.entity.utr,
          settledAt: fromUnix(settlement.entity.created_at),
        },
      }),
    }];
  },
  async checkCredentials(credentials) {
    await apiGet(`${API}/payments?count=1`, apiAuth(credentials), z.object({ items: z.array(z.unknown()) }));
  },
  sync: {
    needs: ["keyId", "keySecret"],
    async *payments(request) {
      for await (const item of listCreated("/payments", paymentSchema, request)) yield normalizePayment(item, fromUnix(item.created_at));
    },
    async *refunds(request) {
      for await (const item of listCreated("/refunds", refundSchema.extend({ status: z.string() }), request)) yield normalizeRefund(item, REFUND_STATES[item.status] ?? "PENDING", fromUnix(item.created_at));
    },
    settlements: fetchSettlements,
  },
};

async function* fetchSettlements({ credentials, from, to }: SyncRequest): AsyncGenerator<SettlementReport> {
  const schema = z.object({ items: z.array(reconItemSchema) });
  const reports = new Map<string, SettlementReport>();
  // Whole calendar days, up to today in India, which starts 5.5 hours before the UTC day.
  const lastDay = to.getTime() + 5.5 * 3_600_000;
  for (let day = new Date(from.toISOString().slice(0, 10)); day.getTime() <= lastDay; day = new Date(day.getTime() + 86_400_000)) {
    for (let skip = 0; ; skip += 1000) {
      const query = new URLSearchParams({ year: String(day.getUTCFullYear()), month: String(day.getUTCMonth() + 1), day: String(day.getUTCDate()), count: "1000", skip: String(skip) });
      const { items } = await apiGet(`${API}/settlements/recon/combined?${query}`, apiAuth(credentials), schema);
      for (const item of items) {
        if (!item.settled || !item.settlement_id) continue;
        const report = reports.get(item.settlement_id) ?? {
          settlement: {
            gatewaySettlementId: item.settlement_id,
            currency: parseCurrency(item.currency),
            reportedNetMinor: null,
            utr: item.settlement_utr,
            settledAt: item.settled_at ? fromUnix(item.settled_at) : null,
          },
          items: [],
        };
        reports.set(item.settlement_id, report);
        const fee = BigInt(item.fee ?? 0);
        const tax = BigInt(item.tax ?? 0);
        report.items.push({
          kind: item.type === "payment" ? "PAYMENT" : item.type === "refund" ? "REFUND" : "ADJUSTMENT",
          gatewayRef: item.entity_id,
          gatewayPaymentId: item.type === "payment" ? item.entity_id : item.payment_id,
          // credit - debit is the net effect, so the gross adds the fee back.
          amountMinor: String(BigInt(item.credit) - BigInt(item.debit) + fee),
          feeMinor: String(fee - tax),
          taxMinor: String(tax),
        });
      }
      if (items.length < 1000) break;
    }
  }
  yield* reports.values();
}
