import { currencyExponent } from "@paysync/core/money";

/** Amounts arrive as integers in minor units, or as strings when too large for a JS number. */
export type Minor = number | string;

export function money(minor: Minor | null | undefined, currency: string | null): string {
  if (minor === null || minor === undefined || !currency) return "—";
  // Not Intl's own digits: it hides the minor unit of some currencies, such as IDR, and would show 100 times the amount.
  const digits = currencyExponent(currency);
  const format = new Intl.NumberFormat("en-IN", { style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: digits, maximumFractionDigits: digits });
  const value = BigInt(minor);
  const text = (value < 0n ? -value : value).toString().padStart(digits + 1, "0");
  const decimal = digits === 0 ? text : `${text.slice(0, -digits)}.${text.slice(-digits)}`;
  // Intl accepts decimal strings and keeps them exact, so no float is involved.
  return format.format(`${value < 0n ? "-" : ""}${decimal}` as Intl.StringNumericLiteral);
}

export const count = (value: number) => value.toLocaleString("en-IN");
export const percent = (part: number, whole: number) => (whole === 0 ? null : `${(Math.floor((part / whole) * 1000) / 10).toString()}%`);

export function dateTime(value: string | null | undefined, zone?: string): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", ...(zone && { timeZone: zone }) }).format(new Date(value));
}
export const date = (value: string, zone?: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", ...(zone && { timeZone: zone }) }).format(new Date(value));

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [["day", 86_400], ["hour", 3600], ["minute", 60]];
export function ago(value: string | null): string {
  if (!value) return "Never";
  const seconds = (new Date(value).getTime() - Date.now()) / 1000;
  const [unit, size] = UNITS.find(([, length]) => Math.abs(seconds) >= length) ?? (["second", 1] as const);
  if (unit === "second") return seconds > 0 ? "in a moment" : "just now";
  return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(Math.round(seconds / size), unit);
}

export const sentence = (value: string) => { const text = value.replaceAll("_", " ").toLowerCase(); return text.charAt(0).toUpperCase() + text.slice(1); };
export const PROVIDER_LABELS: Record<string, string> = { RAZORPAY: "Razorpay", STRIPE: "Stripe", CASHFREE: "Cashfree", PAYPAL: "PayPal", PAYU: "PayU", PHONEPE: "PhonePe", ADYEN: "Adyen" };
export const providerLabel = (provider: string) => PROVIDER_LABELS[provider] ?? provider;
export const EVENT_TYPES = [
  "payment.authorized", "payment.captured", "payment.failed", "refund.pending", "refund.processed", "refund.failed",
  "settlement.processed", "settlement.failed", "dispute.created", "dispute.updated", "dispute.closed", "other",
];

/** Runs store an exclusive end, so the last day shown is the one before it. */
export const period = (run: { periodStart: string; periodEnd: string }, zone: string) => `${date(run.periodStart, zone)} to ${date(new Date(new Date(run.periodEnd).getTime() - 1).toISOString(), zone)}`;
