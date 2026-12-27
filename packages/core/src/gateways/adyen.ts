import { parse } from "csv-parse/sync";
import { z } from "zod";
import { hmacSha256, safeEqual } from "../crypto.js";
import type { NormalizedEvent, NormalizedSettlementItem } from "../events.js";
import { currencyExponent, decimalToMinor, parseCurrency, rescaleMinor } from "../money.js";
import { basicAuth, downloadText, GatewayApiError, parseJson, SignatureError, text, toIso, type Credentials, type GatewayAdapter, type SettlementReport, type SyncRequest } from "./types.js";

// Adyen's currency table deviates from ISO 4217 for these codes and says its own table leads.
const EXPONENT_OVERRIDES: Record<string, number> = { CLP: 2, CVE: 0, IDR: 0, ISK: 2 };

const itemSchema = z.object({
  additionalData: z.object({ hmacSignature: text }).nullish(),
  amount: z.object({ value: z.number().int(), currency: z.string() }),
  pspReference: z.string(),
  originalReference: text,
  merchantAccountCode: z.string(),
  merchantReference: text,
  eventCode: z.string(),
  eventDate: z.string(),
  paymentMethod: text,
  reason: text,
  success: z.union([z.string(), z.boolean()]).transform(String),
});
const schema = z.object({ notificationItems: z.array(z.object({ NotificationRequestItem: itemSchema })).min(1).max(100) });
type Item = z.infer<typeof itemSchema>;

export function adyenSigningString(item: Item): string {
  return [
    item.pspReference, item.originalReference ?? "", item.merchantAccountCode, item.merchantReference ?? "",
    item.amount.value, item.amount.currency, item.eventCode, item.success,
  ].join(":");
}

const readItems = (rawBody: Buffer) => parseJson(rawBody, schema).notificationItems.map((entry) => entry.NotificationRequestItem);

function normalize(item: Item, credentials: Credentials): NormalizedEvent {
  const occurredAt = toIso(item.eventDate);
  const base = { gatewayEventId: `${item.eventCode}:${item.pspReference}`, providerEventType: item.eventCode, occurredAt };
  const succeeded = item.success === "true";
  const money = () => {
    const currency = parseCurrency(item.amount.currency);
    return { currency, amountMinor: String(rescaleMinor(BigInt(item.amount.value), EXPONENT_OVERRIDES[currency] ?? currencyExponent(currency), currency)) };
  };
  const payment = (id: string, status: "AUTHORIZED" | "CAPTURED" | "FAILED") => ({
    gatewayPaymentId: id, gatewayOrderId: null, orderRef: item.merchantReference, status, ...money(),
    method: item.paymentMethod, feeMinor: null, taxMinor: null, occurredAt,
  });
  const original = item.originalReference;

  switch (item.eventCode) {
    case "AUTHORISATION": {
      if (!succeeded) return { ...base, eventType: "payment.failed", payment: payment(item.pspReference, "FAILED") };
      // With automatic capture Adyen sends no CAPTURE event, so authorisation is final.
      const captured = credentials.captureMode !== "manual";
      return { ...base, eventType: captured ? "payment.captured" : "payment.authorized", payment: payment(item.pspReference, captured ? "CAPTURED" : "AUTHORIZED") };
    }
    case "CAPTURE":
      if (!succeeded || !original) return { ...base, eventType: "other" };
      return { ...base, eventType: "payment.captured", payment: payment(original, "CAPTURED") };
    case "CANCELLATION":
      if (!succeeded || !original) return { ...base, eventType: "other" };
      return { ...base, eventType: "payment.failed", payment: payment(original, "FAILED") };
    case "REFUND":
    case "REFUND_FAILED": {
      const processed = succeeded && item.eventCode === "REFUND";
      return {
        ...base,
        eventType: processed ? "refund.processed" : "refund.failed",
        refund: { gatewayRefundId: item.pspReference, gatewayPaymentId: original, status: processed ? "PROCESSED" : "FAILED", ...money(), occurredAt },
      };
    }
    case "NOTIFICATION_OF_CHARGEBACK":
    case "CHARGEBACK":
      return { ...base, eventType: "dispute.created" };
    case "CHARGEBACK_REVERSED":
      return { ...base, eventType: "dispute.closed" };
    case "SECOND_CHARGEBACK":
      return { ...base, eventType: "dispute.updated" };
    case "REPORT_AVAILABLE":
      return { ...base, eventType: "other", ...(item.reason && isReportUrl(item.reason, item.pspReference) && { report: { name: item.pspReference, url: item.reason } }) };
    default:
      return { ...base, eventType: "other" };
  }
}

/**
 * Adyen does not include `reason`, which holds the download address, in the signature. The file name
 * is signed, so the address must end in it, and the password is only ever sent to Adyen itself.
 */
function isReportUrl(value: string, name: string): boolean {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.protocol === "https:" && url.port === "" && url.username === "" && url.hostname.endsWith(".adyen.com") && decodeURIComponent(url.pathname.split("/").at(-1) ?? "") === name;
}

const MAX_REPORT_BYTES = 50 * 1_048_576;
const ITEM_KINDS: Record<string, NormalizedSettlementItem["kind"]> = {
  Settled: "PAYMENT", SettledInstallment: "PAYMENT", Refunded: "REFUND", RefundedInstallment: "REFUND",
  Chargeback: "CHARGEBACK", SecondChargeback: "CHARGEBACK", ChargebackReversed: "CHARGEBACK",
};
const COLUMNS = [
  "Merchant Account", "Psp Reference", "Type", "Modification Reference", "Gross Currency", "Gross Debit (GC)", "Gross Credit (GC)", "Net Currency", "Net Debit (NC)", "Net Credit (NC)",
  "Commission (NC)", "Markup (NC)", "Scheme Fees (NC)", "Interchange (NC)", "Batch Number",
] as const;
type Row = Record<(typeof COLUMNS)[number], string>;

/** One settlement per merchant account, batch and currency. */
export function readAdyenSettlements(csv: string, name: string, availableAt: string): SettlementReport[] {
  const refuse = (why: string) => new GatewayApiError(`Adyen report ${name} ${why}. Import this settlement from a file`);
  let rows: Row[];
  try {
    rows = parse(csv, { columns: true, bom: true, skip_empty_lines: true, trim: true, relax_column_count: true });
  } catch {
    throw refuse("is not valid CSV");
  }
  if (rows[0] && COLUMNS.some((column) => rows[0]![column] === undefined)) throw refuse("does not have the standard columns");
  const reports = new Map<string, SettlementReport>();
  for (const [index, row] of rows.entries()) {
    const currency = parseCurrency(row["Net Currency"]);
    const money = (column: keyof Row, unit = currency) => decimalToMinor(row[column] || "0", unit);
    const net = money("Net Credit (NC)") - money("Net Debit (NC)");
    const id = `${row["Merchant Account"]}:${row["Batch Number"]}:${currency}`;
    const report = reports.get(id) ?? { settlement: { gatewaySettlementId: id, currency, reportedNetMinor: null, utr: null, settledAt: availableAt }, items: [] };
    reports.set(id, report);
    if (row.Type === "MerchantPayout") {
      // The payout leaves the batch, so it is a debit there and the amount the merchant receives.
      report.settlement.reportedNetMinor = String(BigInt(report.settlement.reportedNetMinor ?? "0") - net);
      report.settlement.utr ??= /TX\w+XT/.exec(row["Modification Reference"])?.[0] ?? null;
      continue;
    }
    const kind = ITEM_KINDS[row.Type] ?? "ADJUSTMENT";
    const fee = money("Commission (NC)") + money("Markup (NC)") + money("Scheme Fees (NC)") + money("Interchange (NC)");
    const amount = kind === "ADJUSTMENT" ? net : net + fee;
    // Adyen states no formula. Where gross and net share a currency, the gross proves the fees were read the right way.
    if (kind !== "ADJUSTMENT" && row["Gross Currency"] === currency && amount !== money("Gross Credit (GC)") - money("Gross Debit (GC)")) throw refuse(`has fees that do not add up on line ${index + 2}`);
    report.items.push({
      kind, gatewayPaymentId: kind === "ADJUSTMENT" ? null : row["Psp Reference"] || null,
      gatewayRef: `${row.Type}:${row["Modification Reference"] || row["Psp Reference"]}${kind === "ADJUSTMENT" ? `:${index}` : ""}`,
      amountMinor: String(amount), feeMinor: String(kind === "ADJUSTMENT" ? 0n : fee), taxMinor: "0",
    });
  }
  return [...reports.values()];
}

async function* fetchSettlements({ credentials, reports }: SyncRequest): AsyncGenerator<SettlementReport> {
  // Only the report of one whole batch: the daily variant holds the same entries, which would be counted twice.
  for (const { name, url, availableAt } of reports) {
    if (!name.startsWith("settlement_detail_report_batch_") || !isReportUrl(url, name)) continue;
    yield* readAdyenSettlements(await downloadText(url, basicAuth(credentials.reportUser ?? "", credentials.reportPassword ?? ""), MAX_REPORT_BYTES), name, availableAt);
  }
}

export const adyen: GatewayAdapter = {
  label: "Adyen",
  docsUrl: "https://docs.adyen.com/development-resources/webhooks/secure-webhooks/verify-hmac-signatures",
  signsBody: true,
  credentialFields: [
    { key: "hmacKey", label: "HMAC key", help: "Generated on the standard webhook in the Customer Area. 64 hex characters.", secret: true, required: true },
    { key: "captureMode", label: "Capture mode", help: "Match your merchant account. Automatic treats a successful authorisation as captured.", secret: false, required: true, options: ["automatic", "manual"] },
    { key: "reportUser", label: "Report user", help: "For settlement sync. The user name of an API credential of type Report user, with the Merchant Report Download role.", secret: false, required: false },
    { key: "reportPassword", label: "Report user password", help: "The Basic Auth password of the report user.", secret: true, required: false },
  ],
  sync: { needs: ["reportUser", "reportPassword"], settlements: fetchSettlements },
  verify({ rawBody }, credentials) {
    const key = Buffer.from(credentials.hmacKey ?? "", "hex");
    if (key.length === 0) throw new SignatureError("The stored Adyen HMAC key is not valid hex");
    // Items are signed one by one; every one must verify.
    for (const item of readItems(rawBody)) {
      const expected = hmacSha256(key, adyenSigningString(item)).toString("base64");
      const received = item.additionalData?.hmacSignature;
      if (!received || !safeEqual(received, expected)) throw new SignatureError("Adyen hmacSignature does not match");
    }
  },
  parse({ rawBody }, credentials) {
    return readItems(rawBody).map((item) => normalize(item, credentials));
  },
};
