import {
  GATEWAYS, hourKey, MoneyError, normalizedEventSchema, notify, PayloadError, PLANS, sha256Hex, SignatureError, usagePeriod,
  type Credentials, type NormalizedEvent, type WebhookRequest,
} from "@paysync/core";
import type { GatewayConnection } from "@paysync/database";
import type { Request, Response } from "express";
import type { AppContext } from "../context.js";
import { HttpError, notFound } from "../http/errors.js";
import { planFor } from "./plan.js";

// Signatures, authorisation and cookies are deliberately not kept.
const KEPT_HEADERS = ["content-type", "user-agent", "x-razorpay-event-id", "paypal-transmission-id", "paypal-transmission-time", "x-webhook-timestamp", "x-webhook-version", "x-webhook-attempt"];

export const credentialContext = (connectionId: string) => `gateway:${connectionId}`;
export const openCredentials = (ctx: AppContext, connectionId: string, sealed: string) => JSON.parse(ctx.box.open(sealed, credentialContext(connectionId))) as Credentials;

/** Returns the credentials that authenticated the request: current, or previous during a rotation. */
async function authenticate(ctx: AppContext, connection: GatewayConnection, request: WebhookRequest): Promise<Credentials> {
  const adapter = GATEWAYS[connection.provider];
  const current = openCredentials(ctx, connection.id, connection.credentialsEnc);
  try {
    await adapter.verify(request, current);
    return current;
  } catch (error) {
    const { previousCredentialsEnc, previousValidUntil } = connection;
    if (!(error instanceof SignatureError) || !previousCredentialsEnc || !previousValidUntil || previousValidUntil < request.now) throw error;
    const previous = openCredentials(ctx, connection.id, previousCredentialsEnc);
    await adapter.verify(request, previous);
    return previous;
  }
}

async function recordSignatureFailure(ctx: AppContext, connection: GatewayConnection, reason: string): Promise<void> {
  await ctx.db.gatewayConnection.update({ where: { id: connection.id }, data: { signatureFailures: { increment: 1 }, lastSignatureFailureAt: new Date() } });
  await ctx.db.$transaction((tx) => notify(tx, connection.tenantId, {
    type: "gateway.signature", title: `${connection.name} is rejecting webhooks`, body: `${reason}. Check that the webhook secret in PaySync matches the gateway.`,
    link: `/app/gateways/${connection.id}`, dedupeKey: `signature:${connection.id}:${hourKey()}`,
  }));
}

/** An authentic event we cannot read is stored as failed, never dropped, so it can be reprocessed after a fix. */
function parseEvents(request: WebhookRequest, connection: GatewayConnection, credentials: Credentials): { events: NormalizedEvent[]; error: string | null } {
  try {
    return { events: GATEWAYS[connection.provider].parse(request, credentials).map((event) => normalizedEventSchema.parse(event)), error: null };
  } catch (error) {
    if (!(error instanceof PayloadError || error instanceof MoneyError || (error instanceof Error && error.name === "ZodError"))) throw error;
    const event: NormalizedEvent = { gatewayEventId: `unreadable:${sha256Hex(request.rawBody)}`, providerEventType: "unreadable", eventType: "other", occurredAt: request.now.toISOString() };
    return { events: [event], error: error.name === "ZodError" ? "The normalised event is invalid" : error.message };
  }
}

export async function ingest(ctx: AppContext, req: Request, res: Response): Promise<void> {
  const token = String(req.params.token);
  const connection = await ctx.db.gatewayConnection.findUnique({ where: { ingestToken: token }, include: { tenant: { select: { status: true } } } });
  if (!connection) throw notFound("Webhook address");
  if (connection.status === "DISABLED" || connection.tenant.status === "SUSPENDED") throw new HttpError(403, "connection_disabled", "This connection is not accepting events");
  const rawBody: unknown = req.body;
  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) throw new HttpError(400, "empty_body", "Request body is empty");

  const headers = Object.fromEntries(Object.entries(req.headers).map(([name, value]) => [name, Array.isArray(value) ? value[0] : value]));
  const request: WebhookRequest = { rawBody, headers, now: new Date() };
  let credentials: Credentials;
  try {
    credentials = await authenticate(ctx, connection, request);
  } catch (error) {
    if (error instanceof SignatureError || error instanceof PayloadError) {
      await recordSignatureFailure(ctx, connection, error.message);
      throw new HttpError(401, "invalid_signature", "Webhook signature could not be verified");
    }
    // For example PayPal's certificate host being unreachable. A 503 makes the gateway retry.
    req.log.error({ err: error, connectionId: connection.id }, "webhook verification unavailable");
    throw new HttpError(503, "verification_unavailable", "Verification is temporarily unavailable");
  }

  const { events, error } = parseEvents(request, connection, credentials);
  const { tenantId, id: connectionId, provider } = connection;
  const bodyHash = sha256Hex(rawBody);
  const kept = Object.fromEntries(KEPT_HEADERS.flatMap((name) => (headers[name] ? [[name, headers[name]]] : [])));

  // The event and the job that processes it commit together. The provider gets a 200 only after that.
  const created = await ctx.db.$transaction(async (tx) => {
    const rows = await tx.webhookEvent.createManyAndReturn({
      skipDuplicates: true, select: { id: true },
      data: events.map((event, bodyIndex) => ({
        tenantId, connectionId, provider, gatewayEventId: event.gatewayEventId, providerEventType: event.providerEventType, eventType: event.eventType,
        normalized: event, headers: kept, rawBody: new Uint8Array(rawBody), bodyHash, bodyIndex, occurredAt: new Date(event.occurredAt),
        paymentRef: event.payment?.gatewayPaymentId ?? event.refund?.gatewayPaymentId ?? null,
        ...(error && { status: "FAILED" as const, processError: error }),
      })),
    });
    if (rows.length < events.length) {
      await tx.webhookEvent.updateMany({
        where: { connectionId, OR: [{ gatewayEventId: { in: events.map((event) => event.gatewayEventId) } }, { bodyHash }], id: { notIn: rows.map((row) => row.id) } },
        data: { duplicateCount: { increment: 1 }, lastDuplicateAt: new Date() },
      });
    }
    if (rows.length === 0) return 0;
    if (error) {
      const eventId = rows[0]!.id;
      await tx.deadLetterEvent.create({ data: { tenantId, eventId, errorClass: "INVALID_PAYLOAD", reason: error } });
      await notify(tx, tenantId, { type: "event.failed", title: `An event from ${connection.name} could not be read`, body: error, link: `/app/events/${eventId}`, dedupeKey: `unreadable:${connectionId}:${hourKey()}` });
    } else {
      await tx.processingJob.createMany({ data: rows.map((row) => ({ queue: "events", refId: row.id })) });
    }
    return rows.length;
  });
  if (created > 0) {
    await afterIngest(ctx, connection, created).catch((failure: unknown) => req.log.error({ err: failure }, "post-ingest update failed"));
  }

  if (provider === "ADYEN") res.status(200).type("text/plain").send("[accepted]");
  else res.status(200).json({ received: true, duplicate: created === 0 });
}

/**
 * Every webhook of a workspace writes this one row, so its lock must be short. Committing without waiting
 * for the disk keeps it to a millisecond; a database crash can lose a few counts, never an event.
 */
async function countUsage(ctx: AppContext, tenantId: string, created: number): Promise<number> {
  const [counter] = await ctx.db.$queryRaw<Array<{ events: number }>>`
    INSERT INTO "UsageCounter" ("tenantId", "period", "events")
    SELECT ${tenantId}::uuid, ${usagePeriod()}, ${created}::int FROM (SELECT set_config('synchronous_commit', 'off', true)) AS fast
    ON CONFLICT ("tenantId", "period") DO UPDATE SET "events" = "UsageCounter"."events" + EXCLUDED."events" RETURNING "events"`;
  return counter?.events ?? 0;
}

async function afterIngest(ctx: AppContext, connection: GatewayConnection, created: number): Promise<void> {
  const usage = await countUsage(ctx, connection.tenantId, created);
  // At most about one write a minute, so busy connections do not contend on this row.
  if (!connection.lastEventAt || connection.lastEventAt.getTime() < Date.now() - 60_000) {
    await ctx.db.gatewayConnection.update({ where: { id: connection.id }, data: { lastEventAt: new Date() } });
  }
  if (usage <= PLANS.free.eventsPerMonth) return;
  const { limits } = await planFor(ctx.db, connection.tenantId);
  // Payment events over the limit are still accepted: losing one costs more than the overage.
  if (usage > limits.eventsPerMonth && usage - created <= limits.eventsPerMonth) {
    await ctx.db.$transaction((tx) => notify(tx, connection.tenantId, {
      type: "usage.limit", title: "Monthly event limit reached", body: `You have used all ${limits.eventsPerMonth} events in the ${limits.name} plan. New events are still processed. Upgrade to stay within your plan.`,
      link: "/app/settings/billing", dedupeKey: `usage:${usagePeriod()}`,
    }));
  }
}
