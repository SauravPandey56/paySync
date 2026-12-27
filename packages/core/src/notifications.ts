import type { Tx, Db } from "@paysync/database";

export const NOTIFICATION_TYPES = {
  "delivery.failing": { label: "Endpoint failing", email: true },
  "delivery.dead": { label: "Event moved to the dead letter queue", email: true },
  "event.failed": { label: "Event could not be processed", email: true },
  "reconciliation.mismatch": { label: "Reconciliation found mismatches", email: true },
  "gateway.signature": { label: "Webhook signature failures", email: true },
  "gateway.sync": { label: "Gateway sync failed", email: true },
  "usage.limit": { label: "Plan limit reached", email: true },
  "reconciliation.failed": { label: "Reconciliation failed", email: true },
  "billing.change": { label: "Plan and payment changes", email: true },
  "security.change": { label: "Security setting changed", email: true },
} as const;
export type NotificationType = keyof typeof NOTIFICATION_TYPES;

export interface NotificationInput {
  type: NotificationType;
  title: string;
  body: string;
  link?: string;
  /** Repeats with the same key join the existing incident and do not alert again. */
  dedupeKey: string;
}

export async function notify(tx: Tx | Db, tenantId: string, input: NotificationInput): Promise<void> {
  const inserted = await tx.notification.createManyAndReturn({ skipDuplicates: true, data: { tenantId, ...input }, select: { id: true } });
  const created = inserted[0];
  if (created) {
    await tx.processingJob.create({ data: { queue: "notifications", refId: created.id } });
    return;
  }
  await tx.notification.update({
    where: { tenantId_dedupeKey: { tenantId, dedupeKey: input.dedupeKey } },
    data: { count: { increment: 1 }, lastSeenAt: new Date(), readAt: null },
  });
}

/** Groups repeats of an incident into one alert per hour. */
export const hourKey = (now = new Date()) => now.toISOString().slice(0, 13);
