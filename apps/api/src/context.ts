import { QUEUES, createLogger, createMailer, SecretBox, type Env, type Logger, type QueueName, type SendMail } from "@paysync/core";
import { createDb, type Db } from "@paysync/database";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { PasswordHasher } from "./passwords.js";

export interface AppContext {
  env: Env;
  db: Db;
  redis: Redis;
  queues: Record<QueueName, Queue>;
  box: SecretBox;
  passwords: PasswordHasher;
  sendMail: SendMail;
  log: Logger;
  close(): Promise<void>;
}

/** Rate limits need Redis from the first request, but an outage must not stop webhooks from being stored. */
export async function waitForRedis(redis: Redis, timeoutMs = 3000): Promise<void> {
  if (redis.status === "ready") return;
  await Promise.race([new Promise((resolve) => redis.once("ready", resolve)), new Promise((resolve) => setTimeout(resolve, timeoutMs).unref())]);
}

export function createContext(env: Env): AppContext {
  const log = createLogger(env, "api");
  const db = createDb(env.DATABASE_URL, env.DATABASE_POOL_SIZE);
  // Fail fast: rate limits and queue stats must not hang a request while Redis is down.
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  redis.on("error", (error) => log.warn({ err: error.message }, "redis unavailable"));
  const open = (name: string) => {
    const queue = new Queue(name, { connection: redis, prefix: env.QUEUE_PREFIX });
    queue.on("error", () => undefined);
    return queue;
  };
  const queues = {
    events: open(QUEUES.events), deliveries: open(QUEUES.deliveries), reconciliation: open(QUEUES.reconciliation),
    sync: open(QUEUES.sync), notifications: open(QUEUES.notifications),
  };
  return {
    env, db, redis, queues, log, sendMail: createMailer(env),
    box: new SecretBox(env.ENCRYPTION_KEY, env.ENCRYPTION_KEYS_PREVIOUS),
    passwords: new PasswordHasher(env.PASSWORD_PEPPER, env.PASSWORD_PEPPERS_PREVIOUS),
    async close() {
      await Promise.allSettled(Object.values(queues).map((queue) => queue.close()));
      redis.disconnect();
      await db.$disconnect();
    },
  };
}
