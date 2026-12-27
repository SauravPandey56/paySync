import { GATEWAYS, SecretBox } from "@paysync/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newAdminCredentials } from "../../apps/api/src/modules/admin.js";
import { PasswordHasher } from "../../apps/api/src/passwords.js";
import { assertKeysCoverSecrets, resealSecrets } from "../../apps/api/src/reseal.js";
import { createHarness, PASSWORD, razorpayEvent, sendWebhook, until, type Harness } from "./harness.js";

let app: Harness;
beforeAll(async () => { app = await createHarness({ worker: true }); });
afterAll(() => app.close());

// PASSWORD as PaySync stored it before the pepper existed.
const UNPEPPERED = "$argon2id$v=19$m=19456,t=2,p=1$K1+9J+9Xk2hg/aiJJIQDxg$zvZmagyiEhY5MrP+yDoKCi6UwsJWg6B6C5Mdn8Fdp9M";
const pepper = (fill: number) => Buffer.alloc(32, fill).toString("base64");

describe("passwords", () => {
  it("salts and peppers every hash", async () => {
    const hasher = new PasswordHasher(pepper(1));
    const [first, second] = [await hasher.hash(PASSWORD), await hasher.hash(PASSWORD)];
    expect(first).toMatch(/^p1:[0-9a-f]{8}:\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(second).not.toBe(first);
    expect(await hasher.verify(first, PASSWORD)).toEqual({ matches: true, outdated: false });
    expect(await hasher.verify(first, `${PASSWORD}x`)).toEqual({ matches: false, outdated: false });
    // Someone holding only the database: right password, no pepper.
    expect(await new PasswordHasher(pepper(2)).verify(first, PASSWORD)).toEqual({ matches: false, outdated: false });
    expect(await new PasswordHasher(pepper(2)).verify(first.split(":")[2]!, PASSWORD)).toEqual({ matches: false, outdated: false });
    // After a rotation the old pepper still works, and asks to be replaced.
    expect(await new PasswordHasher(pepper(2), [pepper(1)]).verify(first, PASSWORD)).toEqual({ matches: true, outdated: true });
  });
  it("keeps accounts from before the pepper working and upgrades them at sign-in", async () => {
    const { email, userId } = await app.client().register();
    const stored = async () => (await app.db.user.findUniqueOrThrow({ where: { id: userId } })).passwordHash;
    await app.db.user.update({ where: { id: userId }, data: { passwordHash: UNPEPPERED } });
    expect((await app.client().post("/auth/login", { email, password: "not-the-password" })).status).toBe(401);
    expect(await stored()).toMatch(/^\$argon2id/);
    expect((await app.client().post("/auth/login", { email, password: PASSWORD })).status).toBe(200);
    expect(await stored()).toMatch(/^p1:/);
    expect((await app.client().post("/auth/login", { email, password: PASSWORD })).status).toBe(200);
  });
});

describe("stored secrets", () => {
  it("reveals no password, credential, key, token or code to someone who copies the whole database", async () => {
    const client = app.client();
    const { storeId, email } = await client.setUp();
    await app.db.subscription.updateMany({ where: { tenantId: client.workspaceId! }, data: { plan: "business" } });
    const secrets: string[] = [PASSWORD];
    for (const [provider, adapter] of Object.entries(GATEWAYS)) {
      const credentials = Object.fromEntries(adapter.credentialFields.map((field) => [field.key, field.options?.[0] ?? (field.key === "hmacKey" ? "CD".repeat(32) : `plain-${provider}-${field.key}`)]));
      expect((await client.post("/gateways", { provider, storeId, name: provider, mode: "TEST", credentials })).status).toBe(201);
      secrets.push(...adapter.credentialFields.filter((field) => field.secret).map((field) => credentials[field.key]!));
    }
    secrets.push((await client.post("/api-keys", { name: "k", scopes: ["events:read"] })).body.key, (await client.addEndpoint("http://127.0.0.1:9/x")).secret);
    await client.post("/auth/forgot-password", { email });
    const mail = await until(() => app.mails.find((item) => item.to === email && item.subject.includes("Reset")), "reset email");
    secrets.push(/#(\S+)/.exec(mail.text)![1]!);
    const { data, recoveryCodes, otpauthUrl } = await newAdminCredentials(app.ctx, "dump-admin", PASSWORD);
    await app.db.adminUser.create({ data: { ...data, username: "dump-admin", role: "AUDITOR" } });
    secrets.push(...recoveryCodes, new URL(otpauthUrl).searchParams.get("secret")!);
    secrets.push(app.env.ENCRYPTION_KEY, app.env.PASSWORD_PEPPER);

    const tables = await app.db.$queryRaw<Array<{ name: string }>>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
    const dump = (await Promise.all(tables.map(({ name }) => app.db.$queryRawUnsafe<Array<{ row: string }>>(`SELECT t::text AS row FROM "${name}" t`)))).flat().map(({ row }) => row).join("\n");
    expect(dump).toContain(email);
    expect(secrets.length).toBeGreaterThan(20);
    for (const secret of secrets) expect(dump.includes(secret), `a secret starting "${secret.slice(0, 9)}" is readable`).toBe(false);
  });

  it("re-encrypts everything for a new key, after which the old key is not needed", async () => {
    const oldKey = app.env.ENCRYPTION_KEY;
    const newKey = pepper(6);
    const before = await app.db.gatewayConnection.findMany();
    expect(before.length).toBeGreaterThan(0);
    const partial = await resealSecrets({ db: app.db, box: new SecretBox(pepper(5)) });
    expect(partial).toMatchObject({ changed: 0, unreadable: partial.checked });
    await expect(assertKeysCoverSecrets({ db: app.db, box: new SecretBox(newKey) })).rejects.toThrow(/ENCRYPTION_KEYS_PREVIOUS/);
    await assertKeysCoverSecrets({ db: app.db, box: new SecretBox(newKey, [oldKey]) });
    const { changed, checked, unreadable } = await resealSecrets({ db: app.db, box: new SecretBox(newKey, [oldKey]) });
    expect(changed).toBeGreaterThan(before.length);
    expect([checked, unreadable]).toEqual([changed, 0]);
    await assertKeysCoverSecrets({ db: app.db, box: new SecretBox(newKey) });
    const onlyNew = new SecretBox(newKey);
    const onlyOld = new SecretBox(oldKey);
    for (const { id, credentialsEnc } of await app.db.gatewayConnection.findMany()) {
      expect(onlyNew.open(credentialsEnc, `gateway:${id}`)).toBe(onlyOld.open(before.find((row) => row.id === id)!.credentialsEnc, `gateway:${id}`));
    }
    for (const { id, secretEnc } of await app.db.webhookEndpoint.findMany()) expect(onlyNew.open(secretEnc, `endpoint:${id}`)).toMatch(/^whsec_|\S{20,}/);
    expect(await resealSecrets({ db: app.db, box: onlyNew })).toEqual({ changed: 0, checked, unreadable: 0 });
    await resealSecrets({ db: app.db, box: new SecretBox(oldKey, [newKey]) });
  });

  it("revokes credentials at once, and an empty secret never verifies a webhook", async () => {
    const client = app.client();
    const { storeId } = await client.setUp();
    const gateway = await client.connectRazorpay(storeId);
    await client.post(`/gateways/${gateway.id}/rotate`, { credentials: { webhookSecret: "second-secret" } });
    const revoked = await client.post(`/gateways/${gateway.id}/revoke`);
    expect(revoked.body).toMatchObject({ status: "DISABLED", credentialsStored: false, rotationEndsAt: null });
    for (const secret of ["rzp-secret", "second-secret", ""]) expect((await sendWebhook(app.base, gateway.path, razorpayEvent(), { secret })).status).toBe(403);
    expect((await client.patch(`/gateways/${gateway.id}`, { status: "ACTIVE" })).status).toBe(409);
    expect((await client.post(`/gateways/${gateway.id}/rotate`, { credentials: { webhookSecret: "third-secret" } })).body.rotationEndsAt).toBeNull();
    expect((await client.patch(`/gateways/${gateway.id}`, { status: "ACTIVE" })).status).toBe(200);
    for (const secret of ["rzp-secret", "second-secret", ""]) expect((await sendWebhook(app.base, gateway.path, razorpayEvent(), { secret })).status).toBe(401);
    expect((await sendWebhook(app.base, gateway.path, razorpayEvent(), { secret: "third-secret" })).status).toBe(200);
    const actions = (await app.db.auditLog.findMany({ where: { targetId: gateway.id } })).map((entry) => entry.action);
    expect(actions).toEqual(expect.arrayContaining(["gateway.connected", "gateway.credentials_rotated", "gateway.credentials_revoked"]));
  });
});

it("syncs a refund the webhook already reported without counting it twice", async () => {
  const client = app.client();
  const { storeId, workspaceId } = await client.setUp();
  await app.db.subscription.update({ where: { tenantId: workspaceId }, data: { plan: "growth" } });
  const { body: gateway } = await client.post("/gateways", { provider: "RAZORPAY", storeId, name: "Sync", mode: "TEST", credentials: { webhookSecret: "rzp-secret", keyId: "rzp_test_x", keySecret: "key-secret" } });
  const at = Math.floor(Date.now() / 1000) - 60;
  const refund = (id: string, amount: number) => ({ id, payment_id: "pay_s", amount, currency: "INR", status: "processed", created_at: at });
  await sendWebhook(app.base, new URL(gateway.webhookUrl).pathname, JSON.stringify({ event: "refund.processed", created_at: at, payload: { refund: { entity: refund("rfnd_a", 1000) } } }));
  await until(() => app.db.refund.findFirst({ where: { gatewayRefundId: "rfnd_a" } }), "refund from the webhook");

  const real = fetch;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (!input.startsWith("https://api.razorpay.com/")) return real(input, init);
    if (input.includes("/payments?")) return Response.json({ items: [{ id: "pay_s", amount: 50_000, currency: "INR", status: "captured", order_id: "order_s", method: "upi", fee: 1180, tax: 180, notes: [], created_at: at }] });
    return Response.json({ items: input.includes("/refunds?") ? [refund("rfnd_a", 1000), refund("rfnd_b", 2500)] : [] });
  });
  try {
    expect((await client.post(`/gateways/${gateway.id}/sync`)).status).toBe(202);
    await until(() => app.db.auditLog.findFirst({ where: { targetId: gateway.id, action: "gateway.synced" } }), "sync");
  } finally {
    vi.unstubAllGlobals();
  }
  expect(await app.db.payment.findFirst({ where: { gatewayPaymentId: "pay_s" } })).toMatchObject({ amountMinor: 50_000n, refundedMinor: 3500n, feeMinor: 1000n, taxMinor: 180n });
  expect(await app.db.refund.count({ where: { gatewayPaymentId: "pay_s" } })).toBe(2);
});
