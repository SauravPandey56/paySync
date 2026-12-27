import { sha256Hex } from "@paysync/core";
import type { Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { RedisStore, type RedisReply } from "rate-limit-redis";
import type { AppContext } from "../context.js";

const ipKey = (req: Request) => ipKeyGenerator(req.ip ?? "unknown");

export function createLimiters(ctx: AppContext) {
  const limiter = (name: string, limit: number, windowMs: number, keyGenerator: (req: Request) => string) =>
    rateLimit({
      windowMs, limit, keyGenerator, standardHeaders: "draft-8", legacyHeaders: false,
      // A Redis outage must not stop webhooks. Logins stay protected by the database lockout.
      passOnStoreError: true,
      store: new RedisStore({
        prefix: `${ctx.env.QUEUE_PREFIX}:rl:${name}:`,
        sendCommand: (command: string, ...args: string[]) => ctx.redis.call(command, ...args) as Promise<RedisReply>,
      }),
      handler: (_req, res) => res.status(429).json({ error: { code: "rate_limited", message: "Too many requests. Wait a moment and try again" } }),
    });
  const minute = 60_000;
  return {
    api: limiter("api", 600, minute, (req) => {
      const authorization = req.get("authorization");
      return authorization ? `key:${sha256Hex(authorization)}` : ipKey(req);
    }),
    // Counts per address across every key and session, so rotating bogus keys gains nothing.
    address: limiter("address", 1200, minute, ipKey),
    auth: limiter("auth", 20, 15 * minute, ipKey),
    // Each one sends an email to an address the sender picks.
    invite: limiter("invite", 30, 60 * minute, ipKey),
    adminAuth: limiter("admin-auth", 10, 15 * minute, ipKey),
    ingest: limiter("ingest", 6000, minute, (req) => sha256Hex(String(req.params.token))),
  };
}
export type Limiters = ReturnType<typeof createLimiters>;
