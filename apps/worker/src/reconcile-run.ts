import { CATCH_UP_DAYS, nextRunAt, notify, queueRun, reconcile, scheduledRun } from "@paysync/core";
import type { WorkerContext } from "./context.js";

const EDGE_DAYS = 7;
const DAY = 86_400_000;

/** Starts the runs that have come due. Safe with several workers: each occurrence is claimed under a row lock. */
export async function startScheduledRuns({ db, log }: Pick<WorkerContext, "db" | "log">, now = new Date()): Promise<void> {
  const startOne = () => db.$transaction(async (tx) => {
    const [due] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT s."id" FROM "ReconciliationSchedule" s JOIN "Tenant" t ON t."id" = s."tenantId"
      WHERE s."active" AND s."nextRunAt" <= ${now} AND t."status" = 'ACTIVE' ORDER BY s."nextRunAt" LIMIT 1 FOR UPDATE OF s SKIP LOCKED`;
    if (!due) return false;
    const schedule = await tx.reconciliationSchedule.findUniqueOrThrow({ where: { id: due.id } });
    const { timezone } = await tx.tenant.findUniqueOrThrow({ where: { id: schedule.tenantId }, select: { timezone: true } });
    const oldest = new Date(now.getTime() - CATCH_UP_DAYS * DAY);
    const scheduledFor = schedule.nextRunAt;
    const run = scheduledFor >= oldest ? await queueRun(tx, { ...scheduledRun(schedule, timezone, scheduledFor), scheduledFor }) : null;
    if (run) await tx.auditLog.create({ data: { tenantId: schedule.tenantId, actorType: "SYSTEM", actorName: "PaySync", action: "reconciliation.started", targetType: "run", targetId: run.id, metadata: { scheduleId: schedule.id } } });
    // Counted from the occurrence, not from now, so runs missed during an outage are caught up.
    await tx.reconciliationSchedule.update({ where: { id: schedule.id }, data: { nextRunAt: nextRunAt(schedule, timezone, scheduledFor >= oldest ? scheduledFor : oldest) } });
    log.info({ scheduleId: schedule.id, runId: run?.id }, "scheduled reconciliation");
    return true;
  });
  while (await startOne());
}

/** Loads both sides of the ledger for a period and stores one row per finding. Re-running replaces the rows. */
export async function runReconciliation({ db, log }: Pick<WorkerContext, "db" | "log">, runId: string, lastAttempt = true): Promise<void> {
  // The start time marks this attempt. A cancel, or a newer attempt after a crash, takes the run away from it.
  const claim = { id: runId, status: "RUNNING" as const, startedAt: new Date() };
  const [run] = await db.reconciliationRun.updateManyAndReturn({ where: { id: runId, status: { in: ["QUEUED", "RUNNING"] } }, data: { status: claim.status, startedAt: claim.startedAt, error: null } });
  if (!run) return;
  try {
    const { tenantId, connectionId, storeId, periodStart, periodEnd } = run;
    // Look past the edges so an order at 23:59 still meets its payment at 00:01.
    const window = { gte: new Date(periodStart.getTime() - EDGE_DAYS * DAY), lt: new Date(periodEnd.getTime() + EDGE_DAYS * DAY) };
    const connection = connectionId ? await db.gatewayConnection.findUniqueOrThrow({ where: { id: connectionId }, select: { storeId: true } }) : null;
    const orderStore = storeId ?? connection?.storeId;
    const scope = { tenantId, ...(connectionId && { connectionId }), ...(storeId && { connection: { storeId } }) };
    const [orders, payments] = await Promise.all([
      db.internalOrder.findMany({ where: { tenantId, occurredAt: window, ...(orderStore && { storeId: orderStore }) }, orderBy: { occurredAt: "asc" } }),
      db.payment.findMany({ where: { ...scope, occurredAt: window }, orderBy: { occurredAt: "asc" } }),
    ]);
    // Settlements trail their payments, so follow each payment to wherever it settled.
    const paymentIds = payments.map((payment) => payment.gatewayPaymentId);
    const settlements = await db.settlement.findMany({
      where: { ...scope, OR: [{ settledAt: { gte: periodStart, lt: periodEnd } }, ...(paymentIds.length > 0 ? [{ items: { some: { gatewayPaymentId: { in: paymentIds } } } }] : [])] }, include: { items: true },
    });
    // A settlement can include payments older than the window; load those too.
    const known = new Set(paymentIds);
    const missing = [...new Set(settlements.flatMap((settlement) => settlement.items.flatMap((item) => (item.gatewayPaymentId && !known.has(item.gatewayPaymentId) ? [item.gatewayPaymentId] : []))))];
    const older = missing.length > 0 ? await db.payment.findMany({ where: { ...scope, gatewayPaymentId: { in: missing } } }) : [];

    const findings = reconcile({ orders, payments: [...payments, ...older], settlements, periodStart, periodEnd, settlementLagDays: run.settlementLagDays, now: new Date() });
    const counts: Record<string, number> = {};
    for (const finding of findings) counts[finding.status] = (counts[finding.status] ?? 0) + 1;
    const matched = counts.MATCHED ?? 0;
    const mismatched = findings.length - matched;
    // The rate is per record, so an order with two problems counts once.
    const records = new Set(findings.map((finding) => finding.orderRef ?? finding.gatewayPaymentId ?? finding.settlementRef)).size;

    await db.$transaction(async (tx) => {
      const { count } = await tx.reconciliationRun.updateMany({ where: claim, data: { status: "COMPLETED", completedAt: new Date(), summary: { counts, matched, mismatched, records, orders: orders.length, payments: payments.length, settlements: settlements.length } } });
      if (count === 0) return;
      await tx.reconciliationItem.deleteMany({ where: { runId } });
      for (let start = 0; start < findings.length; start += 1000) await tx.reconciliationItem.createMany({ data: findings.slice(start, start + 1000).map((finding) => ({ runId, tenantId, ...finding })) });
      if (mismatched > 0) {
        await notify(tx, tenantId, { type: "reconciliation.mismatch", title: `Reconciliation found ${mismatched} ${mismatched === 1 ? "discrepancy" : "discrepancies"}`, body: `${matched} of ${records} records matched.`, link: `/app/reconciliation/${runId}`, dedupeKey: `run:${runId}` });
      }
    }, { timeout: 60_000 });
  } catch (error) {
    log.error({ err: error, runId }, "reconciliation failed");
    await db.$transaction(async (tx) => {
      const data = lastAttempt ? { status: "FAILED" as const, completedAt: new Date(), error: "The run stopped because of an internal error. Start it again" } : { status: "QUEUED" as const };
      const { count } = await tx.reconciliationRun.updateMany({ where: claim, data });
      if (count > 0 && lastAttempt) await notify(tx, run.tenantId, { type: "reconciliation.failed", title: "A reconciliation run failed", body: "It was tried several times and stopped because of an internal error. No records were changed. Start it again, or contact support if it keeps failing.", link: `/app/reconciliation/${runId}`, dedupeKey: `run-failed:${runId}` });
    });
    throw error;
  }
}
