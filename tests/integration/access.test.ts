import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, PASSWORD, razorpayEvent, sendWebhook, until, type Harness, type TestClient } from "./harness.js";

let app: Harness;
beforeAll(async () => { app = await createHarness(); });
afterAll(() => app.close());

async function join(owner: TestClient, role: string) {
  const member = app.client();
  const { email } = await member.register();
  const invite = await owner.post("/invitations", { email, role });
  expect(invite.status).toBe(201);
  const accepted = await member.post("/invitations/accept", { token: new URL(invite.body.url).hash.slice(1) });
  expect(accepted.status).toBe(200);
  member.workspaceId = owner.workspaceId;
  return member;
}
const upgrade = (workspaceId: string, plan = "growth") => app.db.subscription.update({ where: { tenantId: workspaceId }, data: { plan } });

describe("accounts", () => {
  it("registers, signs in, signs out", async () => {
    const client = app.client();
    const { email } = await client.register();
    expect((await client.get("/auth/me")).body.user).toMatchObject({ email, emailVerified: false });
    await client.post("/auth/logout");
    expect((await client.get("/auth/me")).status).toBe(401);
    expect((await client.post("/auth/login", { email: email.toUpperCase(), password: PASSWORD })).status).toBe(200);
    expect((await client.get("/auth/me")).status).toBe(200);
  });
  it("refuses weak passwords and duplicate accounts", async () => {
    const client = app.client();
    for (const password of ["short", "aaaaaaaaaaaaaaaa", "password1234"]) expect((await client.post("/auth/register", { name: "A", email: "weak@example.com", password })).status).toBe(400);
    const { email } = await client.register();
    expect((await app.client().post("/auth/register", { name: "B", email, password: PASSWORD })).status).toBe(409);
  });
  it("gives the same answer for a wrong password and an unknown account, then locks", async () => {
    const { email } = await app.client().register();
    const attacker = app.client();
    const wrong = await attacker.post("/auth/login", { email, password: "wrong-password" });
    const unknown = await attacker.post("/auth/login", { email: "nobody@example.com", password: "wrong-password" });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    for (let i = 0; i < 4; i += 1) await attacker.post("/auth/login", { email, password: "wrong-password" });
    expect((await app.client().post("/auth/login", { email, password: PASSWORD })).status).toBe(401);
  });
  it("rate limits sign-in attempts per address", async () => {
    const attacker = app.client();
    const statuses = [];
    for (let i = 0; i < 22; i += 1) statuses.push((await attacker.post("/auth/login", { email: `x${i}@example.com`, password: "wrong" })).status);
    expect(statuses.at(-1)).toBe(429);
  });
  it("resets a password once and ends every session", async () => {
    const client = app.client();
    const { email } = await client.register();
    await client.post("/auth/forgot-password", { email });
    const mail = await until(() => app.mails.find((message) => message.to === email && message.subject.startsWith("Reset")), "reset email");
    const token = /reset-password#(\S+)/.exec(mail.text)![1];
    const other = app.client();
    expect((await other.post("/auth/reset-password", { token, password: "another-long-pass-77" })).status).toBe(204);
    expect((await other.post("/auth/reset-password", { token, password: "another-long-pass-78" })).status).toBe(400);
    expect((await client.get("/auth/me")).status).toBe(401);
    expect((await other.post("/auth/login", { email, password: "another-long-pass-77" })).status).toBe(200);
  });
  it("does not reveal unknown addresses on password reset", async () => {
    expect((await app.client().post("/auth/forgot-password", { email: "ghost@example.com" })).status).toBe(202);
  });
  it("blocks cross-site writes", async () => {
    const client = app.client();
    await client.setUp();
    expect((await client.send("POST", "/stores", { name: "X" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await client.send("POST", "/stores", { name: "X" }, { origin: "" })).status).toBe(403);
    expect((await client.send("POST", "/auth/login", { email: "a@b.co", password: "x" }, { origin: "https://evil.example" })).status).toBe(403);
  });
  it("sets hardened cookies and headers", async () => {
    const response = await app.client().post("/auth/register", { name: "C", email: "cookie@example.com", password: PASSWORD });
    expect(response.headers.getSetCookie()[0]).toMatch(/HttpOnly; SameSite=Lax/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-powered-by")).toBeNull();
  });
});

describe("tenant isolation", () => {
  it("hides every resource of another tenant", async () => {
    const victim = app.client();
    const { storeId, workspaceId } = await victim.setUp("Victim");
    const gateway = await victim.connectRazorpay(storeId);
    const endpoint = await victim.addEndpoint("http://127.0.0.1:9/x");
    const key = (await victim.post("/api-keys", { name: "k", scopes: ["events:read"] })).body;
    await sendWebhook(app.base, gateway.path, razorpayEvent());
    const event = (await victim.get("/events")).body.data[0];
    const run = (await victim.post("/reconciliation/runs", { periodStart: "2026-10-01T00:00:00Z", periodEnd: "2026-10-02T00:00:00Z" })).body;

    const owned = { tenantId: workspaceId, connectionId: gateway.id, provider: "RAZORPAY" as const, currency: "INR" };
    const settlement = await app.db.settlement.create({ data: { ...owned, gatewaySettlementId: "setl_victim" } });
    const payment = await app.db.payment.create({ data: { ...owned, gatewayPaymentId: "pay_victim", status: "CAPTURED", amountMinor: 100n, occurredAt: new Date(), statusAt: new Date() } });
    expect((await victim.get(`/settlements/${settlement.id}`)).status).toBe(200);

    const attacker = app.client();
    await attacker.setUp("Attacker");
    const attempts: Array<[string, string, unknown?]> = [
      ["GET", `/gateways/${gateway.id}`], ["PATCH", `/gateways/${gateway.id}`, { name: "x" }], ["POST", `/gateways/${gateway.id}/rotate`, { credentials: { webhookSecret: "x" } }],
      ["GET", `/endpoints/${endpoint.id}`], ["PATCH", `/endpoints/${endpoint.id}`, { url: "http://127.0.0.1:1/" }], ["DELETE", `/endpoints/${endpoint.id}`], ["POST", `/endpoints/${endpoint.id}/rotate-secret`, {}], ["POST", `/endpoints/${endpoint.id}/test`, {}],
      ["GET", `/settlements/${settlement.id}`], ["GET", `/settlements/${settlement.id}/items`], ["GET", `/payments/${payment.id}`],
      ["GET", `/events/${event.id}`], ["GET", `/events/${event.id}/payload`], ["POST", `/events/${event.id}/replay`, { reason: "steal", endpointId: endpoint.id }],
      ["DELETE", `/api-keys/${key.id}`], ["POST", `/api-keys/${key.id}/rotate`, {}], ["GET", `/reconciliation/runs/${run.id}`], ["GET", `/reconciliation/runs/${run.id}/items`], ["GET", `/reconciliation/runs/${run.id}/export`],
      ["POST", "/gateways", { provider: "RAZORPAY", storeId, name: "y", mode: "TEST", credentials: { webhookSecret: "x" } }],
      ["POST", `/imports?kind=ORDERS&targetId=${storeId}&filename=a.csv`, "order_ref,status,amount,currency,created_at\nA,paid,1,INR,2026-10-01\n"],
      ["POST", "/reconciliation/runs", { periodStart: "2026-10-01T00:00:00Z", periodEnd: "2026-10-02T00:00:00Z", connectionId: gateway.id }],
    ];
    for (const [method, path, body] of attempts) expect([path, (await attacker.send(method, path, body)).status]).toEqual([path, 404]);
    expect((await attacker.get("/events")).body.data).toHaveLength(0);
    attacker.workspaceId = workspaceId;
    expect((await attacker.get("/events")).status).toBe(403);
    expect((await attacker.get("/workspace")).status).toBe(403);
  });
  it("needs a session and a workspace", async () => {
    expect((await app.client().get("/events")).status).toBe(401);
    const client = app.client();
    await client.register();
    expect((await client.get("/events")).status).toBe(400);
  });
});

describe("roles", () => {
  it("enforces each role on the server", async () => {
    const owner = app.client();
    const { workspaceId, storeId } = await owner.setUp();
    await upgrade(workspaceId);
    const [admin, developer, viewer] = await Promise.all([join(owner, "ADMIN"), join(owner, "DEVELOPER"), join(owner, "VIEWER")]);
    const gateway = { provider: "RAZORPAY", storeId, name: "dev", mode: "TEST", credentials: { webhookSecret: "x" } };
    expect((await viewer.get("/gateways")).status).toBe(200);
    expect((await viewer.post("/gateways", gateway)).status).toBe(403);
    expect((await viewer.post("/dead-letters/replay", { ids: [storeId], reason: "abc" })).status).toBe(403);
    expect((await viewer.get("/api-keys")).status).toBe(403);
    expect((await developer.post("/gateways", gateway)).status).toBe(201);
    expect((await developer.post("/invitations", { email: "x@example.com", role: "VIEWER" })).status).toBe(403);
    expect((await admin.post("/billing/checkout", { plan: "growth", provider: "STRIPE" })).status).toBe(403);
    expect((await admin.post("/invitations", { email: "x@example.com", role: "OWNER" })).status).toBe(403);

    const members = (await admin.get("/members")).body.data as Array<{ id: string; role: string }>;
    const id = (role: string) => members.find((member) => member.role === role)!.id;
    expect((await admin.patch(`/members/${id("ADMIN")}`, { role: "OWNER" })).status).toBe(403);
    expect((await admin.del(`/members/${id("OWNER")}`)).status).toBe(403);
    expect((await owner.patch(`/members/${id("OWNER")}`, { role: "VIEWER" })).status).toBe(409);
    expect((await owner.del(`/members/${id("VIEWER")}`)).status).toBe(204);
    expect((await viewer.get("/gateways")).status).toBe(403);
  });
  it("binds an invitation to its address and to one use", async () => {
    const owner = app.client();
    await owner.setUp();
    const invite = await owner.post("/invitations", { email: "right@example.com", role: "ADMIN" });
    const token = new URL(invite.body.url).hash.slice(1);
    const thief = app.client();
    await thief.register();
    expect((await thief.post("/invitations/accept", { token })).status).toBe(403);
    const right = app.client();
    await right.register("right@example.com");
    expect((await right.post("/invitations/accept", { token })).status).toBe(200);
    expect((await right.post("/invitations/accept", { token })).status).toBe(400);
  });
});

describe("API keys", () => {
  it("shows a key once, limits it to its scopes, and stops when revoked", async () => {
    const owner = app.client();
    await owner.setUp();
    const { key, id } = (await owner.post("/api-keys", { name: "ci", scopes: ["events:read"] })).body;
    expect((await owner.get("/api-keys")).text).not.toContain(key);
    expect((await app.db.apiKey.findUniqueOrThrow({ where: { id } })).keyHash).not.toContain(key);
    const machine = app.client();
    machine.apiKey = key;
    expect((await machine.get("/events")).status).toBe(200);
    expect((await machine.get("/payments")).status).toBe(403);
    expect((await machine.post("/api-keys", { name: "x", scopes: ["events:read"] })).status).toBe(403);
    const rotated = (await owner.post(`/api-keys/${id}/rotate`)).body;
    expect((await machine.get("/events")).status).toBe(401);
    machine.apiKey = rotated.key;
    expect((await machine.get("/events")).status).toBe(200);
    await owner.del(`/api-keys/${rotated.id}`);
    expect((await machine.get("/events")).status).toBe(401);
  });
  it("rejects malformed and expired keys", async () => {
    const owner = app.client();
    await owner.setUp();
    const { key, id } = (await owner.post("/api-keys", { name: "old", scopes: ["events:read"] })).body;
    await app.db.apiKey.update({ where: { id }, data: { expiresAt: new Date(0) } });
    for (const apiKey of [key, "psk_nope", `psk_${"a".repeat(43)}`]) {
      const machine = app.client();
      machine.apiKey = apiKey;
      expect((await machine.get("/events")).status).toBe(401);
    }
  });
});

describe("secrets and limits", () => {
  it("never returns or stores gateway secrets in plaintext", async () => {
    const client = app.client();
    const { storeId } = await client.setUp();
    const secret = "sk_super_sensitive_value";
    const created = await client.post("/gateways", { provider: "STRIPE", storeId, name: "S", mode: "TEST", credentials: { webhookSecret: "whsec_abcdef", secretKey: secret } });
    expect(created.text).not.toContain(secret);
    expect(created.text).not.toContain("whsec_abcdef");
    expect((await app.db.gatewayConnection.findUniqueOrThrow({ where: { id: created.body.id } })).credentialsEnc).not.toContain("sensitive");
    expect((await client.get("/audit-logs")).text).not.toContain(secret);
  });
  it("enforces plan limits, also under concurrency", async () => {
    const client = app.client();
    await client.setUp();
    const results = await Promise.all(Array.from({ length: 5 }, () => client.post("/endpoints", { url: "http://127.0.0.1:9/x", eventTypes: ["payment.captured"] })));
    expect(results.map((result) => result.status).sort()).toEqual([201, 402, 402, 402, 402]);
    expect((await client.post("/workspaces", { name: "Second" })).status).toBe(402);
  });
  it("ignores fields a client must not set", async () => {
    const client = app.client();
    const { workspaceId } = await client.setUp();
    await client.patch("/workspace", { name: "Renamed", status: "SUSPENDED", plan: "business", id: "x" });
    expect(await app.db.tenant.findUniqueOrThrow({ where: { id: workspaceId } })).toMatchObject({ name: "Renamed", status: "ACTIVE" });
    expect((await client.get("/workspace")).body.plan).toBe("free");
  });
  it("answers malformed input with 400, not 500", async () => {
    const client = app.client();
    await client.setUp();
    expect((await client.get("/events/not-a-uuid")).status).toBe(400);
    expect((await client.get("/events?limit=100000")).status).toBe(400);
    expect((await client.get("/payments?sort=passwordHash")).status).toBe(400);
    expect((await client.send("POST", "/stores", "{bad", { "content-type": "application/json" })).status).toBe(400);
    expect((await client.get(`/events?q=${encodeURIComponent("'; DROP TABLE \"User\"; --")}`)).status).toBe(200);
  });
  it("publishes an OpenAPI document without admin routes", async () => {
    const { body, text } = await app.client().get("/openapi.json");
    expect(body.paths["/events/{id}"].get.security).toEqual([{ apiKey: [] }, { session: [] }]);
    expect(text).not.toMatch(/admin\//);
  });
});

describe("SSRF protection on", () => {
  let strict: Harness;
  beforeAll(async () => { strict = await createHarness({ env: { ALLOW_PRIVATE_DESTINATIONS: "false" } }); });
  afterAll(() => strict.close());
  it("rejects internal destinations when they are configured", async () => {
    const client = strict.client();
    await client.setUp();
    for (const url of ["http://example.com/x", "https://127.0.0.1/", "https://localhost/", "https://169.254.169.254/latest/meta-data", "https://[::ffff:10.0.0.1]/", "https://2130706433/", "https://metadata.google.internal/"]) {
      const result = await client.post("/endpoints", { url, eventTypes: ["payment.captured"] });
      expect([url, result.status, typeof result.body.error.fields?.url]).toEqual([url, 400, "string"]);
    }
    expect((await client.patch("/workspace", { slackWebhookUrl: "https://evil.example/hook" })).status).toBe(400);
  });
  it("blocks at send time a hostname that resolves to a private address", async () => {
    const client = strict.client();
    const { workspaceId } = await client.setUp();
    // Bypasses creation checks, as a DNS record changed afterwards would.
    const id = "0190a000-0000-7000-8000-000000000001";
    await strict.db.webhookEndpoint.create({ data: { id, tenantId: workspaceId, url: "https://127.0.0.1/x", eventTypes: ["payment.captured"], secretEnc: strict.ctx.box.seal("s", `endpoint:${id}`) } });
    expect((await client.post(`/endpoints/${id}/test`)).body).toMatchObject({ ok: false, statusCode: null, error: expect.stringMatching(/private or reserved/) });
  });
});
