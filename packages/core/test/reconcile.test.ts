import { describe, expect, it } from "vitest";
import { reconcile, type OrderRow, type PaymentRow, type ReconcileInput, type SettlementRow } from "../src/index.js";

const day = (n: number) => new Date(Date.UTC(2026, 9, n, 12));
const order = (over: Partial<OrderRow> = {}): OrderRow => ({ orderRef: "A-1", paymentRef: "pay_1", status: "PAID", amountMinor: 100_000n, refundedMinor: 0n, currency: "INR", occurredAt: day(5), ...over });
const payment = (over: Partial<PaymentRow> = {}): PaymentRow => ({
  connectionId: "c1", gatewayPaymentId: "pay_1", gatewayOrderId: null, orderRef: null, status: "CAPTURED", amountMinor: 100_000n, refundedMinor: 0n,
  feeMinor: 2000n, taxMinor: 360n, currency: "INR", occurredAt: day(5), ...over,
});
type Item = SettlementRow["items"][number];
const item = (over: Partial<Item> = {}): Item => ({ kind: "PAYMENT", gatewayRef: "pay_1", gatewayPaymentId: "pay_1", amountMinor: 100_000n, feeMinor: 2000n, taxMinor: 360n, netMinor: 97_640n, ...over });
const settlement = (over: Partial<SettlementRow> = {}): SettlementRow => ({ connectionId: "c1", gatewaySettlementId: "setl_1", currency: "INR", reportedNetMinor: 97_640n, settledAt: day(7), items: [item()], ...over });
const run = (over: Partial<ReconcileInput>) => reconcile({ orders: [], payments: [], settlements: [], periodStart: new Date("2026-10-01"), periodEnd: new Date("2026-11-01"), settlementLagDays: 3, now: day(30), ...over });
const statuses = (over: Partial<ReconcileInput>) => run(over).map((finding) => finding.status);

describe("reconcile", () => {
  it("matches a paid, settled order", () => {
    const [finding, ...rest] = run({ orders: [order()], payments: [payment()], settlements: [settlement()] });
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({ status: "MATCHED", matchedBy: "gateway payment ID", settlementRef: "setl_1" });
  });
  it("links by order reference when there is no payment ID", () => {
    expect(run({ orders: [order({ paymentRef: null })], payments: [payment({ orderRef: "A-1" })] })[0]).toMatchObject({ status: "MATCHED", matchedBy: "order reference" });
  });
  it("never pairs records on amount alone", () => {
    expect(statuses({ orders: [order({ paymentRef: null })], payments: [payment()] }).sort()).toEqual(["MISSING_GATEWAY_RECORD", "MISSING_INTERNAL_RECORD"]);
  });
  it("finds the missed-webhook case", () => {
    const [finding] = run({ orders: [order({ status: "PENDING" })], payments: [payment()] });
    expect(finding?.status).toBe("STATUS_MISMATCH");
    expect(finding?.explanation).toMatch(/webhook was probably missed/);
  });
  it("explains amount differences exactly", () => {
    const [finding] = run({ orders: [order()], payments: [payment({ amountMinor: 99_999n })] });
    expect(finding).toMatchObject({ status: "AMOUNT_MISMATCH", expectedMinor: 100_000n, actualMinor: 99_999n });
    expect(finding?.explanation).toContain("INR 0.01 less");
  });
  it("does not compare amounts across currencies", () => {
    expect(statuses({ orders: [order()], payments: [payment({ currency: "USD" })] })).toEqual(["CURRENCY_MISMATCH"]);
  });
  it("compares partial refunds", () => {
    expect(statuses({ orders: [order({ refundedMinor: 2500n })], payments: [payment({ refundedMinor: 2500n })] })).toEqual(["MATCHED"]);
    expect(statuses({ orders: [order()], payments: [payment({ refundedMinor: 2500n })] })).toEqual(["REFUND_MISMATCH"]);
  });
  it("flags double charges, unless the extra one was refunded", () => {
    const second = payment({ gatewayPaymentId: "pay_2", orderRef: "A-1" });
    const orders = [order({ paymentRef: null })];
    expect(statuses({ orders, payments: [payment({ orderRef: "A-1" }), second] })).toEqual(["DUPLICATE_RECORD"]);
    expect(statuses({ orders, payments: [payment({ orderRef: "A-1" }), { ...second, refundedMinor: 100_000n }] })).toEqual(["MATCHED"]);
  });
  it("flags two orders claiming one payment", () => {
    expect(statuses({ orders: [order(), order({ orderRef: "A-2" })], payments: [payment()] })).toEqual(["MATCHED", "DUPLICATE_RECORD"]);
  });
  it("checks fees, settled amounts and split settlements", () => {
    const base = { orders: [order()], payments: [payment()] };
    expect(statuses({ ...base, settlements: [settlement({ reportedNetMinor: 97_140n, items: [item({ feeMinor: 2500n, netMinor: 97_140n })] })] })).toEqual(["FEE_MISMATCH"]);
    expect(statuses({ ...base, settlements: [settlement({ reportedNetMinor: 87_640n, items: [item({ amountMinor: 90_000n, netMinor: 87_640n })] })] })).toEqual(["SETTLEMENT_MISMATCH"]);
    const half = item({ amountMinor: 50_000n, feeMinor: 1000n, taxMinor: 180n, netMinor: 48_820n });
    expect(statuses({ ...base, settlements: [settlement({ reportedNetMinor: 48_820n, items: [half] }), settlement({ gatewaySettlementId: "setl_2", reportedNetMinor: 48_820n, items: [half] })] })).toEqual(["MATCHED"]);
  });
  it("does not compare a payment with a settlement in another currency", () => {
    const converted = settlement({ currency: "EUR", reportedNetMinor: 4_390n, items: [item({ amountMinor: 4_480n, feeMinor: 90n, taxMinor: 0n, netMinor: 4_390n })] });
    expect(statuses({ orders: [order()], payments: [payment()], settlements: [converted] })).toEqual(["MATCHED"]);
  });
  it("checks the payout against its entries", () => {
    const [, finding] = run({ orders: [order()], payments: [payment()], settlements: [settlement({ reportedNetMinor: 97_000n })] });
    expect(finding).toMatchObject({ status: "SETTLEMENT_MISMATCH", expectedMinor: 97_640n, actualMinor: 97_000n });
  });
  it("reports unsettled payments only after the allowed wait, and only where settlements exist", () => {
    const late = payment({ gatewayPaymentId: "pay_2" });
    const orders = [order(), order({ orderRef: "A-2", paymentRef: "pay_2" })];
    const payments = [payment(), late];
    expect(statuses({ orders, payments, settlements: [settlement()] })).toEqual(["MATCHED", "SETTLEMENT_MISMATCH"]);
    expect(statuses({ orders, payments, settlements: [settlement()], now: day(6) })).toEqual(["MATCHED", "MATCHED"]);
    expect(statuses({ orders, payments })).toEqual(["MATCHED", "MATCHED"]);
  });
  it("ignores records wholly outside the period but matches across its edge", () => {
    expect(statuses({ orders: [order({ occurredAt: new Date("2026-09-20") })] })).toEqual([]);
    expect(statuses({ orders: [order({ occurredAt: new Date("2026-09-30T23:59:00Z") })], payments: [payment({ occurredAt: new Date("2026-10-01T00:01:00Z") })] })).toEqual(["MATCHED"]);
  });
  it("ignores unpaid orders and failed payments", () => {
    expect(statuses({ orders: [order({ status: "PENDING", paymentRef: null })], payments: [payment({ status: "FAILED" })] })).toEqual([]);
  });
});
