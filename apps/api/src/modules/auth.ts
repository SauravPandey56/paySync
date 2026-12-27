import { randomToken, ROLE_PERMISSIONS, sha256Hex } from "@paysync/core";
import {
  isUniqueViolation,
  type AuthTokenKind,
  type User,
} from "@paysync/database";
import { z } from "zod";
import { auditSecurity } from "../audit.js";
import type { AppContext } from "../context.js";
import {
  badRequest,
  conflict,
  forbidden,
  HttpError,
  notFound,
  unauthorized,
} from "../http/errors.js";
import type { Limiters } from "../http/rate-limit.js";
import { idParam, type Api } from "../http/router.js";
import { clearSession, startSession } from "../http/session.js";
import { lockoutUntil, passwordSchema } from "../passwords.js";
import { signupsEnabled } from "./settings.js";

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email("Enter a valid email address"));
const nameSchema = z.string().trim().min(1, "Enter your name").max(100);
const TOKEN_TTL: Record<AuthTokenKind, number> = {
  VERIFY_EMAIL: 48 * 3_600_000,
  RESET_PASSWORD: 60 * 60_000,
};

async function issueToken(
  ctx: AppContext,
  userId: string,
  kind: AuthTokenKind,
): Promise<string> {
  const token = randomToken();
  await ctx.db.$transaction([
    ctx.db.authToken.deleteMany({ where: { userId, kind } }),
    ctx.db.authToken.create({
      data: {
        userId,
        kind,
        tokenHash: sha256Hex(token),
        expiresAt: new Date(Date.now() + TOKEN_TTL[kind]),
      },
    }),
  ]);
  return token;
}

/** Mail failures are logged, not returned: the reply must not reveal whether an address exists. */
async function mail(
  ctx: AppContext,
  to: string,
  subject: string,
  text: string,
): Promise<void> {
  try {
    if (!(await ctx.sendMail({ to, subject, text })))
      ctx.log.warn({ subject }, "email skipped: SMTP_URL is not set");
  } catch (error) {
    ctx.log.error({ err: error, subject }, "email failed");
  }
}

async function sendVerification(ctx: AppContext, user: User): Promise<void> {
  const token = await issueToken(ctx, user.id, "VERIFY_EMAIL");
  await mail(
    ctx,
    user.email,
    "Confirm your PaySync email",
    `Hi ${user.name},\n\nConfirm this address:\n${ctx.env.APP_URL}/verify-email#${token}\n\nThe link works for 48 hours. If you did not sign up, ignore this message.`,
  );
}

/** So that someone whose account was taken over finds out. */
const sendPasswordNotice = (ctx: AppContext, user: User) =>
  mail(
    ctx,
    user.email,
    "Your PaySync password was changed",
    `Hi ${user.name},\n\nThe password of your account was just changed, and your other sessions were signed out.\n\nIf this was not you, set a new password now:\n${ctx.env.APP_URL}/forgot-password`,
  );

export function authRoutes(api: Api, ctx: AppContext, limiters: Limiters) {
  const before = [limiters.auth];

  api.public(
    "post",
    "/auth/register",
    "auth",
    {
      summary: "Create an account",
      status: 201,
      before,
      body: z.object({
        name: nameSchema,
        email: emailSchema,
        password: passwordSchema,
      }),
    },
    async ({ req, res, body }) => {
      if (!(await signupsEnabled(ctx.db)))
        throw forbidden("New sign-ups are paused");
      if (
        body.password.toLowerCase().includes(body.email.split("@")[0]!) &&
        body.email.split("@")[0]!.length >= 4
      )
        throw badRequest("Some fields are invalid", {
          password: "Do not use your email in your password",
        });
      const passwordHash = await ctx.passwords.hash(body.password);
      const user = await ctx.db.user
        .create({ data: { name: body.name, email: body.email, passwordHash } })
        .catch((error: unknown) => {
          throw isUniqueViolation(error)
            ? conflict("An account with this email already exists")
            : error;
        });
      await auditSecurity(ctx.db, req, user.email, {
        action: "auth.register",
        actorId: user.id,
      });
      await startSession(ctx, req, res, user.id);
      void sendVerification(ctx, user).catch((error: unknown) =>
        ctx.log.error({ err: error }, "verification email failed"),
      );
      return { user: { id: user.id, name: user.name, email: user.email } };
    },
  );

  api.public(
    "post",
    "/auth/login",
    "auth",
    {
      summary: "Sign in",
      before,
      body: z.object({
        email: emailSchema,
        password: z.string().min(1).max(128),
      }),
    },
    async ({ req, res, body }) => {
      const user = await ctx.db.user.findUnique({
        where: { email: body.email },
      });
      const { matches, outdated } = await ctx.passwords.verify(
        user?.passwordHash ?? null,
        body.password,
      );
      const locked = user?.lockedUntil && user.lockedUntil > new Date();
      if (!user || !matches || locked || user.disabledAt) {
        if (user && !locked) {
          const { failedLoginCount } = await ctx.db.user.update({
            where: { id: user.id },
            data: { failedLoginCount: { increment: 1 } },
          });
          await ctx.db.user.update({
            where: { id: user.id },
            data: { lockedUntil: lockoutUntil(failedLoginCount) },
          });
        }
        await auditSecurity(ctx.db, req, body.email, {
          action: "auth.login_failed",
          ...(user && { actorId: user.id }),
          metadata: { locked: Boolean(locked) },
        });
        throw unauthorized(
          "Email or password is incorrect, or the account is temporarily locked",
        );
      }
      await ctx.db.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: null },
      });
      // Matching the old hash keeps this from undoing a password change made in the meantime.
      if (outdated)
        await ctx.db.user.updateMany({
          where: { id: user.id, passwordHash: user.passwordHash },
          data: { passwordHash: await ctx.passwords.hash(body.password) },
        });
      await auditSecurity(ctx.db, req, user.email, {
        action: "auth.login",
        actorId: user.id,
      });
      await startSession(ctx, req, res, user.id);
      return { user: { id: user.id, name: user.name, email: user.email } };
    },
  );

  api.user(
    "post",
    "/auth/logout",
    "auth",
    { summary: "Sign out", status: 204 },
    async ({ session }, { res }) => {
      await ctx.db.session.deleteMany({ where: { id: session.id } });
      clearSession(ctx, res);
    },
  );

  api.user(
    "get",
    "/auth/me",
    "auth",
    { summary: "The signed-in user and their workspaces" },
    async ({ user }) => {
      const memberships = await ctx.db.membership.findMany({
        where: { userId: user.id },
        include: { tenant: true },
        orderBy: { createdAt: "asc" },
      });
      return {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          emailVerified: user.emailVerifiedAt !== null,
        },
        workspaces: memberships.map(({ tenant, role }) => ({
          id: tenant.id,
          name: tenant.name,
          status: tenant.status,
          timezone: tenant.timezone,
          role,
          permissions: ROLE_PERMISSIONS[role],
        })),
      };
    },
  );

  api.user(
    "get",
    "/auth/sessions",
    "auth",
    { summary: "List your active sessions" },
    async ({ user, session }) => {
      const rows = await ctx.db.session.findMany({
        where: { userId: user.id, expiresAt: { gt: new Date() } },
        orderBy: { lastSeenAt: "desc" },
      });
      return {
        data: rows.map((row) => ({
          id: row.id,
          ip: row.ip,
          userAgent: row.userAgent,
          lastSeenAt: row.lastSeenAt,
          createdAt: row.createdAt,
          current: row.id === session.id,
        })),
      };
    },
  );
  api.user(
    "delete",
    "/auth/sessions/:id",
    "auth",
    { summary: "Revoke one of your sessions", status: 204, params: idParam },
    async ({ user }, { params }) => {
      const { count } = await ctx.db.session.deleteMany({
        where: { id: params.id, userId: user.id },
      });
      if (count === 0) throw notFound("Session");
    },
  );

  api.user(
    "post",
    "/auth/password",
    "auth",
    {
      summary: "Change your password",
      status: 204,
      before,
      body: z.object({
        currentPassword: z.string().max(128),
        newPassword: passwordSchema,
      }),
    },
    async ({ user, session }, { req, body }) => {
      if (
        !(await ctx.passwords.verify(user.passwordHash, body.currentPassword))
          .matches
      )
        throw badRequest("Some fields are invalid", {
          currentPassword: "This is not your current password",
        });
      const passwordHash = await ctx.passwords.hash(body.newPassword);
      await ctx.db.$transaction([
        ctx.db.user.update({ where: { id: user.id }, data: { passwordHash } }),
        ctx.db.session.deleteMany({
          where: { userId: user.id, id: { not: session.id } },
        }),
      ]);
      await auditSecurity(ctx.db, req, user.email, {
        action: "auth.password_changed",
        actorId: user.id,
      });
      void sendPasswordNotice(ctx, user);
    },
  );

  api.public(
    "post",
    "/auth/forgot-password",
    "auth",
    {
      summary: "Email a password reset link",
      status: 202,
      before,
      body: z.object({ email: emailSchema }),
    },
    async ({ body }) => {
      // Runs after the reply so timing does not reveal whether the account exists.
      void (async () => {
        const user = await ctx.db.user.findUnique({
          where: { email: body.email },
        });
        if (!user || user.disabledAt) return;
        const token = await issueToken(ctx, user.id, "RESET_PASSWORD");
        await mail(
          ctx,
          user.email,
          "Reset your PaySync password",
          `Hi ${user.name},\n\nChoose a new password:\n${ctx.env.APP_URL}/reset-password#${token}\n\nThe link works once, for 1 hour. If you did not ask for this, ignore this message.`,
        );
      })().catch((error: unknown) =>
        ctx.log.error({ err: error }, "password reset failed"),
      );
      return {
        message: "If that address has an account, a reset link is on its way",
      };
    },
  );

  api.public(
    "post",
    "/auth/reset-password",
    "auth",
    {
      summary: "Set a new password with a reset link",
      status: 204,
      before,
      body: z.object({ token: z.string().max(100), password: passwordSchema }),
    },
    async ({ req, body }) => {
      const passwordHash = await ctx.passwords.hash(body.password);
      const changed = await ctx.db.$transaction(async (tx) => {
        const user = await consumeToken(tx, body.token, "RESET_PASSWORD");
        // Receiving the link also proves control of the address.
        await tx.user.update({
          where: { id: user.id },
          data: {
            passwordHash,
            failedLoginCount: 0,
            lockedUntil: null,
            emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
          },
        });
        await tx.session.deleteMany({ where: { userId: user.id } });
        await auditSecurity(tx, req, user.email, {
          action: "auth.password_reset",
          actorId: user.id,
        });
        return user;
      });
      void sendPasswordNotice(ctx, changed);
    },
  );

  api.public(
    "post",
    "/auth/verify-email",
    "auth",
    {
      summary: "Confirm an email address",
      status: 204,
      before,
      body: z.object({ token: z.string().max(100) }),
    },
    async ({ body }) => {
      await ctx.db.$transaction(async (tx) => {
        const user = await consumeToken(tx, body.token, "VERIFY_EMAIL");
        await tx.user.update({
          where: { id: user.id },
          data: { emailVerifiedAt: new Date() },
        });
      });
    },
  );
  api.user(
    "post",
    "/auth/resend-verification",
    "auth",
    { summary: "Send the confirmation email again", status: 202, before },
    async ({ user }) => {
      if (!user.emailVerifiedAt) await sendVerification(ctx, user);
      return { message: "Confirmation email sent" };
    },
  );
}

async function consumeToken(
  tx: Parameters<Parameters<AppContext["db"]["$transaction"]>[0]>[0],
  token: string,
  kind: AuthTokenKind,
): Promise<User> {
  const tokenHash = sha256Hex(token);
  // The conditional update makes the link single-use even under concurrent requests.
  const { count } = await tx.authToken.updateMany({
    where: { tokenHash, kind, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  });
  if (count === 0)
    throw new HttpError(
      400,
      "invalid_token",
      "This link has expired or was already used",
    );
  return (
    await tx.authToken.findUniqueOrThrow({
      where: { tokenHash },
      include: { user: true },
    })
  ).user;
}
