import { randomUUID } from "node:crypto";
import { assertPublicDestination, BlockedDestinationError, canManageRole, isTimeZone, nextRunAt, randomToken, sha256Hex } from "@paysync/core";
import { isUniqueViolation, type Role } from "@paysync/database";
import type { Request } from "express";
import { z } from "zod";
import type { Limiters } from "../http/rate-limit.js";
import { auditSensitive, auditWorkspace } from "../audit.js";
import type { AppContext } from "../context.js";
import { badRequest, conflict, forbidden, HttpError, notFound, planLimit } from "../http/errors.js";
import { idParam, pageArgs, pageQuery, toPage, type Api } from "../http/router.js";
import type { WorkspaceActor } from "../http/session.js";
import { emailSchema } from "./auth.js";
import { assertWithinPlan, planFor, usageFor } from "./plan.js";
import { platformSettings } from "./settings.js";

const roleSchema = z.enum(["OWNER", "ADMIN", "DEVELOPER", "VIEWER"]);
const nameSchema = z.string().trim().min(1, "Enter a name").max(80);
const timezoneSchema = z.string().refine(isTimeZone, "Choose a valid timezone");
const INVITE_TTL_MS = 7 * 86_400_000;
const MAX_FREE_WORKSPACES = 1;

export function workspaceRoutes(api: Api, ctx: AppContext, limiters: Limiters) {
  api.user("post", "/workspaces", "workspace", { summary: "Create a workspace", status: 201, body: z.object({ name: nameSchema, timezone: timezoneSchema.default("Asia/Kolkata") }) }, async ({ user }, { req, body }) => {
    return ctx.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${user.id}::uuid FOR UPDATE`;
      const owned = await tx.membership.findMany({ where: { userId: user.id, role: "OWNER" }, select: { tenantId: true } });
      const plans = await Promise.all(owned.map(({ tenantId }) => planFor(tx, tenantId)));
      if (plans.filter((plan) => plan.id === "free").length >= MAX_FREE_WORKSPACES) throw planLimit("You can own one workspace on the Free plan. Upgrade it to create another");
      const tenant = await tx.tenant.create({
        data: { name: body.name, timezone: body.timezone, memberships: { create: { userId: user.id, role: "OWNER" } }, stores: { create: { name: "Main store" } }, subscription: { create: {} } },
      });
      await auditWorkspace(tx, req, { tenantId: tenant.id, actor: { type: "USER", id: user.id, name: user.name } }, { action: "workspace.created" });
      return { id: tenant.id, name: tenant.name };
    });
  });

  api.workspace("workspace:read", "get", "/workspace", "workspace", { summary: "Workspace details, plan and usage" }, async ({ tenant, tenantId, role }) => {
    const [plan, usage, settings] = await Promise.all([planFor(ctx.db, tenantId), usageFor(ctx.db, tenantId), platformSettings(ctx.db)]);
    return { id: tenant.id, name: tenant.name, timezone: tenant.timezone, role, slackConnected: tenant.slackWebhookEnc !== null, plan: plan.id, limits: plan.limits, eventsThisMonth: usage, statusMessage: settings.statusMessage };
  });

  api.workspace("settings:manage", "patch", "/workspace", "workspace", {
    summary: "Update workspace settings",
    body: z.object({ name: nameSchema, timezone: timezoneSchema, slackWebhookUrl: z.union([z.literal(""), z.url()]) }).partial(),
  }, async (workspace, { req, body }) => {
    const { slackWebhookUrl, ...rest } = body;
    if (slackWebhookUrl) {
      if (new URL(slackWebhookUrl).hostname !== "hooks.slack.com" && !ctx.env.ALLOW_PRIVATE_DESTINATIONS) throw badRequest("Some fields are invalid", { slackWebhookUrl: "Use a hooks.slack.com address" });
      await assertPublicDestination(slackWebhookUrl, ctx.env.ALLOW_PRIVATE_DESTINATIONS).catch((error: unknown) => {
        throw error instanceof BlockedDestinationError ? badRequest("Some fields are invalid", { slackWebhookUrl: error.message }) : error;
      });
    }
    const { tenantId } = workspace;
    const slackWebhookEnc = slackWebhookUrl === undefined ? undefined : slackWebhookUrl ? ctx.box.seal(slackWebhookUrl, `slack:${tenantId}`) : null;
    await ctx.db.$transaction(async (tx) => {
      const { timezone } = await tx.tenant.update({ where: { id: tenantId }, data: { ...rest, ...(slackWebhookEnc !== undefined && { slackWebhookEnc }) } });
      if (timezone !== workspace.tenant.timezone) {
        // Schedules follow the workspace's clock.
        for (const schedule of await tx.reconciliationSchedule.findMany({ where: { tenantId } })) await tx.reconciliationSchedule.update({ where: { id: schedule.id }, data: { nextRunAt: nextRunAt(schedule, timezone, new Date()) } });
      }
      await auditWorkspace(tx, req, workspace, { action: "workspace.updated", metadata: { fields: Object.keys(body) } });
    });
    return { ok: true };
  });

  // Stores
  api.workspace("workspace:read", "get", "/stores", "workspace", { summary: "List stores" }, async ({ tenantId }) => ({
    data: (await ctx.db.store.findMany({ where: { tenantId }, orderBy: { createdAt: "asc" }, include: { _count: { select: { connections: true } } } }))
      .map((store) => ({ id: store.id, name: store.name, gateways: store._count.connections, createdAt: store.createdAt })),
  }));
  api.workspace("settings:manage", "post", "/stores", "workspace", { summary: "Create a store", status: 201, body: z.object({ name: nameSchema }) }, async (workspace, { req, body }) => {
    try {
      return await ctx.db.$transaction(async (tx) => {
        await assertWithinPlan(tx, workspace.tenantId, "stores");
        const store = await tx.store.create({ data: { tenantId: workspace.tenantId, name: body.name } });
        await auditWorkspace(tx, req, workspace, { action: "store.created", targetType: "store", targetId: store.id });
        return { id: store.id, name: store.name };
      });
    } catch (error) {
      throw isUniqueViolation(error) ? conflict("A store with this name already exists") : error;
    }
  });

  // Team
  api.workspace("workspace:read", "get", "/members", "team", { summary: "List members" }, async ({ tenantId }) => ({
    data: (await ctx.db.membership.findMany({ where: { tenantId }, include: { user: { select: { name: true, email: true } } }, orderBy: { createdAt: "asc" } }))
      .map((row) => ({ id: row.id, userId: row.userId, name: row.user.name, email: row.user.email, role: row.role, joinedAt: row.createdAt })),
  }));

  /** Loads a member, checks the actor outranks them and keeps at least one owner. */
  async function changeMember(workspace: WorkspaceActor, req: Request, id: string, next: Role | null) {
    const { tenantId, role: actorRole } = workspace;
    await ctx.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Tenant" WHERE "id" = ${tenantId}::uuid FOR UPDATE`;
      const member = await tx.membership.findFirst({ where: { id, tenantId } });
      if (!member) throw notFound("Member");
      if (!actorRole || !canManageRole(actorRole, member.role) || (next && !canManageRole(actorRole, next))) throw forbidden("You cannot manage a member with this role");
      if (member.role === "OWNER" && next !== "OWNER" && (await tx.membership.count({ where: { tenantId, role: "OWNER" } })) === 1) throw conflict("A workspace needs at least one owner");
      if (next) await tx.membership.update({ where: { id }, data: { role: next } });
      else await tx.membership.delete({ where: { id } });
      const entry = { targetType: "user", targetId: member.userId, metadata: { from: member.role, ...(next && { to: next }) } };
      if (next) await auditSensitive(tx, req, workspace, { action: "member.role_changed", ...entry }, `A member's role was changed from ${member.role.toLowerCase()} to ${next.toLowerCase()}`);
      else await auditWorkspace(tx, req, workspace, { action: "member.removed", ...entry });
    });
  }
  api.workspace("team:manage", "patch", "/members/:id", "team", { summary: "Change a member's role", params: idParam, body: z.object({ role: roleSchema }) }, async (workspace, { req, params, body }) => {
    await changeMember(workspace, req, params.id, body.role);
    return { ok: true };
  });
  api.workspace("team:manage", "delete", "/members/:id", "team", { summary: "Remove a member", params: idParam, status: 204 }, async (workspace, { req, params }) => {
    await changeMember(workspace, req, params.id, null);
  });

  api.workspace("team:manage", "get", "/invitations", "team", { summary: "List pending invitations" }, async ({ tenantId }) => ({
    data: (await ctx.db.invitation.findMany({ where: { tenantId, acceptedAt: null }, orderBy: { createdAt: "desc" } }))
      .map((row) => ({ id: row.id, email: row.email, role: row.role, expiresAt: row.expiresAt, expired: row.expiresAt < new Date() })),
  }));
  api.workspace("team:manage", "post", "/invitations", "team", { summary: "Invite someone", status: 201, before: [limiters.invite], body: z.object({ email: emailSchema, role: roleSchema }) }, async (workspace, { req, body }) => {
    const { tenantId, tenant, role, actor } = workspace;
    if (!role || !canManageRole(role, body.role)) throw forbidden("You cannot grant a role above your own");
    const token = randomToken();
    await ctx.db.$transaction(async (tx) => {
      if (await tx.membership.findFirst({ where: { tenantId, user: { email: body.email } } })) throw conflict("This person is already a member");
      // Inviting the same address again replaces the old link.
      await tx.invitation.deleteMany({ where: { tenantId, email: body.email } });
      await assertWithinPlan(tx, tenantId, "members");
      await tx.invitation.create({ data: { id: randomUUID(), tenantId, email: body.email, role: body.role, tokenHash: sha256Hex(token), invitedById: actor.id, expiresAt: new Date(Date.now() + INVITE_TTL_MS) } });
      await auditWorkspace(tx, req, workspace, { action: "member.invited", metadata: { email: body.email, role: body.role } });
    });
    const url = `${ctx.env.APP_URL}/invite#${token}`;
    const emailed = await ctx.sendMail({ to: body.email, subject: `Join ${tenant.name} on PaySync`, text: `${actor.name} invited you to ${tenant.name} on PaySync.\n\nAccept the invitation:\n${url}\n\nThe link works for 7 days.` })
      .catch((error: unknown) => { ctx.log.error({ err: error }, "invitation email failed"); return false; });
    return { url, emailed };
  });
  api.workspace("team:manage", "delete", "/invitations/:id", "team", { summary: "Withdraw an invitation", params: idParam, status: 204 }, async (workspace, { req, params }) => {
    await ctx.db.$transaction(async (tx) => {
      const { count } = await tx.invitation.deleteMany({ where: { id: params.id, tenantId: workspace.tenantId, acceptedAt: null } });
      if (count === 0) throw notFound("Invitation");
      await auditWorkspace(tx, req, workspace, { action: "member.invitation_withdrawn", targetId: params.id });
    });
  });
  api.user("post", "/invitations/accept", "team", { summary: "Accept an invitation", body: z.object({ token: z.string().max(100) }) }, async ({ user }, { req, body }) => {
    const tokenHash = sha256Hex(body.token);
    return ctx.db.$transaction(async (tx) => {
      const invitation = await tx.invitation.findUnique({ where: { tokenHash } });
      if (!invitation || invitation.acceptedAt || invitation.expiresAt < new Date()) throw new HttpError(400, "invalid_token", "This invitation has expired or was withdrawn");
      if (invitation.email !== user.email) throw forbidden(`This invitation is for ${invitation.email}. Sign in with that address`);
      const { count } = await tx.invitation.updateMany({ where: { id: invitation.id, acceptedAt: null }, data: { acceptedAt: new Date() } });
      if (count === 0) throw conflict("This invitation was already accepted");
      await tx.membership.createMany({ skipDuplicates: true, data: { tenantId: invitation.tenantId, userId: user.id, role: invitation.role } });
      await auditSensitive(tx, req, { tenantId: invitation.tenantId, actor: { type: "USER", id: user.id, name: user.name } }, { action: "member.joined", metadata: { role: invitation.role } }, `${user.email} joined as ${invitation.role.toLowerCase()}`);
      return { workspaceId: invitation.tenantId };
    });
  });

  api.workspace("audit:read", "get", "/audit-logs", "workspace", { summary: "Workspace audit trail", query: pageQuery.extend({ action: z.string().max(100).optional() }) }, async ({ tenantId }, { query }) => {
    const rows = await ctx.db.auditLog.findMany({ where: { tenantId, ...(query.action && { action: { startsWith: query.action } }) }, orderBy: { id: query.order }, ...pageArgs(query) });
    return toPage(rows, query.limit, (row) => ({ id: row.id, actorType: row.actorType, actorName: row.actorName, action: row.action, targetType: row.targetType, targetId: row.targetId, metadata: row.metadata, ip: row.ip, createdAt: row.createdAt }));
  });
}
