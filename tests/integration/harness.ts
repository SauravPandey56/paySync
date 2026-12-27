import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { connect, createServer as createTcpServer, type AddressInfo, type Server, type Socket } from "node:net";
import { loadEnv, loadWorkerEnv } from "@paysync/core";
import { Redis } from "ioredis";
import { Client } from "pg";
import { createApp } from "../../apps/api/src/app.js";
import { createContext, waitForRedis } from "../../apps/api/src/context.js";
import { createWorkerContext } from "../../apps/worker/src/context.js";
import { startWorkers } from "../../apps/worker/src/worker.js";

import { appServer } from "./global-setup.js";

const PG = new URL(process.env.TEST_DATABASE_SERVER ?? "postgresql://paysync:paysync_dev@127.0.0.1:5455");
const REDIS = new URL(process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6395");
export const PASSWORD = "correct-horse-battery-9";
const APP_URL = "http://app.test";
const port = (server: { address(): unknown }) => (server.address() as AddressInfo).port;

/** A TCP proxy that can be cut, to simulate a real outage of the service behind it. */
export async function createProxy(target: URL) {
  const sockets = new Set<Socket>();
  let up = true;
  const server: Server = createTcpServer((client) => {
    if (!up) return client.destroy();
    const upstream = connect(Number(target.port), target.hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => undefined).on("close", () => { sockets.delete(socket); client.destroy(); upstream.destroy(); });
    }
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: port(server),
    cut() { up = false; for (const socket of sockets) socket.destroy(); },
    restore() { up = true; },
    close() { this.cut(); server.close(); },
  };
}

export async function createHarness(options: { worker?: boolean; env?: Record<string, string>; proxies?: boolean; stallGraceMs?: number } = {}) {
  const id = randomBytes(6).toString("hex");
  const database = `paysync_test_${id}`;
  const admin = new Client({ connectionString: `${PG.origin === "null" ? PG.href.replace(/\/$/, "") : PG.href}/postgres` });
  await admin.connect();
  // Cloning needs exclusive use of the template, so parallel files take turns.
  await admin.query("SELECT pg_advisory_lock(727)");
  await admin.query(`CREATE DATABASE "${database}" TEMPLATE paysync_test_template`);
  await admin.query("SELECT pg_advisory_unlock(727)");

  const pgProxy = options.proxies ? await createProxy(PG) : null;
  const redisProxy = options.proxies ? await createProxy(REDIS) : null;
  const prefix = `test-${id}`;
  const settings = {
    NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_POOL_SIZE: "10", QUEUE_PREFIX: prefix,
    DATABASE_URL: `${appServer(`postgresql://${PG.hostname}:${pgProxy?.port ?? PG.port}`)}/${database}`, REDIS_URL: `redis://${REDIS.hostname}:${redisProxy?.port ?? REDIS.port}`,
    APP_URL, INGEST_URL: "http://ingest.test", ENCRYPTION_KEY: Buffer.alloc(32, 3).toString("base64"), PASSWORD_PEPPER: Buffer.alloc(32, 4).toString("base64"), ADMIN_PANEL_PATH: "/test-console-1", TRUST_PROXY_HOPS: "1", RETRY_BASE_MS: "50", ALLOW_PRIVATE_DESTINATIONS: "true", ...options.env,
  };
  const env = loadEnv(settings);
  const ctx = createContext(env);
  await waitForRedis(ctx.redis);
  const mails: Array<{ to: string; subject: string; text: string }> = [];
  ctx.sendMail = async (message) => { mails.push(message); return true; };
  const server = createApp(ctx).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${port(server)}`;

  const boot = () => {
    const context = createWorkerContext(loadWorkerEnv(settings));
    context.sendMail = ctx.sendMail;
    return startWorkers(context, { relayIntervalMs: 25, sweepIntervalMs: 200, stallGraceMs: options.stallGraceMs ?? 60_000 });
  };
  let workers = options.worker ? boot() : null;
  const closers: Array<() => void> = [];

  return {
    base, ctx, db: ctx.db, env, mails, ownerUrl: Object.assign(new URL(PG), { pathname: `/${database}` }).href, pgProxy, redisProxy,
    client: (ip?: string) => new TestClient(base, ip),
    async stopWorkers() { await workers?.stop(); workers = null; },
    startWorkers() { workers ??= boot(); },
    async merchant() {
      const merchant = await createMerchant();
      closers.push(merchant.close);
      return merchant;
    },
    async close() {
      await workers?.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await ctx.close();
      for (const close of closers) close();
      pgProxy?.close();
      redisProxy?.close();
      const redis = new Redis(REDIS.href);
      const keys = await redis.keys(`${prefix}:*`);
      if (keys.length > 0) await redis.del(keys);
      redis.disconnect();
      await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
      await admin.end();
    },
  };
}
export type Harness = Awaited<ReturnType<typeof createHarness>>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- response bodies are asserted by the tests that read them
type Json = any;

export class TestClient {
  private readonly cookies = new Map<string, string>();
  workspaceId: string | undefined;
  apiKey: string | undefined;
  // A distinct address per client keeps the per-address rate limits out of unrelated tests.
  constructor(private readonly base: string, private readonly ip = `203.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`) {}

  async send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: Json; text: string; headers: Headers }> {
    const isText = typeof body === "string";
    const response = await fetch(`${this.base}/api/v1${path}`, {
      method, redirect: "manual", ...(body !== undefined && { body: isText ? body : JSON.stringify(body) }),
      headers: {
        origin: APP_URL, "x-forwarded-for": this.ip, ...(body !== undefined && { "content-type": isText ? "text/csv" : "application/json" }), ...(this.workspaceId && { "x-workspace-id": this.workspaceId }),
        ...(this.apiKey && { authorization: `Bearer ${this.apiKey}` }), ...(this.cookies.size > 0 && { cookie: [...this.cookies].map(([key, value]) => `${key}=${value}`).join("; ") }), ...headers,
      },
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ""] = cookie.split(";");
      const at = pair.indexOf("=");
      if (pair.slice(at + 1)) this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
      else this.cookies.delete(pair.slice(0, at));
    }
    const text = await response.text();
    return { status: response.status, text, headers: response.headers, body: response.headers.get("content-type")?.includes("json") ? (JSON.parse(text) as Json) : null };
  }
  get = (path: string) => this.send("GET", path);
  post = (path: string, body: unknown = {}) => this.send("POST", path, body);
  patch = (path: string, body: unknown) => this.send("PATCH", path, body);
  del = (path: string) => this.send("DELETE", path);

  async register(email = `u${randomUUID().slice(0, 8)}@example.com`) {
    const result = await this.post("/auth/register", { name: "Test User", email, password: PASSWORD });
    if (result.status !== 201) throw new Error(`register failed: ${result.text}`);
    return { email, userId: result.body.user.id as string };
  }
  async setUp(name = "Acme") {
    const account = await this.register();
    this.workspaceId = (await this.post("/workspaces", { name, timezone: "Asia/Kolkata" })).body.id as string;
    const storeId = (await this.get("/stores")).body.data[0].id as string;
    return { ...account, workspaceId: this.workspaceId, storeId };
  }
  async connectRazorpay(storeId: string, name = "Razorpay") {
    const result = await this.post("/gateways", { provider: "RAZORPAY", storeId, name, mode: "TEST", credentials: { webhookSecret: "rzp-secret" } });
    if (result.status !== 201) throw new Error(`connect failed: ${result.text}`);
    return { id: result.body.id as string, path: new URL(result.body.webhookUrl as string).pathname };
  }
  async addEndpoint(url: string, over: object = {}) {
    const result = await this.post("/endpoints", { url, eventTypes: ["payment.captured", "refund.processed"], maxAttempts: 3, timeoutMs: 1000, ...over });
    if (result.status !== 201) throw new Error(`endpoint failed: ${result.text}`);
    return { id: result.body.id as string, secret: result.body.secret as string };
  }
}

export interface RazorpayPayment { id?: string; event?: string; status?: string; amount?: number; orderId?: string | null; at?: number; fee?: number | null; tax?: number }
export function razorpayEvent({ id = `pay_${randomUUID().slice(0, 12)}`, event = "payment.captured", status = "captured", amount = 99900, orderId = null, at = Math.floor(Date.now() / 1000), fee = 2358, tax = 360 }: RazorpayPayment = {}) {
  return JSON.stringify({ entity: "event", event, created_at: at, payload: { payment: { entity: { id, amount, currency: "INR", status, order_id: orderId, method: "upi", fee, tax, notes: [], created_at: at } } } });
}
export const razorpayRefund = (paymentId: string, amount: number, id = `rfnd_${randomUUID().slice(0, 12)}`, at = Math.floor(Date.now() / 1000)) =>
  JSON.stringify({ event: "refund.processed", created_at: at, payload: { refund: { entity: { id, payment_id: paymentId, amount, currency: "INR", created_at: at } } } });

export const sendWebhook = (base: string, path: string, body: string, options: { eventId?: string; secret?: string } = {}) =>
  fetch(`${base}${path}`, {
    method: "POST", body,
    headers: { "content-type": "application/json", "x-razorpay-event-id": options.eventId ?? randomUUID(), "x-razorpay-signature": createHmac("sha256", options.secret ?? "rzp-secret").update(body).digest("hex") },
  });

export async function createMerchant() {
  const received: Array<{ headers: IncomingMessage["headers"]; body: Json; raw: string; at: number }> = [];
  let respond: (count: number) => { status: number; headers?: Record<string, string>; delayMs?: number } = () => ({ status: 200 });
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString();
      received.push({ headers: req.headers, raw, body: raw ? JSON.parse(raw) : null, at: Date.now() });
      const { status, headers, delayMs = 0 } = respond(received.length);
      setTimeout(() => res.writeHead(status, headers).end("merchant says hi"), delayMs);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${port(server)}/hooks`, received,
    respond(next: typeof respond) { respond = next; },
    close() { server.closeAllConnections(); server.close(); },
  };
}

export async function until<T>(check: () => Promise<T | false | null | undefined> | T | false | null | undefined, what: string, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
