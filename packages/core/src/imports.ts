import type { ImportKind, OrderStatus } from "@paysync/database";
import { parse } from "csv-parse/sync";
import type { NormalizedPayment, NormalizedRefund } from "./events.js";
import type { SettlementReport } from "./gateways/types.js";
import { currencyExponent, decimalToMinor, MoneyError, parseCurrency } from "./money.js";
import { parseTimestamp } from "./time.js";

export const IMPORT_COLUMNS: Record<ImportKind, { required: string[]; optional: string[] }> = {
  ORDERS: { required: ["order_ref", "status", "amount", "currency", "created_at"], optional: ["payment_ref", "refunded_amount"] },
  PAYMENTS: { required: ["payment_id", "status", "amount", "currency", "created_at"], optional: ["order_id", "order_ref", "fee", "tax", "method"] },
  REFUNDS: { required: ["refund_id", "payment_id", "status", "amount", "currency", "created_at"], optional: [] },
  SETTLEMENTS: {
    required: ["settlement_id", "type", "reference", "amount", "currency", "settled_at"],
    optional: ["payment_id", "fee", "tax", "utr", "reported_net"],
  },
};
export const MAX_IMPORT_ROWS = 5_000;

export interface ImportedOrder {
  orderRef: string;
  paymentRef: string | null;
  status: OrderStatus;
  amountMinor: bigint;
  refundedMinor: bigint;
  currency: string;
  occurredAt: Date;
}

export type ParsedImport =
  | { kind: "ORDERS"; rows: ImportedOrder[] }
  | { kind: "PAYMENTS"; rows: NormalizedPayment[] }
  | { kind: "REFUNDS"; rows: NormalizedRefund[] }
  | { kind: "SETTLEMENTS"; rows: SettlementReport[] };

export interface ImportIssue { line: number; column: string; message: string }
/** `headers` is what the file calls its columns; `missing` is what still has to be mapped. */
export interface ImportResult { rowCount: number; issues: ImportIssue[]; data: ParsedImport; headers: string[]; missing: string[] }

type Row = Record<string, string>;
class CellError extends Error {
  constructor(readonly column: string, message: string) {
    super(message);
  }
}

function required(row: Row, column: string): string {
  const value = row[column];
  if (!value) throw new CellError(column, "is empty");
  return value;
}

function oneOf<T extends string>(row: Row, column: string, allowed: Record<string, T>): T {
  const value = allowed[required(row, column).toLowerCase()];
  if (!value) throw new CellError(column, `must be one of ${Object.keys(allowed).join(", ")}`);
  return value;
}

// 1,29,900.00 or 129,900.00. A comma anywhere else is refused, never guessed at.
const GROUPED = /^[+-]?(\d{1,2}(,\d{2})*|\d{1,3}(,\d{3})*),\d{3}(\.\d+)?$/;

function ungroup(value: string, currency: string): string {
  // In a three-decimal currency "1,299" could also be a decimal comma.
  const isClear = GROUPED.test(value) && (currencyExponent(currency) < 3 || value.includes("."));
  return isClear ? value.replaceAll(",", "") : value;
}

function amount(row: Row, column: string, currency: string, options: { signed?: boolean; optional?: boolean } = {}): bigint | null {
  if (options.optional && !row[column]) return null;
  try {
    const minor = decimalToMinor(ungroup(required(row, column), currency), currency);
    if (minor < 0n && !options.signed) throw new CellError(column, "must not be negative");
    return minor;
  } catch (error) {
    throw error instanceof MoneyError ? new CellError(column, error.message) : error;
  }
}

function currencyOf(row: Row): string {
  try {
    return parseCurrency(required(row, "currency"));
  } catch (error) {
    throw error instanceof MoneyError ? new CellError("currency", error.message) : error;
  }
}

const isIndia = (timeZone: string) => timeZone === "Asia/Kolkata" || timeZone === "Asia/Calcutta";

function timestamp(row: Row, column: string, timeZone: string): Date {
  let value = required(row, column);
  // 03/04/2026 is 3 April in India but 4 March in the US, so only Indian workspaces accept it.
  if (isIndia(timeZone)) value = value.replace(/^(\d{2})([/-])(\d{2})\2(\d{4})(?!\d)/, "$4-$3-$1");
  const date = parseTimestamp(value, timeZone);
  if (!date) throw new CellError(column, `must be an ISO date, such as 2026-01-31 or 2026-01-31T18:30:00+05:30${isIndia(timeZone) ? ", or 31/01/2026" : ""}`);
  return date;
}

const ORDER_STATUS = { pending: "PENDING", paid: "PAID", cancelled: "CANCELLED" } as const;
const PAYMENT_STATUS = { created: "CREATED", authorized: "AUTHORIZED", captured: "CAPTURED", failed: "FAILED" } as const;
const REFUND_STATUS = { pending: "PENDING", processed: "PROCESSED", failed: "FAILED" } as const;
const ITEM_KIND = { payment: "PAYMENT", refund: "REFUND", adjustment: "ADJUSTMENT", chargeback: "CHARGEBACK" } as const;

function readOrder(row: Row, timeZone: string): ImportedOrder {
  const currency = currencyOf(row);
  return {
    orderRef: required(row, "order_ref"), paymentRef: row.payment_ref || null, status: oneOf(row, "status", ORDER_STATUS),
    amountMinor: amount(row, "amount", currency)!, refundedMinor: amount(row, "refunded_amount", currency, { optional: true }) ?? 0n,
    currency, occurredAt: timestamp(row, "created_at", timeZone),
  };
}

function readPayment(row: Row, timeZone: string): NormalizedPayment {
  const currency = currencyOf(row);
  const fee = amount(row, "fee", currency, { optional: true });
  const tax = amount(row, "tax", currency, { optional: true });
  return {
    gatewayPaymentId: required(row, "payment_id"), gatewayOrderId: row.order_id || null, orderRef: row.order_ref || null,
    status: oneOf(row, "status", PAYMENT_STATUS), amountMinor: String(amount(row, "amount", currency)), currency, method: row.method || null,
    feeMinor: fee === null ? null : String(fee), taxMinor: fee === null ? null : String(tax ?? 0n),
    occurredAt: timestamp(row, "created_at", timeZone).toISOString(),
  };
}

function readRefund(row: Row, timeZone: string): NormalizedRefund {
  const currency = currencyOf(row);
  return {
    gatewayRefundId: required(row, "refund_id"), gatewayPaymentId: required(row, "payment_id"), status: oneOf(row, "status", REFUND_STATUS),
    amountMinor: String(amount(row, "amount", currency)), currency, occurredAt: timestamp(row, "created_at", timeZone).toISOString(),
  };
}

function addSettlementRow(reports: Map<string, SettlementReport>, row: Row, timeZone: string): void {
  const currency = currencyOf(row);
  const id = required(row, "settlement_id");
  const kind = oneOf(row, "type", ITEM_KIND);
  const given = amount(row, "amount", currency, { signed: true })!;
  const magnitude = given < 0n ? -given : given;
  if (kind === "PAYMENT" && given < 0n) throw new CellError("amount", "must not be negative for a payment");
  // Refunds and chargebacks always debit; an adjustment keeps the sign it was given.
  const signed = kind === "REFUND" || kind === "CHARGEBACK" ? -magnitude : given;
  const reported = amount(row, "reported_net", currency, { signed: true, optional: true });
  const report = reports.get(id) ?? {
    settlement: {
      gatewaySettlementId: id, currency, reportedNetMinor: reported === null ? null : String(reported),
      utr: row.utr || null, settledAt: timestamp(row, "settled_at", timeZone).toISOString(),
    },
    items: [],
  };
  if (report.settlement.currency !== currency) throw new CellError("currency", `differs from other rows of settlement ${id}`);
  const reference = required(row, "reference");
  if (report.items.some((item) => item.kind === kind && item.gatewayRef === reference)) throw new CellError("reference", `is repeated within settlement ${id}`);
  report.items.push({
    kind, gatewayRef: reference, gatewayPaymentId: row.payment_id || (kind === "PAYMENT" ? reference : null), amountMinor: String(signed),
    feeMinor: String(amount(row, "fee", currency, { signed: true, optional: true }) ?? 0n),
    taxMinor: String(amount(row, "tax", currency, { signed: true, optional: true }) ?? 0n),
  });
  reports.set(id, report);
}

function collect<T>(rows: Row[], issues: ImportIssue[], idColumn: string | null, read: (row: Row) => T): T[] {
  const seen = new Set<string>();
  const accepted: T[] = [];
  rows.forEach((row, index) => {
    // Line 1 is the header.
    const line = index + 2;
    try {
      const value = read(row);
      const id = idColumn ? row[idColumn]! : null;
      if (idColumn && id !== null) {
        if (seen.has(id)) throw new CellError(idColumn, `"${id}" appears more than once in this file`);
        seen.add(id);
      }
      accepted.push(value);
    } catch (error) {
      if (!(error instanceof CellError)) throw error;
      issues.push({ line, column: error.column, message: error.message });
    }
  });
  return accepted;
}

const invalidFile = (kind: ImportKind, message: string, headers: string[] = [], missing: string[] = []): ImportResult => ({
  rowCount: 0, issues: [{ line: 1, column: "file", message }], data: { kind, rows: [] }, headers, missing,
});

/** From a PaySync column to the header the file uses for it. */
export type ColumnMapping = Record<string, string>;

/** Unmapped headers keep their name, unless a mapped column has taken it. */
function mapHeader(kind: ImportKind, header: string[], mapping: ColumnMapping): string[] {
  const names = header.map((name) => name.trim().toLowerCase());
  const { required: needed, optional } = IMPORT_COLUMNS[kind];
  const targets = new Map<string, string>();
  for (const [column, source] of Object.entries(mapping)) {
    const from = source.trim().toLowerCase();
    if (![...needed, ...optional].includes(column)) throw new Error(`"${column}" is not a column of this import`);
    if (!names.includes(from)) throw new Error(`The file has no column "${source}"`);
    if (targets.has(from)) throw new Error(`"${source}" is used for two columns`);
    targets.set(from, column);
  }
  const taken = new Set(targets.values());
  return names.map((name, index) => {
    const isKnown = targets.has(name) || needed.includes(name) || optional.includes(name);
    if (isKnown && names.indexOf(name) !== index) throw new Error(`The column "${name}" appears more than once`);
    return targets.get(name) ?? (isKnown && !taken.has(name) ? name : `unused column ${index + 1}`);
  });
}

/** Reports every bad cell instead of stopping at the first, so a file can be fixed in one pass. */
export function parseImport(kind: ImportKind, csv: string, timeZone: string, mapping: ColumnMapping = {}): ImportResult {
  let rows: Row[];
  let headers: string[] = [];
  try {
    rows = parse(csv, {
      bom: true, trim: true, skip_empty_lines: true, max_record_size: 65_536, to: MAX_IMPORT_ROWS + 1,
      columns: (header: string[]) => {
        headers = header.map((name) => name.trim()).filter(Boolean);
        return mapHeader(kind, header, mapping);
      },
    }) as Row[];
  } catch (error) {
    return invalidFile(kind, error instanceof Error ? error.message : "The file is not valid CSV", headers);
  }
  const first = rows[0];
  if (!first) return invalidFile(kind, "The file has no data rows");
  if (rows.length > MAX_IMPORT_ROWS) return invalidFile(kind, `The file has more than ${MAX_IMPORT_ROWS} rows; split it`);
  const missing = IMPORT_COLUMNS[kind].required.filter((column) => !(column in first));
  if (missing.length > 0) return invalidFile(kind, `Missing columns: ${missing.join(", ")}`, headers, missing);

  const issues: ImportIssue[] = [];
  let data: ParsedImport;
  switch (kind) {
    case "ORDERS":
      data = { kind, rows: collect(rows, issues, "order_ref", (row) => readOrder(row, timeZone)) };
      break;
    case "PAYMENTS":
      data = { kind, rows: collect(rows, issues, "payment_id", (row) => readPayment(row, timeZone)) };
      break;
    case "REFUNDS":
      data = { kind, rows: collect(rows, issues, "refund_id", (row) => readRefund(row, timeZone)) };
      break;
    case "SETTLEMENTS": {
      const reports = new Map<string, SettlementReport>();
      collect(rows, issues, null, (row) => addSettlementRow(reports, row, timeZone));
      data = { kind, rows: [...reports.values()] };
      break;
    }
  }
  return { rowCount: rows.length, issues, data, headers, missing: [] };
}

/** Quotes a CSV cell and neutralises text a spreadsheet would run as a formula. */
export function csvCell(value: string | number | bigint | null): string {
  const raw = value === null ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) && !/^-?\d+(\.\d+)?$/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
