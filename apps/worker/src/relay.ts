import type { QueueName } from "@paysync/core";
import type { Queue } from "bullmq";
import type { WorkerContext } from "./context.js";

const BATCH = 200;
interface OutboxRow { id: string; queue: QueueName; refId: string }

/**
 * Moves committed outbox rows to BullMQ. Rows are marked only after Redis has
 * accepted them, so a crash in between sends a job twice rather than never.
 * Every processor claims its row in PostgreSQL, which makes the repeat harmless.
 */
export async function relayOnce({ db }: Pick<WorkerContext, "db">, queues: Record<QueueName, Queue>): Promise<number> {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<OutboxRow[]>`
      SELECT "id", "queue", "refId" FROM "ProcessingJob" WHERE "dispatchedAt" IS NULL AND "availableAt" <= (now() AT TIME ZONE 'utc')
      ORDER BY "availableAt" LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) return 0;
    const byQueue = Map.groupBy(rows, (row) => row.queue);
    for (const [name, group] of byQueue) {
      await queues[name].addBulk(group.map((row) => ({ name, data: { refId: row.refId }, opts: { jobId: row.id } })));
    }
    await tx.processingJob.updateMany({ where: { id: { in: rows.map((row) => row.id) } }, data: { dispatchedAt: new Date() } });
    return rows.length;
  }, { timeout: 15_000 });
}
