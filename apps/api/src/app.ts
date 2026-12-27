import cookieParser from "cookie-parser";
import express, { type Express } from "express";
import helmet from "helmet";
import { randomUUID } from "node:crypto";
import { pinoHttp } from "pino-http";
import type { AppContext } from "./context.js";
import { errorHandler, notFound } from "./http/errors.js";
import { createLimiters } from "./http/rate-limit.js";
import { Api } from "./http/router.js";
import { adminRoutes } from "./modules/admin.js";
import { adminViews } from "./modules/admin-views.js";
import { apiKeyRoutes, notificationRoutes } from "./modules/api-keys.js";
import { authRoutes } from "./modules/auth.js";
import { billingRoutes } from "./modules/billing.js";
import { endpointRoutes } from "./modules/endpoints.js";
import { eventRoutes } from "./modules/events.js";
import { gatewayRoutes } from "./modules/gateways.js";
import { ingest } from "./modules/ingest.js";
import { paymentRoutes } from "./modules/payments.js";
import { reconciliationRoutes } from "./modules/reconciliation.js";
import { workspaceRoutes } from "./modules/workspaces.js";

const INGEST_LIMIT = "1mb";

export function createApp(ctx: AppContext): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", ctx.env.TRUST_PROXY_HOPS);
  // Amounts stay well inside the safe integer range; anything larger is sent as a string.
  app.set("json replacer", (_key: string, value: unknown) => (typeof value === "bigint" ? (value >= -9007199254740991n && value <= 9007199254740991n ? Number(value) : value.toString()) : value));

  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, crossOriginResourcePolicy: { policy: "same-origin" } }));
  app.use(pinoHttp({
    logger: ctx.log, genReqId: () => randomUUID(),
    serializers: {
      // The ingest path carries a capability token, and query strings can carry search terms.
      req: (req: { id: string; method: string; url: string }) => ({ id: req.id, method: req.method, path: req.url.split("?")[0]?.replace(/^\/ingest\/[^/]+/, "/ingest/[token]") }),
      res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
    },
    customLogLevel: (_req, res, error) => (error || res.statusCode >= 500 ? "error" : "info"),
    autoLogging: { ignore: (req) => req.url === "/healthz" || req.url === "/readyz" },
  }));

  app.get("/healthz", (_req, res) => { res.json({ status: "ok" }); });
  app.get("/readyz", async (_req, res) => {
    // Work due for minutes that no worker has picked up means the worker is down or stuck.
    const [backlog, redis] = await Promise.allSettled([ctx.db.processingJob.findFirst({ where: { dispatchedAt: null, availableAt: { lt: new Date(Date.now() - 5 * 60_000) } }, select: { id: true } }), ctx.redis.ping()]);
    // Ingestion needs only PostgreSQL, so a Redis outage reports degraded but keeps traffic flowing.
    const database = backlog.status === "fulfilled";
    const worker = database && backlog.value === null;
    res.status(database ? 200 : 503).json({ status: !database ? "unavailable" : redis.status === "fulfilled" && worker ? "ok" : "degraded", database, redis: redis.status === "fulfilled", worker });
  });

  const limiters = createLimiters(ctx);
  const raw = express.raw({ type: () => true, limit: INGEST_LIMIT });
  app.post("/ingest/:token", limiters.ingest, raw, (req, res) => ingest(ctx, req, res));

  const api = new Api(ctx);
  const billingWebhook = billingRoutes(api, ctx);
  app.post("/billing-webhooks/:provider", limiters.address, raw, billingWebhook);

  authRoutes(api, ctx, limiters);
  workspaceRoutes(api, ctx, limiters);
  gatewayRoutes(api, ctx);
  eventRoutes(api, ctx);
  endpointRoutes(api, ctx);
  paymentRoutes(api, ctx);
  reconciliationRoutes(api, ctx);
  apiKeyRoutes(api, ctx);
  notificationRoutes(api, ctx);
  adminRoutes(api, ctx, limiters);
  adminViews(api, ctx);

  const document = api.openApi();
  app.use("/api/v1", limiters.address, limiters.api, express.json({ limit: "100kb" }), cookieParser(), (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
  app.get("/api/v1/openapi.json", (_req, res) => { res.json(document); });
  app.use("/api/v1", api.router);

  app.use(() => { throw notFound("Route"); });
  app.use(errorHandler);
  return app;
}
