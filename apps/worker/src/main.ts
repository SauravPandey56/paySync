import { createServer } from "node:http";
import { loadWorkerEnv, unwrapKeys } from "@paysync/core";
import * as Sentry from "@sentry/node";
import { createWorkerContext } from "./context.js";
import { startWorkers } from "./worker.js";

const env = await unwrapKeys(loadWorkerEnv());
if (env.SENTRY_DSN) Sentry.init({ dsn: env.SENTRY_DSN, environment: env.NODE_ENV, dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false, databaseQueryData: false, queues: false } });

const ctx = createWorkerContext(env);
const workers = startWorkers(ctx);

// Healthy while the outbox relay keeps completing passes.
const health = createServer((_req, res) => {
  const alive = Date.now() - workers.status.lastRelayAt < 60_000;
  res.writeHead(alive ? 200 : 503, { "content-type": "application/json" }).end(JSON.stringify({ status: alive ? "ok" : "stalled" }));
}).listen(env.WORKER_PORT, () => ctx.log.info({ port: env.WORKER_PORT }, "worker started"));

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  ctx.log.info({ signal }, "shutting down");
  setTimeout(() => process.exit(1), 45_000).unref();
  health.close();
  void workers.stop().then(() => process.exit(0));
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
