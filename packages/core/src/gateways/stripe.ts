import { z } from "zod";
import { hmacSha256, safeEqual } from "../crypto.js";
import type { EventType, NormalizedEvent, NormalizedPayment, NormalizedRefund } from "../events.js";
import { currencyExponent, parseCurrency, rescaleMinor } from "../money.js";
import {
  apiGet, fromUnix, GatewayApiError, parseJson, SignatureError, text, wholeNumber,
  validate, type Credentials, type GatewayAdapter, type SettlementReport, type SyncRequest,
} from "./types.js";

const API = "https://api.stripe.com/v1";
const TOLERANCE_SECONDS = 300;

// Stripe represents these currencies with a different exponent from ISO 4217.
const EXPONENT_OVERRIDES: Record<string, number> = { ISK: 2, UGX: 2, MGA: 0 };

function amount(value: number, rawCurrency: string): string {
  const currency = parseCurrency(rawCurrency);
  return String(rescaleMinor(BigInt(value), EXPONENT_OVERRIDES[currency] ?? currencyExponent(currency), currency));
}

const eventSchema = z.object({
  id: z.string(),
  type: z.string(),
  created: z.number(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});

const metadata = z.object({ order_ref: text, order_id: text }).nullish();
const intentSchema = z.object({
  id: z.string(), amount: wholeNumber, amount_received: wholeNumber.nullish(), amount_capturable: wholeNumber.nullish(), currency: z.string(), metadata,
});
const chargeSchema = z.object({
  id: z.string(), amount: wholeNumber, amount_captured: wholeNumber.nullish(), currency: z.string(), captured: z.boolean(),
  status: z.string(), payment_intent: text, created: z.number(), metadata,
  payment_method_details: z.object({ type: text }).nullish(),
});
const refundSchema = z.object({
  id: z.string(), amount: wholeNumber, currency: z.string(), status: text, payment_intent: text, charge: text,
});
const payoutSchema = z.object({ id: z.string(), amount: z.number().int(), currency: z.string(), arrival_date: z.number(), trace_id: z.unknown() });

const INTENTS: Record<string, [EventType, NormalizedPayment["status"]]> = {
  "payment_intent.succeeded": ["payment.captured", "CAPTURED"],
  "payment_intent.amount_capturable_updated": ["payment.authorized", "AUTHORIZED"],
  "payment_intent.payment_failed": ["payment.failed", "FAILED"],
  "payment_intent.canceled": ["payment.failed", "FAILED"],
};
const REFUND_EVENTS = new Set(["refund.created", "refund.updated", "refund.failed", "charge.refund.updated"]);
const DISPUTES: Record<string, EventType> = {
  "charge.dispute.created": "dispute.created",
  "charge.dispute.updated": "dispute.updated",
  "charge.dispute.closed": "dispute.closed",
};

function refundStatus(status: string | null): NormalizedRefund["status"] {
  if (status === "succeeded") return "PROCESSED";
  return status === "failed" || status === "canceled" ? "FAILED" : "PENDING";
}

function normalizeRefund(entity: z.infer<typeof refundSchema>, occurredAt: string): NormalizedRefund {
  return {
    gatewayRefundId: entity.id, gatewayPaymentId: entity.payment_intent ?? entity.charge, status: refundStatus(entity.status),
    amountMinor: amount(entity.amount, entity.currency), currency: parseCurrency(entity.currency), occurredAt,
  };
}

function normalizeCharge(charge: z.infer<typeof chargeSchema>, occurredAt: string): NormalizedPayment {
  const failed = charge.status === "failed";
  return {
    gatewayPaymentId: charge.payment_intent ?? charge.id,
    gatewayOrderId: null,
    orderRef: charge.metadata?.order_ref ?? charge.metadata?.order_id ?? null,
    status: failed ? "FAILED" : charge.captured ? "CAPTURED" : "AUTHORIZED",
    amountMinor: amount(charge.captured ? (charge.amount_captured ?? charge.amount) : charge.amount, charge.currency),
    currency: parseCurrency(charge.currency),
    method: charge.payment_method_details?.type ?? null,
    feeMinor: null,
    taxMinor: null,
    occurredAt,
  };
}

function details(type: string, object: unknown, occurredAt: string): Pick<NormalizedEvent, "eventType" | "payment" | "refund" | "settlement"> {
  const intent = INTENTS[type];
  if (intent) {
    const entity = validate(object, intentSchema);
    const [eventType, status] = intent;
    const value = status === "CAPTURED" ? (entity.amount_received ?? entity.amount) : entity.amount;
    return {
      eventType,
      payment: {
        gatewayPaymentId: entity.id, gatewayOrderId: null,
        orderRef: entity.metadata?.order_ref ?? entity.metadata?.order_id ?? null,
        status, amountMinor: amount(value, entity.currency), currency: parseCurrency(entity.currency),
        method: null, feeMinor: null, taxMinor: null, occurredAt,
      },
    };
  }
  if (type === "charge.succeeded" || type === "charge.captured" || type === "charge.failed") {
    const charge = validate(object, chargeSchema);
    const payment = normalizeCharge(charge, occurredAt);
    // The payment_intent.* event already announces this payment; do not announce it twice.
    if (charge.payment_intent) return { eventType: "other", payment };
    const eventType = payment.status === "FAILED" ? "payment.failed" : payment.status === "CAPTURED" ? "payment.captured" : "payment.authorized";
    return { eventType, payment };
  }
  if (REFUND_EVENTS.has(type)) {
    const refund = normalizeRefund(validate(object, refundSchema), occurredAt);
    return { eventType: refund.status === "PROCESSED" ? "refund.processed" : refund.status === "FAILED" ? "refund.failed" : "refund.pending", refund };
  }
  if (type === "payout.paid" || type === "payout.failed") {
    const payout = validate(object, payoutSchema);
    if (type === "payout.failed") return { eventType: "settlement.failed" };
    return {
      eventType: "settlement.processed",
      settlement: {
        gatewaySettlementId: payout.id, currency: parseCurrency(payout.currency),
        reportedNetMinor: amount(payout.amount, payout.currency), utr: null, settledAt: fromUnix(payout.arrival_date),
      },
    };
  }
  return { eventType: DISPUTES[type] ?? "other" };
}

function auth(credentials: Credentials) {
  if (!credentials.secretKey) throw new GatewayApiError("Add a restricted API key to use the Stripe API");
  return { authorization: `Bearer ${credentials.secretKey}` };
}

const listed = z.object({ id: z.string() }).loose();

async function* paginate<T extends z.ZodType<{ id: string }>>(path: string, query: Record<string, string>, credentials: Credentials, item: T): AsyncGenerator<z.infer<T>> {
  const schema = z.object({ data: z.array(listed), has_more: z.boolean() });
  let after: string | undefined;
  do {
    const search = new URLSearchParams({ ...query, limit: "100", ...(after && { starting_after: after }) });
    const page = await apiGet(`${API}${path}?${search}`, auth(credentials), schema);
    for (const entry of page.data) {
      const parsed = item.safeParse(entry);
      if (!parsed.success) throw new GatewayApiError(`Stripe returned an unexpected ${path} object`);
      yield parsed.data;
    }
    after = page.has_more ? page.data.at(-1)?.id : undefined;
  } while (after);
}

const range = (from: Date, to: Date) => ({
  "created[gte]": String(Math.floor(from.getTime() / 1000)),
  "created[lt]": String(Math.floor(to.getTime() / 1000)),
});

const balanceSchema = z.object({
  id: z.string(), type: z.string(), amount: z.number().int(), fee: z.number().int(), currency: z.string(),
  source: z.union([z.string(), z.object({ id: z.string(), payment_intent: text, charge: text })]).nullish(),
});

export const stripe: GatewayAdapter = {
  label: "Stripe",
  docsUrl: "https://docs.stripe.com/webhooks",
  signsBody: true,
  credentialFields: [
    { key: "webhookSecret", label: "Signing secret", help: "Shown on the webhook endpoint page. Starts with whsec_.", secret: true, required: true },
    { key: "secretKey", label: "Restricted API key", help: "Needed for API sync. Grant read access to charges, refunds, payouts and balance transactions only.", secret: true, required: false },
  ],
  verify({ rawBody, headers, now }, credentials) {
    const parts = (headers["stripe-signature"] ?? "").split(",").map((part) => part.trim().split("=", 2));
    const timestamp = parts.find(([key]) => key === "t")?.[1];
    if (!timestamp || !/^\d+$/.test(timestamp)) throw new SignatureError("Stripe-Signature header is missing or malformed");
    const signed = Buffer.concat([Buffer.from(`${timestamp}.`), rawBody]);
    const expected = hmacSha256(credentials.webhookSecret ?? "", signed).toString("hex");
    if (!parts.some(([key, value]) => key === "v1" && value && safeEqual(value, expected))) throw new SignatureError("Stripe-Signature does not match");
    if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) throw new SignatureError("Stripe-Signature timestamp is outside the 5 minute tolerance");
  },
  parse({ rawBody }) {
    const event = parseJson(rawBody, eventSchema);
    const occurredAt = fromUnix(event.created);
    return [{
      gatewayEventId: event.id,
      providerEventType: event.type,
      occurredAt,
      ...details(event.type, event.data.object, occurredAt),
    }];
  },
  async checkCredentials(credentials) {
    await apiGet(`${API}/charges?limit=1`, auth(credentials), z.object({ data: z.array(z.unknown()) }));
  },
  sync: {
    needs: ["secretKey"],
    async *payments({ credentials, from, to }) {
      for await (const charge of paginate("/charges", range(from, to), credentials, chargeSchema)) yield normalizeCharge(charge, fromUnix(charge.created));
    },
    async *refunds({ credentials, from, to }) {
      for await (const refund of paginate("/refunds", range(from, to), credentials, refundSchema.extend({ created: z.number() }))) yield normalizeRefund(refund, fromUnix(refund.created));
    },
    settlements: fetchSettlements,
  },
};

async function* fetchSettlements({ credentials, from, to }: SyncRequest): AsyncGenerator<SettlementReport> {
  for await (const payout of paginate("/payouts", { ...range(from, to), status: "paid" }, credentials, payoutSchema)) {
    const items = [];
    for await (const entry of paginate("/balance_transactions", { payout: payout.id, "expand[]": "data.source" }, credentials, balanceSchema)) {
      if (entry.type === "payout") continue;
      const source = typeof entry.source === "object" ? entry.source : null;
      const isPayment = entry.type === "charge" || entry.type === "payment";
      const isRefund = entry.type === "refund" || entry.type === "payment_refund";
      items.push({
        kind: isPayment ? "PAYMENT" as const : isRefund ? "REFUND" as const : "ADJUSTMENT" as const,
        gatewayRef: entry.id,
        gatewayPaymentId: source?.payment_intent ?? source?.charge ?? (isPayment ? (source?.id ?? null) : null),
        amountMinor: amount(entry.amount, entry.currency),
        feeMinor: amount(entry.fee, entry.currency),
        taxMinor: "0",
      });
    }
    yield {
      settlement: {
        gatewaySettlementId: payout.id, currency: parseCurrency(payout.currency),
        reportedNetMinor: amount(payout.amount, payout.currency), utr: null, settledAt: fromUnix(payout.arrival_date),
      },
      items,
    };
  }
}
