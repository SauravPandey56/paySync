import { effectivePlan, GATEWAYS, PLANS, type Credentials } from "@paysync/core";
import type { Provider } from "@paysync/database";
import type { WorkerContext } from "./context.js";

const MINUTE = 60_000;
const DAY = 86_400_000;

/**
 * Finds work whose queue job was lost, for example when Redis lost data or a
 * worker died mid-attempt, and puts it back in the outbox.
 */
export async function recoverStalled({ db, log }: Pick<WorkerContext, "db" | "log">, now = new Date(), graceMs = 5 * MINUTE): Promise<number> {
  const before = new Date(now.getTime() - graceMs);
  // A worker died between claiming and finishing. The attempt may have reached the merchant,
  // so it is sent again: at-least-once, with the same event id.
  await db.eventDelivery.updateMany({ where: { status: "DELIVERING", lockedUntil: { lt: now } }, data: { status: "RETRYING", nextAttemptAt: before, lockedUntil: null } });
  const recovered = await db.$executeRaw`
    WITH stalled AS (
      SELECT 'events' AS queue, "id" AS ref FROM "WebhookEvent" WHERE "status" = 'RECEIVED' AND "receivedAt" < ${before}
      UNION ALL SELECT 'deliveries', "id" FROM "EventDelivery" WHERE "status" IN ('PENDING', 'RETRYING') AND "nextAttemptAt" <= ${before}
      UNION ALL SELECT 'reconciliation', "id" FROM "ReconciliationRun" WHERE ("status" = 'QUEUED' AND "createdAt" < ${before}) OR ("status" = 'RUNNING' AND "startedAt" < ${new Date(now.getTime() - 30 * MINUTE)})
      UNION ALL SELECT 'notifications', "id" FROM "Notification" WHERE "sentAt" IS NULL AND "createdAt" < ${before} AND "createdAt" > ${new Date(now.getTime() - DAY)}
      LIMIT 5000
    )
    INSERT INTO "ProcessingJob" ("id", "queue", "refId", "availableAt", "createdAt")
    SELECT gen_random_uuid(), s.queue, s.ref, now() AT TIME ZONE 'utc', now() AT TIME ZONE 'utc' FROM stalled s
    WHERE NOT EXISTS (SELECT 1 FROM "ProcessingJob" j WHERE j."refId" = s.ref AND j."queue" = s.queue AND (j."dispatchedAt" IS NULL OR j."dispatchedAt" > ${before}))`;
  if (recovered > 0) log.warn({ recovered }, "re-queued stalled work");
  return recovered;
}

/** Deletes raw payloads past each plan's retention. Normalised events and money records are kept. */
export async function purgePayloads({ db }: Pick<WorkerContext, "db">, now = new Date()): Promise<number> {
  let purged = 0;
  const tenants = await db.tenant.findMany({ select: { id: true, subscription: true } });
  for (const tenant of tenants) {
    const cutoff = new Date(now.getTime() - PLANS[effectivePlan(tenant.subscription, now)].payloadRetentionDays * DAY);
    const { count } = await db.webhookEvent.updateMany({ where: { tenantId: tenant.id, status: "PROCESSED", payloadPurgedAt: null, receivedAt: { lt: cutoff } }, data: { rawBody: null, payloadPurgedAt: now } });
    purged += count;
  }
  return purged;
}

export async function cleanUp({ db, box }: Pick<WorkerContext, "db" | "box">, now = new Date()): Promise<void> {
  const weekAgo = new Date(now.getTime() - 7 * DAY);
  await db.processingJob.deleteMany({ where: { dispatchedAt: { lt: weekAgo } } });
  await db.session.deleteMany({ where: { expiresAt: { lt: now } } });
  await db.adminSession.deleteMany({ where: { expiresAt: { lt: now } } });
  await db.authToken.deleteMany({ where: { expiresAt: { lt: weekAgo } } });
  await db.gatewayConnection.updateMany({ where: { previousValidUntil: { lt: now } }, data: { previousCredentialsEnc: null, previousValidUntil: null } });
  await db.webhookEndpoint.updateMany({ where: { previousSecretUntil: { lt: now } }, data: { previousSecretEnc: null, previousSecretUntil: null } });
  await queueDailySyncs({ db, box }, now);
}

async function queueDailySyncs({ db, box }: Pick<WorkerContext, "db" | "box">, now: Date): Promise<void> {
  const syncable = (Object.keys(GATEWAYS) as Provider[]).filter((provider) => GATEWAYS[provider].sync);
  const connections = await db.gatewayConnection.findMany({
    where: { status: "ACTIVE", provider: { in: syncable }, tenant: { status: "ACTIVE" }, OR: [{ lastSyncedAt: null }, { lastSyncedAt: { lt: new Date(now.getTime() - DAY) } }] }, include: { tenant: { select: { subscription: true } } },
  });
  for (const connection of connections) {
    if (!PLANS[effectivePlan(connection.tenant.subscription, now)].apiSync) continue;
    const credentials = JSON.parse(box.open(connection.credentialsEnc, `gateway:${connection.id}`)) as Credentials;
    if (!GATEWAYS[connection.provider].sync?.needs.every((field) => credentials[field])) continue;
    const recent = await db.processingJob.findFirst({ where: { queue: "sync", refId: connection.id, createdAt: { gt: new Date(now.getTime() - DAY) } } });
    if (!recent) await db.processingJob.create({ data: { queue: "sync", refId: connection.id } });
  }
}
