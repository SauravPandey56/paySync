import type { Prisma, ReconciliationSchedule, Tx } from "@paysync/database";
import { localDay, parseTimestamp } from "./time.js";

const DAY = 86_400_000;
/** Runs missed for longer than this, for example during a suspension, are skipped. */
export const CATCH_UP_DAYS = 31;

type Timing = Pick<ReconciliationSchedule, "frequency" | "timeOfDay" | "weekday" | "dayOfMonth">;
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00Z`) + days * DAY).toISOString().slice(0, 10);

/** The first occurrence after `after`. Times are on the workspace's clock, so they stay put across daylight saving. */
export function nextRunAt({ frequency, timeOfDay, weekday, dayOfMonth }: Timing, timeZone: string, after: Date): Date {
  // A month and a day always contains the next occurrence of any frequency.
  for (let day = localDay(after, timeZone), left = 33; left > 0; day = addDays(day, 1), left -= 1) {
    const date = new Date(`${day}T00:00Z`);
    if (frequency === "WEEKLY" && (date.getUTCDay() || 7) !== weekday) continue;
    if (frequency === "MONTHLY" && date.getUTCDate() !== dayOfMonth) continue;
    const at = parseTimestamp(`${day}T${timeOfDay}`, timeZone)!;
    if (at > after) return at;
  }
  throw new Error("The schedule has no next run");
}

/** Whole days up to the start of the day of the run, so a period never ends half-way through a day. */
export function schedulePeriod(at: Date, timeZone: string, lookbackDays: number): { periodStart: Date; periodEnd: Date } {
  const end = localDay(at, timeZone);
  return { periodStart: parseTimestamp(addDays(end, -lookbackDays), timeZone)!, periodEnd: parseTimestamp(end, timeZone)! };
}

/** What a schedule's run at `at` covers. */
export function scheduledRun(schedule: ReconciliationSchedule, timezone: string, at: Date): Prisma.ReconciliationRunCreateManyInput {
  const { id: scheduleId, tenantId, connectionId, storeId, settlementLagDays, createdById } = schedule;
  return { scheduleId, tenantId, connectionId, storeId, settlementLagDays, createdById, timezone, ...schedulePeriod(at, timezone, schedule.lookbackDays) };
}

/** Records a run and queues it together. Null when this occurrence of the schedule already has one. */
export async function queueRun(tx: Tx, data: Prisma.ReconciliationRunCreateManyInput) {
  const [run] = await tx.reconciliationRun.createManyAndReturn({ data, skipDuplicates: true });
  if (!run) return null;
  await tx.processingJob.create({ data: { queue: "reconciliation", refId: run.id } });
  return run;
}
