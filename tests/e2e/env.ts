export const DATABASE_SERVER = process.env.TEST_DATABASE_SERVER ?? "postgresql://paysync:paysync_dev@127.0.0.1:5455";
export const DATABASE = "paysync_e2e";

/** A complete environment of its own, so a run never touches development data. The keys protect nothing real. */
export const E2E = {
  NODE_ENV: "test", LOG_LEVEL: "error", DATABASE_POOL_SIZE: "20", DATABASE_URL: `${DATABASE_SERVER}/${DATABASE}`, REDIS_URL: process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6395", QUEUE_PREFIX: "paysync-e2e",
  APP_URL: "http://localhost:3200", INGEST_URL: "http://127.0.0.1:4200", API_ORIGIN: "http://127.0.0.1:4200", PORT: "4200", WORKER_PORT: "4201", TRUST_PROXY_HOPS: "1",
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), PASSWORD_PEPPER: Buffer.alloc(32, 8).toString("base64"), ADMIN_PANEL_PATH: "/console-e2e-tests", RETRY_BASE_MS: "400", ALLOW_PRIVATE_DESTINATIONS: "true",
};
