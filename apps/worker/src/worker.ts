import { QUEUES, retryDelayMs, type QueueName } from "@paysync/core";
import * as Sentry from "@sentry/node";
import { Queue, Worker, type Processor } from "bullmq";
import { Redis } from "ioredis";
import type { WorkerContext } from "./context.js";
import { deliver } from "./deliver.js";
import { cleanUp, purgePayloads, recoverStalled } from "./maintenance.js";
import { sendNotification } from "./notify.js";
import { MAX_PROCESS_ATTEMPTS, processEvent } from "./process-event.js";
import { runReconciliation, startScheduledRuns } from "./reconcile-run.js";
import { relayOnce } from "./relay.js";
import { syncConnection } from "./sync.js";

interface JobData { refId: string }
interface Options { relayIntervalMs?: number; sweepIntervalMs?: number; stallGraceMs?: number }

export function startWorkers(ctx: WorkerContext, options: Options = {}) {
  const { env, log } = ctx;
  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  // Separate and fail-fast: the relay must release its row locks when Redis is down.
  const producer = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  for (const client of [connection, producer]) client.on("error", (error) => log.warn({ err: error.message }, "redis unavailable"));

  const open = (name: QueueName, attempts: number) => {
    const queue = new Queue<JobData>(QUEUES[name], {
      connection: producer, prefix: env.QUEUE_PREFIX, defaultJobOptions: { attempts, backoff: { type: "custom" }, removeOnComplete: { age: 3600, count: 1000 }, removeOnFail: { age: 7 * 86_400, count: 5000 } },
    });
    queue.on("error", () => undefined);
    return queue;
  };
  const queues = { events: open("events", MAX_PROCESS_ATTEMPTS), deliveries: open("deliveries", 3), reconciliation: open("reconciliation", 3), sync: open("sync", 3), notifications: open("notifications", 1) };

  const start = (name: QueueName, concurrency: number, run: (refId: string, lastAttempt: boolean) => Promise<void>) => {
    const processor: Processor<JobData> = (job) => run(job.data.refId, job.attemptsMade + 1 >= (job.opts.attempts ?? 1));
    const worker = new Worker<JobData>(QUEUES[name], processor, { connection, prefix: env.QUEUE_PREFIX, concurrency, settings: { backoffStrategy: (attempt) => retryDelayMs(attempt, 1000) } });
    worker.on("error", (error) => log.warn({ err: error.message, queue: name }, "worker error"));
    worker.on("failed", (job, error) => {
      log.error({ err: error, queue: name, refId: job?.data.refId }, "job failed");
      Sentry.captureException(error, { tags: { queue: name } });
    });
    return worker;
  };
  const workers = [
    start("events", 10, (id) => processEvent(ctx, id)), start("deliveries", 20, (id) => deliver(ctx, id)), start("reconciliation", 2, (id, lastAttempt) => runReconciliation(ctx, id, lastAttempt)),
    start("sync", 2, (id) => syncConnection(ctx, id)), start("notifications", 5, (id) => sendNotification(ctx, id)),
  ];

  const status = { lastRelayAt: Date.now() };
  /** Runs `task` repeatedly, never overlapping itself, and survives its failures. */
  const every = (ms: number, name: string, task: () => Promise<unknown>) => {
    let stopped = false;
    let failing = false;
    let wake: () => void = () => undefined;
    const loop = (async () => {
      while (!stopped) {
        try {
          await task();
          failing = false;
        } catch (error) {
          // Reported once per outage: the relay alone would repeat it four times a second.
          if (!failing) Sentry.captureException(error, { tags: { task: name } });
          failing = true;
          log.warn({ err: error instanceof Error ? error.message : error, task: name }, "background task failed");
        }
        if (stopped) break;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, ms);
          wake = () => { clearTimeout(timer); resolve(); };
        });
      }
    })();
    return async () => { stopped = true; wake(); await loop; };
  };
  const stops = [
    every(options.relayIntervalMs ?? 250, "relay", async () => {
      while ((await relayOnce(ctx, queues)) > 0);
      status.lastRelayAt = Date.now();
    }),
    every(options.sweepIntervalMs ?? 60_000, "recover", () => recoverStalled(ctx, new Date(), options.stallGraceMs)),
    every(options.sweepIntervalMs ?? 60_000, "schedule", () => startScheduledRuns(ctx)),
    every(3_600_000, "clean-up", async () => { await cleanUp(ctx); await purgePayloads(ctx); }),
  ];

  return {
    status,
    async stop() {
      await Promise.all(stops.map((stop) => stop()));
      // Waits for jobs in progress before closing.
      await Promise.all(workers.map((worker) => worker.close()));
      await Promise.allSettled(Object.values(queues).map((queue) => queue.close()));
      connection.disconnect();
      producer.disconnect();
      await ctx.db.$disconnect();
    },
  };
}
