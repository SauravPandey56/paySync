import { createHmac, randomUUID } from "node:crypto";
import { createDb } from "@paysync/database";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, razorpayEvent, razorpayRefund, sendWebhook, until, type Harness, type TestClient } from "./harness.js";

let app: Harness;
let client: TestClient;
let storeId: string;
let gateway: { id: string; path: string };

beforeAll(async () => { app = await createHarness({ worker: true }); });
afterAll(() => app.close());
beforeEach(async () => {
  client = app.client();
  ({ storeId } = await client.setUp());
  gateway = await client.connectRazorpay(storeId);
});

const deliveries = async () => (await client.get("/deliveries")).body.data as Array<Record<string, never>>;
const settled = (status: string, count = 1) => until(async () => { const rows = (await deliveries()).filter((row) => row.status === status); return rows.length === count && rows; }, `${count} ${status} deliveries`);
const payment = (gatewayPaymentId: string) => app.db.payment.findFirstOrThrow({ where: { connectionId: gateway.id, gatewayPaymentId } });
const processed = (count: number) => until(async () => (await app.db.webhookEvent.count({ where: { connectionId: gateway.id, status: "PROCESSED" } })) === count, `${count} processed events`);

describe("ingestion", () => {
  it("verifies, stores, processes and delivers a signed event", async () => {
    const merchant = await app.merchant();
    const { secret } = await client.addEndpoint(merchant.url);
    const body = razorpayEvent({ id: "pay_A" });
    const response = await sendWebhook(app.base, gateway.path, body, { eventId: "evt_A" });
    expect(await response.json()).toEqual({ received: true, duplicate: false });
    await settled("DELIVERED");

    const [hook] = merchant.received;
    expect(hook!.body).toMatchObject({ type: "payment.captured", gateway: "razorpay", gatewayEventId: "evt_A", data: { payment: { id: "pay_A", amountMinor: 99900, currency: "INR" } } });
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(String(hook!.headers["paysync-signature"]))!;
    expect(v1).toBe(createHmac("sha256", secret).update(`${t}.${hook!.raw}`).digest("hex"));

    const [event] = (await client.get("/events?q=pay_A")).body.data;
    expect(event).toMatchObject({ status: "PROCESSED", deliveries: ["DELIVERED"] });
    expect((await client.get(`/events/${event.id}/payload`)).text).toBe(body);
    expect(await payment("pay_A")).toMatchObject({ status: "CAPTURED", amountMinor: 99900n, feeMinor: 1998n, taxMinor: 360n });
  });

  it("rejects bad signatures and unknown addresses, and alerts once", async () => {
    for (let i = 0; i < 3; i += 1) expect((await sendWebhook(app.base, gateway.path, razorpayEvent(), { secret: "wrong" })).status).toBe(401);
    expect((await sendWebhook(app.base, "/ingest/nope", razorpayEvent())).status).toBe(404);
    expect(await app.db.webhookEvent.count({ where: { connectionId: gateway.id } })).toBe(0);
    const { data } = (await client.get("/notifications")).body;
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ type: "gateway.signature", count: 3 });
    expect((await client.get(`/gateways/${gateway.id}`)).body.health).toBe("failing");
  });

  it("collapses concurrent duplicates into one business effect", async () => {
    const merchant = await app.merchant();
    await client.addEndpoint(merchant.url);
    const body = razorpayEvent({ id: "pay_dup" });
    const responses = await Promise.all(Array.from({ length: 20 }, () => sendWebhook(app.base, gateway.path, body, { eventId: "evt_dup" })));
    expect(responses.every((response) => response.status === 200)).toBe(true);
    await settled("DELIVERED");
    expect(merchant.received).toHaveLength(1);
    expect((await client.get("/events")).body.data).toHaveLength(1);
    expect((await app.db.webhookEvent.findFirstOrThrow({ where: { connectionId: gateway.id } })).duplicateCount).toBe(19);
  });

  it("treats a replayed body with a forged event ID as a duplicate", async () => {
    const body = razorpayEvent();
    await sendWebhook(app.base, gateway.path, body, { eventId: "evt_1" });
    expect(await (await sendWebhook(app.base, gateway.path, body, { eventId: "evt_2" })).json()).toMatchObject({ duplicate: true });
  });

  it("keeps the same event ID separate between tenants", async () => {
    const other = app.client();
    const { storeId: otherStore } = await other.setUp("Other");
    const otherGateway = await other.connectRazorpay(otherStore);
    const body = razorpayEvent();
    for (const path of [gateway.path, otherGateway.path]) expect(await (await sendWebhook(app.base, path, body, { eventId: "evt_same" })).json()).toMatchObject({ duplicate: false });
  });

  it("stores an authentic but unreadable event and lets it be reprocessed", async () => {
    const response = await sendWebhook(app.base, gateway.path, '{"event":"payment.captured","surprise":true}');
    expect(response.status).toBe(200);
    const { data } = (await client.get("/dead-letters")).body;
    expect(data[0]).toMatchObject({ errorClass: "INVALID_PAYLOAD", deliveryId: null });
  });

  it("rejects oversized and empty bodies", async () => {
    expect((await sendWebhook(app.base, gateway.path, "x".repeat(1_100_000))).status).toBe(413);
    expect((await sendWebhook(app.base, gateway.path, "")).status).toBe(400);
  });

  it("accepts the old secret during a rotation", async () => {
    await client.post(`/gateways/${gateway.id}/rotate`, { credentials: { webhookSecret: "new-secret" } });
    expect((await sendWebhook(app.base, gateway.path, razorpayEvent(), { secret: "new-secret" })).status).toBe(200);
    expect((await sendWebhook(app.base, gateway.path, razorpayEvent())).status).toBe(200);
    await app.db.gatewayConnection.update({ where: { id: gateway.id }, data: { previousValidUntil: new Date(0) } });
    expect((await sendWebhook(app.base, gateway.path, razorpayEvent())).status).toBe(401);
  });
});

describe("ordering and money", () => {
  it("does not let a late authorisation or failure undo a capture", async () => {
    const at = Math.floor(Date.now() / 1000);
    await sendWebhook(app.base, gateway.path, razorpayEvent({ id: "pay_o", at }));
    await processed(1);
    await sendWebhook(app.base, gateway.path, razorpayEvent({ id: "pay_o", event: "payment.authorized", status: "authorized", at: at - 60 }));
    await sendWebhook(app.base, gateway.path, razorpayEvent({ id: "pay_o", event: "payment.failed", status: "failed", at: at + 60 }));
    await processed(3);
    expect((await payment("pay_o")).status).toBe("CAPTURED");
  });

  it("adds up concurrent partial refunds, including one that beats its payment", async () => {
    await sendWebhook(app.base, gateway.path, razorpayRefund("pay_r", 1000));
    await processed(1);
    await Promise.all([sendWebhook(app.base, gateway.path, razorpayEvent({ id: "pay_r" })), ...[2000, 3000, 4000].map((amount) => sendWebhook(app.base, gateway.path, razorpayRefund("pay_r", amount)))]);
    await processed(5);
    const row = await payment("pay_r");
    expect(row.refundedMinor).toBe(10_000n);
    const detail = (await client.get(`/payments/${row.id}`)).body;
    expect(detail.refunds).toHaveLength(4);
    expect(detail.history.length).toBeGreaterThan(1);
  });

  it("refuses to change financial history, even with direct SQL", async () => {
    await sendWebhook(app.base, gateway.path, razorpayEvent());
    await processed(1);
    const owner = createDb(app.ownerUrl, 1);
    for (const statement of ['UPDATE "FinancialRecord" SET "after" = \'{}\'', 'DELETE FROM "AuditLog"', 'TRUNCATE "FinancialRecord"', 'TRUNCATE "AuditLog"']) {
      await expect(owner.$executeRawUnsafe(statement)).rejects.toThrow(/append-only/);
      // The applications' own database user is refused before the triggers are even reached.
      await expect(app.db.$executeRawUnsafe(statement)).rejects.toThrow(/permission denied/);
    }
    await owner.$disconnect();
    for (const statement of ['ALTER TABLE "AuditLog" DISABLE TRIGGER ALL', 'DROP TABLE "Payment"', "CREATE TABLE sneaky (id int)", 'DELETE FROM "_prisma_migrations"', "CREATE ROLE sneaky"]) await expect(app.db.$executeRawUnsafe(statement)).rejects.toThrow(/permission denied|must be owner/);
  });
});

describe("delivery", () => {
  it("retries temporary failures with growing gaps, then succeeds", async () => {
    const merchant = await app.merchant();
    merchant.respond((count) => ({ status: count < 3 ? 503 : 200 }));
    await client.addEndpoint(merchant.url);
    await sendWebhook(app.base, gateway.path, razorpayEvent());
    const [row] = await settled("DELIVERED");
    expect(row).toMatchObject({ attemptCount: 3 });
    expect(new Set(merchant.received.map((hook) => hook.headers["paysync-event-id"])).size).toBe(1);
    const gaps = merchant.received.slice(1).map((hook, i) => hook.at - merchant.received[i]!.at);
    expect(gaps[0]).toBeGreaterThanOrEqual(40);
    expect(gaps[1]).toBeGreaterThanOrEqual(80);
  });

  it("moves exhausted deliveries to the DLQ, and a replay keeps the event identity", async () => {
    const merchant = await app.merchant();
    merchant.respond(() => ({ status: 500 }));
    await client.addEndpoint(merchant.url);
    await sendWebhook(app.base, gateway.path, razorpayEvent());
    await settled("DEAD");
    expect(merchant.received).toHaveLength(3);
    const [letter] = (await client.get("/dead-letters")).body.data;
    expect(letter).toMatchObject({ errorClass: "SERVER_ERROR", attempts: 3 });

    merchant.respond(() => ({ status: 200 }));
    expect((await client.post("/dead-letters/replay", { ids: [letter.id], reason: "x" })).status).toBe(400);
    expect((await client.post("/dead-letters/replay", { ids: [letter.id], reason: "Server fixed" })).body).toEqual({ queued: 1, skipped: [] });
    await settled("DELIVERED");
    expect(new Set(merchant.received.map((hook) => hook.body.id)).size).toBe(1);
    const [replay] = (await client.get("/replays")).body.data;
    expect(replay).toMatchObject({ reason: "Server fixed", operatorName: "Test User", outcome: "DELIVERED" });
    expect((await client.get("/dead-letters")).body.data).toHaveLength(0);
    expect((await client.get(`/events/${letter.eventId}`)).body.deliveries[0].attempts).toHaveLength(4);
    expect((await client.get("/audit-logs?action=dead_letter")).body.data).toHaveLength(1);
  });

  it.each([[400, "INVALID_PAYLOAD"], [401, "AUTH_FAILED"], [404, "INVALID_DESTINATION"], [302, "INVALID_DESTINATION"]])("does not retry HTTP %i", async (status, errorClass) => {
    const merchant = await app.merchant();
    // A redirect towards the metadata service must not be followed.
    merchant.respond(() => ({ status, headers: { location: "http://169.254.169.254/latest/meta-data" } }));
    await client.addEndpoint(merchant.url);
    await sendWebhook(app.base, gateway.path, razorpayEvent());
    const [row] = await settled("DEAD");
    expect(row).toMatchObject({ attemptCount: 1, lastErrorClass: errorClass });
  });

  it("respects Retry-After and times out slow endpoints", async () => {
    const limited = await app.merchant();
    limited.respond((count) => (count === 1 ? { status: 429, headers: { "retry-after": "1" } } : { status: 200 }));
    await client.addEndpoint(limited.url);
    await sendWebhook(app.base, gateway.path, razorpayEvent());
    await settled("DELIVERED");
    expect(limited.received[1]!.at - limited.received[0]!.at).toBeGreaterThanOrEqual(1000);
    limited.respond(() => ({ status: 200, delayMs: 3000 }));
    await client.patch(`/endpoints/${(await client.get("/endpoints")).body.data[0].id}`, { maxAttempts: 1 });
    await sendWebhook(app.base, gateway.path, razorpayEvent());
    const [row] = await settled("DEAD");
    expect(row).toMatchObject({ lastErrorClass: "TIMEOUT" });
  });

  it("only sends subscribed event types to active destinations", async () => {
    const merchant = await app.merchant();
    const { id } = await client.addEndpoint(merchant.url, { eventTypes: ["refund.processed"] });
    await sendWebhook(app.base, gateway.path, razorpayEvent());
    await processed(1);
    await client.patch(`/endpoints/${id}`, { active: false });
    await sendWebhook(app.base, gateway.path, razorpayRefund("pay_x", 100));
    await processed(2);
    expect(await deliveries()).toHaveLength(0);
    const [event] = (await client.get("/events?eventType=refund.processed")).body.data;
    expect((await client.post(`/events/${event.id}/replay`, { reason: "to paused", endpointId: id })).status).toBe(409);
    await client.patch(`/endpoints/${id}`, { active: true });
    expect((await client.post(`/events/${event.id}/replay`, { reason: "now active", endpointId: id })).status).toBe(202);
    await settled("DELIVERED");
  });

  it("opens the circuit after repeated failures and holds deliveries without spending attempts", async () => {
    const merchant = await app.merchant();
    const { id } = await client.addEndpoint(merchant.url);
    merchant.respond(() => ({ status: 503 }));
    await app.db.webhookEndpoint.update({ where: { id }, data: { consecutiveFailures: 9 } });
    await sendWebhook(app.base, gateway.path, razorpayEvent());
    await until(async () => (await client.get(`/endpoints/${id}`)).body.health === "suspended", "open circuit");
    await until(async () => (await app.db.eventDelivery.findFirstOrThrow({ where: { endpointId: id } })).nextAttemptAt!.getTime() > Date.now() + 60_000, "postponed delivery");
    expect((await deliveries())[0]).toMatchObject({ status: "RETRYING", attemptCount: 1 });
    expect(merchant.received).toHaveLength(1);
  });

  it("holds deliveries of a suspended workspace and sends them after reactivation", async () => {
    const merchant = await app.merchant();
    const { id } = await client.addEndpoint(merchant.url);
    merchant.respond((count) => ({ status: count === 1 ? 503 : 200 }));
    await sendWebhook(app.base, gateway.path, razorpayEvent());
    const { tenantId } = await app.db.webhookEndpoint.update({ where: { id }, data: { tenant: { update: { status: "SUSPENDED" } } } });
    const held = await until(async () => {
      const row = await app.db.eventDelivery.findFirst({ where: { endpointId: id } });
      return row?.nextAttemptAt && row.nextAttemptAt.getTime() > Date.now() + 30 * 60_000 && row;
    }, "held delivery");
    expect(held.attemptCount).toBe(merchant.received.length);
    await app.db.tenant.update({ where: { id: tenantId }, data: { status: "ACTIVE" } });
    await app.db.eventDelivery.update({ where: { id: held.id }, data: { nextAttemptAt: new Date() } });
    await app.db.processingJob.create({ data: { queue: "deliveries", refId: held.id } });
    await settled("DELIVERED");
  });

  it("shows real figures on the overview", async () => {
    await sendWebhook(app.base, gateway.path, razorpayEvent({ amount: 12345 }));
    await processed(1);
    const { body } = await client.get("/overview?days=7");
    expect(body).toMatchObject({ events: 1, volume: [{ currency: "INR", captured: 12345, payments: 1 }] });
    expect(body.daily).toHaveLength(7);
    expect(body.daily.at(-1).events).toBe(1);
  });

  it("counts usage and warns once when the plan limit is crossed", async () => {
    const { workspaceId } = client;
    await app.db.usageCounter.create({ data: { tenantId: workspaceId!, period: new Date().toISOString().slice(0, 7), events: 4999 } });
    for (let i = 0; i < 3; i += 1) expect((await sendWebhook(app.base, gateway.path, razorpayEvent(), { eventId: randomUUID() })).status).toBe(200);
    const alerts = await until(async () => { const rows = await app.db.notification.findMany({ where: { tenantId: workspaceId!, type: "usage.limit" } }); return rows.length > 0 && rows; }, "usage alert");
    expect(alerts).toHaveLength(1);
    expect((await client.get("/workspace")).body.eventsThisMonth).toBe(5002);
  });
});

it("adds up refunds that arrive at the same moment as their payment", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `pay_race_${i}`);
  await Promise.all(ids.flatMap((id) => [
    sendWebhook(app.base, gateway.path, razorpayRefund(id, 500)),
    sendWebhook(app.base, gateway.path, razorpayEvent({ id })),
    sendWebhook(app.base, gateway.path, razorpayRefund(id, 700)),
  ]));
  await processed(36);
  const payments = await app.db.payment.findMany({ where: { connectionId: gateway.id } });
  expect(payments.map((row) => row.refundedMinor)).toEqual(ids.map(() => 1200n));
});
