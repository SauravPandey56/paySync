import { randomUUID } from "node:crypto";
import { Secret, TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newAdminCredentials } from "../../apps/api/src/modules/admin.js";
import { createHarness, razorpayEvent, razorpayRefund, sendWebhook, until, type Harness, type TestClient } from "./harness.js";

const PASSWORD = "operator-console-secret-1";
let app: Harness;
let auditor: TestClient;
let shop: { client: TestClient; workspaceId: string; userId: string; email: string; paymentId: string; eventId: string; runId: string; gatewayId: string; ingestPath: string };

async function adminClient(role: "SUPERADMIN" | "OPERATOR" | "AUDITOR") {
  const username = `admin-${randomUUID().slice(0, 8)}`;
  const { data, otpauthUrl } = await newAdminCredentials(app.ctx, username, PASSWORD);
  await app.db.adminUser.create({ data: { ...data, username, role } });
  const client = app.client();
  const code = new TOTP({ secret: Secret.fromBase32(new URL(otpauthUrl).searchParams.get("secret")!) }).generate();
  expect((await client.post("/admin/auth/login", { username, password: PASSWORD, code })).status).toBe(200);
  return client;
}

// One shop whose server refuses everything: a payment, a refund, a failed delivery and a run with a difference.
beforeAll(async () => {
  app = await createHarness({ worker: true });
  const client = app.client();
  const { storeId, workspaceId, userId, email } = await client.setUp("Refusing Co");
  const gateway = await client.connectRazorpay(storeId);
  const merchant = await app.merchant();
  merchant.respond(() => ({ status: 400 }));
  await client.addEndpoint(merchant.url, { maxAttempts: 1 });
  const body = razorpayEvent({ id: "pay_views_1" });
  expect((await sendWebhook(app.base, gateway.path, body)).status).toBe(200);
  await until(() => app.db.eventDelivery.findFirst({ where: { tenantId: workspaceId, status: "DEAD" } }), "the delivery to give up");
  await sendWebhook(app.base, gateway.path, razorpayRefund("pay_views_1", 10_000));
  await until(() => app.db.refund.findFirst({ where: { tenantId: workspaceId } }), "the refund");
  const day = 86_400_000;
  const run = await client.post("/reconciliation/runs", { periodStart: new Date(Date.now() - day).toISOString(), periodEnd: new Date(Date.now() + day).toISOString() });
  await until(() => app.db.reconciliationRun.findFirst({ where: { id: run.body.id, status: "COMPLETED" } }), "the run");
  const payment = await app.db.payment.findFirstOrThrow({ where: { tenantId: workspaceId } });
  const event = await app.db.webhookEvent.findFirstOrThrow({ where: { tenantId: workspaceId, paymentRef: "pay_views_1", eventType: "payment.captured" } });
  shop = { client, workspaceId, userId, email, paymentId: payment.id, eventId: event.id, runId: run.body.id, gatewayId: gateway.id, ingestPath: gateway.path };
  auditor = await adminClient("AUDITOR");
}, 60_000);
afterAll(() => app.close());

const paths = () => [
  "/admin/activity", "/admin/health", "/admin/security", "/admin/users", `/admin/users/${shop.userId}`, "/admin/payments", `/admin/payments/${shop.paymentId}`, "/admin/events", `/admin/events/${shop.eventId}`,
  "/admin/deliveries", "/admin/runs", `/admin/runs/${shop.runId}`, `/admin/runs/${shop.runId}/items`, "/admin/gateways", "/admin/subscriptions", "/admin/revenue", `/admin/audit-logs?tenantId=${shop.workspaceId}`,
];

describe("admin views", () => {
  it("refuse visitors, merchants and API keys, and let every administrator read", async () => {
    const machine = app.client();
    machine.apiKey = (await shop.client.post("/api-keys", { name: "k", scopes: ["payments:read"] })).body.key;
    const [operator, superadmin] = await Promise.all([adminClient("OPERATOR"), adminClient("SUPERADMIN")]);
    for (const path of paths()) {
      for (const client of [app.client(), shop.client, machine]) expect((await client.get(path)).status, path).toBe(401);
      for (const client of [auditor, operator, superadmin]) expect((await client.get(path)).status, path).toBe(200);
    }
  });

  it("never return credentials, event contents, or what a merchant's server answered", async () => {
    const connection = await app.db.gatewayConnection.findUniqueOrThrow({ where: { id: shop.gatewayId } });
    const user = await app.db.user.findUniqueOrThrow({ where: { id: shop.userId } });
    const endpoint = await app.db.webhookEndpoint.findFirstOrThrow({ where: { tenantId: shop.workspaceId } });
    const forbidden = [connection.credentialsEnc, connection.ingestToken, "rzp-secret", endpoint.secretEnc, user.passwordHash, "merchant says hi", "x-razorpay-signature", "rawBody", "normalized", "passwordHash", "totpSecret", "recoveryHashes", "tokenHash", "providerCustomerId"];
    for (const path of paths()) {
      const { text } = await auditor.get(path);
      for (const secret of forbidden) expect(text, `${secret} in ${path}`).not.toContain(secret);
    }
  });

  it("counts what happened, now and in the period before", async () => {
    const { body } = await auditor.get("/admin/activity?range=7d&timezone=Asia/Kolkata");
    expect(body.series).toHaveLength(7);
    expect(body.series.at(-1)).toMatchObject({ events: 2, delivered: 0, failed: 2, payments: 1, refunds: 1, settlements: 0, workspaces: 1 });
    expect(body.current).toMatchObject({ events: 2, processed: 2, deliveries: 2, failed: 2, payments: 1, refunds: 1, workspaces: 1 });
    expect(body.previous).toMatchObject({ events: 0, deliveries: 0, payments: 0 });
    expect(body.reconciliation).toMatchObject({ runs: 1, counts: { MISSING_INTERNAL_RECORD: 1 }, toReview: 1 });
    await app.db.webhookEvent.update({ where: { id: shop.eventId }, data: { receivedAt: new Date(Date.now() - 9 * 86_400_000) } });
    expect((await auditor.get("/admin/activity?range=7d")).body).toMatchObject({ current: { events: 1 }, previous: { events: 1 } });
    await app.db.webhookEvent.update({ where: { id: shop.eventId }, data: { receivedAt: new Date() } });
    expect((await auditor.get("/admin/activity?range=24h&timezone=America/New_York")).body.series).toHaveLength(24);
    // Browsers still report the older name of the Indian zone.
    expect((await auditor.get("/admin/activity?timezone=Asia/Calcutta")).status).toBe(200);
    expect((await auditor.get("/admin/activity?range=1y")).status).toBe(400);
    expect((await auditor.get("/admin/activity?timezone=Nowhere/Else")).status).toBe(400);
  });

  it("find a payment, its event and why the delivery failed", async () => {
    const { data } = (await auditor.get("/admin/payments?q=pay_views_1&period=24h")).body;
    expect(data).toEqual([expect.objectContaining({ id: shop.paymentId, amountMinor: 99_900, currency: "INR", tenant: { id: shop.workspaceId, name: "Refusing Co" } })]);
    expect((await auditor.get("/admin/payments?q=pay_views")).body.data).toEqual([]);
    const payment = (await auditor.get(`/admin/payments/${shop.paymentId}`)).body;
    expect(payment).toMatchObject({ refundedMinor: 10_000, refunds: [{ amountMinor: 10_000, status: "PROCESSED" }], history: [{ before: null, after: { status: "CAPTURED" } }, { after: { refundedMinor: "10000" } }] });
    expect((await auditor.get(`/admin/events?q=pay_views_1&delivery=DEAD&tenantId=${shop.workspaceId}`)).body.data.map((row: { id: string }) => row.id)).toContain(shop.eventId);
    expect((await auditor.get(`/admin/events/${shop.eventId}`)).body.deliveries[0]).toMatchObject({ status: "DEAD", lastStatusCode: 400, attempts: [{ number: 1, statusCode: 400 }] });
    expect((await auditor.get("/admin/deliveries?status=DEAD")).body.data).toHaveLength(2);
    expect((await auditor.get("/admin/deliveries?status=DELIVERED")).body.data).toHaveLength(0);
    expect((await auditor.get(`/admin/payments/${randomUUID()}`)).status).toBe(404);
  });

  it("page through results without repeating a row", async () => {
    const first = (await auditor.get("/admin/events?limit=1")).body;
    const second = (await auditor.get(`/admin/events?limit=1&cursor=${first.nextCursor}`)).body;
    expect(first.data).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(second.data[0].id).not.toBe(first.data[0].id);
  });

  it("show users, runs, gateways and subscriptions as they are", async () => {
    expect((await auditor.get(`/admin/users?q=${encodeURIComponent(shop.email)}`)).body.data).toEqual([expect.objectContaining({ id: shop.userId, locked: false, memberships: [{ role: "OWNER", tenant: { id: shop.workspaceId, name: "Refusing Co" } }] })]);
    expect((await auditor.get(`/admin/users/${shop.userId}`)).body).toMatchObject({ openSessions: 1 });
    expect((await auditor.get(`/admin/runs/${shop.runId}`)).body).toMatchObject({ tenant: { name: "Refusing Co" }, toReview: 1 });
    expect((await auditor.get(`/admin/runs/${shop.runId}/items?onlyMismatches=true`)).body.data).toEqual([expect.objectContaining({ status: "MISSING_INTERNAL_RECORD", gatewayPaymentId: "pay_views_1" })]);

    expect((await sendWebhook(app.base, shop.ingestPath, razorpayEvent(), { secret: "forged" })).status).toBe(401);
    const gateways = (await auditor.get("/admin/gateways")).body;
    expect(gateways.providers).toHaveLength(7);
    expect(gateways.providers.find((row: { id: string }) => row.id === "RAZORPAY")).toMatchObject({ test: 1, live: 0, signatureFailing: 1, syncs: ["payments", "refunds", "settlements"] });
    expect(gateways.problems).toEqual([expect.objectContaining({ id: shop.gatewayId, signature: true, credentials: false })]);

    await app.db.subscription.update({ where: { tenantId: shop.workspaceId }, data: { plan: "growth", status: "PAST_DUE", pastDueSince: new Date(Date.now() - 30 * 86_400_000) } });
    await app.db.invoice.createMany({ data: ["paid", "payment_failed"].map((status) => ({ tenantId: shop.workspaceId, provider: "RAZORPAY" as const, providerInvoiceId: status, amountMinor: 249_900n, currency: "INR", status, issuedAt: new Date() })) });
    expect((await auditor.get("/admin/subscriptions?status=PAST_DUE")).body.data).toEqual([expect.objectContaining({ plan: "growth", effectivePlan: "free", tenant: { id: shop.workspaceId, name: "Refusing Co" } })]);
    const revenue = (await auditor.get("/admin/revenue")).body;
    expect(revenue).toMatchObject({ pastDue: 1, failedInvoices: 1, invoiced: [{ currency: "INR", amountMinor: 249_900, invoices: 1 }], byPlan: [{ plan: "growth", amountMinor: 249_900 }] });
    expect(revenue.months.at(-1)).toBe(new Date().toISOString().slice(0, 7));
  });

  it("report the last scheduled run only when a schedule made it", async () => {
    expect((await auditor.get("/admin/health")).body).toMatchObject({ databaseMs: expect.any(Number), redisMs: expect.any(Number), lastScheduledRun: null });
  });

  it("filter the audit trail by workspace, sign-ins and team changes", async () => {
    const actions = async (query: string) => ((await auditor.get(`/admin/audit-logs?${query}`)).body.data as Array<{ action: string }>).map((row) => row.action);
    expect(await actions(`tenantId=${shop.workspaceId}`)).toContain("gateway.connected");
    expect(new Set(await actions("scope=logins"))).toEqual(new Set(["admin.login"]));
    expect(await actions("scope=roles")).toEqual([]);
  });
});
