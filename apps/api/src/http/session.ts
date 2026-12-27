import { randomToken, sha256Hex, ROLE_PERMISSIONS, API_SCOPES, type Permission } from "@paysync/core";
import type { AdminUser, Role, Session, Tenant, User } from "@paysync/database";
import type { CookieOptions, Request, Response } from "express";
import type { AppContext } from "../context.js";
import { forbidden, HttpError, unauthorized } from "./errors.js";

const DAY = 86_400_000;
export const SESSION_TTL_MS = 7 * DAY;
const SESSION_IDLE_MS = 2 * DAY;
export const ADMIN_SESSION_TTL_MS = 8 * 3_600_000;
const ADMIN_IDLE_MS = 30 * 60_000;
export const API_KEY_PREFIX = "psk_";

const secure = (ctx: AppContext) => ctx.env.NODE_ENV === "production";
const cookieName = (ctx: AppContext, base: string) => (secure(ctx) ? `__Host-${base}` : base);
const cookieOptions = (ctx: AppContext, strict: boolean): CookieOptions => ({ httpOnly: true, secure: secure(ctx), sameSite: strict ? "strict" : "lax", path: "/" });
const readCookie = (ctx: AppContext, req: Request, base: string): string | null => {
  const value: unknown = (req.cookies as Record<string, unknown>)[cookieName(ctx, base)];
  return typeof value === "string" && value.length < 200 ? value : null;
};

export const clientInfo = (req: Request) => ({ ip: req.ip ?? null, userAgent: req.get("user-agent")?.slice(0, 300) ?? null });

export async function startSession(ctx: AppContext, req: Request, res: Response, userId: string): Promise<void> {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await ctx.db.session.create({ data: { userId, tokenHash: sha256Hex(token), expiresAt, ...clientInfo(req) } });
  res.cookie(cookieName(ctx, "ps_session"), token, { ...cookieOptions(ctx, false), expires: expiresAt });
}
export const clearSession = (ctx: AppContext, res: Response) => res.clearCookie(cookieName(ctx, "ps_session"), cookieOptions(ctx, false));

export async function startAdminSession(ctx: AppContext, req: Request, res: Response, adminId: string): Promise<void> {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_MS);
  await ctx.db.adminSession.create({ data: { adminId, tokenHash: sha256Hex(token), expiresAt, ...clientInfo(req) } });
  res.cookie(cookieName(ctx, "ps_admin"), token, { ...cookieOptions(ctx, true), expires: expiresAt });
}
export const clearAdminSession = (ctx: AppContext, res: Response) => res.clearCookie(cookieName(ctx, "ps_admin"), cookieOptions(ctx, true));

/**
 * CSRF defence for cookie-authenticated writes. Browsers always send Origin on
 * cross-site unsafe requests, so anything but our own origin is refused.
 */
export function assertSameOrigin(ctx: AppContext, req: Request): void {
  if (req.method === "GET" || req.method === "HEAD") return;
  if (req.get("origin") !== new URL(ctx.env.APP_URL).origin) throw new HttpError(403, "bad_origin", "Request origin is not allowed");
}

export interface UserActor { user: User; session: Session }

export async function requireUser(ctx: AppContext, req: Request): Promise<UserActor> {
  const token = readCookie(ctx, req, "ps_session");
  if (!token) throw unauthorized();
  assertSameOrigin(ctx, req);
  const session = await ctx.db.session.findUnique({ where: { tokenHash: sha256Hex(token) }, include: { user: true } });
  const now = Date.now();
  if (!session || session.expiresAt.getTime() <= now || session.lastSeenAt.getTime() < now - SESSION_IDLE_MS || session.user.disabledAt) throw unauthorized("Your session has ended. Sign in again");
  if (session.lastSeenAt.getTime() < now - 5 * 60_000) await ctx.db.session.updateMany({ where: { id: session.id }, data: { lastSeenAt: new Date() } });
  const { user, ...rest } = session;
  return { user, session: rest };
}

export interface Actor { type: "USER" | "API_KEY"; id: string; name: string }
export interface WorkspaceActor {
  tenant: Tenant;
  tenantId: string;
  actor: Actor;
  role: Role | null;
  permissions: ReadonlySet<Permission>;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function requireWorkspace(ctx: AppContext, req: Request, permission: Permission): Promise<WorkspaceActor> {
  const workspace = req.get("authorization") ? await fromApiKey(ctx, req) : await fromSession(ctx, req);
  if (workspace.tenant.status === "SUSPENDED") throw new HttpError(403, "workspace_suspended", "This workspace is suspended. Contact support");
  if (!workspace.permissions.has(permission)) throw forbidden();
  return workspace;
}

async function fromApiKey(ctx: AppContext, req: Request): Promise<WorkspaceActor> {
  const key = /^Bearer (psk_[\w-]{20,100})$/.exec(req.get("authorization") ?? "")?.[1];
  const row = key ? await ctx.db.apiKey.findUnique({ where: { keyHash: sha256Hex(key) }, include: { tenant: true } }) : null;
  if (!row || row.revokedAt || (row.expiresAt && row.expiresAt <= new Date())) throw unauthorized("API key is invalid, expired or revoked");
  if (!row.lastUsedAt || row.lastUsedAt.getTime() < Date.now() - 60_000) await ctx.db.apiKey.updateMany({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
  return {
    tenant: row.tenant, tenantId: row.tenantId, role: null, actor: { type: "API_KEY", id: row.id, name: row.name },
    permissions: new Set(API_SCOPES.filter((scope) => row.scopes.includes(scope))),
  };
}

async function fromSession(ctx: AppContext, req: Request): Promise<WorkspaceActor> {
  const { user } = await requireUser(ctx, req);
  const tenantId = req.get("x-workspace-id") ?? "";
  if (!UUID.test(tenantId)) throw new HttpError(400, "workspace_required", "Send the X-Workspace-Id header");
  const membership = await ctx.db.membership.findUnique({ where: { tenantId_userId: { tenantId, userId: user.id } }, include: { tenant: true } });
  // The same answer for "no such workspace" and "not yours".
  if (!membership) throw forbidden("You are not a member of this workspace");
  return { tenant: membership.tenant, tenantId, role: membership.role, actor: { type: "USER", id: user.id, name: user.name }, permissions: new Set(ROLE_PERMISSIONS[membership.role]) };
}

const ADMIN_PERMISSIONS = {
  AUDITOR: ["read"],
  OPERATOR: ["read", "operate"],
  SUPERADMIN: ["read", "operate", "configure"],
} as const;
export type AdminPermission = "read" | "operate" | "configure";
export interface AdminActor { admin: AdminUser; sessionId: string }

export async function requireAdmin(ctx: AppContext, req: Request, permission: AdminPermission): Promise<AdminActor> {
  const token = readCookie(ctx, req, "ps_admin");
  if (!token) throw unauthorized();
  assertSameOrigin(ctx, req);
  const session = await ctx.db.adminSession.findUnique({ where: { tokenHash: sha256Hex(token) }, include: { admin: true } });
  const now = Date.now();
  if (!session || session.expiresAt.getTime() <= now || session.lastSeenAt.getTime() < now - ADMIN_IDLE_MS || session.admin.disabledAt) throw unauthorized("Your session has ended. Sign in again");
  if (session.lastSeenAt.getTime() < now - 60_000) await ctx.db.adminSession.updateMany({ where: { id: session.id }, data: { lastSeenAt: new Date() } });
  if (!(ADMIN_PERMISSIONS[session.admin.role] as readonly string[]).includes(permission)) throw forbidden();
  return { admin: session.admin, sessionId: session.id };
}
