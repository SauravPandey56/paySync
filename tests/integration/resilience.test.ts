import { afterAll, beforeAll, expect, it } from "vitest";
import { cleanUp, purgePayloads } from "../../apps/worker/src/maintenance.js";
import { createHarness, razorpayEvent, sendWebhook, until, type Harness, type TestClient } from "./harness.js";

let app: Harness;
let client: TestClient;
let gateway: { id: string; path: string };
let merchant: Awaited<ReturnType<Harness["merchant"]>>;
beforeAll(async () => {
  app = await createHarness({ worker: true, proxies: true, stallGraceMs: 500 });
  client = app.client();
  const { storeId } = await client.setUp();
  gateway = await client.connectRazorpay(storeId);
  merchant = await app.merchant();
  await client.addEndpoint(merchant.url, { maxAttempts: 10 });
});
afterAll(() => app.close());

const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}_${i}`);
const deliveredIds = () => new Set(merchant.received.map((hook) => hook.body.data.payment.id as string));
const allDelivered = (expected: string[]) => until(() => expected.every((id) => deliveredIds().has(id)), `delivery of ${expected.length} events`, 25_000);

it("keeps accepting webhooks while Redis is down and delivers them afterwards", async () => {
  app.redisProxy!.cut();
  const expected = ids("redis", 20);
  const statuses = await Promise.all(expected.map(async (id) => (await sendWebhook(app.base, gateway.path, razorpayEvent({ id }))).status));
  expect(new Set(statuses)).toEqual(new Set([200]));
  const ready = await fetch(`${app.base}/readyz`);
  expect([ready.status, (await ready.json()).status]).toEqual([200, "degraded"]);
  expect(deliveredIds().size).toBe(0);
  app.redisProxy!.restore();
  await allDelivered(expected);
});

it("never acknowledges an event it could not store", async () => {
  app.pgProxy!.cut();
  const body = razorpayEvent({ id: "pg_0" });
  expect((await sendWebhook(app.base, gateway.path, body, { eventId: "evt_pg" })).status).toBe(500);
  expect((await fetch(`${app.base}/readyz`)).status).toBe(503);
  app.pgProxy!.restore();
  // The gateway retries, as every provider does after a non-2xx answer.
  await until(async () => (await sendWebhook(app.base, gateway.path, body, { eventId: "evt_pg" })).status === 200, "recovery");
  await allDelivered(["pg_0"]);
});

it("recovers a delivery whose worker died mid-attempt", async () => {
  await app.stopWorkers();
  await sendWebhook(app.base, gateway.path, razorpayEvent({ id: "crash_0" }));
  // Nobody picks the work up. After five minutes the health check says so.
  await app.db.processingJob.updateMany({ where: { dispatchedAt: null }, data: { availableAt: new Date(Date.now() - 6 * 60_000) } });
  const health = async () => (await fetch(`${app.base}/readyz`)).json();
  expect(await health()).toEqual({ status: "degraded", database: true, redis: true, worker: false });
  app.startWorkers();
  await allDelivered(["crash_0"]);
  expect(await health()).toEqual({ status: "ok", database: true, redis: true, worker: true });
  const delivery = await until(() => app.db.eventDelivery.findFirst({ where: { status: "DELIVERED", event: { paymentRef: "crash_0" } } }), "delivered row");
  // The state a killed process leaves behind: claimed, lock expired, no queue job.
  await app.db.eventDelivery.update({ where: { id: delivery.id }, data: { status: "DELIVERING", lockedUntil: new Date(Date.now() - 1000), deliveredAt: null } });
  await app.db.processingJob.updateMany({ where: { refId: delivery.id }, data: { dispatchedAt: new Date(0) } });
  await until(async () => (await app.db.eventDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status === "DELIVERED", "recovered delivery");
  expect(new Set(merchant.received.filter((hook) => hook.body.data.payment.id === "crash_0").map((hook) => hook.headers["paysync-event-id"])).size).toBe(1);
});

it("recovers when Redis loses every queued job", async () => {
  await app.stopWorkers();
  const expected = ids("flush", 10);
  await Promise.all(expected.map((id) => sendWebhook(app.base, gateway.path, razorpayEvent({ id }))));
  // Dispatched according to PostgreSQL, but gone from Redis.
  await app.db.processingJob.updateMany({ where: { dispatchedAt: null }, data: { dispatchedAt: new Date(0) } });
  app.startWorkers();
  await allDelivered(expected);
});

it("delivers a burst exactly once each with two competing workers", async () => {
  const before = merchant.received.length;
  const expected = ids("burst", 200);
  const startedAt = Date.now();
  for (let i = 0; i < expected.length; i += 25) await Promise.all(expected.slice(i, i + 25).map((id) => sendWebhook(app.base, gateway.path, razorpayEvent({ id }))));
  await allDelivered(expected);
  console.info(`200 events ingested and delivered in ${Date.now() - startedAt}ms`);
  expect(merchant.received.length - before).toBe(200);
});

it("purges payloads past retention but keeps the financial record", async () => {
  await app.db.webhookEvent.updateMany({ where: { paymentRef: "burst_0" }, data: { receivedAt: new Date(Date.now() - 8 * 86_400_000) } });
  expect(await purgePayloads(app.ctx)).toBe(1);
  await cleanUp(app.ctx);
  const event = await app.db.webhookEvent.findFirstOrThrow({ where: { paymentRef: "burst_0" } });
  expect(event.rawBody).toBeNull();
  expect((await client.get(`/events/${event.id}/payload`)).status).toBe(410);
  expect(await app.db.payment.count({ where: { gatewayPaymentId: "burst_0" } })).toBe(1);
});
