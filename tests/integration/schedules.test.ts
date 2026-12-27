import { CATCH_UP_DAYS } from "@paysync/core";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createWorkerContext } from "../../apps/worker/src/context.js";
import { runReconciliation, startScheduledRuns } from "../../apps/worker/src/reconcile-run.js";
import { createHarness, until, type Harness, type TestClient } from "./harness.js";

let app: Harness;
let worker: ReturnType<typeof createWorkerContext>;
beforeAll(async () => {
  app = await createHarness();
  worker = createWorkerContext(app.env);
});
afterAll(async () => { await worker.db.$disconnect(); await app.close(); });

const DAY = 86_400_000;
const daily = { frequency: "DAILY", timeOfDay: "06:30" };
async function setUp(over: object = {}) {
  const client = app.client();
  const { workspaceId } = await client.setUp();
  const created = await client.post("/reconciliation/schedules", { ...daily, ...over });
  expect(created.status).toBe(201);
  return { client, workspaceId, id: created.body.id as string };
}
const due = (id: string, at: Date) => app.db.reconciliationSchedule.update({ where: { id }, data: { nextRunAt: at } });
const runsOf = (scheduleId: string) => app.db.reconciliationRun.findMany({ where: { scheduleId }, orderBy: { scheduledFor: "asc" } });
const listed = async (client: TestClient) => (await client.get("/reconciliation/schedules")).body.data;

it("starts each occurrence once, however many workers look", async () => {
  const { client, id } = await setUp({ lookbackDays: 2 });
  const at = new Date(Date.now() - 2 * DAY - 1000);
  await due(id, at);
  await Promise.all([1, 2, 3, 4].map(() => startScheduledRuns(worker)));
  const runs = await runsOf(id);
  // The missed one and each since then.
  expect(runs.length).toBeGreaterThanOrEqual(2);
  expect(new Set(runs.map((run) => run.scheduledFor!.getTime())).size).toBe(runs.length);
  expect(runs[0]!.scheduledFor).toEqual(at);
  expect(runs[0]!.periodEnd.getTime() - runs[0]!.periodStart.getTime()).toBe(2 * DAY);
  expect(runs[0]!.periodEnd.toISOString()).toMatch(/T18:30:00.000Z$/);
  expect(await app.db.processingJob.count({ where: { queue: "reconciliation", refId: { in: runs.map((run) => run.id) } } })).toBe(runs.length);
  expect(await app.db.auditLog.count({ where: { action: "reconciliation.started", actorType: "SYSTEM", targetId: { in: runs.map((run) => run.id) } } })).toBe(runs.length);
  await startScheduledRuns(worker);
  expect(await runsOf(id)).toHaveLength(runs.length);
  expect(new Date((await listed(client))[0].nextRunAt).getTime()).toBeGreaterThan(Date.now());
});

it("waits while suspended and does not go back further than the catch-up limit", async () => {
  const { workspaceId, id } = await setUp();
  await due(id, new Date(Date.now() - 60 * DAY));
  await app.db.tenant.update({ where: { id: workspaceId }, data: { status: "SUSPENDED" } });
  await startScheduledRuns(worker);
  expect(await runsOf(id)).toEqual([]);
  await app.db.tenant.update({ where: { id: workspaceId }, data: { status: "ACTIVE" } });
  await startScheduledRuns(worker);
  const runs = await runsOf(id);
  expect(runs.length).toBeGreaterThanOrEqual(CATCH_UP_DAYS - 1);
  expect(runs.length).toBeLessThanOrEqual(CATCH_UP_DAYS + 1);
});

it("lets members with write access manage schedules, and nobody else", async () => {
  const { client, id, workspaceId } = await setUp();
  expect((await client.post("/reconciliation/schedules", { ...daily, timeOfDay: "09:00" })).status).toBe(409);
  expect((await client.post("/reconciliation/schedules", { frequency: "WEEKLY", timeOfDay: "09:00" })).body.error.fields).toHaveProperty("weekday");
  expect((await client.post("/reconciliation/schedules", { ...daily, timeOfDay: "24:00" })).status).toBe(400);
  // Two identical requests at once: one schedule.
  const pair = await Promise.all([1, 2].map(() => client.post("/reconciliation/schedules", { frequency: "WEEKLY", timeOfDay: "09:00", weekday: 1, dayOfMonth: 5 })));
  expect(pair.map((result) => result.status).sort()).toEqual([201, 409]);
  expect(await listed(client)).toMatchObject([{ frequency: "DAILY", lookbackDays: 7, lastRun: null }, { frequency: "WEEKLY", weekday: 1, dayOfMonth: null }]);

  const other = app.client();
  const { storeId: foreignStore } = await other.setUp();
  expect((await client.post("/reconciliation/schedules", { ...daily, storeId: foreignStore })).status).toBe(404);
  expect(await listed(other)).toEqual([]);
  for (const result of [await other.patch(`/reconciliation/schedules/${id}`, { active: false }), await other.del(`/reconciliation/schedules/${id}`), await other.post(`/reconciliation/schedules/${id}/run`)]) expect(result.status).toBe(404);

  // Paused: due, yet nothing runs. Resuming does not go back for it.
  expect((await client.patch(`/reconciliation/schedules/${id}`, { active: false })).status).toBe(200);
  await due(id, new Date(Date.now() - DAY));
  await startScheduledRuns(worker);
  expect(await runsOf(id)).toEqual([]);
  expect(new Date((await client.patch(`/reconciliation/schedules/${id}`, { active: true })).body.nextRunAt).getTime()).toBeGreaterThan(Date.now());

  // The schedule moves with the workspace's clock: 06:30 in London instead of in India.
  await client.patch("/workspace", { timezone: "Europe/London" });
  expect(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" }).format(new Date((await listed(client))[0].nextRunAt))).toBe("06:30");

  await app.db.membership.updateMany({ where: { tenantId: workspaceId }, data: { role: "VIEWER" } });
  expect((await client.get("/reconciliation/schedules")).status).toBe(200);
  expect((await client.post(`/reconciliation/schedules/${id}/run`)).status).toBe(403);
  await app.db.membership.updateMany({ where: { tenantId: workspaceId }, data: { role: "OWNER" } });
  const { id: runId } = (await client.post(`/reconciliation/schedules/${id}/run`)).body;
  expect((await client.post(`/reconciliation/schedules/${id}/run`)).status).toBe(409);
  expect((await client.del(`/reconciliation/schedules/${id}`)).status).toBe(204);
  expect((await client.get(`/reconciliation/runs/${runId}`)).body).toMatchObject({ scheduleId: null, status: "QUEUED" });
  const actions = (await app.db.auditLog.findMany({ where: { tenantId: workspaceId, action: { startsWith: "reconciliation." } } })).map((entry) => entry.action);
  expect(actions).toEqual(expect.arrayContaining(["reconciliation.schedule_created", "reconciliation.schedule_updated", "reconciliation.schedule_deleted", "reconciliation.started"]));
});

it("cancels a run before and during its work, leaving no results", async () => {
  const { client, id } = await setUp();
  const start = async () => (await client.post(`/reconciliation/schedules/${id}/run`)).body.id as string;
  const cancel = (runId: string) => client.post(`/reconciliation/runs/${runId}/cancel`);
  const queued = await start();
  expect((await cancel(queued)).status).toBe(200);
  await runReconciliation(worker, queued);
  expect((await client.get(`/reconciliation/runs/${queued}`)).body).toMatchObject({ status: "CANCELED", summary: null });
  expect((await cancel(queued)).status).toBe(409);

  const running = await start();
  const find = worker.db.payment.findMany.bind(worker.db.payment);
  const spy = vi.spyOn(worker.db.payment, "findMany").mockImplementationOnce((async (args: never) => { await cancel(running); return find(args); }) as never);
  await runReconciliation(worker, running);
  spy.mockRestore();
  expect((await client.get(`/reconciliation/runs/${running}`)).body).toMatchObject({ status: "CANCELED", summary: null });
});

it("retries a failed run, then reports it once", async () => {
  const { client, workspaceId, id } = await setUp();
  const runId = (await client.post(`/reconciliation/schedules/${id}/run`)).body.id as string;
  const status = async () => (await client.get(`/reconciliation/runs/${runId}`)).body.status;
  const alerts = () => app.db.notification.count({ where: { tenantId: workspaceId, type: "reconciliation.failed" } });
  const spy = vi.spyOn(worker.db.payment, "findMany").mockRejectedValue(new Error("connection lost"));
  await expect(runReconciliation(worker, runId, false)).rejects.toThrow("connection lost");
  expect([await status(), await alerts()]).toEqual(["QUEUED", 0]);
  await expect(runReconciliation(worker, runId, true)).rejects.toThrow("connection lost");
  expect([await status(), await alerts()]).toEqual(["FAILED", 1]);
  spy.mockRestore();
});

it("keeps one set of results when two workers hold the same run", async () => {
  const { client, id } = await setUp();
  const { storeId } = await app.db.store.findFirstOrThrow({ where: { tenantId: client.workspaceId! } }).then((store) => ({ storeId: store.id }));
  await client.post("/orders", { storeId, orders: [{ orderRef: "S-1", status: "PAID", amountMinor: 100, currency: "INR", createdAt: new Date(Date.now() - 3 * DAY).toISOString() }] });
  const runId = (await client.post(`/reconciliation/schedules/${id}/run`)).body.id as string;
  await Promise.all([1, 2, 3].map(() => runReconciliation(worker, runId)));
  const run = await until(async () => { const { body } = await client.get(`/reconciliation/runs/${runId}`); return body.status === "COMPLETED" && body; }, "run");
  expect(run.summary.mismatched).toBe(1);
  expect(await app.db.reconciliationItem.count({ where: { runId } })).toBe(1);
  expect(await app.db.notification.count({ where: { tenantId: client.workspaceId!, type: "reconciliation.mismatch" } })).toBe(1);
});
