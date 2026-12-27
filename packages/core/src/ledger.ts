import { Prisma, type PaymentStatus, type Provider, type Tx } from "@paysync/database";
import type { NormalizedPayment, NormalizedRefund, NormalizedSettlement, NormalizedSettlementItem } from "./events.js";

export interface LedgerContext {
  tenantId: string;
  connectionId: string;
  provider: Provider;
  sourceType: "WEBHOOK" | "IMPORT" | "SYNC" | "API";
  sourceId: string;
}

export type Outcome = "created" | "updated" | "unchanged";

const big = (value: string | null) => (value === null ? null : BigInt(value));

/** Snapshot for the append-only trail. Integers become strings so JSON keeps them exact. */
function snapshot(row: object): Prisma.InputJsonObject {
  return JSON.parse(JSON.stringify(row, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value))) as Prisma.InputJsonObject;
}

interface Change { id: string; before: object | null; after: object }

export async function recordFinancialChanges(
  tx: Tx, context: Pick<LedgerContext, "tenantId" | "sourceType" | "sourceId">, entityType: string, changes: Change[],
): Promise<void> {
  if (changes.length === 0) return;
  await tx.financialRecord.createMany({
    data: changes.map(({ id, before, after }) => ({
      tenantId: context.tenantId, sourceType: context.sourceType, sourceId: context.sourceId,
      entityType, entityId: id, after: snapshot(after), ...(before && { before: snapshot(before) }),
    })),
  });
}

/**
 * Serialises work on the same payments until the transaction ends. A row lock is not
 * enough: a payment and its refund arriving together cannot see each other's new rows.
 * Keys are locked in one sorted statement so two batches cannot deadlock.
 */
async function lockPayments(tx: Tx, connectionId: string, gatewayPaymentIds: string[]): Promise<void> {
  if (gatewayPaymentIds.length === 0) return;
  const keys = gatewayPaymentIds.map((id) => `${connectionId}:${id}`);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(k) FROM (SELECT DISTINCT hashtextextended(t, 0) AS k FROM unnest(${keys}::text[]) AS t ORDER BY k) AS locks`;
}

/**
 * Whether an incoming status supersedes the stored one. Captured is final:
 * a late "authorized" or "failed" event must not undo money that moved.
 */
export function supersedes(current: { status: PaymentStatus; statusAt: Date }, next: { status: PaymentStatus; statusAt: Date }): boolean {
  if (current.status === next.status || current.status === "CAPTURED") return false;
  if (next.status === "CAPTURED") return true;
  if (next.status === "CREATED") return false;
  if (current.status === "CREATED") return true;
  return next.statusAt > current.statusAt;
}

/** Sets each payment's refunded total from its processed refunds. Callers must hold the payment locks. */
async function refreshRefundTotals(tx: Tx, connectionId: string, gatewayPaymentIds: string[]): Promise<Change[]> {
  const totals = await tx.refund.groupBy({
    by: ["gatewayPaymentId", "currency"], where: { connectionId, gatewayPaymentId: { in: gatewayPaymentIds }, status: "PROCESSED" }, _sum: { amountMinor: true },
  });
  const totalOf = new Map(totals.map((row) => [`${row.gatewayPaymentId}:${row.currency}`, row._sum.amountMinor ?? 0n]));
  const payments = await tx.payment.findMany({ where: { connectionId, gatewayPaymentId: { in: gatewayPaymentIds } } });
  const changes: Change[] = [];
  for (const payment of payments) {
    const refundedMinor = totalOf.get(`${payment.gatewayPaymentId}:${payment.currency}`) ?? 0n;
    if (refundedMinor === payment.refundedMinor) continue;
    changes.push({ id: payment.id, before: payment, after: await tx.payment.update({ where: { id: payment.id }, data: { refundedMinor } }) });
  }
  return changes;
}

export async function applyPayments(tx: Tx, context: LedgerContext, payments: NormalizedPayment[]): Promise<Outcome[]> {
  const { tenantId, connectionId, provider } = context;
  await lockPayments(tx, connectionId, payments.map((payment) => payment.gatewayPaymentId));
  const inserted = await tx.payment.createManyAndReturn({
    skipDuplicates: true,
    data: payments.map((payment) => {
      const occurredAt = new Date(payment.occurredAt);
      return {
        tenantId, connectionId, provider, gatewayPaymentId: payment.gatewayPaymentId, gatewayOrderId: payment.gatewayOrderId,
        orderRef: payment.orderRef, status: payment.status, amountMinor: BigInt(payment.amountMinor), currency: payment.currency,
        method: payment.method, feeMinor: big(payment.feeMinor), taxMinor: big(payment.taxMinor), statusAt: occurredAt, occurredAt,
      };
    }),
  });
  // A refund event may have arrived before its payment.
  const refunded = await refreshRefundTotals(tx, connectionId, inserted.map((row) => row.gatewayPaymentId));
  await recordFinancialChanges(tx, context, "PAYMENT", [...inserted.map((row) => ({ id: row.id, before: null, after: row })), ...refunded]);

  const fresh = new Set(inserted.map((row) => row.gatewayPaymentId));
  const outcomes: Outcome[] = [];
  for (const payment of payments) outcomes.push(fresh.delete(payment.gatewayPaymentId) ? "created" : await mergePayment(tx, context, payment));
  return outcomes;
}

async function mergePayment(tx: Tx, context: LedgerContext, payment: NormalizedPayment): Promise<Outcome> {
  const where = { connectionId_gatewayPaymentId: { connectionId: context.connectionId, gatewayPaymentId: payment.gatewayPaymentId } };
  const occurredAt = new Date(payment.occurredAt);
  const current = await tx.payment.findUniqueOrThrow({ where });

  const change: Prisma.PaymentUpdateInput = {};
  if (supersedes(current, { status: payment.status, statusAt: occurredAt })) {
    change.status = payment.status;
    change.statusAt = occurredAt;
    // Partial capture can settle for less than was authorised.
    if (payment.currency === current.currency && BigInt(payment.amountMinor) !== current.amountMinor) change.amountMinor = BigInt(payment.amountMinor);
  }
  // Later sources may add detail but never replace what is already known.
  if (current.gatewayOrderId === null && payment.gatewayOrderId !== null) change.gatewayOrderId = payment.gatewayOrderId;
  if (current.orderRef === null && payment.orderRef !== null) change.orderRef = payment.orderRef;
  if (current.method === null && payment.method !== null) change.method = payment.method;
  if (current.feeMinor === null && payment.feeMinor !== null) {
    change.feeMinor = big(payment.feeMinor);
    change.taxMinor = big(payment.taxMinor);
  }
  if (Object.keys(change).length === 0) return "unchanged";
  const updated = await tx.payment.update({ where, data: change });
  await recordFinancialChanges(tx, context, "PAYMENT", [{ id: updated.id, before: current, after: updated }]);
  return "updated";
}

export async function applyRefunds(tx: Tx, context: LedgerContext, refunds: NormalizedRefund[]): Promise<Outcome[]> {
  const { tenantId, connectionId, provider } = context;
  const paymentIds = [...new Set(refunds.flatMap((refund) => refund.gatewayPaymentId ?? []))];
  await lockPayments(tx, connectionId, paymentIds);
  const inserted = await tx.refund.createManyAndReturn({
    skipDuplicates: true,
    data: refunds.map((refund) => {
      const occurredAt = new Date(refund.occurredAt);
      return {
        tenantId, connectionId, provider, gatewayRefundId: refund.gatewayRefundId, gatewayPaymentId: refund.gatewayPaymentId,
        status: refund.status, amountMinor: BigInt(refund.amountMinor), currency: refund.currency, statusAt: occurredAt, occurredAt,
      };
    }),
  });
  await recordFinancialChanges(tx, context, "REFUND", inserted.map((row) => ({ id: row.id, before: null, after: row })));

  const fresh = new Set(inserted.map((row) => row.gatewayRefundId));
  const touched = new Set(paymentIds);
  const outcomes: Outcome[] = [];
  for (const refund of refunds) {
    if (fresh.delete(refund.gatewayRefundId)) {
      outcomes.push("created");
      continue;
    }
    const occurredAt = new Date(refund.occurredAt);
    await tx.$queryRaw`SELECT 1 FROM "Refund" WHERE "connectionId" = ${connectionId}::uuid AND "gatewayRefundId" = ${refund.gatewayRefundId} FOR UPDATE`;
    const current = await tx.refund.findUniqueOrThrow({ where: { connectionId_gatewayRefundId: { connectionId, gatewayRefundId: refund.gatewayRefundId } } });
    if (current.status === refund.status || refund.status === "PENDING" || (current.status !== "PENDING" && occurredAt <= current.statusAt)) {
      outcomes.push("unchanged");
      continue;
    }
    const updated = await tx.refund.update({ where: { id: current.id }, data: { status: refund.status, statusAt: occurredAt } });
    await recordFinancialChanges(tx, context, "REFUND", [{ id: current.id, before: current, after: updated }]);
    if (current.gatewayPaymentId && !touched.has(current.gatewayPaymentId)) {
      await lockPayments(tx, connectionId, [current.gatewayPaymentId]);
      touched.add(current.gatewayPaymentId);
    }
    outcomes.push("updated");
  }
  if (outcomes.some((outcome) => outcome !== "unchanged")) {
    await recordFinancialChanges(tx, context, "PAYMENT", await refreshRefundTotals(tx, connectionId, [...touched]));
  }
  return outcomes;
}

export async function applySettlement(
  tx: Tx, context: LedgerContext, settlement: NormalizedSettlement, items: NormalizedSettlementItem[] = [],
): Promise<Outcome> {
  const { tenantId, connectionId, provider } = context;
  const where = { connectionId_gatewaySettlementId: { connectionId, gatewaySettlementId: settlement.gatewaySettlementId } };
  const inserted = await tx.settlement.createMany({
    skipDuplicates: true,
    data: {
      tenantId, connectionId, provider, gatewaySettlementId: settlement.gatewaySettlementId, currency: settlement.currency,
      reportedNetMinor: big(settlement.reportedNetMinor), utr: settlement.utr, settledAt: settlement.settledAt && new Date(settlement.settledAt),
    },
  });
  await tx.$queryRaw`SELECT 1 FROM "Settlement" WHERE "connectionId" = ${connectionId}::uuid AND "gatewaySettlementId" = ${settlement.gatewaySettlementId} FOR UPDATE`;
  const current = await tx.settlement.findUniqueOrThrow({ where });
  let outcome: Outcome = inserted.count === 1 ? "created" : "unchanged";
  if (outcome === "created") {
    await recordFinancialChanges(tx, context, "SETTLEMENT", [{ id: current.id, before: null, after: current }]);
  } else {
    const change: Prisma.SettlementUpdateInput = {};
    if (current.reportedNetMinor === null && settlement.reportedNetMinor !== null) change.reportedNetMinor = big(settlement.reportedNetMinor);
    if (current.utr === null && settlement.utr !== null) change.utr = settlement.utr;
    if (current.settledAt === null && settlement.settledAt !== null) change.settledAt = new Date(settlement.settledAt);
    if (Object.keys(change).length > 0) {
      const updated = await tx.settlement.update({ where, data: change });
      await recordFinancialChanges(tx, context, "SETTLEMENT", [{ id: current.id, before: current, after: updated }]);
      outcome = "updated";
    }
  }
  if (items.length === 0) return outcome;
  const rows = items.map((item) => {
    const amountMinor = BigInt(item.amountMinor);
    const feeMinor = BigInt(item.feeMinor);
    const taxMinor = BigInt(item.taxMinor);
    return {
      settlementId: current.id, kind: item.kind, gatewayRef: item.gatewayRef, gatewayPaymentId: item.gatewayPaymentId,
      amountMinor, feeMinor, taxMinor, netMinor: amountMinor - feeMinor - taxMinor,
    };
  });
  const added = await tx.settlementItem.createMany({ skipDuplicates: true, data: rows });
  if (added.count > 0) {
    await recordFinancialChanges(tx, context, "SETTLEMENT_ITEMS", [{ id: current.id, before: null, after: { added: added.count, items: rows } }]);
    if (outcome === "unchanged") outcome = "updated";
  }
  return outcome;
}
