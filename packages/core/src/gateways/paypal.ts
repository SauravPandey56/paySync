import { createVerify, X509Certificate } from "node:crypto";
import { crc32 } from "node:zlib";
import { z } from "zod";
import type { EventType, NormalizedEvent, NormalizedPayment, NormalizedRefund } from "../events.js";
import { safeRequest } from "../http.js";
import { decimalToMinor, parseCurrency } from "../money.js";
import { apiGet, apiRequest, basicAuth, GatewayApiError, parseJson, SignatureError, text, toIso, validate, type Credentials, type GatewayAdapter, type SyncRequest } from "./types.js";

const CERT_HOSTS = new Set(["api.paypal.com", "api.sandbox.paypal.com"]);
const certCache = new Map<string, X509Certificate>();

/** The cert URL comes from the request, so only PayPal's own hosts may supply the key. */
async function loadCertificate(certUrl: string): Promise<X509Certificate> {
  const url = URL.canParse(certUrl) ? new URL(certUrl) : null;
  if (!url || url.protocol !== "https:" || url.port || !CERT_HOSTS.has(url.hostname) || !url.pathname.startsWith("/v1/notifications/certs/")) {
    throw new SignatureError("PayPal certificate URL is not a PayPal address");
  }
  const cached = certCache.get(url.href);
  if (cached) return cached;
  const response = await safeRequest({ url: url.href, method: "GET", timeoutMs: 5000, maxResponseBytes: 32_768, allowPrivate: false });
  if (response.status !== 200) throw new Error(`PayPal certificate download returned HTTP ${response.status}`);
  const certificate = new X509Certificate(response.body);
  if (certCache.size >= 20) certCache.clear();
  certCache.set(url.href, certificate);
  return certificate;
}

const money = z.object({ value: z.string(), currency_code: z.string() });
const resourceSchema = z.object({
  id: z.string(),
  amount: money,
  invoice_id: text,
  custom_id: text,
  seller_receivable_breakdown: z.object({ paypal_fee: money.nullish() }).nullish(),
  supplementary_data: z.object({ related_ids: z.object({ order_id: text }).nullish() }).nullish(),
  links: z.array(z.object({ rel: z.string(), href: z.string() })).nullish(),
});
const eventSchema = z.object({ id: z.string(), event_type: z.string(), create_time: z.string(), resource: z.record(z.string(), z.unknown()) });

const CAPTURES: Record<string, [EventType, NormalizedPayment["status"]]> = {
  "PAYMENT.CAPTURE.COMPLETED": ["payment.captured", "CAPTURED"],
  "PAYMENT.CAPTURE.PENDING": ["payment.authorized", "AUTHORIZED"],
  "PAYMENT.CAPTURE.DENIED": ["payment.failed", "FAILED"],
  "PAYMENT.CAPTURE.DECLINED": ["payment.failed", "FAILED"],
};
const REFUNDS: Record<string, [EventType, NormalizedRefund["status"]]> = {
  "PAYMENT.CAPTURE.REFUNDED": ["refund.processed", "PROCESSED"],
  "PAYMENT.REFUND.PENDING": ["refund.pending", "PENDING"],
  "PAYMENT.REFUND.FAILED": ["refund.failed", "FAILED"],
};
const DISPUTES: Record<string, EventType> = {
  "CUSTOMER.DISPUTE.CREATED": "dispute.created",
  "CUSTOMER.DISPUTE.UPDATED": "dispute.updated",
  "CUSTOMER.DISPUTE.RESOLVED": "dispute.closed",
};

type Resource = z.infer<typeof resourceSchema>;
const amountOf = ({ value, currency_code }: Resource["amount"]) => {
  const currency = parseCurrency(currency_code);
  return { amountMinor: String(decimalToMinor(value, currency)), currency };
};

function toPayment(entity: Resource, status: NormalizedPayment["status"], occurredAt: string): NormalizedPayment {
  const paid = amountOf(entity.amount);
  const fee = entity.seller_receivable_breakdown?.paypal_fee;
  const feeMinor = fee?.currency_code === paid.currency ? amountOf(fee).amountMinor : null;
  return {
    gatewayPaymentId: entity.id, gatewayOrderId: entity.supplementary_data?.related_ids?.order_id ?? null, orderRef: entity.invoice_id ?? entity.custom_id,
    status, ...paid, method: "paypal", feeMinor, taxMinor: feeMinor && "0", occurredAt,
  };
}

function toRefund(entity: Resource, status: NormalizedRefund["status"], occurredAt: string): NormalizedRefund {
  const captureId = entity.links?.map((link) => /\/captures\/([^/]+)$/.exec(link.href)?.[1]).find(Boolean) ?? null;
  return { gatewayRefundId: entity.id, gatewayPaymentId: captureId, status, ...amountOf(entity.amount), occurredAt };
}

function details(type: string, resource: unknown, occurredAt: string): Pick<NormalizedEvent, "eventType" | "payment" | "refund"> {
  const capture = CAPTURES[type];
  const refund = REFUNDS[type];
  if (!capture && !refund) return { eventType: DISPUTES[type] ?? "other" };
  const entity = validate(resource, resourceSchema);
  return refund ? { eventType: refund[0], refund: toRefund(entity, refund[1], occurredAt) } : { eventType: capture![0], payment: toPayment(entity, capture![1], occurredAt) };
}

const API_HOST = (live: boolean) => (live ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com");
async function bearer({ clientId, clientSecret }: Credentials, live: boolean): Promise<Record<string, string>> {
  if (!clientId || !clientSecret) throw new GatewayApiError("Add the client ID and secret first");
  const { access_token } = await apiRequest(`${API_HOST(live)}/v1/oauth2/token`, basicAuth(clientId, clientSecret), z.object({ access_token: z.string() }), new URLSearchParams({ grant_type: "client_credentials" }));
  return { authorization: `Bearer ${access_token}` };
}

const DAY = 86_400_000;
const searchSchema = z.object({
  total_pages: z.number().nullish(),
  transaction_details: z.array(z.object({ transaction_info: z.object({ transaction_id: text, transaction_event_code: text }) })).nullish(),
});
const statedSchema = resourceSchema.extend({ status: z.string(), create_time: z.string() });
const CAPTURE_STATES: Record<string, NormalizedPayment["status"]> = { COMPLETED: "CAPTURED", PARTIALLY_REFUNDED: "CAPTURED", REFUNDED: "CAPTURED", PENDING: "AUTHORIZED", DECLINED: "FAILED", FAILED: "FAILED" };
const REFUND_STATES: Record<string, NormalizedRefund["status"]> = { COMPLETED: "PROCESSED", PENDING: "PENDING", FAILED: "FAILED", CANCELLED: "FAILED" };

/**
 * PayPal's transaction search documents neither the sign of its amounts nor how its IDs relate to
 * webhooks, so it only names candidates. The Payments API then returns the same record a webhook
 * carries, or 404 for a transaction that is not a capture or refund of the merchant's.
 */
async function* findRecords({ credentials, live, from, to }: SyncRequest, code: RegExp, resource: "captures" | "refunds"): AsyncGenerator<z.infer<typeof statedSchema>> {
  const headers = await bearer(credentials, live);
  const ids = new Set<string>();
  for (let start = from.getTime(); start < to.getTime(); start += 31 * DAY) {
    const range = { start_date: new Date(start).toISOString(), end_date: new Date(Math.min(start + 31 * DAY, to.getTime())).toISOString() };
    for (let page = 1, pages = 1; page <= pages; page += 1) {
      const found = await apiGet(`${API_HOST(live)}/v1/reporting/transactions?${new URLSearchParams({ ...range, page_size: "500", page: String(page) })}`, headers, searchSchema);
      pages = found.total_pages ?? 1;
      for (const { transaction_info: { transaction_id: id, transaction_event_code: event } } of found.transaction_details ?? []) if (id && event && code.test(event)) ids.add(id);
    }
  }
  for (const id of ids) {
    try {
      yield await apiGet(`${API_HOST(live)}/v2/payments/${resource}/${encodeURIComponent(id)}`, headers, statedSchema);
    } catch (error) {
      if (!(error instanceof GatewayApiError && error.status === 404)) throw error;
    }
  }
}
async function* fetchPayments(request: SyncRequest): AsyncGenerator<NormalizedPayment> {
  for await (const entity of findRecords(request, /^T00/, "captures")) yield toPayment(entity, CAPTURE_STATES[entity.status] ?? "CREATED", toIso(entity.create_time));
}
async function* fetchRefunds(request: SyncRequest): AsyncGenerator<NormalizedRefund> {
  for await (const entity of findRecords(request, /^T1107$/, "refunds")) yield toRefund(entity, REFUND_STATES[entity.status] ?? "PENDING", toIso(entity.create_time));
}

export function createPaypalAdapter(getCertificate: (url: string) => Promise<X509Certificate>): GatewayAdapter {
  return {
    label: "PayPal",
    docsUrl: "https://developer.paypal.com/api/rest/webhooks/rest/",
    signsBody: true,
    credentialFields: [
      { key: "webhookId", label: "Webhook ID", help: "Shown beside the webhook in your PayPal app settings. It is part of the signed message.", secret: false, required: true },
      { key: "clientId", label: "Client ID", help: "For API sync. Turn on Transaction search for this app in PayPal.", secret: false, required: false },
      { key: "clientSecret", label: "Client secret", help: "For API sync.", secret: true, required: false },
    ],
    async verify({ rawBody, headers, now }, credentials) {
      const id = headers["paypal-transmission-id"];
      const time = headers["paypal-transmission-time"];
      const signature = headers["paypal-transmission-sig"];
      const certUrl = headers["paypal-cert-url"];
      if (!id || !time || !signature || !certUrl) throw new SignatureError("PayPal signature headers are missing");
      const certificate = await getCertificate(certUrl);
      if (now < new Date(certificate.validFrom) || now > new Date(certificate.validTo)) throw new SignatureError("PayPal certificate is not currently valid");
      const message = `${id}|${time}|${credentials.webhookId}|${crc32(rawBody)}`;
      if (!createVerify("SHA256").update(message).verify(certificate.publicKey, signature, "base64")) throw new SignatureError("paypal-transmission-sig does not match");
    },
    parse({ rawBody }) {
      const event = parseJson(rawBody, eventSchema);
      const occurredAt = toIso(event.create_time);
      return [{ gatewayEventId: event.id, providerEventType: event.event_type, occurredAt, ...details(event.event_type, event.resource, occurredAt) }];
    },
    sync: { needs: ["clientId", "clientSecret"], payments: fetchPayments, refunds: fetchRefunds },
    async checkCredentials(credentials, live) {
      await bearer(credentials, live);
    },
  };
}

export const paypal = createPaypalAdapter(loadCertificate);
