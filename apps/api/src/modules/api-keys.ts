import {
  API_SCOPES,
  NOTIFICATION_TYPES,
  randomToken,
  sha256Hex,
  type NotificationType,
} from "@paysync/core";
import type { Prisma } from "@paysync/database";
import { z } from "zod";
import { auditSensitive, auditWorkspace } from "../audit.js";
import type { AppContext } from "../context.js";
import { conflict, forbidden, notFound } from "../http/errors.js";
import {
  idParam,
  pageArgs,
  pageQuery,
  toPage,
  type Api,
} from "../http/router.js";
import { API_KEY_PREFIX, type WorkspaceActor } from "../http/session.js";

function newKey() {
  const key = `${API_KEY_PREFIX}${randomToken(32)}`;
  return { key, data: { prefix: key.slice(0, 12), keyHash: sha256Hex(key) } };
}

export function apiKeyRoutes(api: Api, ctx: AppContext) {
  /** A key can never do more than the member who issues it. */
  function assertGrantable({ permissions }: WorkspaceActor, scopes: string[]) {
    if (
      scopes.some((scope) => !(permissions as ReadonlySet<string>).has(scope))
    )
      throw forbidden("You cannot grant a scope you do not have");
  }
  api.workspace(
    "keys:manage",
    "get",
    "/api-keys",
    "api keys",
    { summary: "List API keys. Secrets are never returned" },
    async ({ tenantId }) => ({
      data: await ctx.db.apiKey.findMany({
        where: { tenantId },
        omit: { keyHash: true, tenantId: true },
        orderBy: { createdAt: "desc" },
      }),
      scopes: API_SCOPES,
    }),
  );
  api.workspace(
    "keys:manage",
    "post",
    "/api-keys",
    "api keys",
    {
      summary: "Create an API key. The full key is returned once",
      status: 201,
      body: z.object({
        name: z.string().trim().min(1, "Enter a name").max(80),
        scopes: z.array(z.enum(API_SCOPES)).min(1, "Choose at least one scope"),
        expiresInDays: z.number().int().min(1).max(365).nullable().default(90),
      }),
    },
    async (workspace, { req, body }) => {
      assertGrantable(workspace, body.scopes);
      const { key, data } = newKey();
      const row = await ctx.db.$transaction(async (tx) => {
        const created = await tx.apiKey.create({
          data: {
            ...data,
            tenantId: workspace.tenantId,
            name: body.name,
            scopes: [...new Set(body.scopes)],
            createdById: workspace.actor.id,
            expiresAt: body.expiresInDays
              ? new Date(Date.now() + body.expiresInDays * 86_400_000)
              : null,
          },
        });
        await auditSensitive(
          tx,
          req,
          workspace,
          {
            action: "api_key.created",
            targetType: "api_key",
            targetId: created.id,
            metadata: { name: body.name, scopes: body.scopes },
          },
          `API key "${body.name}" was created`,
        );
        return created;
      });
      return { id: row.id, name: row.name, prefix: row.prefix, key };
    },
  );
  api.workspace(
    "keys:manage",
    "post",
    "/api-keys/:id/rotate",
    "api keys",
    {
      summary: "Replace a key. The old one stops working at once",
      params: idParam,
    },
    async (workspace, { req, params }) => {
      const { key, data } = newKey();
      return ctx.db.$transaction(async (tx) => {
        const row = await tx.apiKey.findFirst({
          where: { id: params.id, tenantId: workspace.tenantId },
        });
        if (!row) throw notFound("API key");
        assertGrantable(workspace, row.scopes);
        const { count } = await tx.apiKey.updateMany({
          where: { id: row.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        if (count === 0) throw conflict("This key is already revoked");
        const created = await tx.apiKey.create({
          data: {
            ...data,
            tenantId: row.tenantId,
            name: row.name,
            scopes: row.scopes,
            createdById: workspace.actor.id,
            expiresAt: row.expiresAt,
          },
        });
        await auditSensitive(
          tx,
          req,
          workspace,
          {
            action: "api_key.rotated",
            targetType: "api_key",
            targetId: created.id,
            metadata: { replaced: row.id },
          },
          `API key "${row.name}" was replaced`,
        );
        return {
          id: created.id,
          name: created.name,
          prefix: created.prefix,
          key,
        };
      });
    },
  );
  api.workspace(
    "keys:manage",
    "delete",
    "/api-keys/:id",
    "api keys",
    { summary: "Revoke an API key", params: idParam, status: 204 },
    async (workspace, { req, params }) => {
      await ctx.db.$transaction(async (tx) => {
        const { count } = await tx.apiKey.updateMany({
          where: {
            id: params.id,
            tenantId: workspace.tenantId,
            revokedAt: null,
          },
          data: { revokedAt: new Date() },
        });
        if (count === 0) throw notFound("Active API key");
        await auditWorkspace(tx, req, workspace, {
          action: "api_key.revoked",
          targetType: "api_key",
          targetId: params.id,
        });
      });
    },
  );
}

export function notificationRoutes(api: Api, ctx: AppContext) {
  const types = Object.keys(NOTIFICATION_TYPES) as NotificationType[];

  api.workspace(
    "workspace:read",
    "get",
    "/notifications",
    "notifications",
    { summary: "In-app notifications", query: pageQuery },
    async ({ tenantId }, { query }) => {
      const muted = await ctx.db.notificationPreference.findMany({
        where: { tenantId, inApp: false },
        select: { type: true },
      });
      const where = {
        tenantId,
        type: { notIn: muted.map((row) => row.type) },
      } satisfies Prisma.NotificationWhereInput;
      const [rows, unread] = await Promise.all([
        ctx.db.notification.findMany({
          where,
          omit: { dedupeKey: true, tenantId: true },
          orderBy: [{ lastSeenAt: query.order }, { id: query.order }],
          ...pageArgs(query),
        }),
        ctx.db.notification.count({ where: { ...where, readAt: null } }),
      ]);
      return { ...toPage(rows, query.limit, (row) => row), unread };
    },
  );
  api.workspace(
    "workspace:read",
    "post",
    "/notifications/read",
    "notifications",
    {
      summary: "Mark notifications as read",
      status: 204,
      body: z.object({ ids: z.array(z.uuid()).max(100).optional() }),
    },
    async ({ tenantId }, { body }) => {
      await ctx.db.notification.updateMany({
        where: {
          tenantId,
          readAt: null,
          ...(body.ids && { id: { in: body.ids } }),
        },
        data: { readAt: new Date() },
      });
    },
  );
  api.workspace(
    "workspace:read",
    "get",
    "/notifications/preferences",
    "notifications",
    { summary: "Notification preferences" },
    async ({ tenantId }) => {
      const rows = await ctx.db.notificationPreference.findMany({
        where: { tenantId },
      });
      return {
        data: types.map((type) => {
          const saved = rows.find((row) => row.type === type);
          return {
            type,
            label: NOTIFICATION_TYPES[type].label,
            email: saved?.email ?? NOTIFICATION_TYPES[type].email,
            slack: saved?.slack ?? true,
            inApp: saved?.inApp ?? true,
          };
        }),
      };
    },
  );
  api.workspace(
    "settings:manage",
    "put",
    "/notifications/preferences",
    "notifications",
    {
      summary: "Update notification preferences",
      status: 204,
      body: z.object({
        preferences: z
          .array(
            z.object({
              type: z.enum(types),
              email: z.boolean(),
              slack: z.boolean(),
              inApp: z.boolean(),
            }),
          )
          .max(types.length),
      }),
    },
    async (workspace, { req, body }) => {
      const { tenantId } = workspace;
      await ctx.db.$transaction(
        body.preferences.map(({ type, ...channels }) =>
          ctx.db.notificationPreference.upsert({
            where: { tenantId_type: { tenantId, type } },
            create: { tenantId, type, ...channels },
            update: channels,
          }),
        ),
      );
      await auditWorkspace(ctx.db, req, workspace, {
        action: "notifications.updated",
      });
    },
  );
}
