import { EVENT_TYPES } from "@paysync/core";
import { DeliveryStatus, EventStatus, Provider, type EventDelivery, type Prisma, type Tx } from "@paysync/database";
import { z } from "zod";
import { auditWorkspace } from "../audit.js";
import type { AppContext } from "../context.js";
import { conflict, HttpError, notFound } from "../http/errors.js";
import { idParam, pageArgs, pageQuery, toPage, type Api } from "../http/router.js";
import type { WorkspaceActor } from "../http/session.js";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const reasonBody = z.object({ reason: z.string().trim().min(3, "Say why, in at least 3 characters").max(500) });
const deliveryFields = {
  id: true, status: true, attemptCount: true, attemptLimit: true, nextAttemptAt: true, lastErrorClass: true, lastError: true, lastStatusCode: true, deliveredAt: true, createdAt: true, eventId: true,
  endpoint: { select: { id: true, url: true, description: true, active: true, deletedAt: true } },
} satisfies Prisma.EventDeliverySelect;

async function recordReplay(tx: Tx, workspace: WorkspaceActor, eventId: string, deliveryId: string | null, reason: string): Promise<void> {
  const { tenantId, actor } = workspace;
  await tx.replayHistory.create({ data: { tenantId, eventId, deliveryId, reason, operatorType: actor.type, operatorId: actor.id, operatorName: actor.name } });
}

/**
 * Sends an existing delivery again. The event and delivery ids do not change, so
 * a merchant that dedupes on PaySync-Event-Id will not act twice.
 */
async function replayDelivery(tx: Tx, workspace: WorkspaceActor, delivery: EventDelivery, reason: string): Promise<void> {
  const endpoint = await tx.webhookEndpoint.findUniqueOrThrow({ where: { id: delivery.endpointId } });
  if (endpoint.deletedAt || !endpoint.active) throw conflict("The destination is deleted or paused. Enable it first");
  const { count } = await tx.eventDelivery.updateMany({
    where: { id: delivery.id, status: { in: ["DELIVERED", "DEAD"] }, attemptCount: delivery.attemptCount },
    data: { status: "PENDING", attemptLimit: delivery.attemptCount + endpoint.maxAttempts, nextAttemptAt: new Date(), lockedUntil: null },
  });
  if (count === 0) throw conflict("This delivery is already in progress");
  await tx.deadLetterEvent.updateMany({ where: { deliveryId: delivery.id, resolvedAt: null }, data: { resolution: "REPLAYED", resolvedAt: new Date() } });
  await recordReplay(tx, workspace, delivery.eventId, delivery.id, reason);
  await tx.processingJob.create({ data: { queue: "deliveries", refId: delivery.id } });
}

async function reprocessEvent(tx: Tx, workspace: WorkspaceActor, eventId: string, reason: string): Promise<void> {
  const { count } = await tx.webhookEvent.updateMany({ where: { id: eventId, status: "FAILED" }, data: { status: "RECEIVED", processAttempts: 0 } });
  if (count === 0) throw conflict("Only failed events can be reprocessed");
  await tx.deadLetterEvent.updateMany({ where: { eventId, deliveryId: null, resolvedAt: null }, data: { resolution: "REPLAYED", resolvedAt: new Date() } });
  await recordReplay(tx, workspace, eventId, null, reason);
  await tx.processingJob.create({ data: { queue: "events", refId: eventId } });
}

export function eventRoutes(api: Api, ctx: AppContext) {
  api.workspace("events:read", "get", "/events", "events", {
    summary: "Search events",
    query: pageQuery.extend({
      status: z.enum(EventStatus).optional(), eventType: z.enum(EVENT_TYPES).optional(), provider: z.enum(Provider).optional(), connectionId: z.uuid().optional(),
      q: z.string().trim().max(255).optional(), from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional(),
    }),
  }, async ({ tenantId }, { query }) => {
    const { q, from, to } = query;
    const rows = await ctx.db.webhookEvent.findMany({
      where: {
        tenantId, ...(query.status && { status: query.status }), ...(query.eventType && { eventType: query.eventType }), ...(query.provider && { provider: query.provider }), ...(query.connectionId && { connectionId: query.connectionId }),
        ...(q && { OR: [{ paymentRef: q }, { gatewayEventId: q }, { providerEventType: q }, ...(UUID.test(q) ? [{ id: q }] : [])] }),
        ...((from ?? to) && { receivedAt: { ...(from && { gte: new Date(from) }), ...(to && { lt: new Date(to) }) } }),
      },
      select: {
        id: true, provider: true, eventType: true, providerEventType: true, gatewayEventId: true, paymentRef: true, status: true, duplicateCount: true, occurredAt: true, receivedAt: true,
        connection: { select: { name: true } }, deliveries: { select: { status: true } },
      },
      orderBy: [{ receivedAt: query.order }, { id: query.order }], ...pageArgs(query),
    });
    return toPage(rows, query.limit, ({ connection, deliveries, ...row }) => ({ ...row, gateway: connection.name, deliveries: deliveries.map((delivery) => delivery.status) }));
  });

  api.workspace("events:read", "get", "/events/:id", "events", { summary: "Event with deliveries, attempts and replays", params: idParam }, async ({ tenantId }, { params }) => {
    const event = await ctx.db.webhookEvent.findFirst({
      where: { id: params.id, tenantId },
      select: {
        id: true, provider: true, eventType: true, providerEventType: true, gatewayEventId: true, paymentRef: true, status: true, processError: true, processAttempts: true, duplicateCount: true, lastDuplicateAt: true,
        occurredAt: true, receivedAt: true, processedAt: true, payloadPurgedAt: true, normalized: true, headers: true, connection: { select: { id: true, name: true } },
        deliveries: { select: { ...deliveryFields, attempts: { orderBy: { number: "desc" }, take: 50 } }, orderBy: { createdAt: "asc" } }, replays: { orderBy: { createdAt: "desc" }, take: 50 },
      },
    });
    if (!event) throw notFound("Event");
    return event;
  });

  api.workspace("events:read", "get", "/events/:id/payload", "events", { summary: "The original request body, byte for byte", params: idParam }, async ({ tenantId }, { params, res }) => {
    const event = await ctx.db.webhookEvent.findFirst({ where: { id: params.id, tenantId }, select: { rawBody: true } });
    if (!event) throw notFound("Event");
    if (!event.rawBody) throw new HttpError(410, "payload_expired", "This payload passed your plan's retention period and was deleted");
    // Attacker-influenced bytes: never let a browser render them.
    res.setHeader("Content-Security-Policy", "sandbox");
    res.type("text/plain").send(Buffer.from(event.rawBody).toString("utf8"));
  });

  api.workspace("events:replay", "post", "/events/:id/replay", "events", {
    summary: "Reprocess a failed event, or send a processed one to a destination again", params: idParam, status: 202, body: reasonBody.extend({ endpointId: z.uuid().optional() }),
  }, async (workspace, { req, params, body }) => {
    const { tenantId } = workspace;
    return ctx.db.$transaction(async (tx) => {
      const event = await tx.webhookEvent.findFirst({ where: { id: params.id, tenantId }, select: { id: true, status: true } });
      if (!event) throw notFound("Event");
      if (event.status === "FAILED") {
        await reprocessEvent(tx, workspace, event.id, body.reason);
      } else {
        if (!body.endpointId) throw new HttpError(400, "endpoint_required", "Choose a destination to replay to");
        const endpoint = await tx.webhookEndpoint.findFirst({ where: { id: body.endpointId, tenantId, deletedAt: null } });
        if (!endpoint) throw notFound("Destination");
        const existing = await tx.eventDelivery.findUnique({ where: { eventId_endpointId: { eventId: event.id, endpointId: endpoint.id } } });
        if (existing) {
          await replayDelivery(tx, workspace, existing, body.reason);
        } else {
          if (!endpoint.active) throw conflict("The destination is paused. Enable it first");
          const delivery = await tx.eventDelivery.create({ data: { tenantId, eventId: event.id, endpointId: endpoint.id, attemptLimit: endpoint.maxAttempts } });
          await recordReplay(tx, workspace, event.id, delivery.id, body.reason);
          await tx.processingJob.create({ data: { queue: "deliveries", refId: delivery.id } });
        }
      }
      await auditWorkspace(tx, req, workspace, { action: "event.replayed", targetType: "event", targetId: event.id, metadata: { reason: body.reason } });
      return { queued: true };
    });
  });

  api.workspace("events:read", "get", "/deliveries", "deliveries", {
    summary: "List deliveries", query: pageQuery.extend({ status: z.enum(DeliveryStatus).optional(), endpointId: z.uuid().optional(), eventId: z.uuid().optional() }),
  }, async ({ tenantId }, { query }) => {
    const rows = await ctx.db.eventDelivery.findMany({
      where: { tenantId, ...(query.status && { status: query.status }), ...(query.endpointId && { endpointId: query.endpointId }), ...(query.eventId && { eventId: query.eventId }) },
      select: { ...deliveryFields, event: { select: { eventType: true, provider: true, paymentRef: true } } }, orderBy: [{ createdAt: query.order }, { id: query.order }], ...pageArgs(query),
    });
    return toPage(rows, query.limit, (row) => row);
  });

  api.workspace("events:replay", "post", "/deliveries/:id/replay", "deliveries", { summary: "Send a finished delivery again", params: idParam, body: reasonBody, status: 202 }, async (workspace, { req, params, body }) => {
    await ctx.db.$transaction(async (tx) => {
      const delivery = await tx.eventDelivery.findFirst({ where: { id: params.id, tenantId: workspace.tenantId } });
      if (!delivery) throw notFound("Delivery");
      await replayDelivery(tx, workspace, delivery, body.reason);
      await auditWorkspace(tx, req, workspace, { action: "delivery.replayed", targetType: "delivery", targetId: delivery.id, metadata: { reason: body.reason } });
    });
    return { queued: true };
  });

  api.workspace("events:read", "get", "/dead-letters", "dead letters", { summary: "List dead letters", query: pageQuery.extend({ state: z.enum(["open", "resolved"]).default("open") }) }, async ({ tenantId }, { query }) => {
    const rows = await ctx.db.deadLetterEvent.findMany({
      where: { tenantId, resolvedAt: query.state === "open" ? null : { not: null } },
      include: { event: { select: { eventType: true, provider: true, paymentRef: true } }, delivery: { select: { attemptCount: true, endpoint: { select: { url: true } } } } },
      orderBy: [{ createdAt: query.order }, { id: query.order }], ...pageArgs(query),
    });
    return toPage(rows, query.limit, (row) => ({
      id: row.id, eventId: row.eventId, deliveryId: row.deliveryId, errorClass: row.errorClass, reason: row.reason, resolution: row.resolution, resolvedAt: row.resolvedAt, createdAt: row.createdAt,
      eventType: row.event.eventType, provider: row.event.provider, paymentRef: row.event.paymentRef, attempts: row.delivery?.attemptCount ?? null, destination: row.delivery?.endpoint.url ?? null,
    }));
  });

  const idsBody = reasonBody.extend({ ids: z.array(z.uuid()).min(1).max(100) });
  api.workspace("events:replay", "post", "/dead-letters/replay", "dead letters", { summary: "Replay dead letters", body: idsBody, status: 202 }, async (workspace, { req, body }) => {
    const skipped: Array<{ id: string; reason: string }> = [];
    for (const id of new Set(body.ids)) {
      try {
        // One transaction each, so one paused destination does not block the rest.
        await ctx.db.$transaction(async (tx) => {
          const row = await tx.deadLetterEvent.findFirst({ where: { id, tenantId: workspace.tenantId, resolvedAt: null }, include: { delivery: true } });
          if (!row) throw notFound("Dead letter");
          if (row.delivery) await replayDelivery(tx, workspace, row.delivery, body.reason);
          else await reprocessEvent(tx, workspace, row.eventId, body.reason);
          await auditWorkspace(tx, req, workspace, { action: "dead_letter.replayed", targetType: "event", targetId: row.eventId, metadata: { reason: body.reason } });
        });
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        skipped.push({ id, reason: error.message });
      }
    }
    return { queued: new Set(body.ids).size - skipped.length, skipped };
  });
  api.workspace("events:replay", "post", "/dead-letters/discard", "dead letters", { summary: "Close dead letters without replaying", body: idsBody }, async (workspace, { req, body }) => {
    const [{ count }] = await ctx.db.$transaction([
      ctx.db.deadLetterEvent.updateMany({ where: { id: { in: body.ids }, tenantId: workspace.tenantId, resolvedAt: null }, data: { resolution: "DISCARDED", resolvedAt: new Date() } }),
      auditWorkspace(ctx.db, req, workspace, { action: "dead_letter.discarded", metadata: { ids: body.ids, reason: body.reason } }),
    ]);
    return { discarded: count };
  });

  api.workspace("events:read", "get", "/replays", "events", { summary: "Replay history", query: pageQuery }, async ({ tenantId }, { query }) => {
    const rows = await ctx.db.replayHistory.findMany({
      where: { tenantId }, include: { event: { select: { eventType: true, provider: true, status: true } }, delivery: { select: { status: true, endpoint: { select: { url: true } } } } },
      orderBy: [{ createdAt: query.order }, { id: query.order }], ...pageArgs(query),
    });
    return toPage(rows, query.limit, (row) => ({
      id: row.id, eventId: row.eventId, eventType: row.event.eventType, provider: row.event.provider, destination: row.delivery?.endpoint.url ?? null, outcome: row.delivery?.status ?? row.event.status,
      operatorName: row.operatorName, operatorType: row.operatorType, reason: row.reason, createdAt: row.createdAt,
    }));
  });
}
