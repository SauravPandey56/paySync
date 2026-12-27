import { afterAll, beforeAll, expect, it } from "vitest";
import { createHarness, razorpayEvent, sendWebhook, until, type Harness, type TestClient } from "./harness.js";

let app: Harness;
let client: TestClient;
let storeId: string;
let gateway: { id: string; path: string };
beforeAll(async () => {
  app = await createHarness({ worker: true });
  client = app.client();
  ({ storeId } = await client.setUp());
  gateway = await client.connectRazorpay(storeId);
});
afterAll(() => app.close());

const upload = (kind: string, csv: string, dryRun = false) => client.send("POST", `/imports?kind=${kind}&targetId=${kind === "ORDERS" ? storeId : gateway.id}&filename=${kind.toLowerCase()}.csv&dryRun=${dryRun}`, csv);
async function reconcile() {
  const { id } = (await client.post("/reconciliation/runs", { periodStart: "2026-10-01T00:00:00+05:30", periodEnd: "2026-11-01T00:00:00+05:30" })).body;
  const run = await until(async () => { const { body } = await client.get(`/reconciliation/runs/${id}`); return body.status === "COMPLETED" && body; }, "run");
  return { run, items: (await client.get(`/reconciliation/runs/${id}/items?limit=100&order=asc`)).body.data as Array<Record<string, unknown>> };
}
const at = Date.UTC(2026, 9, 5, 6) / 1000;

it("reconciles webhooks, orders and a settlement end to end", async () => {
  await Promise.all([
    sendWebhook(app.base, gateway.path, razorpayEvent({ id: "pay_ok", amount: 100_000, fee: 2360, tax: 360, at })),
    sendWebhook(app.base, gateway.path, razorpayEvent({ id: "pay_missed", amount: 50_000, fee: 1180, tax: 180, at })),
    sendWebhook(app.base, gateway.path, razorpayEvent({ id: "pay_short", amount: 19_900, fee: 0, tax: 0, at })),
    sendWebhook(app.base, gateway.path, razorpayEvent({ id: "pay_orphan", amount: 70_000, fee: 0, tax: 0, at })),
  ]);
  await until(async () => (await app.db.payment.count()) === 4, "payments");
  const orders = "order_ref,payment_ref,status,amount,currency,created_at\nA-1,pay_ok,paid,1000.00,INR,2026-10-05\nA-2,pay_missed,pending,500.00,INR,2026-10-05\nA-3,pay_short,paid,200.00,INR,2026-10-05\nA-4,,paid,300.00,INR,2026-10-05\n";
  expect((await upload("ORDERS", orders, true)).body).toMatchObject({ imported: false, rowCount: 4, issueCount: 0 });
  expect(await app.db.internalOrder.count()).toBe(0);
  expect((await upload("ORDERS", orders)).body).toMatchObject({ imported: true, created: 4 });
  expect((await upload("ORDERS", orders)).status).toBe(409);
  // pay_ok settles with a higher fee than quoted, and the payout is 1 rupee short of its entries.
  expect((await upload("SETTLEMENTS", "settlement_id,type,reference,amount,fee,tax,currency,settled_at,reported_net\nsetl_1,payment,pay_ok,1000.00,25.00,3.60,INR,2026-10-07,970.40\n")).body).toMatchObject({ imported: true });

  const [settlement] = (await client.get("/settlements")).body.data;
  expect((await client.get(`/settlements/${settlement.id}`)).body).toMatchObject({ currency: "INR", itemCount: 1, paymentsMinor: 100_000, feeMinor: 2500, taxMinor: 360, netMinor: 97_140, reportedNetMinor: 97_040 });
  const { run, items } = await reconcile();
  const byKey = new Map(items.map((item) => [`${item.orderRef ?? item.gatewayPaymentId ?? item.settlementRef}:${item.status}`, item]));
  expect([...byKey.keys()]).toEqual(expect.arrayContaining([
    "A-1:FEE_MISMATCH", "A-2:STATUS_MISMATCH", "A-3:AMOUNT_MISMATCH", "A-4:MISSING_GATEWAY_RECORD", "pay_orphan:MISSING_INTERNAL_RECORD", "setl_1:SETTLEMENT_MISMATCH",
  ]));
  expect(byKey.get("A-1:FEE_MISMATCH")).toMatchObject({ expectedMinor: 2360, actualMinor: 2860 });
  expect(byKey.get("setl_1:SETTLEMENT_MISMATCH")).toMatchObject({ expectedMinor: 97_140, actualMinor: 97_040 });
  expect(run.summary.mismatched).toBe(items.length);

  const item = byKey.get("A-3:AMOUNT_MISMATCH")!;
  expect((await client.patch(`/reconciliation/items/${item.id}`, { review: "RESOLVED" })).status).toBe(400);
  expect((await client.patch(`/reconciliation/items/${item.id}`, { review: "UNDER_REVIEW", note: "asked the bank" })).body).toMatchObject({ review: "UNDER_REVIEW" });
  const csv = (await client.get(`/reconciliation/runs/${run.id}/export?onlyMismatches=true`)).text;
  expect(csv.trim().split("\n")).toHaveLength(items.length + 1);
  expect(csv).toContain("AMOUNT_MISMATCH,UNDER_REVIEW,A-3,pay_short,,INR,200.00,199.00");
});

it("lets a corrected order file update values and keeps the old ones in the trail", async () => {
  const header = "order_ref,status,amount,currency,created_at\n";
  await upload("ORDERS", `${header}Z-1,pending,10.00,INR,2026-10-05\n`);
  expect((await upload("ORDERS", `${header}Z-1,paid,12.50,INR,2026-10-05\n`)).body).toMatchObject({ updated: 1 });
  const order = await app.db.internalOrder.findFirstOrThrow({ where: { orderRef: "Z-1" } });
  const trail = await app.db.financialRecord.findMany({ where: { entityId: order.id }, orderBy: { createdAt: "asc" } });
  expect(trail).toHaveLength(2);
  expect(trail[1]).toMatchObject({ before: { amountMinor: "1000" }, after: { amountMinor: "1250" } });
});

it("rejects a file with any bad row and changes nothing", async () => {
  const before = await app.db.payment.count();
  const result = await upload("PAYMENTS", "payment_id,status,amount,currency,created_at\np1,captured,10.00,INR,2026-10-05\np2,captured,ten,INR,2026-10-05\n");
  expect(result.body).toMatchObject({ imported: false, issues: [{ line: 3, column: "amount" }] });
  expect(await app.db.payment.count()).toBe(before);
});

it("imports a file with its own column names through a mapping", async () => {
  const csv = "Order No,State,Total,Curr,Placed,status\nMAP-1,paid,499.00,INR,2026-03-01,ignored\n";
  const send = (dryRun: boolean, mapping?: object) => client.send("POST", `/imports?kind=ORDERS&targetId=${storeId}&filename=shop.csv&dryRun=${dryRun}${mapping ? `&mapping=${encodeURIComponent(JSON.stringify(mapping))}` : ""}`, csv);
  const mapping = { order_ref: "Order No", status: "State", amount: "Total", currency: "Curr", created_at: "Placed" };
  expect((await send(true)).body).toMatchObject({ imported: false, issueCount: 1, missing: ["order_ref", "amount", "currency", "created_at"], headers: expect.arrayContaining(["Order No", "Total"]) });
  expect((await send(true, { ...mapping, amount: "Nope" })).body.issues[0].message).toContain('no column "Nope"');
  expect((await send(true, { ...mapping, amount: "Order No" })).body.issues[0].message).toContain("used for two columns");
  expect((await send(true, { ...mapping, surprise: "Total" })).body.issues[0].message).toContain("not a column");
  expect((await send(false, mapping)).body).toMatchObject({ imported: true, created: 1 });
  expect((await send(false, mapping)).status).toBe(409);
  expect(await app.db.internalOrder.findFirstOrThrow({ where: { orderRef: "MAP-1" } })).toMatchObject({ status: "PAID", amountMinor: 49900n });
  expect((await client.send("POST", `/imports?kind=ORDERS&targetId=${storeId}&filename=a.csv&mapping=nope`, csv)).status).toBe(400);
});

it("accepts orders from an API key, idempotently and only in its own workspace", async () => {
  const { key } = (await client.post("/api-keys", { name: "shop", scopes: ["reconciliation:write"] })).body;
  const reader = (await client.post("/api-keys", { name: "reader", scopes: ["reconciliation:read"] })).body;
  const shop = app.client();
  shop.apiKey = key;
  const order = { orderRef: "API-1", status: "PAID", amountMinor: 129900, currency: "INR", createdAt: "2026-03-01T10:00:00+05:30" };
  const send = (over: object = {}, body: object = {}) => shop.post("/orders", { storeId, orders: [{ ...order, ...over }], ...body });
  expect((await send()).body).toEqual({ created: 1, updated: 0, unchanged: 0 });
  expect((await send()).body).toEqual({ created: 0, updated: 0, unchanged: 1 });
  // Two identical corrections at once: one applies, the other finds nothing left to change.
  const parallel = await Promise.all([send({ refundedMinor: "5000" }), send({ refundedMinor: "5000" })]);
  expect(parallel.map((response) => response.body.updated).sort()).toEqual([0, 1]);
  const saved = await app.db.internalOrder.findFirstOrThrow({ where: { orderRef: "API-1" } });
  expect(saved).toMatchObject({ refundedMinor: 5000n });
  expect((await app.db.financialRecord.findMany({ where: { entityId: saved.id } })).map((row) => row.sourceType)).toEqual(["API", "API"]);

  for (const over of [{ amountMinor: 12.5 }, { amountMinor: -1 }, { currency: "ZZZ" }, { status: "DONE" }, { createdAt: "2026-03-01" }]) expect((await send(over)).status).toBe(400);
  expect((await send({}, { orders: [order, order] })).status).toBe(400);
  const other = app.client();
  const foreign = await other.setUp("Someone else");
  expect((await send({}, { storeId: foreign.storeId })).status).toBe(404);
  shop.apiKey = reader.key;
  expect((await send()).status).toBe(403);
});

it("imports 5,000 rows within the request timeout", async () => {
  const rows = Array.from({ length: 5000 }, (_, i) => `bulk_${i},captured,${i + 1}.00,INR,2026-10-05`);
  const startedAt = Date.now();
  expect((await upload("PAYMENTS", `payment_id,status,amount,currency,created_at\n${rows.join("\n")}\n`)).body).toMatchObject({ imported: true, created: 5000 });
  const seconds = (Date.now() - startedAt) / 1000;
  console.info(`5,000-row import took ${seconds.toFixed(1)}s`);
  expect(seconds).toBeLessThan(50);
}, 60_000);
