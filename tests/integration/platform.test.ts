import { createHmac, randomUUID } from "node:crypto";
import { Secret, TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newAdminCredentials } from "../../apps/api/src/modules/admin.js";
import { createHarness, PASSWORD, razorpayEvent, sendWebhook, until, type Harness } from "./harness.js";

const ADMIN_PASSWORD = "operator-console-secret-1";
const STRIPE_SECRET = "whsec_billing";
let app: Harness;
beforeAll(async () => {
  app = await createHarness({
    env: { STRIPE_BILLING_SECRET_KEY: "sk_test_unused", STRIPE_BILLING_WEBHOOK_SECRET: STRIPE_SECRET, STRIPE_PRICE_GROWTH: "price_growth", STRIPE_PRICE_STARTER: "price_starter", RAZORPAY_BILLING_KEY_ID: "rzp_test", RAZORPAY_BILLING_KEY_SECRET: "x", RAZORPAY_BILLING_WEBHOOK_SECRET: "rzp-billing", RAZORPAY_PLAN_STARTER: "plan_starter" },
  });
});
afterAll(() => app.close());

async function createAdmin(role: "SUPERADMIN" | "OPERATOR" | "AUDITOR" = "SUPERADMIN") {
  const username = `admin-${randomUUID().slice(0, 8)}`;
  const { data, otpauthUrl, recoveryCodes } = await newAdminCredentials(app.ctx, username, ADMIN_PASSWORD);
  await app.db.adminUser.create({ data: { ...data, username, role } });
  const totp = new TOTP({ secret: Secret.fromBase32(new URL(otpauthUrl).searchParams.get("secret")!) });
  return { username, recoveryCodes, code: () => totp.generate() };
}
async function adminClient(role?: "SUPERADMIN" | "OPERATOR" | "AUDITOR") {
  const admin = await createAdmin(role);
  const client = app.client();
  const response = await client.post("/admin/auth/login", { username: admin.username, password: ADMIN_PASSWORD, code: admin.code() });
  expect(response.status).toBe(200);
  expect(response.headers.getSetCookie()[0]).toMatch(/HttpOnly; SameSite=Strict/);
  return client;
}

describe("admin sign-in", () => {
  it("needs both factors and accepts each code once", async () => {
    const admin = await createAdmin();
    const login = (password: string, code: string) => app.client().post("/admin/auth/login", { username: admin.username, password, code });
    const badPassword = await login("wrong-password-here", admin.code());
    const badCode = await login(ADMIN_PASSWORD, "000000");
    expect([badPassword.status, badCode.status]).toEqual([401, 401]);
    expect(badPassword.body).toEqual(badCode.body);
    const code = admin.code();
    expect((await login(ADMIN_PASSWORD, code)).status).toBe(200);
    expect((await login(ADMIN_PASSWORD, code)).status).toBe(401);
    expect((await login(ADMIN_PASSWORD, admin.recoveryCodes[0]!)).status).toBe(200);
    expect((await login(ADMIN_PASSWORD, admin.recoveryCodes[0]!)).status).toBe(401);
  });
  it("locks after repeated failures", async () => {
    const admin = await createAdmin();
    for (let i = 0; i < 5; i += 1) await app.client().post("/admin/auth/login", { username: admin.username, password: "wrong-password-here", code: "000000" });
    expect((await app.client().post("/admin/auth/login", { username: admin.username, password: ADMIN_PASSWORD, code: admin.code() })).status).toBe(401);
    expect(await app.db.auditLog.count({ where: { action: "admin.login_failed", actorName: admin.username } })).toBe(6);
  });
});

describe("admin access", () => {
  it("keeps spent recovery codes spent when several are used at once", async () => {
    const admin = await createAdmin();
    const login = (code: string) => app.client().post("/admin/auth/login", { username: admin.username, password: ADMIN_PASSWORD, code });
    const [first, second] = admin.recoveryCodes as [string, string];
    expect((await Promise.all([login(first), login(second)])).map((response) => response.status)).toEqual([200, 200]);
    expect((await app.db.adminUser.findUniqueOrThrow({ where: { username: admin.username } })).recoveryHashes).toHaveLength(admin.recoveryCodes.length - 2);
  });
  it("refuses anonymous visitors, merchants and API keys", async () => {
    const merchant = app.client();
    await merchant.setUp();
    const { key } = (await merchant.post("/api-keys", { name: "k", scopes: ["events:read"] })).body;
    const machine = app.client();
    machine.apiKey = key;
    for (const client of [app.client(), merchant, machine]) {
      for (const path of ["/admin/overview", "/admin/tenants", "/admin/audit-logs", "/admin/queues", "/admin/settings", "/admin/admins"]) expect((await client.get(path)).status).toBe(401);
    }
  });
  it("separates auditor, operator and superadmin", async () => {
    const { workspaceId } = await app.client().setUp();
    const [auditor, operator, superadmin] = await Promise.all([adminClient("AUDITOR"), adminClient("OPERATOR"), adminClient()]);
    expect((await auditor.get("/admin/overview")).status).toBe(200);
    expect((await auditor.post(`/admin/tenants/${workspaceId}/suspend`, { reason: "nope" })).status).toBe(403);
    expect((await operator.send("PUT", "/admin/settings", { signupsEnabled: false, statusMessage: "" })).status).toBe(403);
    expect((await superadmin.send("PUT", "/admin/settings", { signupsEnabled: false, statusMessage: "Maintenance" })).status).toBe(200);
    expect((await app.client().post("/auth/register", { name: "A", email: "late@example.com", password: "correct-horse-battery-9" })).status).toBe(403);
    await superadmin.send("PUT", "/admin/settings", { signupsEnabled: true, statusMessage: "" });
  });
  it("suspends a workspace, which stops access and ingestion, and audits it", async () => {
    const merchant = app.client();
    const { storeId, workspaceId } = await merchant.setUp("Suspended Co");
    const gateway = await merchant.connectRazorpay(storeId);
    const operator = await adminClient("OPERATOR");
    expect((await operator.post(`/admin/tenants/${workspaceId}/suspend`, { reason: "Fraud review" })).status).toBe(204);
    expect((await merchant.get("/events")).status).toBe(403);
    expect((await sendWebhook(app.base, gateway.path, razorpayEvent())).status).toBe(403);
    expect((await operator.post(`/admin/tenants/${workspaceId}/reactivate`, { reason: "Cleared" })).status).toBe(204);
    expect((await merchant.get("/events")).status).toBe(200);
    expect((await operator.get("/admin/audit-logs?scope=admin")).text).toContain("Fraud review");
  });
  it("never exposes gateway credentials, even encrypted", async () => {
    const merchant = app.client();
    const { storeId, workspaceId } = await merchant.setUp();
    const gateway = await merchant.connectRazorpay(storeId);
    const { credentialsEnc, ingestToken } = await app.db.gatewayConnection.findUniqueOrThrow({ where: { id: gateway.id } });
    const { text } = await (await adminClient()).get(`/admin/tenants/${workspaceId}`);
    expect(text).toContain("Razorpay");
    for (const secret of [credentialsEnc, ingestToken, "rzp-secret", "credentialsEnc"]) expect(text).not.toContain(secret);
  });
  it("reports queues", async () => {
    expect((await (await adminClient()).get("/admin/queues")).body).toMatchObject({ available: true, data: expect.arrayContaining([expect.objectContaining({ name: "deliveries", workers: 0 })]) });
  });
});

describe("security alerts", () => {
  it("tells verified owners and admins about sensitive changes, and people about their own password", async () => {
    app.startWorkers();
    const client = app.client();
    const { email, userId } = await client.setUp();
    await app.db.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
    const { key } = (await client.post("/api-keys", { name: "Shop", scopes: ["events:read"] })).body;
    const { secret } = await client.addEndpoint("https://shop.example.com/hooks?token=hidden");
    const mail = (part: string) => until(() => app.mails.find((item) => item.to === email && item.subject.includes(part)), part);
    const alert = await mail('API key "Shop" was created');
    await mail("Events are now also sent to shop.example.com");
    expect((await client.post("/auth/password", { currentPassword: PASSWORD, newPassword: "another-good-one-77" })).status).toBe(204);
    await mail("Your PaySync password was changed");
    expect(alert.text).toContain("/app/settings/audit");
    for (const { text, subject } of app.mails.filter((item) => item.to === email)) for (const hidden of [key, secret, "hidden", PASSWORD, "another-good-one-77"]) expect(subject + text).not.toContain(hidden);
    await app.stopWorkers();
  });
  it("limits how many invitations one address can send", async () => {
    const client = app.client();
    await client.setUp();
    const statuses: number[] = [];
    for (let i = 0; i < 31; i += 1) statuses.push((await client.post("/invitations", { email: "same@example.com", role: "VIEWER" })).status);
    expect(statuses.slice(0, 30)).toEqual(Array(30).fill(201));
    expect(statuses[30]).toBe(429);
  });
});

describe("billing webhooks", () => {
  const post = (body: string, secret = STRIPE_SECRET) => {
    const t = Math.floor(Date.now() / 1000);
    return fetch(`${app.base}/billing-webhooks/stripe`, { method: "POST", body, headers: { "stripe-signature": `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}` } });
  };
  const subscription = (tenantId: string, over: object = {}, type = "customer.subscription.updated", created = Math.floor(Date.now() / 1000)) =>
    JSON.stringify({ id: `evt_${randomUUID()}`, type, created, data: { object: { id: `sub_${tenantId}`, customer: `cus_${tenantId}`, status: "active", cancel_at_period_end: false, metadata: { tenant_id: tenantId }, items: { data: [{ price: { id: "price_growth" }, current_period_end: created + 2_592_000 }] }, ...over } } });

  it("changes the plan only through a verified event, and ignores stale ones", async () => {
    const client = app.client();
    const { workspaceId } = await client.setUp();
    const plan = async () => (await client.get("/billing")).body;
    expect((await post(subscription(workspaceId), "forged")).status).toBe(401);
    expect((await plan()).plan).toBe("free");
    const now = Math.floor(Date.now() / 1000);
    const active = subscription(workspaceId, {}, undefined, now);
    expect((await post(active)).status).toBe(200);
    expect((await post(active)).status).toBe(200);
    expect(await plan()).toMatchObject({ plan: "growth", status: "ACTIVE", provider: "STRIPE" });
    await post(subscription(workspaceId, { status: "canceled" }, "customer.subscription.deleted", now - 100));
    expect((await plan()).status).toBe("ACTIVE");
    await post(subscription(workspaceId, { status: "past_due" }, undefined, now + 1));
    expect(await plan()).toMatchObject({ plan: "growth", status: "PAST_DUE" });
    const invoice = JSON.stringify({ id: `evt_${randomUUID()}`, type: "invoice.payment_failed", created: now, data: { object: { id: "in_1", customer: `cus_${workspaceId}`, amount_due: 9900, currency: "usd", status: "open", hosted_invoice_url: null, created: now } } });
    expect((await post(invoice)).status).toBe(200);
    expect((await plan()).invoices[0]).toMatchObject({ amountMinor: 9900, status: "payment_failed" });
    await app.db.subscription.update({ where: { tenantId: workspaceId }, data: { pastDueSince: new Date(Date.now() - 8 * 86_400_000) } });
    expect((await plan()).plan).toBe("free");
  });
  it("follows a Stripe subscription from sign-up to an unpaid end, telling the owners", async () => {
    const client = app.client();
    const { workspaceId } = await client.setUp();
    const t = Math.floor(Date.now() / 1000) - 1000;
    const view = async () => (await client.get("/billing")).body;
    const send = async (over: object, at: number, type?: string) => expect((await post(subscription(workspaceId, over, type, at))).status).toBe(200);
    await send({ status: "incomplete" }, t, "customer.subscription.created");
    expect(await view()).toMatchObject({ plan: "free", subscribedPlan: "free" });
    await send({}, t + 1);
    const starter = { items: { data: [{ price: { id: "price_starter" }, current_period_end: t + 2_592_000 }] } };
    await send(starter, t + 2);
    expect(await view()).toMatchObject({ plan: "starter", status: "ACTIVE" });
    await send({ ...starter, cancel_at_period_end: true }, t + 3);
    expect(await view()).toMatchObject({ plan: "starter", cancelAtPeriodEnd: true });
    await send({ ...starter, status: "past_due" }, t + 4);
    // Stripe has already moved the period on, although nobody paid for it.
    await send({ ...starter, status: "canceled" }, t + 5, "customer.subscription.deleted");
    expect(await view()).toMatchObject({ plan: "free", status: "CANCELED" });

    const invoice = (type: string, status: string) => post(JSON.stringify({ id: `evt_${randomUUID()}`, type, created: t, data: { object: { id: `in_${workspaceId}`, customer: `cus_${workspaceId}`, amount_due: 2900, currency: "usd", status, created: t } } }));
    for (const [type, status] of [["invoice.payment_failed", "open"], ["invoice.finalized", "open"]] as const) await invoice(type, status);
    expect((await view()).invoices[0].status).toBe("payment_failed");
    for (const [type, status] of [["invoice.paid", "paid"], ["invoice.payment_failed", "open"], ["invoice.finalized", "open"]] as const) await invoice(type, status);
    expect((await view()).invoices).toMatchObject([{ status: "paid", amountMinor: 2900 }]);

    const titles = (await app.db.notification.findMany({ where: { tenantId: workspaceId, type: "billing.change" }, orderBy: { createdAt: "asc" } })).map((row) => row.title);
    expect(titles).toEqual(["You are now on Growth", "You are now on Starter", "The payment for your Starter plan failed", "Your Starter subscription was canceled"]);
  });
  it("warns about a second subscription and leaves the plan alone", async () => {
    const client = app.client();
    const { workspaceId } = await client.setUp();
    const now = Math.floor(Date.now() / 1000);
    await post(subscription(workspaceId, {}, undefined, now - 5));
    await post(subscription(workspaceId, { id: `sub_other_${workspaceId}`, items: { data: [{ price: { id: "price_starter" } }] } }, undefined, now));
    expect((await client.get("/billing")).body.plan).toBe("growth");
    expect(await app.db.notification.count({ where: { tenantId: workspaceId, title: "A second subscription was started" } })).toBe(1);
  });
  it("asks for a retry when an invoice arrives before its subscription", async () => {
    const body = JSON.stringify({ id: "evt_early", type: "invoice.paid", created: 1, data: { object: { id: "in_x", customer: "cus_unknown", amount_due: 1, currency: "usd", status: "paid", created: 1 } } });
    expect((await post(body)).status).toBe(409);
    expect(await app.db.billingEvent.count({ where: { providerEventId: "evt_early" } })).toBe(0);
  });
  it("follows a Razorpay subscription through failure, recovery and a requested cancel", async () => {
    const client = app.client();
    const { workspaceId } = await client.setUp();
    const t = Math.floor(Date.now() / 1000) - 1000;
    const send = async (event: string, at: number, id = randomUUID()) => {
      const body = JSON.stringify({ event, created_at: at, payload: { subscription: { entity: { id: `sub_l${workspaceId}`, plan_id: "plan_starter", customer_id: null, current_end: t + 2_592_000, notes: { tenant_id: workspaceId } } } } });
      expect((await fetch(`${app.base}/billing-webhooks/razorpay`, { method: "POST", body, headers: { "x-razorpay-event-id": id, "x-razorpay-signature": createHmac("sha256", "rzp-billing").update(body).digest("hex") } })).status).toBe(200);
      const { plan, status, cancelAtPeriodEnd } = (await client.get("/billing")).body;
      return [plan, status, cancelAtPeriodEnd];
    };
    expect(await send("subscription.authenticated", t)).toEqual(["free", "ACTIVE", false]);
    expect(await send("subscription.activated", t + 1)).toEqual(["starter", "ACTIVE", false]);
    expect(await send("subscription.pending", t + 2)).toEqual(["starter", "PAST_DUE", false]);
    expect(await send("subscription.charged", t + 3)).toEqual(["starter", "ACTIVE", false]);
    expect(await send("subscription.paused", t + 4)).toEqual(["starter", "PAST_DUE", false]);
    expect(await send("subscription.resumed", t + 5)).toEqual(["starter", "ACTIVE", false]);
    // Razorpay's events never mention a requested cancel, so they must not clear it.
    await app.db.subscription.update({ where: { tenantId: workspaceId }, data: { cancelAtPeriodEnd: true } });
    expect(await send("subscription.charged", t + 6)).toEqual(["starter", "ACTIVE", true]);
    expect(await send("subscription.cancelled", t + 7)).toEqual(["starter", "CANCELED", true]);
    await app.db.subscription.update({ where: { tenantId: workspaceId }, data: { currentPeriodEnd: new Date() } });
    expect((await client.get("/billing")).body.plan).toBe("free");
  });
  it("handles Razorpay subscriptions", async () => {
    const client = app.client();
    const { workspaceId } = await client.setUp();
    const at = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ event: "subscription.charged", created_at: at, payload: { subscription: { entity: { id: `sub_r${workspaceId}`, plan_id: "plan_starter", customer_id: "cust_1", current_end: at + 1000, notes: { tenant_id: workspaceId } } }, payment: { entity: { id: `pay_${workspaceId}`, amount: 149900, currency: "INR", created_at: at } } } });
    const response = await fetch(`${app.base}/billing-webhooks/razorpay`, { method: "POST", body, headers: { "x-razorpay-event-id": randomUUID(), "x-razorpay-signature": createHmac("sha256", "rzp-billing").update(body).digest("hex") } });
    expect(response.status).toBe(200);
    expect((await client.get("/billing")).body).toMatchObject({ plan: "starter", provider: "RAZORPAY", invoices: [{ amountMinor: 149900 }] });
  });
});
