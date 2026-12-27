import { z } from "zod";
import { hmacSha256, safeEqual } from "../crypto.js";
import type { EventType, NormalizedEvent, NormalizedPayment, NormalizedRefund, NormalizedSettlementItem } from "../events.js";
import { decimalToMinor, parseCurrency } from "../money.js";
import {
  apiRequest, decimalText, derivedId, GatewayApiError, idText, parseJson, SignatureError, text, toIso, validate,
  type Credentials, type GatewayAdapter, type SettlementReport, type SyncRequest,
} from "./types.js";

const envelope = z.object({ type: z.string(), event_time: z.string(), data: z.record(z.string(), z.unknown()) });
const paymentData = z.object({
  order: z.object({ order_id: idText }),
  payment: z.object({
    cf_payment_id: idText, payment_status: z.string(), payment_amount: decimalText, payment_currency: z.string(), payment_group: text,
  }),
});
const refundEntity = z.object({
  cf_refund_id: idText, cf_payment_id: idText.nullish(), refund_amount: decimalText, refund_currency: z.string(), refund_status: z.string(),
});
const settlementData = z.object({
  settlement: z.object({ settlement_id: idText, amount_settled: decimalText.nullish(), utr: idText.nullish(), settled_on: text }),
});

const PAYMENTS: Record<string, [EventType, NormalizedPayment["status"]]> = {
  PAYMENT_SUCCESS_WEBHOOK: ["payment.captured", "CAPTURED"],
  PAYMENT_FAILED_WEBHOOK: ["payment.failed", "FAILED"],
  PAYMENT_USER_DROPPED_WEBHOOK: ["payment.failed", "FAILED"],
};
const DISPUTES: Record<string, EventType> = { DISPUTE_CREATED: "dispute.created", DISPUTE_UPDATED: "dispute.updated", DISPUTE_CLOSED: "dispute.closed" };

function refundOutcome(status: string): [EventType, NormalizedRefund["status"]] {
  if (status === "SUCCESS") return ["refund.processed", "PROCESSED"];
  return ["CANCELLED", "FAILED", "REJECTED"].includes(status) ? ["refund.failed", "FAILED"] : ["refund.pending", "PENDING"];
}

type Details = Pick<NormalizedEvent, "eventType" | "payment" | "refund" | "settlement"> & { key: string };

function details(type: string, data: unknown, occurredAt: string): Details {
  const paymentEvent = PAYMENTS[type];
  if (paymentEvent) {
    const { order, payment } = validate(data, paymentData);
    const currency = parseCurrency(payment.payment_currency);
    return {
      key: payment.cf_payment_id,
      eventType: paymentEvent[0],
      payment: {
        gatewayPaymentId: payment.cf_payment_id, gatewayOrderId: order.order_id, orderRef: order.order_id, status: paymentEvent[1],
        amountMinor: String(decimalToMinor(payment.payment_amount, currency)), currency, method: payment.payment_group,
        feeMinor: null, taxMinor: null, occurredAt,
      },
    };
  }
  if (type === "REFUND_STATUS_WEBHOOK" || type === "AUTO_REFUND_STATUS_WEBHOOK") {
    const parsed = validate(data, z.object({ refund: refundEntity.optional(), auto_refund: refundEntity.optional() })
      .refine((value) => value.refund ?? value.auto_refund, "no refund entity"));
    const refund = (parsed.refund ?? parsed.auto_refund)!;
    const [eventType, status] = refundOutcome(refund.refund_status);
    const currency = parseCurrency(refund.refund_currency);
    return {
      key: `${refund.cf_refund_id}:${refund.refund_status}`,
      eventType,
      refund: {
        gatewayRefundId: refund.cf_refund_id, gatewayPaymentId: refund.cf_payment_id ?? null, status,
        amountMinor: String(decimalToMinor(refund.refund_amount, currency)), currency, occurredAt,
      },
    };
  }
  if (type === "SETTLEMENT_SUCCESS") {
    const { settlement } = validate(data, settlementData);
    return {
      key: settlement.settlement_id,
      eventType: "settlement.processed",
      settlement: {
        gatewaySettlementId: settlement.settlement_id, currency: "INR",
        reportedNetMinor: settlement.amount_settled ? String(decimalToMinor(settlement.amount_settled, "INR")) : null,
        utr: settlement.utr ?? null, settledAt: settlement.settled_on ? toIso(settlement.settled_on) : occurredAt,
      },
    };
  }
  const failedSettlement = type === "SETTLEMENT_FAILED" || type === "SETTLEMENT_REVERSED";
  return { key: derivedId(JSON.stringify(data)), eventType: failedSettlement ? "settlement.failed" : (DISPUTES[type] ?? "other") };
}

const host = (live: boolean) => (live ? "https://api.cashfree.com" : "https://sandbox.cashfree.com");
const apiHeaders = (credentials: Credentials, version: string) => ({ "x-client-id": credentials.clientId ?? "", "x-client-secret": credentials.clientSecret ?? "", "x-api-version": version });

const eventDetails = z.object({
  event_id: idText, event_type: z.string(), event_amount: decimalText, event_currency: z.string(), sale_type: z.string(),
  event_service_charge: decimalText.nullish(), event_service_tax: decimalText.nullish(),
});
const paymentRow = z.object({
  event_details: eventDetails,
  order_details: z.object({ order_id: idText.nullish() }).nullish(),
  payment_details: z.object({
    cf_payment_id: idText.nullish(), payment_amount: decimalText.nullish(), payment_currency: text, payment_group: text, payment_time: text, status: text,
    payment_service_charge: decimalText.nullish(), payment_service_tax: decimalText.nullish(), charges_currency: text,
  }).nullish(),
});
const settlementRow = z.object({
  event_details: eventDetails,
  payment_details: z.object({ cf_payment_id: idText.nullish() }).nullish(),
  settlement_details: z.object({ cf_settlement_id: idText.nullish(), settlement_utr: text, settlement_date: text, amount_settled: decimalText.nullish() }).nullish(),
  refund_details: z.array(z.object({ refund_id: idText.nullish() })).nullish(),
});

const API_VERSION = "2026-01-01";
const PAGE = 1000;
async function* listReport<T extends z.ZodType>(path: string, filters: object, row: T, { credentials, live }: SyncRequest): AsyncGenerator<z.infer<T>> {
  const schema = z.object({ cursor: text, data: z.array(row) });
  let cursor: string | null = null;
  do {
    const page: { cursor: string | null; data: Array<z.infer<T>> } = await apiRequest(`${host(live)}/pg${path}`, apiHeaders(credentials, API_VERSION), schema, { pagination: { limit: PAGE, cursor }, filters });
    yield* page.data;
    // The end is not documented, so stop on a short page, a missing cursor or a repeated one.
    cursor = page.data.length < PAGE || page.cursor === cursor ? null : page.cursor;
  } while (cursor);
}
const isoSeconds = (date: Date) => `${date.toISOString().slice(0, 19)}Z`;

const PAYMENT_STATES: Record<string, NormalizedPayment["status"]> = { SUCCESS: "CAPTURED", FAILED: "FAILED", CANCELLED: "FAILED" };
const ITEM_KINDS: Record<string, NormalizedSettlementItem["kind"]> = { PAYMENT: "PAYMENT", REFUND: "REFUND", DISPUTE: "CHARGEBACK", CHARGEBACK: "CHARGEBACK" };

async function* fetchPayments(request: SyncRequest): AsyncGenerator<NormalizedPayment> {
  for await (const { event_details: event, order_details: order, payment_details: payment } of listReport("/recon", { start_date: isoSeconds(request.from), end_date: isoSeconds(request.to) }, paymentRow, request)) {
    if (event.event_type !== "PAYMENT" || !payment?.cf_payment_id || !payment.payment_amount || !payment.payment_currency || !payment.payment_time) continue;
    const currency = parseCurrency(payment.payment_currency);
    const charged = payment.payment_service_charge && (payment.charges_currency ?? currency) === currency ? payment.payment_service_charge : null;
    yield {
      gatewayPaymentId: payment.cf_payment_id, gatewayOrderId: order?.order_id ?? null, orderRef: order?.order_id ?? null,
      status: PAYMENT_STATES[payment.status ?? ""] ?? "CREATED", amountMinor: String(decimalToMinor(payment.payment_amount, currency)), currency, method: payment.payment_group,
      feeMinor: charged && String(decimalToMinor(charged, currency)), taxMinor: charged && String(decimalToMinor(payment.payment_service_tax ?? "0", currency)), occurredAt: toIso(payment.payment_time),
    };
  }
}

const refundRow = refundEntity.extend({ created_at: text, processed_at: text });

/** The report names refunds differently from webhooks, so it only tells which orders to ask about. The order's own list has the webhook's ID. */
async function* fetchRefunds(request: SyncRequest): AsyncGenerator<NormalizedRefund> {
  const orders = new Set<string>();
  for await (const { event_details: event, order_details: order } of listReport("/recon", { start_date: isoSeconds(request.from), end_date: isoSeconds(request.to) }, paymentRow, request)) {
    if (event.event_type === "REFUND" && order?.order_id) orders.add(order.order_id);
  }
  for (const orderId of orders) {
    for (const refund of await apiRequest(`${host(request.live)}/pg/orders/${encodeURIComponent(orderId)}/refunds`, apiHeaders(request.credentials, API_VERSION), z.array(refundRow))) {
      const currency = parseCurrency(refund.refund_currency);
      yield {
        gatewayRefundId: refund.cf_refund_id, gatewayPaymentId: refund.cf_payment_id ?? null, status: refundOutcome(refund.refund_status)[1],
        amountMinor: String(decimalToMinor(refund.refund_amount, currency)), currency, occurredAt: toIso(refund.processed_at ?? refund.created_at ?? request.to.toISOString()),
      };
    }
  }
}

async function* fetchSettlements(request: SyncRequest): AsyncGenerator<SettlementReport> {
  const reports = new Map<string, SettlementReport>();
  const filters = { start_date_processed_on: isoSeconds(request.from), end_date_processed_on: isoSeconds(request.to) };
  for await (const { event_details: event, payment_details: payment, settlement_details: settlement, refund_details: refunds } of listReport("/settlement/recon", filters, settlementRow, request)) {
    const id = settlement?.cf_settlement_id;
    if (!settlement || !id) continue;
    if (event.event_currency !== "INR") throw new GatewayApiError(`Cashfree settlement ${id} contains a ${event.event_currency} entry. Import this settlement from a file`);
    const report = reports.get(id) ?? {
      settlement: {
        gatewaySettlementId: id, currency: "INR", utr: settlement.settlement_utr, settledAt: settlement.settlement_date && toIso(settlement.settlement_date),
        reportedNetMinor: settlement.amount_settled ? String(decimalToMinor(settlement.amount_settled, "INR")) : null,
      },
      items: [],
    };
    reports.set(id, report);
    const kind = ITEM_KINDS[event.event_type] ?? "ADJUSTMENT";
    const paymentId = payment?.cf_payment_id ?? null;
    // Amounts are positive in both directions; sale_type says which way the money moved.
    const gross = decimalToMinor(event.event_amount, "INR");
    report.items.push({
      kind, gatewayPaymentId: paymentId, gatewayRef: (kind === "PAYMENT" ? paymentId : kind === "REFUND" ? refunds?.[0]?.refund_id : null) ?? event.event_id,
      amountMinor: String(event.sale_type === "DEBIT" ? -gross : gross),
      feeMinor: String(decimalToMinor(event.event_service_charge ?? "0", "INR")), taxMinor: String(decimalToMinor(event.event_service_tax ?? "0", "INR")),
    });
  }
  yield* reports.values();
}

export const cashfree: GatewayAdapter = {
  label: "Cashfree",
  docsUrl: "https://www.cashfree.com/docs/payments/online/webhooks/signature-verification",
  signsBody: true,
  credentialFields: [
    { key: "clientId", label: "App ID", help: "Payment Gateway x-client-id. Needed for API sync.", secret: false, required: false },
    { key: "clientSecret", label: "Secret key", help: "Payment Gateway x-client-secret. Cashfree signs webhooks with it.", secret: true, required: true },
  ],
  verify({ rawBody, headers }, credentials) {
    const signature = headers["x-webhook-signature"];
    const timestamp = headers["x-webhook-timestamp"];
    if (!signature || !timestamp) throw new SignatureError("Cashfree signature headers are missing");
    const expected = hmacSha256(credentials.clientSecret ?? "", Buffer.concat([Buffer.from(timestamp), rawBody])).toString("base64");
    if (!safeEqual(signature, expected)) throw new SignatureError("x-webhook-signature does not match");
  },
  parse({ rawBody }) {
    const body = parseJson(rawBody, envelope);
    const occurredAt = toIso(body.event_time);
    const { key, ...rest } = details(body.type, body.data, occurredAt);
    // The idempotency header is not covered by the signature, so the id comes from the body.
    return [{ gatewayEventId: derivedId(body.type, key, body.event_time), providerEventType: body.type, occurredAt, ...rest }];
  },
  async checkCredentials(credentials, live) {
    if (!credentials.clientId) throw new GatewayApiError("Add the App ID to check these credentials");
    // There is no ping endpoint. Good credentials give 404 for an unknown order, bad ones 401.
    const response = await fetch(`${host(live)}/pg/orders/paysync-credential-check`, {
      headers: apiHeaders(credentials, "2025-01-01"),
      redirect: "error", signal: AbortSignal.timeout(20_000),
    }).catch(() => { throw new GatewayApiError("The gateway API could not be reached"); });
    if (response.status === 401 || response.status === 403) throw new GatewayApiError("The gateway rejected these API credentials");
    if (response.status !== 404 && !response.ok) throw new GatewayApiError(`The gateway API returned HTTP ${response.status}`);
  },
  sync: { needs: ["clientId", "clientSecret"], payments: fetchPayments, refunds: fetchRefunds, settlements: fetchSettlements },
};
