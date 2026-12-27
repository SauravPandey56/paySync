import {
  BlockedDestinationError, CIRCUIT_FAILURE_THRESHOLD, CIRCUIT_OPEN_MS, classifyStatus, hourKey, isRetryable, normalizedEventSchema, notify, parseRetryAfter, retryDelayMs, safeRequest, signDelivery,
  type FailureClass, type OutboundResponse,
} from "@paysync/core";
import type { Prisma, WebhookEndpoint, WebhookEvent } from "@paysync/database";
import type { WorkerContext } from "./context.js";

const RESPONSE_LIMIT = 4096;
const SNIPPET_LIMIT = 1000;
const SUSPENDED_RECHECK_MS = 60 * 60_000;

interface Result { failure: FailureClass | null; statusCode: number | null; error: string | null; snippet: string | null; retryAfterMs: number | null; durationMs: number }

const amount = (minor: string) => (Number.isSafeInteger(Number(minor)) ? Number(minor) : minor);

/** What the merchant receives: the normalised event only. The gateway's raw payload stays in PaySync. */
export function deliveryBody(event: Pick<WebhookEvent, "id" | "provider" | "eventType" | "gatewayEventId" | "providerEventType" | "occurredAt" | "receivedAt" | "normalized">): string {
  const { payment, refund, settlement } = normalizedEventSchema.parse(event.normalized);
  return JSON.stringify({
    id: event.id, type: event.eventType, gateway: event.provider.toLowerCase(), gatewayEventId: event.gatewayEventId, gatewayEventType: event.providerEventType,
    occurredAt: event.occurredAt, receivedAt: event.receivedAt,
    data: {
      ...(payment && { payment: { id: payment.gatewayPaymentId, orderId: payment.gatewayOrderId, orderRef: payment.orderRef, status: payment.status.toLowerCase(), amountMinor: amount(payment.amountMinor), currency: payment.currency, method: payment.method } }),
      ...(refund && { refund: { id: refund.gatewayRefundId, paymentId: refund.gatewayPaymentId, status: refund.status.toLowerCase(), amountMinor: amount(refund.amountMinor), currency: refund.currency } }),
      ...(settlement && { settlement: { id: settlement.gatewaySettlementId, currency: settlement.currency, netMinor: settlement.reportedNetMinor === null ? null : amount(settlement.reportedNetMinor), utr: settlement.utr, settledAt: settlement.settledAt } }),
    },
  });
}

function describeFailure(error: unknown): { failure: FailureClass; message: string } {
  if (error instanceof BlockedDestinationError) return { failure: "INVALID_DESTINATION", message: error.message };
  const code = error instanceof Error && "code" in error ? String(error.code) : "";
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError" || code === "ABORT_ERR")) return { failure: "TIMEOUT", message: "The destination did not answer in time" };
  return { failure: "NETWORK", message: code ? `Connection failed (${code})` : "Connection failed" };
}

async function send(ctx: WorkerContext, endpoint: WebhookEndpoint, deliveryId: string, attempt: number, event: WebhookEvent): Promise<Result> {
  const body = deliveryBody(event);
  const context = `endpoint:${endpoint.id}`;
  const secrets = [ctx.box.open(endpoint.secretEnc, context)];
  if (endpoint.previousSecretEnc && endpoint.previousSecretUntil && endpoint.previousSecretUntil > new Date()) secrets.push(ctx.box.open(endpoint.previousSecretEnc, context));
  const startedAt = performance.now();
  let response: OutboundResponse;
  try {
    response = await safeRequest({
      url: endpoint.url, method: "POST", body, timeoutMs: endpoint.timeoutMs, maxResponseBytes: RESPONSE_LIMIT, allowPrivate: ctx.env.ALLOW_PRIVATE_DESTINATIONS,
      headers: {
        "content-type": "application/json", "user-agent": "PaySync-Webhooks/1.0", "paysync-event-id": event.id, "paysync-delivery-id": deliveryId, "paysync-attempt": String(attempt), "paysync-signature": signDelivery(body, secrets),
      },
    });
  } catch (error) {
    const { failure, message } = describeFailure(error);
    return { failure, statusCode: null, error: message, snippet: null, retryAfterMs: null, durationMs: Math.round(performance.now() - startedAt) };
  }
  const failure = classifyStatus(response.status);
  return {
    failure, statusCode: response.status, durationMs: Math.round(performance.now() - startedAt), retryAfterMs: parseRetryAfter(response.headers["retry-after"]),
    // PostgreSQL text cannot hold NUL bytes.
    snippet: response.body.replaceAll("\0", "").slice(0, SNIPPET_LIMIT) || null, error: failure ? `The destination answered HTTP ${response.status}` : null,
  };
}

/** Makes at most one attempt. Later attempts are scheduled in PostgreSQL, so losing Redis cannot lose a retry. */
export async function deliver(ctx: WorkerContext, deliveryId: string): Promise<void> {
  const { db } = ctx;
  const now = new Date();
  const existing = await db.eventDelivery.findUnique({ where: { id: deliveryId }, include: { endpoint: { include: { tenant: { select: { status: true } } } }, event: { omit: { rawBody: true } } } });
  if (!existing || (existing.status !== "PENDING" && existing.status !== "RETRYING")) return;
  if (existing.nextAttemptAt && existing.nextAttemptAt.getTime() > now.getTime() + 1000) return;
  const { endpoint } = existing;

  if (endpoint.deletedAt || !endpoint.active) {
    await kill(ctx, existing, "INVALID_DESTINATION", "The destination was deleted or paused before this event was delivered");
    return;
  }
  if (endpoint.tenant.status === "SUSPENDED") {
    // Nothing leaves a suspended workspace. Its deliveries wait and resume if it is reactivated.
    await reschedule(ctx, deliveryId, { status: existing.status, nextAttemptAt: new Date(now.getTime() + SUSPENDED_RECHECK_MS) });
    return;
  }
  if (endpoint.circuitOpenUntil && endpoint.circuitOpenUntil > now) {
    // Wait without using up an attempt while the destination is known to be down.
    await reschedule(ctx, deliveryId, { status: existing.status, nextAttemptAt: new Date(endpoint.circuitOpenUntil.getTime() + Math.random() * 30_000) });
    return;
  }

  // The claim is conditional on the attempt count: of two workers holding the same job, one wins.
  const attempt = existing.attemptCount + 1;
  const { count } = await db.eventDelivery.updateMany({
    where: { id: deliveryId, status: existing.status, attemptCount: existing.attemptCount },
    data: { status: "DELIVERING", attemptCount: attempt, lockedUntil: new Date(now.getTime() + endpoint.timeoutMs + 60_000) },
  });
  if (count === 0) return;

  const result = await send(ctx, endpoint, deliveryId, attempt, { ...existing.event, rawBody: null });
  const record = db.deliveryAttempt.createMany({
    skipDuplicates: true, data: { deliveryId, number: attempt, statusCode: result.statusCode, durationMs: result.durationMs, errorClass: result.failure, error: result.error, responseSnippet: result.snippet },
  });
  const outcome = { lastStatusCode: result.statusCode, lastErrorClass: result.failure, lastError: result.error, lockedUntil: null };

  if (!result.failure) {
    const finished = new Date();
    await db.$transaction([record, db.eventDelivery.update({ where: { id: deliveryId }, data: { ...outcome, status: "DELIVERED", deliveredAt: finished, nextAttemptAt: null } })]);
    // Written on recovery and then at most once a minute, so busy destinations do not contend on this row.
    await db.webhookEndpoint.updateMany({
      where: { id: endpoint.id, OR: [{ consecutiveFailures: { gt: 0 } }, { circuitOpenUntil: { not: null } }, { lastSuccessAt: null }, { lastSuccessAt: { lt: new Date(finished.getTime() - 60_000) } }] },
      data: { consecutiveFailures: 0, circuitOpenUntil: null, lastSuccessAt: finished },
    });
    return;
  }
  await record;

  await recordEndpointFailure(ctx, endpoint);
  if (isRetryable(result.failure) && attempt < existing.attemptLimit) {
    const cycleAttempt = Math.max(1, attempt - (existing.attemptLimit - endpoint.maxAttempts));
    const delay = retryDelayMs(cycleAttempt, ctx.env.RETRY_BASE_MS, result.retryAfterMs);
    await reschedule(ctx, deliveryId, { ...outcome, status: "RETRYING", nextAttemptAt: new Date(Date.now() + delay) });
    return;
  }
  const reason = isRetryable(result.failure) ? `${result.error}. Gave up after ${attempt} attempts` : `${result.error}. This kind of failure is not retried`;
  await kill(ctx, existing, result.failure, reason, outcome);
}

async function reschedule({ db }: WorkerContext, deliveryId: string, data: Prisma.EventDeliveryUpdateInput & { nextAttemptAt: Date }): Promise<void> {
  await db.$transaction([
    db.eventDelivery.update({ where: { id: deliveryId }, data }),
    db.processingJob.create({ data: { queue: "deliveries", refId: deliveryId, availableAt: data.nextAttemptAt } }),
  ]);
}

async function kill({ db }: WorkerContext, delivery: { id: string; tenantId: string; eventId: string; endpointId: string; endpoint: WebhookEndpoint }, errorClass: FailureClass, reason: string, outcome: Prisma.EventDeliveryUpdateInput = {}): Promise<void> {
  const { id: deliveryId, tenantId, eventId, endpoint } = delivery;
  await db.$transaction(async (tx) => {
    await tx.eventDelivery.update({ where: { id: deliveryId }, data: { lastErrorClass: errorClass, lastError: reason, ...outcome, status: "DEAD", nextAttemptAt: null, lockedUntil: null } });
    await tx.deadLetterEvent.create({ data: { tenantId, eventId, deliveryId, errorClass, reason } });
    // One alert per destination per hour, however many events fail.
    await notify(tx, tenantId, { type: "delivery.dead", title: "Events are going to the dead letter queue", body: `${endpoint.url}: ${reason}`, link: "/app/dead-letters", dedupeKey: `dead:${endpoint.id}:${hourKey()}` });
  });
}

async function recordEndpointFailure({ db }: WorkerContext, endpoint: WebhookEndpoint): Promise<void> {
  const updated = await db.webhookEndpoint.update({ where: { id: endpoint.id }, data: { consecutiveFailures: { increment: 1 }, lastFailureAt: new Date() } });
  if (updated.consecutiveFailures < CIRCUIT_FAILURE_THRESHOLD) return;
  await db.webhookEndpoint.update({ where: { id: endpoint.id }, data: { circuitOpenUntil: new Date(Date.now() + CIRCUIT_OPEN_MS) } });
  await db.$transaction((tx) => notify(tx, endpoint.tenantId, {
    type: "delivery.failing", title: "A destination is failing", body: `${endpoint.url} failed ${updated.consecutiveFailures} times in a row. Deliveries are paused for 5 minutes at a time and will resume when it recovers.`,
    link: "/app/destinations", dedupeKey: `failing:${endpoint.id}:${hourKey()}`,
  }));
}
