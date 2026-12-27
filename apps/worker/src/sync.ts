import { randomUUID } from "node:crypto";
import { applyPayments, applyRefunds, applySettlement, effectivePlan, GatewayApiError, GATEWAYS, MoneyError, normalizedEventSchema, notify, PayloadError, PLANS, type Credentials, type LedgerContext } from "@paysync/core";
import type { WorkerContext } from "./context.js";

const DAY = 86_400_000;
const FIRST_SYNC_DAYS = 30;
// Overlap the last sync: gateways can post fees and settlements days after a payment.
const OVERLAP_DAYS = 5;

/** Imports what the provider's API offers. Uses the same idempotent path as webhooks. */
export async function syncConnection({ db, box, log }: WorkerContext, connectionId: string): Promise<void> {
  const connection = await db.gatewayConnection.findUnique({ where: { id: connectionId }, include: { tenant: { select: { subscription: true, status: true } } } });
  if (!connection || connection.status === "DISABLED" || connection.tenant.status === "SUSPENDED" || !PLANS[effectivePlan(connection.tenant.subscription)].apiSync) return;
  const { sync } = GATEWAYS[connection.provider];
  if (!sync) return;
  const { tenantId, provider } = connection;
  const credentials = JSON.parse(box.open(connection.credentialsEnc, `gateway:${connection.id}`)) as Credentials;
  const to = new Date();
  const from = new Date(connection.lastSyncedAt ? connection.lastSyncedAt.getTime() - OVERLAP_DAYS * DAY : to.getTime() - FIRST_SYNC_DAYS * DAY);
  const ledger: LedgerContext = { tenantId, connectionId, provider, sourceType: "SYNC", sourceId: randomUUID() };
  const announced = await db.webhookEvent.findMany({ where: { connectionId, providerEventType: "REPORT_AVAILABLE", occurredAt: { gte: from } }, select: { normalized: true }, orderBy: { occurredAt: "asc" } });
  const reports = announced.map((event) => normalizedEventSchema.parse(event.normalized)).flatMap(({ report, occurredAt }) => (report ? [{ ...report, availableAt: occurredAt }] : []));
  const request = { credentials, live: connection.mode === "LIVE", from, to, reports };
  const imported = { payments: 0, refunds: 0, settlements: 0 };
  try {
    for await (const payment of sync.payments?.(request) ?? []) {
      await db.$transaction((tx) => applyPayments(tx, ledger, [payment]));
      imported.payments += 1;
    }
    for await (const refund of sync.refunds?.(request) ?? []) {
      await db.$transaction((tx) => applyRefunds(tx, ledger, [refund]));
      imported.refunds += 1;
    }
    for await (const report of sync.settlements?.(request) ?? []) {
      await db.$transaction((tx) => applySettlement(tx, ledger, report.settlement, report.items), { timeout: 30_000 });
      imported.settlements += 1;
    }
    await db.gatewayConnection.update({ where: { id: connectionId }, data: { lastSyncedAt: to, lastValidationError: null } });
    await db.auditLog.create({ data: { tenantId, actorType: "SYSTEM", actorName: "PaySync", action: "gateway.synced", targetType: "gateway", targetId: connectionId, metadata: imported } });
    log.info({ connectionId, ...imported }, "gateway sync finished");
  } catch (error) {
    if (!(error instanceof GatewayApiError || error instanceof MoneyError || error instanceof PayloadError)) throw error;
    await db.gatewayConnection.update({ where: { id: connectionId }, data: { lastValidationError: error.message } });
    await db.$transaction((tx) => notify(tx, tenantId, { type: "gateway.sync", title: `${connection.name} could not sync`, body: error.message, link: `/app/gateways/${connectionId}`, dedupeKey: `sync:${connectionId}:${to.toISOString().slice(0, 10)}` }));
  }
}
