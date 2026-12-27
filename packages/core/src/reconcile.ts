import type { OrderStatus, PaymentStatus, ReconciliationStatus, SettlementItemKind } from "@paysync/database";
import { formatMoney } from "./money.js";

export interface OrderRow {
  orderRef: string; paymentRef: string | null; status: OrderStatus;
  amountMinor: bigint; refundedMinor: bigint; currency: string; occurredAt: Date;
}
export interface PaymentRow {
  connectionId: string; gatewayPaymentId: string; gatewayOrderId: string | null; orderRef: string | null; status: PaymentStatus;
  amountMinor: bigint; refundedMinor: bigint; feeMinor: bigint | null; taxMinor: bigint | null; currency: string; occurredAt: Date;
}
export interface SettlementRow {
  connectionId: string; gatewaySettlementId: string; currency: string; reportedNetMinor: bigint | null; settledAt: Date | null;
  items: Array<{ kind: SettlementItemKind; gatewayRef: string; gatewayPaymentId: string | null; amountMinor: bigint; feeMinor: bigint; taxMinor: bigint; netMinor: bigint }>;
}
export interface ReconcileInput {
  orders: OrderRow[];
  payments: PaymentRow[];
  settlements: SettlementRow[];
  periodStart: Date;
  periodEnd: Date;
  /** Days a captured payment may wait before a missing settlement is reported. */
  settlementLagDays: number;
  now: Date;
}
export interface Finding {
  status: ReconciliationStatus; orderRef: string | null; gatewayPaymentId: string | null; settlementRef: string | null;
  currency: string | null; expectedMinor: bigint | null; actualMinor: bigint | null; matchedBy: string | null; explanation: string;
}

type Discrepancy = Pick<Finding, "status" | "expectedMinor" | "actualMinor" | "explanation"> & { settlementRef?: string };

function groupBy<T>(rows: T[], key: (row: T) => string | null): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const value = key(row);
    if (value === null) continue;
    const group = groups.get(value);
    if (group) group.push(row);
    else groups.set(value, [row]);
  }
  return groups;
}

const paymentKey = (connectionId: string, gatewayPaymentId: string) => `${connectionId}|${gatewayPaymentId}`;

/**
 * Compares internal orders, gateway payments and settlements.
 *
 * Records are linked by identifiers only, never by amount: two customers paying
 * the same price on the same day is normal, and pairing them would hide a real
 * discrepancy behind a false match.
 */
export function reconcile(input: ReconcileInput): Finding[] {
  const inPeriod = (date: Date) => date >= input.periodStart && date < input.periodEnd;
  const findings: Finding[] = [];
  const byPaymentId = groupBy(input.payments, (payment) => payment.gatewayPaymentId);
  const byGatewayOrder = groupBy(input.payments, (payment) => payment.gatewayOrderId);
  const byOrderRef = groupBy(input.payments, (payment) => payment.orderRef);
  const settlementItems = new Map<string, Array<SettlementRow["items"][number] & { settlementRef: string; currency: string }>>();
  const settledConnections = new Set<string>();
  for (const settlement of input.settlements) {
    if (settlement.items.length > 0) settledConnections.add(settlement.connectionId);
    for (const item of settlement.items) {
      if (item.kind !== "PAYMENT" || !item.gatewayPaymentId) continue;
      const key = paymentKey(settlement.connectionId, item.gatewayPaymentId);
      const list = settlementItems.get(key) ?? [];
      list.push({ ...item, settlementRef: settlement.gatewaySettlementId, currency: settlement.currency });
      settlementItems.set(key, list);
    }
  }

  function findPayments(order: OrderRow): { payments: PaymentRow[]; matchedBy: string } | null {
    const attempts: Array<[string, PaymentRow[] | undefined]> = [
      ["gateway payment ID", order.paymentRef ? byPaymentId.get(order.paymentRef) : undefined],
      ["gateway order ID", order.paymentRef ? byGatewayOrder.get(order.paymentRef) : undefined],
      ["order reference", byOrderRef.get(order.orderRef)],
      ["gateway order ID", byGatewayOrder.get(order.orderRef)],
    ];
    for (const [matchedBy, payments] of attempts) if (payments) return { payments, matchedBy };
    return null;
  }

  function settlementDiscrepancies(payment: PaymentRow): Discrepancy[] {
    if (payment.status !== "CAPTURED" || !settledConnections.has(payment.connectionId)) return [];
    const items = settlementItems.get(paymentKey(payment.connectionId, payment.gatewayPaymentId)) ?? [];
    const first = items[0];
    if (!first) {
      const waitedDays = Math.floor((input.now.getTime() - payment.occurredAt.getTime()) / 86_400_000);
      if (waitedDays <= input.settlementLagDays) return [];
      return [{
        status: "SETTLEMENT_MISMATCH", expectedMinor: payment.amountMinor, actualMinor: 0n,
        explanation: `Captured ${waitedDays} days ago but not in any settlement. The allowed wait is ${input.settlementLagDays} days.`,
      }];
    }
    // Paid out in another currency. Without the exchange rate used, the amounts cannot be compared.
    if (items.some((item) => item.currency !== payment.currency)) return [];
    const result: Discrepancy[] = [];
    const settled = items.reduce((sum, item) => sum + item.amountMinor, 0n);
    if (settled !== payment.amountMinor) {
      result.push({
        status: "SETTLEMENT_MISMATCH", expectedMinor: payment.amountMinor, actualMinor: settled, settlementRef: first.settlementRef,
        explanation: `The gateway captured ${formatMoney(payment.amountMinor, payment.currency)} but settled ${formatMoney(settled, payment.currency)} across ${items.length} settlement ${items.length === 1 ? "entry" : "entries"}.`,
      });
    }
    if (payment.feeMinor !== null) {
      const quoted = payment.feeMinor + (payment.taxMinor ?? 0n);
      const charged = items.reduce((sum, item) => sum + item.feeMinor + item.taxMinor, 0n);
      if (quoted !== charged) {
        result.push({
          status: "FEE_MISMATCH", expectedMinor: quoted, actualMinor: charged, settlementRef: first.settlementRef,
          explanation: `The payment reported a fee of ${formatMoney(quoted, payment.currency)} including tax, but the settlement deducted ${formatMoney(charged, payment.currency)}.`,
        });
      }
    }
    return result;
  }

  function compare(order: OrderRow, payment: PaymentRow): Discrepancy[] {
    if (order.currency !== payment.currency) {
      return [{
        status: "CURRENCY_MISMATCH", expectedMinor: order.amountMinor, actualMinor: payment.amountMinor,
        explanation: `The order is in ${order.currency} but the gateway collected ${payment.currency}. Amounts were not compared.`,
      }];
    }
    const result: Discrepancy[] = [];
    if (order.amountMinor !== payment.amountMinor) {
      const difference = payment.amountMinor - order.amountMinor;
      result.push({
        status: "AMOUNT_MISMATCH", expectedMinor: order.amountMinor, actualMinor: payment.amountMinor,
        explanation: `The order is for ${formatMoney(order.amountMinor, order.currency)} but the gateway collected ${formatMoney(payment.amountMinor, order.currency)}, ${formatMoney(difference < 0n ? -difference : difference, order.currency)} ${difference < 0n ? "less" : "more"}.`,
      });
    }
    if (order.status !== "PAID" && payment.refundedMinor < payment.amountMinor) {
      result.push({
        status: "STATUS_MISMATCH", expectedMinor: 0n, actualMinor: payment.amountMinor,
        explanation: `The gateway captured this payment but the order is still marked ${order.status.toLowerCase()}. A webhook was probably missed.`,
      });
    }
    if (order.refundedMinor !== payment.refundedMinor) {
      result.push({
        status: "REFUND_MISMATCH", expectedMinor: order.refundedMinor, actualMinor: payment.refundedMinor,
        explanation: `Your records show ${formatMoney(order.refundedMinor, order.currency)} refunded; the gateway shows ${formatMoney(payment.refundedMinor, order.currency)}.`,
      });
    }
    return result;
  }

  const claimed = new Map<PaymentRow, OrderRow>();
  for (const order of input.orders) {
    const match = findPayments(order);
    const captured = match?.payments.filter((payment) => payment.status === "CAPTURED") ?? [];
    const base = { orderRef: order.orderRef, currency: order.currency, settlementRef: null };
    const payment = captured[0];
    if (!payment) {
      if (order.status === "PAID" && inPeriod(order.occurredAt)) {
        const latest = match?.payments[0];
        findings.push({
          ...base, status: "MISSING_GATEWAY_RECORD", gatewayPaymentId: latest?.gatewayPaymentId ?? null, matchedBy: latest ? match.matchedBy : null,
          expectedMinor: order.amountMinor, actualMinor: 0n,
          explanation: latest
            ? `The order is marked paid but the gateway payment is ${latest.status.toLowerCase()}, not captured.`
            : "The order is marked paid but no gateway payment carries its payment or order reference.",
        });
      }
      continue;
    }
    const alreadyClaimed = claimed.get(payment);
    for (const item of captured) if (!claimed.has(item)) claimed.set(item, order);
    if (!inPeriod(order.occurredAt) && !inPeriod(payment.occurredAt)) continue;

    const discrepancies: Discrepancy[] = [];
    if (alreadyClaimed) {
      discrepancies.push({
        status: "DUPLICATE_RECORD", expectedMinor: order.amountMinor, actualMinor: 0n,
        explanation: `Payment ${payment.gatewayPaymentId} is already matched to order ${alreadyClaimed.orderRef}. Two orders reference one payment.`,
      });
    } else {
      // A second capture that was refunded in full is already resolved.
      const live = captured.filter((item) => item.refundedMinor < item.amountMinor);
      if (live.length > 1) {
        discrepancies.push({
          status: "DUPLICATE_RECORD", expectedMinor: order.amountMinor, actualMinor: live.reduce((sum, item) => sum + item.amountMinor, 0n),
          explanation: `The gateway captured ${live.length} payments for this order: ${live.map((item) => item.gatewayPaymentId).join(", ")}. The customer may have been charged twice.`,
        });
      }
      const primary = live[0] ?? payment;
      discrepancies.push(...compare(order, primary), ...captured.flatMap(settlementDiscrepancies));
    }
    const link = { ...base, gatewayPaymentId: payment.gatewayPaymentId, matchedBy: match!.matchedBy };
    if (discrepancies.length === 0) {
      findings.push({
        ...link, status: "MATCHED", expectedMinor: order.amountMinor, actualMinor: payment.amountMinor,
        settlementRef: settlementItems.get(paymentKey(payment.connectionId, payment.gatewayPaymentId))?.[0]?.settlementRef ?? null,
        explanation: `Matched by ${match!.matchedBy}. Amount, currency and refunds agree.`,
      });
    }
    for (const item of discrepancies) findings.push({ ...link, ...item });
  }

  for (const payment of input.payments) {
    if (payment.status !== "CAPTURED" || claimed.has(payment) || !inPeriod(payment.occurredAt)) continue;
    const link = { orderRef: payment.orderRef, gatewayPaymentId: payment.gatewayPaymentId, settlementRef: null, currency: payment.currency, matchedBy: null };
    findings.push({
      ...link, status: "MISSING_INTERNAL_RECORD", expectedMinor: 0n, actualMinor: payment.amountMinor,
      explanation: `The gateway captured ${formatMoney(payment.amountMinor, payment.currency)} but no order carries this payment ID, gateway order ID or order reference.`,
    });
    for (const item of settlementDiscrepancies(payment)) findings.push({ ...link, ...item });
  }

  const knownPayments = new Set(input.payments.map((payment) => paymentKey(payment.connectionId, payment.gatewayPaymentId)));
  for (const settlement of input.settlements) {
    if (!settlement.settledAt || !inPeriod(settlement.settledAt) || settlement.items.length === 0) continue;
    const link = { orderRef: null, settlementRef: settlement.gatewaySettlementId, currency: settlement.currency, matchedBy: null };
    const net = settlement.items.reduce((sum, item) => sum + item.netMinor, 0n);
    if (settlement.reportedNetMinor !== null && net !== settlement.reportedNetMinor) {
      findings.push({
        ...link, status: "SETTLEMENT_MISMATCH", gatewayPaymentId: null, expectedMinor: net, actualMinor: settlement.reportedNetMinor,
        explanation: `The entries net to ${formatMoney(net, settlement.currency)} after fees and tax, but the gateway reported a payout of ${formatMoney(settlement.reportedNetMinor, settlement.currency)}.`,
      });
    }
    for (const item of settlement.items) {
      if (item.kind !== "PAYMENT" || !item.gatewayPaymentId || knownPayments.has(paymentKey(settlement.connectionId, item.gatewayPaymentId))) continue;
      findings.push({
        ...link, status: "SETTLEMENT_MISMATCH", gatewayPaymentId: item.gatewayPaymentId, expectedMinor: 0n, actualMinor: item.amountMinor,
        explanation: "This settlement includes a payment PaySync has no record of. Import or sync payments for the period, then run again.",
      });
    }
  }
  return findings;
}
