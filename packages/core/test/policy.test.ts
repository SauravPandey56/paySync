import { describe, expect, it } from "vitest";
import {
  assertSafeUrl, canManageRole, classifyStatus, effectivePlan, isPublicAddress, isRetryable, loadEnv, loadWorkerEnv, localDay, nextRunAt, parseImport, parseRetryAfter, parseTimestamp,
  retryDelayMs, roleCan, safeEqual, schedulePeriod, SecretBox, signDelivery, supersedes, unwrapKeys,
} from "../src/index.js";

const key = Buffer.alloc(32, 7).toString("base64");

describe("SecretBox", () => {
  const box = new SecretBox(key);
  it("round-trips, and binds a secret to its context", () => {
    const sealed = box.seal("whsec", "gateway:1");
    expect(sealed).not.toContain("whsec");
    expect(box.open(sealed, "gateway:1")).toBe("whsec");
    expect(() => box.open(sealed, "gateway:2")).toThrow();
  });
  it("detects tampering and supports key rotation", () => {
    const sealed = box.seal("value", "c");
    expect(() => box.open(`${sealed.slice(0, -2)}AA`, "c")).toThrow();
    const next = Buffer.alloc(32, 9).toString("base64");
    expect(new SecretBox(next, [key]).open(sealed, "c")).toBe("value");
    expect(() => new SecretBox(next).open(sealed, "c")).toThrow();
  });
  it("compares in constant time regardless of length", () => {
    expect(safeEqual("a", "a")).toBe(true);
    expect(safeEqual("a", "ab")).toBe(false);
  });
});

describe("outbound destinations", () => {
  it.each(["127.0.0.1", "10.0.0.1", "172.16.5.4", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254", "64:ff9b::7f00:1", "2002:7f00:1::", "::7f00:1", "nonsense"])("blocks %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
  it("allows public addresses", () => {
    expect(isPublicAddress("8.8.8.8")).toBe(true);
    expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
  });
  it.each([
    "http://example.com", "ftp://example.com", "https://user:pw@example.com", "https://localhost/x", "https://foo.internal", "https://localhost.", "https://foo.internal.", "https://2130706433", "https://127.0.0.1", "https://[::1]/",
    "https://2130706433/", "https://0x7f.1/", "https://017700000001/", "https://example.com:6379", "https://metadata.google.internal/", "file:///etc/passwd", "not a url",
  ])("rejects %s", (url) => {
    expect(() => assertSafeUrl(url, false)).toThrow();
  });
  it("accepts an ordinary https endpoint", () => {
    expect(assertSafeUrl("https://example.com/hooks", false).hostname).toBe("example.com");
  });
});

describe("retry policy", () => {
  it("classifies responses", () => {
    expect(classifyStatus(204)).toBeNull();
    expect(classifyStatus(302)).toBe("INVALID_DESTINATION");
    for (const status of [408, 429, 500, 503]) expect(isRetryable(classifyStatus(status)!)).toBe(true);
    for (const status of [301, 400, 401, 404, 410, 422, 451]) expect(isRetryable(classifyStatus(status)!)).toBe(false);
  });
  it("backs off exponentially, is capped and respects Retry-After", () => {
    const mid = () => 0.5;
    expect([1, 2, 3].map((attempt) => retryDelayMs(attempt, 1000, null, mid))).toEqual([1000, 2000, 4000]);
    expect(retryDelayMs(50, 1000, null, mid)).toBe(6 * 3_600_000);
    expect(retryDelayMs(1, 1000, 60_000, mid)).toBe(60_000);
    expect(parseRetryAfter("120")).toBe(120_000);
    expect(parseRetryAfter("99999999")).toBe(6 * 3_600_000);
    expect(parseRetryAfter("soon")).toBeNull();
  });
  it("signs with every active secret", () => {
    expect(signDelivery("{}", ["a", "b"], 1)).toMatch(/^t=1,v1=[0-9a-f]{64},v1=[0-9a-f]{64}$/);
  });
});

describe("roles", () => {
  it("grants by role", () => {
    expect(roleCan("VIEWER", "events:read")).toBe(true);
    expect(roleCan("VIEWER", "events:replay")).toBe(false);
    expect(roleCan("DEVELOPER", "team:manage")).toBe(false);
    expect(roleCan("ADMIN", "billing:manage")).toBe(false);
    expect(roleCan("OWNER", "billing:manage")).toBe(true);
  });
  it("blocks escalation above the actor's role", () => {
    expect(canManageRole("ADMIN", "OWNER")).toBe(false);
    expect(canManageRole("ADMIN", "ADMIN")).toBe(true);
    expect(canManageRole("DEVELOPER", "VIEWER")).toBe(false);
  });
});

describe("plans", () => {
  const now = new Date("2026-10-10T00:00:00Z");
  const base = { plan: "growth", currentPeriodEnd: null, pastDueSince: null };
  it("falls back to free when payment lapses", () => {
    expect(effectivePlan(null, now)).toBe("free");
    expect(effectivePlan({ ...base, status: "ACTIVE" }, now)).toBe("growth");
    expect(effectivePlan({ ...base, status: "PAST_DUE", pastDueSince: new Date("2026-10-08") }, now)).toBe("growth");
    expect(effectivePlan({ ...base, status: "PAST_DUE", pastDueSince: new Date("2026-10-01") }, now)).toBe("free");
    expect(effectivePlan({ ...base, status: "CANCELED", currentPeriodEnd: new Date("2026-10-20") }, now)).toBe("growth");
    expect(effectivePlan({ ...base, status: "CANCELED", currentPeriodEnd: new Date("2026-10-01") }, now)).toBe("free");
    expect(effectivePlan({ ...base, plan: "hacked", status: "ACTIVE" }, now)).toBe("free");
  });
});

describe("payment state", () => {
  const at = (iso: string) => new Date(iso);
  it("never leaves captured, whatever arrives late", () => {
    for (const status of ["CREATED", "AUTHORIZED", "FAILED"] as const) {
      expect(supersedes({ status: "CAPTURED", statusAt: at("2026-01-01") }, { status, statusAt: at("2026-02-01") })).toBe(false);
    }
  });
  it("orders failed and authorised by time", () => {
    expect(supersedes({ status: "FAILED", statusAt: at("2026-01-01") }, { status: "CAPTURED", statusAt: at("2025-01-01") })).toBe(true);
    expect(supersedes({ status: "AUTHORIZED", statusAt: at("2026-01-02") }, { status: "FAILED", statusAt: at("2026-01-01") })).toBe(false);
    expect(supersedes({ status: "AUTHORIZED", statusAt: at("2026-01-02") }, { status: "FAILED", statusAt: at("2026-01-03") })).toBe(true);
  });
});

describe("CSV import", () => {
  it("reads orders in the workspace timezone", () => {
    const { issues, data } = parseImport("ORDERS", "\uFEFForder_ref,status,amount,currency,created_at\nA-1,paid,999.00,INR,2026-10-01 00:30\n", "Asia/Kolkata");
    expect(issues).toEqual([]);
    expect(data.rows[0]).toMatchObject({ orderRef: "A-1", amountMinor: 99900n, occurredAt: new Date("2026-09-30T19:00:00Z") });
  });
  it("reports every bad cell with its line", () => {
    const csv = "order_ref,status,amount,currency,created_at\nA-1,paid,1.005,INR,2026-10-01\nA-2,shipped,10,INR,2026-10-01\nA-3,paid,10,INR,01/10/2026\nA-3,paid,10,XXQ,2026-10-01\nA-5,paid,-4,INR,2026-10-01\n";
    expect(parseImport("ORDERS", csv, "UTC").issues.map(({ line, column }) => [line, column])).toEqual([[2, "amount"], [3, "status"], [4, "created_at"], [5, "currency"], [6, "amount"]]);
  });
  it("rejects missing columns, duplicates and empty files", () => {
    expect(parseImport("REFUNDS", "refund_id\nr1\n", "UTC").issues[0]?.message).toMatch(/Missing columns/);
    expect(parseImport("ORDERS", "", "UTC").issues).toHaveLength(1);
    expect(parseImport("ORDERS", "order_ref,status,amount,currency,created_at\nA,paid,1,INR,2026-10-01\nA,paid,1,INR,2026-10-01", "UTC").issues[0]?.message).toMatch(/more than once/);
  });
  it("groups settlement rows and debits refunds", () => {
    const csv = "settlement_id,type,reference,payment_id,amount,fee,tax,currency,settled_at,reported_net\nS1,payment,pay_1,,1000.00,20.00,3.60,INR,2026-10-03,876.40\nS1,refund,rfnd_1,pay_1,100.00,,,INR,2026-10-03,876.40\n";
    const { data, issues } = parseImport("SETTLEMENTS", csv, "UTC");
    expect(issues).toEqual([]);
    expect(data.rows).toHaveLength(1);
    expect(data.rows[0]).toMatchObject({ settlement: { reportedNetMinor: "87640" }, items: [{ amountMinor: "100000", gatewayPaymentId: "pay_1" }, { amountMinor: "-10000" }] });
  });
  it("parses timestamps strictly", () => {
    expect(parseTimestamp("2026-02-30", "UTC")).toBeNull();
    expect(parseTimestamp("2026-01-31T18:30:00+05:30", "UTC")?.toISOString()).toBe("2026-01-31T13:00:00.000Z");
    expect(parseTimestamp("2026-07-01", "America/New_York")?.toISOString()).toBe("2026-07-01T04:00:00.000Z");
  });
});

describe("schedules", () => {
  const at = { frequency: "DAILY" as const, timeOfDay: "06:30", weekday: null, dayOfMonth: null };
  const next = (over: object, zone: string, after: string) => nextRunAt({ ...at, ...over }, zone, new Date(after)).toISOString();
  it("runs on the workspace's clock", () => {
    expect(next({}, "Asia/Kolkata", "2026-10-05T00:59:59Z")).toBe("2026-10-05T01:00:00.000Z");
    expect(next({}, "Asia/Kolkata", "2026-10-05T01:00:00Z")).toBe("2026-10-06T01:00:00.000Z");
    // Already Tuesday in India while it is still Monday in UTC.
    expect(next({ frequency: "WEEKLY", weekday: 2 }, "Asia/Kolkata", "2026-10-05T19:00:00Z")).toBe("2026-10-06T01:00:00.000Z");
    expect(next({ frequency: "WEEKLY", weekday: 7 }, "Asia/Kolkata", "2026-10-05T19:00:00Z")).toBe("2026-10-11T01:00:00.000Z");
    expect(next({ frequency: "MONTHLY", dayOfMonth: 28 }, "Asia/Kolkata", "2027-01-28T01:00:00Z")).toBe("2027-02-28T01:00:00.000Z");
  });
  it("keeps the same local time across daylight saving, once a day", () => {
    // New York leaves daylight saving on 1 November 2026, when 01:30 happens twice.
    expect(next({}, "America/New_York", "2026-10-31T12:00:00Z")).toBe("2026-11-01T11:30:00.000Z");
    let run = new Date("2026-10-30T12:00:00Z");
    const days: string[] = [];
    for (let i = 0; i < 4; i += 1) { run = nextRunAt({ ...at, timeOfDay: "01:30" }, "America/New_York", run); days.push(localDay(run, "America/New_York")); }
    expect(days).toEqual(["2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03"]);
    // 02:30 does not exist on 14 March 2027. The day still gets one run.
    expect(localDay(nextRunAt({ ...at, timeOfDay: "02:30" }, "America/New_York", new Date("2027-03-13T12:00:00Z")), "America/New_York")).toBe("2027-03-14");
  });
  it("covers whole local days up to the run", () => {
    expect(schedulePeriod(new Date("2026-10-05T19:00:00Z"), "Asia/Kolkata", 7)).toEqual({ periodStart: new Date("2026-09-28T18:30:00Z"), periodEnd: new Date("2026-10-05T18:30:00Z") });
    expect(schedulePeriod(new Date("2026-11-02T12:00:00Z"), "America/New_York", 1)).toEqual({ periodStart: new Date("2026-11-01T04:00:00Z"), periodEnd: new Date("2026-11-02T05:00:00Z") });
  });
});

describe("environment", () => {
  const valid = { DATABASE_URL: "postgres://x", REDIS_URL: "redis://x", APP_URL: "https://app.example", INGEST_URL: "https://in.example", ENCRYPTION_KEY: key, PASSWORD_PEPPER: Buffer.alloc(32, 9).toString("base64"), ADMIN_PANEL_PATH: "/ops-console-7f3", SMTP_URL: "smtp://x", EMAIL_FROM: "PaySync <no-reply@example.com>" };
  it("refuses unsafe production settings without printing values", () => {
    expect(loadEnv({ ...valid, NODE_ENV: "production" }).NODE_ENV).toBe("production");
    expect(() => loadEnv({ ...valid, NODE_ENV: "production", ALLOW_PRIVATE_DESTINATIONS: "true" })).toThrow(/SSRF/);
    expect(() => loadEnv({ ...valid, NODE_ENV: "production", APP_URL: "http://app.example" })).toThrow(/https/);
    expect(() => loadEnv({ ...valid, PASSWORD_PEPPER: undefined })).toThrow(/PASSWORD_PEPPER/);
    expect(() => loadEnv({ ...valid, PASSWORD_PEPPER: key })).toThrow(/must differ/);
    let message = "";
    try { loadEnv({ ...valid, ENCRYPTION_KEY: "super-secret-value" }); } catch (error) { message = String(error); }
    expect(message).toContain("ENCRYPTION_KEY");
    expect(message).not.toContain("super-secret-value");
  });
  it("accepts wrapped keys only from the KMS in use, and unwraps them in memory", async () => {
    const kms = { KMS_PROVIDER: "vault", KMS_KEY_ID: "paysync", VAULT_ADDR: "https://vault.example", VAULT_TOKEN: "t" };
    const wrapped = { ...valid, ...kms, ENCRYPTION_KEY: "vault:v1:enc", ENCRYPTION_KEYS_PREVIOUS: key, PASSWORD_PEPPER: "vault:v1:pep" };
    const keys: Record<string, Buffer> = { "vault:v1:enc": Buffer.alloc(32, 1), "vault:v1:pep": Buffer.alloc(32, 2), "vault:v1:short": Buffer.alloc(16), "vault:v2:enc": Buffer.alloc(32, 1) };
    const manager = { wrap: () => Promise.reject(new Error("the running service must never wrap")), unwrap: async (value: string) => keys[value]! };
    expect(await unwrapKeys(loadEnv(wrapped), manager)).toMatchObject({ ENCRYPTION_KEY: keys["vault:v1:enc"]!.toString("base64"), ENCRYPTION_KEYS_PREVIOUS: [key], PASSWORD_PEPPER: keys["vault:v1:pep"]!.toString("base64") });
    await expect(unwrapKeys(loadEnv({ ...wrapped, PASSWORD_PEPPER: "vault:v1:short" }), manager)).rejects.toThrow(/32 bytes/);
    await expect(unwrapKeys(loadEnv({ ...wrapped, PASSWORD_PEPPER: "vault:v2:enc" }), manager)).rejects.toThrow(/must differ/);
    expect(await unwrapKeys(loadEnv(valid))).toEqual(loadEnv(valid));
    expect(() => loadEnv({ ...valid, ENCRYPTION_KEY: "vault:v1:enc" })).toThrow(/KMS_PROVIDER is not set/);
    expect(() => loadEnv({ ...wrapped, ENCRYPTION_KEY: key })).toThrow(/must be wrapped/);
    expect(() => loadEnv({ ...wrapped, KMS_PROVIDER: "aws", AWS_REGION: "ap-south-1" })).toThrow(/must be wrapped/);
    expect(() => loadEnv({ ...wrapped, VAULT_TOKEN: "" })).toThrow(/VAULT_TOKEN/);
    expect(() => loadEnv({ ...wrapped, NODE_ENV: "production", VAULT_ADDR: "http://vault.example" })).toThrow(/https/);
  });
  it("starts the worker without the secrets only the API needs", () => {
    const { PASSWORD_PEPPER: _pepper, ADMIN_PANEL_PATH: _path, INGEST_URL: _ingest, ...rest } = valid;
    expect(loadWorkerEnv({ ...rest, NODE_ENV: "production" })).not.toHaveProperty("PASSWORD_PEPPER");
    expect(() => loadWorkerEnv({ ...rest, NODE_ENV: "production", ALLOW_PRIVATE_DESTINATIONS: "true" })).toThrow(/SSRF/);
  });
});
