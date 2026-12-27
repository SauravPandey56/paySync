import { randomToken, sha256Hex, GATEWAYS } from "@paysync/core";
import { TenantStatus, type AdminUser } from "@paysync/database";
import type { Request } from "express";
import { Secret, TOTP } from "otpauth";
import { z } from "zod";
import { auditAdmin, auditSecurity } from "../audit.js";
import type { AppContext } from "../context.js";
import { conflict, notFound, unauthorized } from "../http/errors.js";
import type { Limiters } from "../http/rate-limit.js";
import {
  idParam,
  pageArgs,
  pageQuery,
  toPage,
  type Api,
} from "../http/router.js";
import {
  clearAdminSession,
  startAdminSession,
  type AdminActor,
} from "../http/session.js";
import { lockoutUntil, passwordSchema } from "../passwords.js";
import { planFor } from "./plan.js";
import { platformSettings, platformSettingsSchema } from "./settings.js";

const PERIOD = 30;
export const totpContext = (username: string) => `admin-totp:${username}`;
const totpFor = (username: string, secret: string) =>
  new TOTP({
    issuer: "PaySync Admin",
    label: username,
    secret: Secret.fromBase32(secret),
    period: PERIOD,
  });

export async function newAdminCredentials(
  ctx: Pick<AppContext, "box" | "passwords">,
  username: string,
  password: string,
) {
  const secret = new Secret({ size: 20 }).base32;
  const recoveryCodes = Array.from({ length: 8 }, () => randomToken(9));
  return {
    otpauthUrl: totpFor(username, secret).toString(),
    recoveryCodes,
    data: {
      passwordHash: await ctx.passwords.hash(password),
      totpSecretEnc: ctx.box.seal(secret, totpContext(username)),
      totpLastStep: 0n,
      recoveryHashes: recoveryCodes.map((code) => sha256Hex(code)),
      failedLoginCount: 0,
      lockedUntil: null,
    },
  };
}

/** Accepts a TOTP code or a recovery code. Either works once. */
async function consumeSecondFactor(
  ctx: AppContext,
  admin: AdminUser,
  code: string,
): Promise<boolean> {
  if (/^\d{6}$/.test(code)) {
    const delta = totpFor(
      admin.username,
      ctx.box.open(admin.totpSecretEnc, totpContext(admin.username)),
    ).validate({ token: code, window: 1 });
    if (delta === null) return false;
    const step = BigInt(Math.floor(Date.now() / 1000 / PERIOD) + delta);
    const { count } = await ctx.db.adminUser.updateMany({
      where: { id: admin.id, totpLastStep: { lt: step } },
      data: { totpLastStep: step },
    });
    return count === 1;
  }
  const hash = sha256Hex(code);
  // Removed in the database, so two codes used at once cannot restore each other.
  return (
    (await ctx.db
      .$executeRaw`UPDATE "AdminUser" SET "recoveryHashes" = array_remove("recoveryHashes", ${hash}) WHERE "id" = ${admin.id}::uuid AND ${hash} = ANY("recoveryHashes")`) ===
    1
  );
}

const reasonBody = z.object({
  reason: z.string().trim().min(3, "Give a reason").max(500),
});

export function adminRoutes(api: Api, ctx: AppContext, limiters: Limiters) {
  api.public(
    "post",
    "/admin/auth/login",
    "admin",
    {
      summary: "Administrator sign in",
      before: [limiters.adminAuth],
      body: z.object({
        username: z.string().trim().toLowerCase().min(1).max(64),
        password: z.string().min(1).max(128),
        code: z.string().trim().min(6).max(32),
      }),
    },
    async ({ req, res, body }) => {
      const admin = await ctx.db.adminUser.findUnique({
        where: { username: body.username },
      });
      const { matches, outdated } = await ctx.passwords.verify(
        admin?.passwordHash ?? null,
        body.password,
      );
      const usable =
        admin &&
        !admin.disabledAt &&
        !(admin.lockedUntil && admin.lockedUntil > new Date());
      const accepted =
        usable && matches && (await consumeSecondFactor(ctx, admin, body.code));
      if (!accepted) {
        if (usable) {
          const { failedLoginCount } = await ctx.db.adminUser.update({
            where: { id: admin.id },
            data: { failedLoginCount: { increment: 1 } },
          });
          await ctx.db.adminUser.update({
            where: { id: admin.id },
            data: { lockedUntil: lockoutUntil(failedLoginCount) },
          });
        }
        await auditSecurity(ctx.db, req, body.username, {
          admin: true,
          action: "admin.login_failed",
          ...(admin && { actorId: admin.id }),
        });
        // One message for every cause, so a guesser cannot tell which factor was wrong.
        throw unauthorized(
          "Sign in failed. Check your details, or wait if you have tried several times",
        );
      }
      await ctx.db.adminUser.update({
        where: { id: admin.id },
        data: { failedLoginCount: 0, lockedUntil: null },
      });
      if (outdated)
        await ctx.db.adminUser.updateMany({
          where: { id: admin.id, passwordHash: admin.passwordHash },
          data: { passwordHash: await ctx.passwords.hash(body.password) },
        });
      await auditAdmin(ctx.db, req, { admin }, { action: "admin.login" });
      await startAdminSession(ctx, req, res, admin.id);
      return { username: admin.username, role: admin.role };
    },
  );
  api.admin(
    "read",
    "post",
    "/admin/auth/logout",
    { summary: "Sign out", status: 204 },
    async ({ sessionId }, { res }) => {
      await ctx.db.adminSession.deleteMany({ where: { id: sessionId } });
      clearAdminSession(ctx, res);
    },
  );
  api.admin(
    "read",
    "get",
    "/admin/auth/me",
    { summary: "Signed-in administrator" },
    async ({ admin }) => ({
      username: admin.username,
      role: admin.role,
      recoveryCodesLeft: admin.recoveryHashes.length,
    }),
  );

  api.admin(
    "read",
    "get",
    "/admin/overview",
    { summary: "Platform overview" },
    async () => {
      const dayAgo = new Date(Date.now() - 86_400_000);
      const [
        tenants,
        activeUsers,
        users,
        eventsTotal,
        eventsDay,
        deliveries,
        deadLetters,
        connections,
        runs,
        outbox,
        stuck,
      ] = await Promise.all([
        ctx.db.tenant.groupBy({ by: ["status"], _count: true }),
        ctx.db.session
          .findMany({
            where: {
              lastSeenAt: { gte: new Date(Date.now() - 7 * 86_400_000) },
            },
            distinct: ["userId"],
            select: { userId: true },
          })
          .then((rows) => rows.length),
        ctx.db.user.count(),
        ctx.db.webhookEvent.count({ where: { status: "PROCESSED" } }),
        ctx.db.webhookEvent.count({ where: { receivedAt: { gte: dayAgo } } }),
        ctx.db.eventDelivery.groupBy({ by: ["status"], _count: true }),
        ctx.db.deadLetterEvent.count({ where: { resolvedAt: null } }),
        ctx.db.gatewayConnection.findMany({
          select: {
            provider: true,
            status: true,
            lastEventAt: true,
            lastSignatureFailureAt: true,
          },
        }),
        ctx.db.reconciliationRun.groupBy({
          by: ["status"],
          where: { createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) } },
          _count: true,
        }),
        ctx.db.processingJob.count({
          where: { dispatchedAt: null, availableAt: { lte: new Date() } },
        }),
        ctx.db.webhookEvent.count({
          where: {
            status: "RECEIVED",
            receivedAt: { lt: new Date(Date.now() - 10 * 60_000) },
          },
        }),
      ]);
      const gateways = Object.entries(GATEWAYS).map(([provider, { label }]) => {
        const own = connections.filter(
          (row) => row.provider === provider && row.status === "ACTIVE",
        );
        return {
          provider,
          label,
          connections: own.length,
          failing: own.filter(
            (row) =>
              row.lastSignatureFailureAt &&
              (!row.lastEventAt ||
                row.lastSignatureFailureAt > row.lastEventAt),
          ).length,
        };
      });
      return {
        tenants: Object.fromEntries(
          tenants.map((row) => [row.status, row._count]),
        ),
        users,
        activeUsers,
        eventsTotal,
        eventsDay,
        deliveries: Object.fromEntries(
          deliveries.map((row) => [row.status, row._count]),
        ),
        deadLetters,
        gateways,
        runs: Object.fromEntries(runs.map((row) => [row.status, row._count])),
        outboxBacklog: outbox,
        stuckEvents: stuck,
      };
    },
  );

  api.admin(
    "read",
    "get",
    "/admin/queues",
    { summary: "Queue depth and worker presence" },
    async () => {
      try {
        const data = await Promise.all(
          Object.entries(ctx.queues).map(async ([name, queue]) => {
            const [counts, workers] = await Promise.all([
              queue.getJobCounts("waiting", "active", "delayed", "failed"),
              queue.getWorkersCount(),
            ]);
            return { name, ...counts, workers };
          }),
        );
        return { available: true, data };
      } catch (error) {
        ctx.log.warn({ err: error }, "queue stats unavailable");
        return { available: false, data: [] };
      }
    },
  );

  api.admin(
    "read",
    "get",
    "/admin/tenants",
    {
      summary: "Search workspaces",
      query: pageQuery.extend({
        q: z.string().trim().max(200).optional(),
        status: z.enum(TenantStatus).optional(),
      }),
    },
    async (_actor, { query }) => {
      const rows = await ctx.db.tenant.findMany({
        where: {
          ...(query.status && { status: query.status }),
          ...(query.q && {
            OR: [
              { name: { contains: query.q, mode: "insensitive" } },
              {
                memberships: {
                  some: {
                    user: { email: { contains: query.q, mode: "insensitive" } },
                  },
                },
              },
            ],
          }),
        },
        include: {
          subscription: { select: { plan: true, status: true } },
          _count: {
            select: { memberships: true, connections: true, endpoints: true },
          },
        },
        omit: { slackWebhookEnc: true },
        orderBy: [{ createdAt: query.order }, { id: query.order }],
        ...pageArgs(query),
      });
      return toPage(rows, query.limit, ({ _count, ...row }) => ({
        ...row,
        members: _count.memberships,
        gateways: _count.connections,
        endpoints: _count.endpoints,
      }));
    },
  );
  api.admin(
    "read",
    "get",
    "/admin/tenants/:id",
    { summary: "Workspace detail", params: idParam },
    async (_actor, { params }) => {
      const tenant = await ctx.db.tenant.findUnique({
        where: { id: params.id },
        omit: { slackWebhookEnc: true },
        include: {
          subscription: true,
          memberships: {
            include: {
              user: {
                select: { id: true, name: true, email: true, disabledAt: true },
              },
            },
          },
          // Credentials are not selected: administrators never see them, encrypted or not.
          connections: {
            select: {
              id: true,
              name: true,
              provider: true,
              mode: true,
              status: true,
              lastEventAt: true,
              signatureFailures: true,
            },
          },
          endpoints: {
            where: { deletedAt: null },
            select: {
              id: true,
              url: true,
              active: true,
              consecutiveFailures: true,
              lastSuccessAt: true,
            },
          },
        },
      });
      if (!tenant) throw notFound("Workspace");
      const [plan, usage, deadLetters] = await Promise.all([
        planFor(ctx.db, tenant.id),
        ctx.db.usageCounter.findMany({
          where: { tenantId: tenant.id },
          orderBy: { period: "desc" },
          take: 6,
        }),
        ctx.db.deadLetterEvent.count({
          where: { tenantId: tenant.id, resolvedAt: null },
        }),
      ]);
      return { ...tenant, plan: plan.id, usage, openDeadLetters: deadLetters };
    },
  );

  const setStatus = (
    actor: AdminActor,
    req: Request,
    id: string,
    status: TenantStatus,
    reason: string,
  ) =>
    ctx.db.$transaction(async (tx) => {
      const { count } = await tx.tenant.updateMany({
        where: { id, status: { not: status } },
        data: {
          status,
          suspendedReason: status === "SUSPENDED" ? reason : null,
        },
      });
      if (count === 0)
        throw conflict(
          "The workspace does not exist or is already in this state",
        );
      await auditAdmin(tx, req, actor, {
        action:
          status === "SUSPENDED"
            ? "admin.tenant_suspended"
            : "admin.tenant_reactivated",
        tenantId: id,
        targetType: "tenant",
        targetId: id,
        metadata: { reason },
      });
    });
  api.admin(
    "operate",
    "post",
    "/admin/tenants/:id/suspend",
    {
      summary: "Suspend a workspace",
      params: idParam,
      body: reasonBody,
      status: 204,
    },
    async (actor, { req, params, body }) => {
      await setStatus(actor, req, params.id, "SUSPENDED", body.reason);
    },
  );
  api.admin(
    "operate",
    "post",
    "/admin/tenants/:id/reactivate",
    {
      summary: "Reactivate a workspace",
      params: idParam,
      body: reasonBody,
      status: 204,
    },
    async (actor, { req, params, body }) => {
      await setStatus(actor, req, params.id, "ACTIVE", body.reason);
    },
  );

  api.admin(
    "operate",
    "post",
    "/admin/users/:id/disable",
    {
      summary: "Disable a user and end their sessions",
      params: idParam,
      body: reasonBody,
      status: 204,
    },
    async (actor, { req, params, body }) => {
      await ctx.db.$transaction(async (tx) => {
        const { count } = await tx.user.updateMany({
          where: { id: params.id, disabledAt: null },
          data: { disabledAt: new Date() },
        });
        if (count === 0)
          throw conflict("The user does not exist or is already disabled");
        await tx.session.deleteMany({ where: { userId: params.id } });
        await auditAdmin(tx, req, actor, {
          action: "admin.user_disabled",
          targetType: "user",
          targetId: params.id,
          metadata: { reason: body.reason },
        });
      });
    },
  );
  api.admin(
    "operate",
    "post",
    "/admin/users/:id/enable",
    {
      summary: "Enable a user",
      params: idParam,
      body: reasonBody,
      status: 204,
    },
    async (actor, { req, params, body }) => {
      await ctx.db.$transaction(async (tx) => {
        const { count } = await tx.user.updateMany({
          where: { id: params.id, disabledAt: { not: null } },
          data: { disabledAt: null, failedLoginCount: 0, lockedUntil: null },
        });
        if (count === 0)
          throw conflict("The user does not exist or is not disabled");
        await auditAdmin(tx, req, actor, {
          action: "admin.user_enabled",
          targetType: "user",
          targetId: params.id,
          metadata: { reason: body.reason },
        });
      });
    },
  );

  api.admin(
    "read",
    "get",
    "/admin/dead-letters",
    { summary: "Open dead letters by workspace" },
    async () => {
      const groups = await ctx.db.deadLetterEvent.groupBy({
        by: ["tenantId", "errorClass"],
        where: { resolvedAt: null },
        _count: true,
        _min: { createdAt: true },
        orderBy: { _count: { tenantId: "desc" } },
        take: 100,
      });
      const names = new Map(
        (
          await ctx.db.tenant.findMany({
            where: { id: { in: groups.map((group) => group.tenantId) } },
            select: { id: true, name: true },
          })
        ).map((row) => [row.id, row.name]),
      );
      return {
        data: groups.map((group) => ({
          tenantId: group.tenantId,
          tenant: names.get(group.tenantId) ?? "Unknown",
          errorClass: group.errorClass,
          count: group._count,
          oldest: group._min.createdAt,
        })),
      };
    },
  );

  api.admin(
    "read",
    "get",
    "/admin/audit-logs",
    {
      summary: "Platform audit trail",
      query: pageQuery.extend({
        scope: z
          .enum(["all", "security", "admin", "logins", "roles"])
          .default("all"),
        tenantId: z.uuid().optional(),
      }),
    },
    async (_actor, { query }) => {
      const scope =
        query.scope === "security"
          ? {
              OR: [
                { action: { startsWith: "auth." } },
                { action: { startsWith: "admin.login" } },
              ],
            }
          : query.scope === "admin"
            ? { actorType: "ADMIN" }
            : query.scope === "logins"
              ? { actorType: "ADMIN", action: { startsWith: "admin.login" } }
              : query.scope === "roles"
                ? { action: { startsWith: "member." } }
                : {};
      const rows = await ctx.db.auditLog.findMany({
        where: {
          ...scope,
          ...(query.tenantId && { tenantId: query.tenantId }),
        },
        orderBy: { id: query.order },
        ...pageArgs(query),
      });
      return toPage(rows, query.limit, (row) => row);
    },
  );

  api.admin(
    "read",
    "get",
    "/admin/settings",
    { summary: "Platform settings" },
    async () => platformSettings(ctx.db),
  );
  api.admin(
    "configure",
    "put",
    "/admin/settings",
    { summary: "Change platform settings", body: platformSettingsSchema },
    async (actor, { req, body }) => {
      await ctx.db.$transaction([
        ...Object.entries(body).map(([key, value]) =>
          ctx.db.platformSetting.upsert({
            where: { key },
            create: { key, value },
            update: { value },
          }),
        ),
        auditAdmin(ctx.db, req, actor, {
          action: "admin.settings_changed",
          metadata: body,
        }),
      ]);
      return body;
    },
  );

  api.admin(
    "configure",
    "get",
    "/admin/admins",
    { summary: "List administrators" },
    async () => ({
      data: await ctx.db.adminUser.findMany({
        select: {
          id: true,
          username: true,
          role: true,
          disabledAt: true,
          lockedUntil: true,
          createdAt: true,
          sessions: {
            select: { ip: true, lastSeenAt: true },
            orderBy: { lastSeenAt: "desc" },
            take: 1,
          },
        },
        orderBy: { createdAt: "asc" },
      }),
    }),
  );
  api.admin(
    "configure",
    "post",
    "/admin/admins/:id/disable",
    {
      summary: "Disable an administrator and end their sessions",
      params: idParam,
      body: reasonBody,
      status: 204,
    },
    async (actor, { req, params, body }) => {
      if (params.id === actor.admin.id)
        throw conflict("You cannot disable your own account");
      await ctx.db.$transaction(async (tx) => {
        const { count } = await tx.adminUser.updateMany({
          where: { id: params.id, disabledAt: null },
          data: { disabledAt: new Date() },
        });
        if (count === 0)
          throw conflict(
            "The administrator does not exist or is already disabled",
          );
        await tx.adminSession.deleteMany({ where: { adminId: params.id } });
        await auditAdmin(tx, req, actor, {
          action: "admin.admin_disabled",
          targetType: "admin",
          targetId: params.id,
          metadata: { reason: body.reason },
        });
      });
    },
  );
}
export { passwordSchema };
