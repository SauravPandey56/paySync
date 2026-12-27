import { createHash } from "node:crypto";
import { z } from "zod";
import { safeEqual } from "../crypto.js";
import type { EventType, NormalizedPayment, NormalizedRefund, NormalizedSettlementItem } from "../events.js";
import { decimalToMinor } from "../money.js";
import { parseTimestamp } from "../time.js";
import { apiGet, apiRequest, decimalText, derivedId, GatewayApiError, idText, PayloadError, SignatureError, text, type GatewayAdapter, type SettlementReport, type SyncRequest } from "./types.js";

/** PayU posts the same fields as a form or as JSON depending on the webhook settings. */
function readFields(rawBody: Buffer): Record<string, string> {
  const raw = rawBody.toString("utf8");
  if (!raw.trimStart().startsWith("{")) return Object.fromEntries(new URLSearchParams(raw));
  try {
    const json = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(json).map(([key, value]) => [key, value === null || typeof value === "object" ? "" : String(value)]));
  } catch {
    throw new PayloadError("Body is not valid JSON");
  }
}

function responseHash(fields: Record<string, string>, salt: string): string {
  const get = (key: string) => fields[key] ?? "";
  const parts = [
    salt, get("status"), "", "", "", "", "",
    get("udf5"), get("udf4"), get("udf3"), get("udf2"), get("udf1"),
    get("email"), get("firstname"), get("productinfo"), get("amount"), get("txnid"), get("key"),
  ];
  const charges = get("additionalCharges") || get("additional_charges");
  if (charges) parts.unshift(charges);
  return createHash("sha512").update(parts.join("|")).digest("hex");
}

const STATUS: Record<string, [EventType, NormalizedPayment["status"]]> = {
  success: ["payment.captured", "CAPTURED"],
  failure: ["payment.failed", "FAILED"],
};

const settlementSchema = z.object({
  settlementId: idText, settlementCompletedDate: text, settlementAmount: decimalText, utrNumber: idText.nullish(),
  transaction: z.array(z.object({
    action: z.string(), payuId: idText, requestId: idText.nullish(), transactionAmount: decimalText, transactionCurrency: text, settlementCurrency: text,
    totalProcessingFee: decimalText.nullish(), totalServiceTax: decimalText.nullish(),
  })),
});
const pageSchema = z.object({ status: z.number(), message: text, result: z.union([z.object({ totalCount: z.number(), data: z.array(settlementSchema) }), z.string()]).nullish() });

/** Kind of entry and which way the money moved. PayU sends amounts without a documented sign. */
const ACTIONS: Record<string, [NormalizedSettlementItem["kind"], 1n | -1n]> = {
  capture: ["PAYMENT", 1n], refund: ["REFUND", -1n], chargeback: ["CHARGEBACK", -1n], adj_debit: ["ADJUSTMENT", -1n], adj_credit: ["ADJUSTMENT", 1n],
};
const inr = (value: string | null | undefined) => decimalToMinor(value || "0", "INR");
const DAY = 86_400_000;
const PAGE = 1000;

async function* fetchSettlements({ credentials, live, from, to }: SyncRequest): AsyncGenerator<SettlementReport> {
  const reports = new Map<string, SettlementReport>();
  const indianDay = (time: number) => new Date(time + 5.5 * 3_600_000).toISOString().slice(0, 10);
  // PayU accepts at most 3 days per request.
  for (let start = from.getTime(); indianDay(start) <= indianDay(to.getTime()); start += 3 * DAY) {
    for (let page = 1; ; page += 1) {
      const query = new URLSearchParams({ dateFrom: indianDay(start), dateTo: indianDay(Math.min(start + 2 * DAY, to.getTime())), pageSize: String(PAGE), page: String(page) });
      const date = new Date().toUTCString();
      const signature = createHash("sha512").update(`|${date}|${credentials.salt}`).digest("hex");
      const headers = { date, authorization: `hmac username="${credentials.merchantKey}", algorithm="sha512", headers="date", signature="${signature}"` };
      const { status, message, result } = await apiGet(`${live ? "https://info.payu.in" : "https://apitest.payu.in"}/settlement/range?${query}`, headers, pageSchema);
      if (status !== 0 && /no data/i.test(message ?? "")) break;
      if (status !== 0 || !result || typeof result === "string") throw new GatewayApiError("PayU refused the settlement request. Check the merchant key and salt");
      for (const row of result.data) addSettlement(reports, row);
      if (result.data.length === 0 || page * PAGE >= result.totalCount) break;
    }
  }
  yield* reports.values();
}

function addSettlement(reports: Map<string, SettlementReport>, row: z.infer<typeof settlementSchema>): void {
  const settledAt = row.settlementCompletedDate && parseTimestamp(row.settlementCompletedDate.slice(0, 19), "Asia/Kolkata");
  const report = reports.get(row.settlementId) ?? {
    settlement: { gatewaySettlementId: row.settlementId, currency: "INR", reportedNetMinor: String(inr(row.settlementAmount)), utr: row.utrNumber ?? null, settledAt: settledAt ? settledAt.toISOString() : null },
    items: [],
  };
  reports.set(row.settlementId, report);
  for (const entry of row.transaction) {
    const action = ACTIONS[entry.action.toLowerCase()];
    // Guessing the direction of money would corrupt the ledger, so an unknown entry stops the sync.
    if (!action || [entry.transactionCurrency, entry.settlementCurrency].some((currency) => currency && currency !== "INR")) {
      throw new GatewayApiError(`PayU settlement ${row.settlementId} has an entry PaySync cannot read (${entry.action}). Import this settlement from a file`);
    }
    const [kind, direction] = action;
    const amount = inr(entry.transactionAmount);
    report.items.push({
      kind, gatewayRef: kind === "PAYMENT" ? entry.payuId : (entry.requestId ?? entry.payuId), gatewayPaymentId: kind === "ADJUSTMENT" ? null : entry.payuId,
      amountMinor: String((amount < 0n ? -amount : amount) * direction), feeMinor: String(inr(entry.totalProcessingFee)), taxMinor: String(inr(entry.totalServiceTax)),
    });
  }
}

const actionsSchema = z.object({
  status: z.coerce.number(),
  transaction_details: z.record(z.string(), z.union([z.string(), z.record(z.string(), z.object({ request_id: idText, amt: decimalText, action: z.string(), status: z.string() }))])).nullish(),
});
const REFUND_STATUS: Record<string, NormalizedRefund["status"]> = { success: "PROCESSED", failure: "FAILED", failed: "FAILED" };

/**
 * PayU cannot list refunds by date, and does not sign its refund callback. A settlement says which
 * payments had a refund deducted, and the status call for each payment gives that refund's details.
 */
async function* fetchRefunds(request: SyncRequest): AsyncGenerator<NormalizedRefund> {
  const refunded = new Map<string, string>();
  for await (const { settlement, items } of fetchSettlements(request)) {
    for (const item of items) if (item.kind === "REFUND" && item.gatewayPaymentId) refunded.set(item.gatewayPaymentId, settlement.settledAt ?? request.to.toISOString());
  }
  const { merchantKey = "", salt = "" } = request.credentials;
  const command = "check_action_status";
  for (const [payuId, occurredAt] of refunded) {
    const form = new URLSearchParams({ key: merchantKey, command, var1: payuId, var2: "payuid", hash: createHash("sha512").update([merchantKey, command, payuId, salt].join("|")).digest("hex") });
    const url = request.live ? "https://info.payu.in/merchant/postservice.php?form=2" : "https://test.payu.in/merchant/postservice?form=2";
    const { status, transaction_details: details } = await apiRequest(url, {}, actionsSchema, form);
    const actions = details?.[payuId];
    if (status !== 1 || !actions || typeof actions === "string") throw new GatewayApiError(`PayU did not return the refunds of payment ${payuId}`);
    for (const entry of Object.values(actions)) {
      if (entry.action.toLowerCase() !== "refund") continue;
      yield { gatewayRefundId: entry.request_id, gatewayPaymentId: payuId, status: REFUND_STATUS[entry.status.toLowerCase()] ?? "PENDING", amountMinor: String(inr(entry.amt)), currency: "INR", occurredAt };
    }
  }
}

export const payu: GatewayAdapter = {
  label: "PayU",
  docsUrl: "https://docs.payu.in/docs/hashing-request-and-response",
  signsBody: true,
  credentialFields: [
    { key: "merchantKey", label: "Merchant key", help: "From the PayU dashboard.", secret: false, required: true },
    { key: "salt", label: "Salt", help: "Verifies the response hash and signs settlement requests. PaySync never sends it anywhere.", secret: true, required: true },
  ],
  sync: { needs: ["merchantKey", "salt"], refunds: fetchRefunds, settlements: fetchSettlements },
  verify({ rawBody }, credentials) {
    const fields = readFields(rawBody);
    if (fields.key !== credentials.merchantKey) throw new SignatureError("PayU merchant key does not match");
    if (!fields.hash || !safeEqual(fields.hash.toLowerCase(), responseHash(fields, credentials.salt ?? ""))) throw new SignatureError("PayU response hash does not match");
  },
  parse({ rawBody, now }) {
    const fields = readFields(rawBody);
    const { mihpayid, txnid, status = "", amount } = fields;
    if (!mihpayid || !txnid || !amount) throw new PayloadError("PayU payload is missing mihpayid, txnid or amount");
    // Only hashed fields decide the outcome. PayU sends no trusted timestamp, so receipt time is used.
    const outcome = STATUS[status.toLowerCase()];
    const occurredAt = now.toISOString();
    return [{
      gatewayEventId: derivedId(txnid, mihpayid, status),
      providerEventType: `payment.${status || "unknown"}`,
      eventType: outcome?.[0] ?? "other",
      occurredAt,
      ...(outcome && {
        payment: {
          gatewayPaymentId: mihpayid, gatewayOrderId: txnid, orderRef: txnid, status: outcome[1],
          amountMinor: String(decimalToMinor(amount, "INR")), currency: "INR", method: fields.mode || null,
          feeMinor: null, taxMinor: null, occurredAt,
        },
      }),
    }];
  },
};
