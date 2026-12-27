import { loadEnv, unwrapKeys } from "@paysync/core";
import * as Sentry from "@sentry/node";
import { createApp } from "./app.js";
import { createContext, waitForRedis } from "./context.js";
import { assertKeysCoverSecrets } from "./reseal.js";

const env = await unwrapKeys(loadEnv());
if (env.SENTRY_DSN) Sentry.init({ dsn: env.SENTRY_DSN, environment: env.NODE_ENV, dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false, databaseQueryData: false, queues: false } });

const ctx = createContext(env);
await assertKeysCoverSecrets(ctx);
await waitForRedis(ctx.redis);
const server = createApp(ctx).listen(env.PORT, () => ctx.log.info({ port: env.PORT }, "api listening"));
server.requestTimeout = 60_000;
server.headersTimeout = 15_000;

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  ctx.log.info({ signal }, "shutting down");
  setTimeout(() => process.exit(1), 15_000).unref();
  server.close(() => void ctx.close().then(() => process.exit(0)));
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
