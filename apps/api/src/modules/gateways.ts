import { randomUUID } from "node:crypto";
import { GatewayApiError, GATEWAYS, randomToken, validateCredentials, type GatewayAdapter } from "@paysync/core";
import { isUniqueViolation, Provider, type GatewayConnection } from "@paysync/database";
import { z } from "zod";
import { auditSensitive, auditWorkspace } from "../audit.js";
import type { AppContext } from "../context.js";
import { badRequest, conflict, notFound, planLimit } from "../http/errors.js";
import { idParam, type Api } from "../http/router.js";
import { credentialContext, openCredentials } from "./ingest.js";
import { assertWithinPlan, planFor } from "./plan.js";

const ROTATION_GRACE_MS = 24 * 3_600_000;
const providerSchema = z.enum(Provider);
const credentialsSchema = z.record(z.string().max(50), z.string().max(4096));
const nameSchema = z.string().trim().min(1, "Enter a name").max(80);

export const syncScope = ({ sync }: GatewayAdapter) => [...(sync?.payments ? ["payments"] : []), ...(sync?.refunds ? ["refunds"] : []), ...(sync?.settlements ? ["settlements"] : [])];

export function gatewayRoutes(api: Api, ctx: AppContext) {
  function present(row: GatewayConnection & { store: { name: string } }) {
    const credentials = openCredentials(ctx, row.id, row.credentialsEnc);
    const adapter = GATEWAYS[row.provider];
    const recentFailure = row.lastSignatureFailureAt && (!row.lastEventAt || row.lastSignatureFailureAt > row.lastEventAt);
    return {
      id: row.id, provider: row.provider, label: adapter.label, name: row.name, mode: row.mode, status: row.status,
      store: { id: row.storeId, name: row.store.name }, webhookUrl: `${ctx.env.INGEST_URL}/ingest/${row.ingestToken}`,
      health: row.status === "DISABLED" ? "disabled" : recentFailure ? "failing" : row.lastEventAt ? "healthy" : "waiting",
      // Secrets are write-only: only the fact that one is stored is returned.
      credentials: adapter.credentialFields.map((field) => ({ key: field.key, label: field.label, configured: Boolean(credentials[field.key]), value: field.secret ? null : (credentials[field.key] ?? null) })),
      canCheck: Boolean(adapter.checkCredentials), syncs: syncScope(adapter), credentialsStored: Object.keys(credentials).length > 0, signsBody: adapter.signsBody,
      lastEventAt: row.lastEventAt, signatureFailures: row.signatureFailures, lastSignatureFailureAt: row.lastSignatureFailureAt,
      lastValidatedAt: row.lastValidatedAt, lastValidationError: row.lastValidationError, lastSyncedAt: row.lastSyncedAt,
      rotationEndsAt: row.previousValidUntil && row.previousValidUntil > new Date() ? row.previousValidUntil : null, createdAt: row.createdAt,
    };
  }
  async function load(tenantId: string, id: string) {
    const row = await ctx.db.gatewayConnection.findFirst({ where: { id, tenantId }, include: { store: { select: { name: true } } } });
    if (!row) throw notFound("Gateway");
    return row;
  }
  function accept(provider: Provider, input: Record<string, string>) {
    const { credentials, errors } = validateCredentials(provider, input);
    if (Object.keys(errors).length > 0) throw badRequest("Some credentials are invalid", errors);
    return credentials;
  }

  api.workspace("gateways:read", "get", "/gateways/providers", "gateways", { summary: "Supported gateways and the credentials each needs" }, async () => ({
    data: Object.entries(GATEWAYS).map(([id, adapter]) => ({
      id, label: adapter.label, docsUrl: adapter.docsUrl, credentialFields: adapter.credentialFields, signsBody: adapter.signsBody,
      capabilities: { webhooks: true, credentialCheck: Boolean(adapter.checkCredentials), apiSync: syncScope(adapter) },
    })),
  }));
  api.workspace("gateways:read", "get", "/gateways", "gateways", { summary: "List gateway connections" }, async ({ tenantId }) => ({
    data: (await ctx.db.gatewayConnection.findMany({ where: { tenantId }, include: { store: { select: { name: true } } }, orderBy: { createdAt: "asc" } })).map(present),
  }));
  api.workspace("gateways:read", "get", "/gateways/:id", "gateways", { summary: "Get a gateway connection", params: idParam }, async ({ tenantId }, { params }) => present(await load(tenantId, params.id)));

  api.workspace("gateways:write", "post", "/gateways", "gateways", {
    summary: "Connect a gateway", status: 201,
    body: z.object({ provider: providerSchema, storeId: z.uuid(), name: nameSchema, mode: z.enum(["TEST", "LIVE"]), credentials: credentialsSchema }),
  }, async (workspace, { req, body }) => {
    const { tenantId } = workspace;
    const credentials = accept(body.provider, body.credentials);
    const id = randomUUID();
    try {
      await ctx.db.$transaction(async (tx) => {
        if (!(await tx.store.findFirst({ where: { id: body.storeId, tenantId } }))) throw notFound("Store");
        await assertWithinPlan(tx, tenantId, "gateways");
        await tx.gatewayConnection.create({
          data: { id, tenantId, storeId: body.storeId, provider: body.provider, name: body.name, mode: body.mode, ingestToken: randomToken(24), credentialsEnc: ctx.box.seal(JSON.stringify(credentials), credentialContext(id)) },
        });
        await auditWorkspace(tx, req, workspace, { action: "gateway.connected", targetType: "gateway", targetId: id, metadata: { provider: body.provider, mode: body.mode } });
      });
    } catch (error) {
      throw isUniqueViolation(error) ? conflict("A gateway with this name already exists") : error;
    }
    return present(await load(tenantId, id));
  });

  api.workspace("gateways:write", "patch", "/gateways/:id", "gateways", { summary: "Rename, enable or disable a gateway", params: idParam, body: z.object({ name: nameSchema, status: z.enum(["ACTIVE", "DISABLED"]) }).partial() }, async (workspace, { req, params, body }) => {
    const row = await load(workspace.tenantId, params.id);
    try {
      await ctx.db.$transaction(async (tx) => {
        if (body.status === "ACTIVE" && row.status === "DISABLED") {
          if (Object.keys(openCredentials(ctx, row.id, row.credentialsEnc)).length === 0) throw conflict("Enter new credentials before enabling this gateway");
          await assertWithinPlan(tx, workspace.tenantId, "gateways");
        }
        await tx.gatewayConnection.update({ where: { id: row.id }, data: body });
        await auditWorkspace(tx, req, workspace, { action: "gateway.updated", targetType: "gateway", targetId: row.id, metadata: body });
      });
    } catch (error) {
      throw isUniqueViolation(error) ? conflict("A gateway with this name already exists") : error;
    }
    return present(await load(workspace.tenantId, row.id));
  });

  api.workspace("gateways:write", "post", "/gateways/:id/rotate", "gateways", { summary: "Replace credentials. The old ones keep verifying webhooks for 24 hours", params: idParam, body: z.object({ credentials: credentialsSchema }) }, async (workspace, { req, params, body }) => {
    const row = await load(workspace.tenantId, params.id);
    // Fields left blank keep their stored value.
    const entered = Object.fromEntries(Object.entries(body.credentials).filter(([, value]) => value.trim() !== ""));
    const stored = openCredentials(ctx, row.id, row.credentialsEnc);
    const credentials = accept(row.provider, { ...stored, ...entered });
    // Revoked credentials are empty, and an empty secret must never verify a webhook.
    const keepOld = Object.keys(stored).length > 0;
    await ctx.db.$transaction(async (tx) => {
      await tx.gatewayConnection.update({
        where: { id: row.id },
        data: {
          credentialsEnc: ctx.box.seal(JSON.stringify(credentials), credentialContext(row.id)), previousCredentialsEnc: keepOld ? row.credentialsEnc : null,
          previousValidUntil: keepOld ? new Date(Date.now() + ROTATION_GRACE_MS) : null, lastValidatedAt: null, lastValidationError: null,
        },
      });
      await auditSensitive(tx, req, workspace, { action: "gateway.credentials_rotated", targetType: "gateway", targetId: row.id, metadata: { fields: Object.keys(entered) } }, `The credentials of ${row.name} were changed`);
    });
    return present(await load(workspace.tenantId, row.id));
  });

  api.workspace("gateways:write", "post", "/gateways/:id/revoke", "gateways", { summary: "Delete the stored credentials at once and disable the gateway", params: idParam }, async (workspace, { req, params }) => {
    const row = await load(workspace.tenantId, params.id);
    await ctx.db.$transaction(async (tx) => {
      await tx.gatewayConnection.update({
        where: { id: row.id },
        data: { status: "DISABLED", credentialsEnc: ctx.box.seal("{}", credentialContext(row.id)), previousCredentialsEnc: null, previousValidUntil: null, lastValidatedAt: null, lastValidationError: null },
      });
      await auditSensitive(tx, req, workspace, { action: "gateway.credentials_revoked", targetType: "gateway", targetId: row.id }, `The credentials of ${row.name} were revoked`);
    });
    return present(await load(workspace.tenantId, row.id));
  });

  api.workspace("gateways:write", "post", "/gateways/:id/check", "gateways", { summary: "Check API credentials with the provider", params: idParam }, async (workspace, { req, params }) => {
    const row = await load(workspace.tenantId, params.id);
    const { checkCredentials, label } = GATEWAYS[row.provider];
    if (!checkCredentials) throw badRequest(`${label} has no way to check credentials. They are proven when the first signed webhook arrives`);
    let problem: string | null = null;
    try {
      await checkCredentials(openCredentials(ctx, row.id, row.credentialsEnc), row.mode === "LIVE");
    } catch (error) {
      if (!(error instanceof GatewayApiError)) throw error;
      problem = error.message;
    }
    await ctx.db.gatewayConnection.update({ where: { id: row.id }, data: { lastValidatedAt: new Date(), lastValidationError: problem } });
    await auditWorkspace(ctx.db, req, workspace, { action: "gateway.credentials_checked", targetType: "gateway", targetId: row.id, metadata: { accepted: problem === null } });
    return { valid: problem === null, message: problem ?? `${label} accepted these credentials` };
  });

  api.workspace("gateways:write", "post", "/gateways/:id/sync", "gateways", { summary: "Import recent records from the provider API", params: idParam, status: 202 }, async (workspace, { req, params }) => {
    const row = await load(workspace.tenantId, params.id);
    if (!GATEWAYS[row.provider].sync) throw badRequest(`API sync is not available for ${GATEWAYS[row.provider].label}. Import a file instead`);
    const { limits } = await planFor(ctx.db, workspace.tenantId);
    if (!limits.apiSync) throw planLimit("API sync is part of the Growth and Business plans");
    if (row.status === "DISABLED") throw conflict("Enable this gateway before syncing");
    if (await ctx.db.processingJob.findFirst({ where: { queue: "sync", refId: row.id, createdAt: { gt: new Date(Date.now() - 60_000) } } })) throw conflict("A sync started less than a minute ago");
    await ctx.db.processingJob.create({ data: { queue: "sync", refId: row.id } });
    await auditWorkspace(ctx.db, req, workspace, { action: "gateway.sync_requested", targetType: "gateway", targetId: row.id });
    return { queued: true };
  });
}
