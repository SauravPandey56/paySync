import { applyPayments, applyRefunds, applySettlement, normalizedEventSchema, notify, type LedgerContext } from "@paysync/core";
import type { WorkerContext } from "./context.js";

export const MAX_PROCESS_ATTEMPTS = 5;

/** Applies an event to the ledger and fans it out, all in one transaction. Safe to run repeatedly. */
export async function processEvent({ db, log }: Pick<WorkerContext, "db" | "log">, eventId: string): Promise<void> {
  try {
    await db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<unknown[]>`SELECT 1 FROM "WebhookEvent" WHERE "id" = ${eventId}::uuid AND "status" = 'RECEIVED' FOR UPDATE`;
      if (locked.length === 0) return;
      const event = await tx.webhookEvent.findUniqueOrThrow({ where: { id: eventId }, omit: { rawBody: true } });
      const { tenantId, connectionId, provider } = event;
      const normalized = normalizedEventSchema.parse(event.normalized);
      const ledger: LedgerContext = { tenantId, connectionId, provider, sourceType: "WEBHOOK", sourceId: event.id };
      if (normalized.payment) await applyPayments(tx, ledger, [normalized.payment]);
      if (normalized.refund) await applyRefunds(tx, ledger, [normalized.refund]);
      if (normalized.settlement) await applySettlement(tx, ledger, normalized.settlement);

      const endpoints = await tx.webhookEndpoint.findMany({ where: { tenantId, active: true, deletedAt: null, eventTypes: { has: event.eventType } }, select: { id: true, maxAttempts: true } });
      const deliveries = await tx.eventDelivery.createManyAndReturn({
        skipDuplicates: true, select: { id: true }, data: endpoints.map((endpoint) => ({ tenantId, eventId, endpointId: endpoint.id, attemptLimit: endpoint.maxAttempts })),
      });
      await tx.processingJob.createMany({ data: deliveries.map((delivery) => ({ queue: "deliveries", refId: delivery.id })) });
      await tx.webhookEvent.update({ where: { id: eventId }, data: { status: "PROCESSED", processedAt: new Date(), processError: null, processAttempts: { increment: 1 } } });
    }, { timeout: 20_000 });
  } catch (error) {
    log.error({ err: error, eventId }, "event processing failed");
    await recordFailure(db, eventId);
    throw error;
  }
}

/** After repeated failures the event becomes a dead letter instead of retrying forever. */
async function recordFailure(db: WorkerContext["db"], eventId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const [event] = await tx.webhookEvent.updateManyAndReturn({ where: { id: eventId, status: "RECEIVED" }, data: { processAttempts: { increment: 1 } }, select: { tenantId: true, processAttempts: true } });
    if (!event || event.processAttempts < MAX_PROCESS_ATTEMPTS) return;
    const reason = `Processing failed ${event.processAttempts} times. The event is stored and can be reprocessed`;
    await tx.webhookEvent.update({ where: { id: eventId }, data: { status: "FAILED", processError: reason } });
    await tx.deadLetterEvent.create({ data: { tenantId: event.tenantId, eventId, errorClass: "PROCESSING_ERROR", reason } });
    await notify(tx, event.tenantId, { type: "event.failed", title: "An event could not be processed", body: reason, link: `/app/events/${eventId}`, dedupeKey: `event-failed:${eventId}` });
  });
}
