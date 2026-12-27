import { randomUUID } from "node:crypto";
import { assertPublicDestination, BlockedDestinationError, classifyStatus, EVENT_TYPES, randomToken, safeRequest, signDelivery } from "@paysync/core";
import type { WebhookEndpoint } from "@paysync/database";
import { z } from "zod";
import { auditSensitive, auditWorkspace } from "../audit.js";
import type { AppContext } from "../context.js";
import { badRequest, notFound } from "../http/errors.js";
import { idParam, type Api } from "../http/router.js";
import { assertWithinPlan } from "./plan.js";

const ROTATION_GRACE_MS = 24 * 3_600_000;
const MAX_ENDPOINT_EVENTS = EVENT_TYPES.length;

const fields = z.object({
  url: z.string().trim().max(2048), description: z.string().trim().max(200).default(""),
  eventTypes: z.array(z.enum(EVENT_TYPES)).min(1, "Choose at least one event").max(MAX_ENDPOINT_EVENTS).transform((types) => [...new Set(types)]),
  maxAttempts: z.number().int().min(1).max(15).default(8), timeoutMs: z.number().int().min(1000).max(30_000).default(10_000),
});

export const endpointContext = (id: string) => `endpoint:${id}`;

export function endpointRoutes(api: Api, ctx: AppContext) {
  const present = (row: WebhookEndpoint) => ({
    id: row.id, url: row.url, description: row.description, eventTypes: row.eventTypes, active: row.active, maxAttempts: row.maxAttempts, timeoutMs: row.timeoutMs,
    health: !row.active ? "paused" : row.circuitOpenUntil && row.circuitOpenUntil > new Date() ? "suspended" : row.consecutiveFailures > 0 ? "failing" : row.lastSuccessAt ? "healthy" : "waiting",
    consecutiveFailures: row.consecutiveFailures, circuitOpenUntil: row.circuitOpenUntil, lastSuccessAt: row.lastSuccessAt, lastFailureAt: row.lastFailureAt,
    rotationEndsAt: row.previousSecretUntil && row.previousSecretUntil > new Date() ? row.previousSecretUntil : null, createdAt: row.createdAt,
  });
  async function load(tenantId: string, id: string) {
    const row = await ctx.db.webhookEndpoint.findFirst({ where: { id, tenantId, deletedAt: null } });
    if (!row) throw notFound("Destination");
    return row;
  }
  const checkUrl = (url: string) => assertPublicDestination(url, ctx.env.ALLOW_PRIVATE_DESTINATIONS).catch((error: unknown) => {
    throw error instanceof BlockedDestinationError ? badRequest("Some fields are invalid", { url: error.message }) : error;
  });
  const newSecret = () => `whsec_${randomToken(32)}`;

  api.workspace("endpoints:read", "get", "/endpoints", "destinations", { summary: "List webhook destinations" }, async ({ tenantId }) => ({
    data: (await ctx.db.webhookEndpoint.findMany({ where: { tenantId, deletedAt: null }, orderBy: { createdAt: "asc" } })).map(present),
  }));
  api.workspace("endpoints:read", "get", "/endpoints/:id", "destinations", { summary: "Get a destination", params: idParam }, async ({ tenantId }, { params }) => present(await load(tenantId, params.id)));

  api.workspace("endpoints:write", "post", "/endpoints", "destinations", { summary: "Add a destination. The signing secret is returned once", status: 201, body: fields }, async (workspace, { req, body }) => {
    await checkUrl(body.url);
    const id = randomUUID();
    const secret = newSecret();
    const row = await ctx.db.$transaction(async (tx) => {
      await assertWithinPlan(tx, workspace.tenantId, "endpoints");
      const created = await tx.webhookEndpoint.create({ data: { ...body, id, tenantId: workspace.tenantId, secretEnc: ctx.box.seal(secret, endpointContext(id)) } });
      await auditSensitive(tx, req, workspace, { action: "endpoint.created", targetType: "endpoint", targetId: id, metadata: { url: body.url } }, `Events are now also sent to ${new URL(body.url).host}`);
      return created;
    });
    return { ...present(row), secret };
  });

  // Defaults apply on create only; a partial update must not reset omitted fields.
  const patch = z.object({ url: fields.shape.url, description: z.string().trim().max(200), eventTypes: fields.shape.eventTypes, maxAttempts: z.number().int().min(1).max(15), timeoutMs: z.number().int().min(1000).max(30_000), active: z.boolean() }).partial();
  api.workspace("endpoints:write", "patch", "/endpoints/:id", "destinations", { summary: "Update, pause or resume a destination", params: idParam, body: patch }, async (workspace, { req, params, body }) => {
    const row = await load(workspace.tenantId, params.id);
    if (body.url !== undefined && body.url !== row.url) await checkUrl(body.url);
    const reset = body.active === true || body.url !== undefined ? { consecutiveFailures: 0, circuitOpenUntil: null } : {};
    return ctx.db.$transaction(async (tx) => {
      const updated = await tx.webhookEndpoint.update({ where: { id: row.id }, data: { ...body, ...reset } });
      const entry = { action: "endpoint.updated", targetType: "endpoint", targetId: row.id, metadata: body };
      if (updated.url === row.url) await auditWorkspace(tx, req, workspace, entry);
      else await auditSensitive(tx, req, workspace, entry, `Events for ${new URL(row.url).host} now go to ${new URL(updated.url).host}`);
      return present(updated);
    });
  });

  api.workspace("endpoints:write", "delete", "/endpoints/:id", "destinations", { summary: "Delete a destination. Delivery history is kept", params: idParam, status: 204 }, async (workspace, { req, params }) => {
    const row = await load(workspace.tenantId, params.id);
    await ctx.db.$transaction([
      ctx.db.webhookEndpoint.update({ where: { id: row.id }, data: { deletedAt: new Date(), active: false } }),
      auditWorkspace(ctx.db, req, workspace, { action: "endpoint.deleted", targetType: "endpoint", targetId: row.id, metadata: { url: row.url } }),
    ]);
  });

  api.workspace("endpoints:write", "post", "/endpoints/:id/rotate-secret", "destinations", { summary: "Issue a new signing secret. Both secrets sign for 24 hours", params: idParam }, async (workspace, { req, params }) => {
    const row = await load(workspace.tenantId, params.id);
    const secret = newSecret();
    await ctx.db.$transaction(async (tx) => {
      await tx.webhookEndpoint.update({ where: { id: row.id }, data: { secretEnc: ctx.box.seal(secret, endpointContext(row.id)), previousSecretEnc: row.secretEnc, previousSecretUntil: new Date(Date.now() + ROTATION_GRACE_MS) } });
      await auditSensitive(tx, req, workspace, { action: "endpoint.secret_rotated", targetType: "endpoint", targetId: row.id }, `The signing secret for ${new URL(row.url).host} was replaced`);
    });
    return { secret };
  });

  api.workspace("endpoints:write", "post", "/endpoints/:id/test", "destinations", { summary: "Send a signed test event now", params: idParam }, async ({ tenantId }, { params }) => {
    const row = await load(tenantId, params.id);
    const id = randomUUID();
    const body = JSON.stringify({ id, type: "paysync.test", createdAt: new Date().toISOString(), data: {} });
    const startedAt = performance.now();
    try {
      const response = await safeRequest({
        url: row.url, method: "POST", body, timeoutMs: row.timeoutMs, maxResponseBytes: 1024, allowPrivate: ctx.env.ALLOW_PRIVATE_DESTINATIONS,
        headers: { "content-type": "application/json", "user-agent": "PaySync-Webhooks/1.0", "paysync-event-id": id, "paysync-signature": signDelivery(body, [ctx.box.open(row.secretEnc, endpointContext(row.id))]) },
      });
      return { ok: classifyStatus(response.status) === null, statusCode: response.status, durationMs: Math.round(performance.now() - startedAt), error: null };
    } catch (error) {
      // Internal network details must not reach the caller.
      const message = error instanceof BlockedDestinationError ? error.message : error instanceof Error && error.name === "TimeoutError" ? "The destination did not answer in time" : "The destination could not be reached";
      return { ok: false, statusCode: null, durationMs: Math.round(performance.now() - startedAt), error: message };
    }
  });
}
