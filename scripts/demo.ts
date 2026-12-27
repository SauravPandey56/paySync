/**
 * Fills a LOCAL PaySync with a demo workspace, for trying the dashboard and taking screenshots.
 * Everything goes through the public API with correctly signed webhooks; the only direct database
 * writes lift the plan limit and spread the arrival times over two weeks so the charts have a shape.
 *
 *   pnpm demo            (API and worker must be running, with ALLOW_PRIVATE_DESTINATIONS=true)
 */
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { Client } from "pg";

const env = (name: string) => process.env[name] ?? (() => { throw new Error(`${name} is not set`); })();
const APP_URL = env("APP_URL");
const API = env("API_ORIGIN");
if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1"].includes(new URL(APP_URL).hostname)) throw new Error("The demo only runs against a local installation");

const DAY = 86_400_000;
const DAYS = 14;
const MERCHANT_PORT = 4555;
const email = `demo-${randomBytes(3).toString("hex")}@example.com`;
const password = randomBytes(12).toString("base64url");
let cookie = "";
let workspaceId = "";

// A fixed sequence, so every run produces the same shop.
let state = 20_260_101;
const random = () => { state = (state * 48_271) % 2_147_483_647; return state / 2_147_483_647; };
const decimal = (minor: number) => (minor / 100).toFixed(2);

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const csv = typeof body === "string";
  const response = await fetch(`${API}/api/v1${path}`, {
    method, headers: { origin: APP_URL, cookie, ...(workspaceId && { "x-workspace-id": workspaceId }), ...(body !== undefined && { "content-type": csv ? "text/csv" : "application/json" }) },
    ...(body !== undefined && { body: csv ? body : JSON.stringify(body) }),
  });
  const session = response.headers.getSetCookie()[0]?.split(";")[0];
  if (session) cookie = session;
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

async function until(what: string, check: () => Promise<boolean>) {
  for (const deadline = Date.now() + 60_000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 500))) if (await check()) return;
  throw new Error(`Timed out waiting for ${what}. Is the worker running?`);
}

interface Sale { ref: string; id: string; amount: number; at: number; kind: "razorpay" | "stripe"; failed: boolean; refund: number }

const sales: Sale[] = [];
for (let day = DAYS; day >= 1; day--) {
  const weekend = [0, 6].includes(new Date(Date.now() - day * DAY).getUTCDay());
  for (let index = 0, total = Math.round((weekend ? 11 : 17) + random() * 6); index < total; index++) {
    const kind = random() < 0.7 ? "razorpay" as const : "stripe" as const;
    const number = 10_400 + sales.length;
    sales.push({
      ref: `KS-${number}`, id: kind === "razorpay" ? `pay_Demo${number}` : `pi_demo_${number}`, kind, at: Date.now() - day * DAY + Math.floor(random() * 0.6 * DAY),
      amount: kind === "razorpay" ? 49_900 + Math.floor(random() * 38) * 10_000 : 1_900 + Math.floor(random() * 16) * 500, failed: random() < 0.07, refund: 0,
    });
  }
}
const captured = sales.filter((sale) => !sale.failed);
for (const sale of captured.filter((_, index) => index % 19 === 7)) sale.refund = Math.round(sale.amount / 200) * 100;
const pick = (kind: Sale["kind"], index: number) => captured.filter((sale) => sale.kind === kind && !sale.refund)[index]!;
const [unknownOrder, wrongAmount, wrongFee, brokenOrder] = [pick("razorpay", 12), pick("razorpay", 31), pick("razorpay", 40), pick("razorpay", 52)];
const flaky = new Set(captured.filter((_, index) => index % 23 === 3).map((sale) => sale.ref));

const merchant = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => { body += chunk; }).on("end", () => {
    const ref = /KS-\d+/.exec(body)?.[0] ?? "";
    const status = ref === brokenOrder.ref ? 422 : flaky.delete(ref) ? 503 : 200;
    setTimeout(() => response.writeHead(status).end(status === 422 ? "Unknown product in order" : ""), 20 + Math.random() * 60);
  });
}).listen(MERCHANT_PORT, "127.0.0.1");

const db = new Client({ connectionString: env("DATABASE_URL") });
try {
  await db.connect();
  await call("POST", "/auth/register", { name: "Demo Owner", email, password });
  workspaceId = (await call<{ id: string }>("POST", "/workspaces", { name: "Kaveri Stationers (demo)", timezone: "Asia/Kolkata" })).id;
  await db.query(`INSERT INTO "Subscription" ("id", "tenantId", "plan", "updatedAt") VALUES (gen_random_uuid(), $1, 'growth', now()) ON CONFLICT ("tenantId") DO UPDATE SET "plan" = 'growth'`, [workspaceId]);
  await db.query('UPDATE "User" SET "emailVerifiedAt" = now() WHERE "email" = $1', [email]);
  const storeId = (await call<{ data: Array<{ id: string }> }>("GET", "/stores")).data[0]!.id;
  const secrets = { razorpay: randomBytes(16).toString("hex"), stripe: `whsec_${randomBytes(16).toString("hex")}` };
  const connect = (provider: string, name: string, webhookSecret: string) => call<{ id: string; webhookUrl: string }>("POST", "/gateways", { provider, storeId, name, mode: "TEST", credentials: { webhookSecret } });
  const gateways = { razorpay: await connect("RAZORPAY", "Razorpay India", secrets.razorpay), stripe: await connect("STRIPE", "Stripe International", secrets.stripe) };
  await call("POST", "/endpoints", { url: `http://127.0.0.1:${MERCHANT_PORT}/webhooks/paysync`, description: "Order service", eventTypes: ["payment.captured", "payment.failed", "refund.processed"], maxAttempts: 6, timeoutMs: 5000 });

  const send = async (kind: Sale["kind"], id: string, body: unknown) => {
    const raw = JSON.stringify(body);
    const now = Math.floor(Date.now() / 1000);
    const sign = (text: string) => createHmac("sha256", secrets[kind]).update(text).digest("hex");
    const headers: Record<string, string> = kind === "razorpay" ? { "x-razorpay-signature": sign(raw), "x-razorpay-event-id": id } : { "stripe-signature": `t=${now},v1=${sign(`${now}.${raw}`)}` };
    const response = await fetch(API + new URL(gateways[kind].webhookUrl).pathname, { method: "POST", body: raw, headers: { "content-type": "application/json", ...headers } });
    if (!response.ok) throw new Error(`Webhook answered ${response.status}: ${await response.text()}`);
  };
  const announce = async (sale: Sale) => {
    const at = Math.floor(sale.at / 1000);
    if (sale.kind === "razorpay") {
      const fee = Math.round(sale.amount * 0.02);
      const tax = Math.round(fee * 0.18);
      const entity = { id: sale.id, entity: "payment", amount: sale.amount, currency: "INR", status: sale.failed ? "failed" : "captured", order_id: `order_${sale.ref.slice(3)}`, method: ["upi", "card", "netbanking"][sale.amount % 3], fee: sale.failed ? null : fee + tax, tax: sale.failed ? null : tax, notes: { order_ref: sale.ref }, created_at: at };
      await send("razorpay", `evt_${sale.id}`, { entity: "event", event: sale.failed ? "payment.failed" : "payment.captured", contains: ["payment"], payload: { payment: { entity } }, created_at: at });
      if (sale.refund) await send("razorpay", `evt_rf_${sale.id}`, { entity: "event", event: "refund.processed", contains: ["refund"], payload: { refund: { entity: { id: `rfnd_${sale.id.slice(4)}`, payment_id: sale.id, amount: sale.refund, currency: "INR", created_at: at + 7200 } } }, created_at: at + 7200 });
    } else {
      const object = { id: sale.id, object: "payment_intent", amount: sale.amount, amount_received: sale.failed ? 0 : sale.amount, currency: "usd", metadata: { order_ref: sale.ref } };
      await send("stripe", "", { id: `evt_${sale.id}`, object: "event", type: sale.failed ? "payment_intent.payment_failed" : "payment_intent.succeeded", created: at, data: { object } });
      if (sale.refund) await send("stripe", "", { id: `evt_rf_${sale.id}`, object: "event", type: "refund.updated", created: at + 7200, data: { object: { id: `re_${sale.id}`, object: "refund", amount: sale.refund, currency: "usd", status: "succeeded", payment_intent: sale.id } } });
    }
  };
  for (let index = 0; index < sales.length; index += 8) await Promise.all(sales.slice(index, index + 8).map(announce));
  await announce(captured[5]!); // the gateway repeats itself, as gateways do

  await until("deliveries to finish", async () => {
    const { rows } = await db.query(`SELECT (SELECT count(*) FROM "WebhookEvent" WHERE "tenantId" = $1 AND "status" <> 'PROCESSED')::int + (SELECT count(*) FROM "EventDelivery" WHERE "tenantId" = $1 AND "status" NOT IN ('DELIVERED', 'DEAD'))::int AS open`, [workspaceId]);
    return (rows[0] as { open: number }).open === 0;
  });

  const day = (at: number) => new Date(at).toISOString();
  const orders = ["order_ref,payment_ref,status,amount,refunded_amount,currency,created_at", ...sales.filter((sale) => sale !== unknownOrder).map((sale) =>
    [sale.ref, sale.id, sale.failed ? "pending" : "paid", decimal(sale === wrongAmount ? sale.amount - 5_000 : sale.amount), decimal(sale.refund), sale.kind === "razorpay" ? "INR" : "USD", day(sale.at)].join(",")),
  `KS-10399,,paid,1299.00,0.00,INR,${day(Date.now() - 6 * DAY)}`];
  await call("POST", `/imports?kind=ORDERS&targetId=${storeId}&filename=orders.csv&dryRun=false`, orders.join("\n"));

  const settled = sales.filter((sale) => sale.kind === "razorpay" && !sale.failed && sale.at < Date.now() - 4 * DAY);
  const batches = Map.groupBy(settled, (sale) => day(sale.at).slice(0, 10));
  const lines = ["settlement_id,type,reference,payment_id,amount,fee,tax,currency,settled_at,utr"];
  for (const [date, batch] of batches) for (const sale of batch) {
    const fee = Math.round(sale.amount * 0.02);
    const charged = sale === wrongFee ? fee + 1_500 : fee;
    const common = [`${date}T18:30:00Z`, `DEMO${date.replaceAll("-", "")}`];
    const id = `setl_${date.replaceAll("-", "")}`;
    lines.push([id, "payment", sale.id, sale.id, decimal(sale.amount), decimal(charged), decimal(Math.round(fee * 0.18)), "INR", ...common].join(","));
    if (sale.refund) lines.push([id, "refund", `rfnd_${sale.id.slice(4)}`, sale.id, `-${decimal(sale.refund)}`, "0.00", "0.00", "INR", ...common].join(","));
  }
  await call("POST", `/imports?kind=SETTLEMENTS&targetId=${gateways.razorpay.id}&filename=razorpay-settlements.csv&dryRun=false`, lines.join("\n"));

  await db.query(`UPDATE "WebhookEvent" SET "receivedAt" = "occurredAt" + interval '2 seconds', "processedAt" = "occurredAt" + interval '3 seconds' WHERE "tenantId" = $1`, [workspaceId]);
  await db.query(`UPDATE "EventDelivery" d SET "createdAt" = e."receivedAt", "deliveredAt" = CASE WHEN d."deliveredAt" IS NULL THEN NULL ELSE e."receivedAt" + (d."deliveredAt" - d."createdAt") END FROM "WebhookEvent" e WHERE e."id" = d."eventId" AND d."tenantId" = $1`, [workspaceId]);

  const midnight = (offset: number) => new Date(Math.floor((Date.now() + 5.5 * 3_600_000) / DAY) * DAY - 5.5 * 3_600_000 + offset * DAY).toISOString();
  const { id } = await call<{ id: string }>("POST", "/reconciliation/runs", { periodStart: midnight(-DAYS), periodEnd: midnight(1), connectionId: null, storeId: null, settlementLagDays: 5 });
  await until("reconciliation to finish", async () => (await call<{ status: string }>("GET", `/reconciliation/runs/${id}`)).status === "COMPLETED");
  process.stdout.write(`${JSON.stringify({ url: `${APP_URL}/login`, email, password, workspaceId, runId: id })}\n`);
} finally {
  merchant.close();
  merchant.closeAllConnections();
  await db.end();
}
