import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { Client } from "pg";
import { DATABASE, DATABASE_SERVER, E2E } from "../e2e/env.js";

/** Sends signed webhooks at a fixed rate to the production build, then checks that each one was delivered. Needs k6 and `pnpm build`. */
const RATE = Number(process.argv[2] ?? 100);
const SECONDS = Number(process.argv[3] ?? 20);
const SECRET = randomBytes(16).toString("hex");
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const delivered = new Map<string, number>();
const merchant = createServer((request, response) => {
  const id = String(request.headers["paysync-event-id"]);
  delivered.set(id, (delivered.get(id) ?? 0) + 1);
  request.resume().on("end", () => response.end());
}).listen(4556, "127.0.0.1");

const servers = spawn(process.execPath, ["--import", "tsx", "tests/e2e/serve.ts"], { stdio: ["ignore", "ignore", "inherit"] });
while (!(await fetch(`${E2E.APP_URL}/login`).then((response) => response.ok, () => false))) await wait(200);

let cookie = "";
let workspace = "";
async function api<T>(path: string, body: object): Promise<T> {
  const response = await fetch(`${E2E.API_ORIGIN}/api/v1${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: E2E.APP_URL, cookie, "x-workspace-id": workspace } });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  cookie = response.headers.getSetCookie()[0]?.split(";")[0] ?? cookie;
  return (await response.json()) as T;
}
await api("/auth/register", { name: "Load", email: `load-${randomUUID()}@example.com`, password: randomBytes(12).toString("hex") });
workspace = (await api<{ id: string }>("/workspaces", { name: "Load" })).id;
const db = new Client({ connectionString: `${DATABASE_SERVER}/${DATABASE}` });
await db.connect();
await db.query(`UPDATE "Subscription" SET "plan" = 'business'`);
const { rows: [store] } = await db.query<{ id: string }>(`SELECT "id" FROM "Store"`);
await api("/endpoints", { url: "http://127.0.0.1:4556/hooks", eventTypes: ["payment.captured"] });
// Each address accepts 6,000 webhooks a minute, so the load is spread over several.
const targets = await Promise.all(Array.from({ length: Math.ceil(RATE / 50) }, async (_, index) => (await api<{ webhookUrl: string }>("/gateways", { provider: "RAZORPAY", storeId: store!.id, name: `Load ${index}`, mode: "TEST", credentials: { webhookSecret: SECRET } })).webhookUrl));

// Not spawnSync: this process also plays the merchant and must keep answering.
const [exitCode] = (await once(spawn("k6", ["run", "--quiet", "-e", `TARGETS=${JSON.stringify(targets)}`, "-e", `RATE=${RATE}`, "-e", `SECONDS=${SECONDS}`, "-e", `SECRET=${SECRET}`, "tests/load/ingest.js"], { stdio: "inherit" }), "exit")) as [number | null];
const sentAt = Date.now();
const stored = Number((await db.query<{ count: string }>(`SELECT count(*) FROM "WebhookEvent"`)).rows[0]!.count);
const backlog = stored - delivered.size;
while (delivered.size < stored && Date.now() - sentAt < 60_000) await wait(100);
const drainMs = Date.now() - sentAt;
await wait(500);
const { rows: [lag] } = await db.query<{ p50: number; p95: number }>(`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) p50, percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) p95 FROM (SELECT extract(epoch FROM d."deliveredAt" - e."receivedAt") * 1000 ms FROM "EventDelivery" d JOIN "WebhookEvent" e ON e."id" = d."eventId") t`);
process.stdout.write(`${JSON.stringify({ rate: RATE, seconds: SECONDS, stored, delivered: delivered.size, sentTwice: [...delivered.values()].filter((count) => count > 1).length, backlogWhenLoadStopped: backlog, drainMs, receivedToDeliveredMs: { p50: Math.round(lag!.p50), p95: Math.round(lag!.p95) } })}\n`);
await db.end();
merchant.closeAllConnections();
merchant.close();
servers.kill();
process.exitCode = exitCode === 0 && delivered.size === stored ? 0 : 1;
