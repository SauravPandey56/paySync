import { createHash, createHmac, createSign, generateKeyPairSync, type X509Certificate } from "node:crypto";
import { crc32 } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { adyenSigningString, createPaypalAdapter, GATEWAYS, normalizedEventSchema, SignatureError, validateCredentials, type GatewayAdapter } from "../src/index.js";

const now = new Date("2026-10-01T10:00:00Z");
const seconds = Math.floor(now.getTime() / 1000);
const hmac = (key: string | Buffer, value: string, encoding: "hex" | "base64" = "hex") => createHmac("sha256", key).update(value).digest(encoding);

function request(body: string, headers: Record<string, string> = {}) {
  return { rawBody: Buffer.from(body), headers, now };
}
async function expectRejected(adapter: GatewayAdapter, req: ReturnType<typeof request>, credentials: Record<string, string>) {
  await expect((async () => adapter.verify(req, credentials))()).rejects.toBeInstanceOf(SignatureError);
}
function parseOne(adapter: GatewayAdapter, req: ReturnType<typeof request>, credentials = {}) {
  const events = adapter.parse(req, credentials);
  expect(events).toHaveLength(1);
  return normalizedEventSchema.parse(events[0]);
}

describe("razorpay", () => {
  const credentials = { webhookSecret: "test-secret" };
  const body = JSON.stringify({
    entity: "event", account_id: "acc_1", event: "payment.captured", contains: ["payment"], created_at: seconds,
    payload: { payment: { entity: {
      id: "pay_1", entity: "payment", amount: 99900, currency: "INR", status: "captured", order_id: "order_1", method: "upi",
      captured: true, fee: 2358, tax: 360, notes: { order_ref: "A-1001" }, created_at: seconds,
    } } },
  });
  const signed = request(body, { "x-razorpay-signature": hmac("test-secret", body), "x-razorpay-event-id": "evt_1" });

  it("verifies and normalises a capture, splitting GST out of the fee", async () => {
    await GATEWAYS.RAZORPAY.verify(signed, credentials);
    expect(parseOne(GATEWAYS.RAZORPAY, signed)).toMatchObject({
      gatewayEventId: "evt_1", eventType: "payment.captured",
      payment: { gatewayPaymentId: "pay_1", gatewayOrderId: "order_1", orderRef: "A-1001", amountMinor: "99900", feeMinor: "1998", taxMinor: "360", status: "CAPTURED" },
    });
  });
  it("rejects a changed body, a wrong secret and a missing header", async () => {
    await expectRejected(GATEWAYS.RAZORPAY, request(body.replace("99900", "1"), signed.headers), credentials);
    await expectRejected(GATEWAYS.RAZORPAY, signed, { webhookSecret: "other" });
    await expectRejected(GATEWAYS.RAZORPAY, request(body), credentials);
  });
  it("accepts notes sent as an empty array", () => {
    expect(parseOne(GATEWAYS.RAZORPAY, request(body.replace('{"order_ref":"A-1001"}', "[]"))).payment?.orderRef).toBeNull();
  });
  it("normalises refunds and settlements", () => {
    const refund = JSON.stringify({ event: "refund.processed", created_at: seconds, payload: { refund: { entity: { id: "rfnd_1", payment_id: "pay_1", amount: 5000, currency: "INR", created_at: seconds } } } });
    expect(parseOne(GATEWAYS.RAZORPAY, request(refund)).refund).toMatchObject({ gatewayRefundId: "rfnd_1", gatewayPaymentId: "pay_1", status: "PROCESSED", amountMinor: "5000" });
    const settlement = JSON.stringify({ event: "settlement.processed", created_at: seconds, payload: { settlement: { entity: { id: "setl_1", amount: 97542, utr: "UTR1", created_at: seconds } } } });
    expect(parseOne(GATEWAYS.RAZORPAY, request(settlement)).settlement).toMatchObject({ gatewaySettlementId: "setl_1", reportedNetMinor: "97542", utr: "UTR1" });
  });
  it("asks for settlements up to today in India, whatever the time of day", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => { asked.push(new URL(url).searchParams.get("day")!); return Response.json({ items: [] }); });
    const days = async (from: string, to: string) => {
      asked.length = 0;
      for await (const report of GATEWAYS.RAZORPAY.sync!.settlements!({ credentials: { keyId: "k", keySecret: "s" }, live: false, from: new Date(from), to: new Date(to), reports: [] })) expect(report).toBeUndefined();
      return asked.join(" ");
    };
    expect(await days("2026-12-24T10:00:00Z", "2026-12-26T09:00:00Z")).toBe("24 25 26");
    // 01:30 on the 27th in India.
    expect(await days("2026-12-25T21:00:00Z", "2026-12-26T20:00:00Z")).toBe("25 26 27");
    vi.unstubAllGlobals();
  });
  it("keeps unknown events", () => {
    expect(parseOne(GATEWAYS.RAZORPAY, request(JSON.stringify({ event: "payment.downtime.started", created_at: seconds, payload: {} }))).eventType).toBe("other");
  });
});

describe("stripe", () => {
  const credentials = { webhookSecret: "whsec_test" };
  const event = (type: string, object: object) => JSON.stringify({ id: "evt_1", type, created: seconds, data: { object } });
  const body = event("payment_intent.succeeded", { id: "pi_1", amount: 2500, amount_received: 2500, currency: "usd", metadata: { order_id: "B-7" } });
  const header = (payload: string, at = seconds, secret = "whsec_test") => ({ "stripe-signature": `t=${at},v1=${hmac(secret, `${at}.${payload}`)}` });

  it("verifies, and accepts any v1 during a secret roll", async () => {
    await GATEWAYS.STRIPE.verify(request(body, header(body)), credentials);
    const rolled = `t=${seconds},v1=${"0".repeat(64)},v1=${hmac("whsec_test", `${seconds}.${body}`)}`;
    await GATEWAYS.STRIPE.verify(request(body, { "stripe-signature": rolled }), credentials);
  });
  it("rejects forged, stale and v0-only signatures", async () => {
    await expectRejected(GATEWAYS.STRIPE, request(body, header(body, seconds, "nope")), credentials);
    await expectRejected(GATEWAYS.STRIPE, request(body, header(body, seconds - 301)), credentials);
    await expectRejected(GATEWAYS.STRIPE, request(body, { "stripe-signature": `t=${seconds},v0=${hmac("whsec_test", `${seconds}.${body}`)}` }), credentials);
  });
  it("normalises intents, refunds and special-case currencies", () => {
    expect(parseOne(GATEWAYS.STRIPE, request(body)).payment).toMatchObject({ gatewayPaymentId: "pi_1", amountMinor: "2500", currency: "USD", orderRef: "B-7" });
    const isk = event("payment_intent.succeeded", { id: "pi_2", amount: 500, amount_received: 500, currency: "isk" });
    expect(parseOne(GATEWAYS.STRIPE, request(isk)).payment?.amountMinor).toBe("5");
    const refund = event("refund.updated", { id: "re_1", amount: 700, currency: "usd", status: "succeeded", payment_intent: "pi_1", charge: "ch_1" });
    expect(parseOne(GATEWAYS.STRIPE, request(refund))).toMatchObject({ eventType: "refund.processed", refund: { gatewayPaymentId: "pi_1", status: "PROCESSED" } });
  });
  it("does not announce one payment twice through its charge", () => {
    const charge = event("charge.succeeded", { id: "ch_1", amount: 2500, currency: "usd", captured: true, status: "succeeded", payment_intent: "pi_1", created: seconds });
    expect(parseOne(GATEWAYS.STRIPE, request(charge)).eventType).toBe("other");
  });
});

describe("cashfree", () => {
  const credentials = { clientSecret: "cf-secret" };
  // Raw text, because re-serialising would turn 170.00 into 170.
  const body = `{"data":{"order":{"order_id":"order_9","order_amount":170.00},"payment":{"cf_payment_id":1453002795,"payment_status":"SUCCESS","payment_amount":170.00,"payment_currency":"INR","payment_group":"upi"}},"event_time":"2026-09-17T11:47:29+05:30","type":"PAYMENT_SUCCESS_WEBHOOK"}`;
  const headers = { "x-webhook-timestamp": "1617695238078", "x-webhook-signature": hmac("cf-secret", `1617695238078${body}`, "base64") };

  it("verifies timestamp plus raw body and converts rupees to paise", async () => {
    await GATEWAYS.CASHFREE.verify(request(body, headers), credentials);
    expect(parseOne(GATEWAYS.CASHFREE, request(body, headers))).toMatchObject({
      eventType: "payment.captured", occurredAt: "2026-09-17T06:17:29.000Z",
      payment: { gatewayPaymentId: "1453002795", orderRef: "order_9", amountMinor: "17000" },
    });
  });
  it("rejects a changed timestamp and a re-serialised body", async () => {
    await expectRejected(GATEWAYS.CASHFREE, request(body, { ...headers, "x-webhook-timestamp": "1617695238079" }), credentials);
    await expectRejected(GATEWAYS.CASHFREE, request(JSON.stringify(JSON.parse(body)), headers), credentials);
  });
  it("ignores unsigned idempotency headers when identifying events", () => {
    const first = parseOne(GATEWAYS.CASHFREE, request(body, { ...headers, "x-idempotency-key": "a" }));
    expect(parseOne(GATEWAYS.CASHFREE, request(body, { ...headers, "x-idempotency-key": "b" })).gatewayEventId).toBe(first.gatewayEventId);
  });
  it("normalises refunds and settlements", () => {
    const refund = JSON.stringify({ type: "REFUND_STATUS_WEBHOOK", event_time: "2026-09-17T11:47:29+05:30", data: { refund: { cf_refund_id: 11325632, cf_payment_id: 1453002795, refund_amount: 2.5, refund_currency: "INR", refund_status: "SUCCESS" } } });
    expect(parseOne(GATEWAYS.CASHFREE, request(refund)).refund).toMatchObject({ gatewayRefundId: "11325632", amountMinor: "250", status: "PROCESSED" });
    const settlement = JSON.stringify({ type: "SETTLEMENT_SUCCESS", event_time: "2026-09-17T11:47:29+05:30", data: { settlement: { settlement_id: 738, amount_settled: 97.94, utr: 1644822317781212, settled_on: "2026-09-17T11:00:00+05:30" } } });
    expect(parseOne(GATEWAYS.CASHFREE, request(settlement)).settlement).toMatchObject({ gatewaySettlementId: "738", reportedNetMinor: "9794", utr: "1644822317781212" });
  });
});

describe("paypal", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const certificate = { publicKey, validFrom: "2026-01-01T00:00:00Z", validTo: "2027-01-01T00:00:00Z" } as unknown as X509Certificate;
  const adapter = createPaypalAdapter(async () => certificate);
  const body = JSON.stringify({
    id: "WH-1", event_type: "PAYMENT.CAPTURE.COMPLETED", create_time: "2026-10-01T09:59:00Z",
    resource: {
      id: "3Y662965014333303", status: "COMPLETED", amount: { value: "500.00", currency_code: "USD" }, invoice_id: "INV-5",
      seller_receivable_breakdown: { paypal_fee: { value: "25.44", currency_code: "USD" } },
      supplementary_data: { related_ids: { order_id: "9P99943869582473S" } },
    },
  });
  const headers = {
    "paypal-transmission-id": "t-1", "paypal-transmission-time": "2026-10-01T09:59:01Z", "paypal-cert-url": "https://api.paypal.com/v1/notifications/certs/CERT-1",
    "paypal-transmission-sig": createSign("SHA256").update(`t-1|2026-10-01T09:59:01Z|WEBHOOK-1|${crc32(Buffer.from(body))}`).sign(privateKey, "base64"),
  };
  it("verifies the RSA signature over the CRC of the raw body", async () => {
    await adapter.verify(request(body, headers), { webhookId: "WEBHOOK-1" });
    expect(parseOne(adapter, request(body))).toMatchObject({ gatewayEventId: "WH-1", payment: { amountMinor: "50000", feeMinor: "2544", gatewayOrderId: "9P99943869582473S", orderRef: "INV-5" } });
  });
  it("rejects a changed body, another webhook ID and an expired certificate", async () => {
    await expectRejected(adapter, request(`${body} `, headers), { webhookId: "WEBHOOK-1" });
    await expectRejected(adapter, request(body, headers), { webhookId: "WEBHOOK-2" });
    await expectRejected(createPaypalAdapter(async () => ({ publicKey, validFrom: "2020-01-01", validTo: "2021-01-01" }) as unknown as X509Certificate), request(body, headers), { webhookId: "WEBHOOK-1" });
  });
  it.each([
    "https://evil.example/v1/notifications/certs/CERT-1", "http://api.paypal.com/v1/notifications/certs/CERT-1",
    "https://api.paypal.com.evil.example/v1/notifications/certs/x", "https://api.paypal.com/other", "https://api.paypal.com@evil.example/v1/notifications/certs/x",
  ])("never fetches a certificate from %s", async (url) => {
    await expectRejected(GATEWAYS.PAYPAL, request(body, { ...headers, "paypal-cert-url": url }), { webhookId: "WEBHOOK-1" });
  });
});

describe("payu", () => {
  const credentials = { merchantKey: "gtKFFx", salt: "salt123" };
  const fields: Record<string, string> = { mihpayid: "403993715", txnid: "T-55", status: "success", amount: "250.50", key: "gtKFFx", productinfo: "Shoes", firstname: "Asha", email: "asha@example.com", udf1: "u1", mode: "UPI" };
  const sign = (values: Record<string, string>) => createHash("sha512").update(`salt123|${values.status}||||||||||${values.udf1}|${values.email}|${values.firstname}|${values.productinfo}|${values.amount}|${values.txnid}|${values.key}`).digest("hex");

  it("verifies the reverse hash for form and JSON bodies", async () => {
    const all = { ...fields, hash: sign(fields) };
    for (const body of [new URLSearchParams(all).toString(), JSON.stringify(all)]) {
      await GATEWAYS.PAYU.verify(request(body), credentials);
      expect(parseOne(GATEWAYS.PAYU, request(body)).payment).toMatchObject({ gatewayPaymentId: "403993715", orderRef: "T-55", amountMinor: "25050" });
    }
  });
  it("rejects a changed amount or status", async () => {
    const hash = sign(fields);
    await expectRejected(GATEWAYS.PAYU, request(JSON.stringify({ ...fields, amount: "1.00", hash })), credentials);
    await expectRejected(GATEWAYS.PAYU, request(JSON.stringify({ ...fields, status: "failure", hash })), credentials);
  });
});

describe("phonepe", () => {
  const credentials = { username: "merchant", password: "pw12345" };
  const authorization = createHash("sha256").update("merchant:pw12345").digest("hex");
  const body = JSON.stringify({ event: "checkout.order.completed", payload: { orderId: "OMO1", merchantId: "M", merchantOrderId: "MO-1", state: "COMPLETED", amount: 10000, paymentDetails: [{ paymentMode: "UPI_QR", transactionId: "OM12334", timestamp: 1724866793837, amount: 10000, state: "COMPLETED" }] } });
  it("authenticates and normalises orders and refunds", async () => {
    await GATEWAYS.PHONEPE.verify(request(body, { authorization }), credentials);
    await expectRejected(GATEWAYS.PHONEPE, request(body, { authorization: "0".repeat(64) }), credentials);
    expect(parseOne(GATEWAYS.PHONEPE, request(body)).payment).toMatchObject({ gatewayPaymentId: "MO-1", gatewayOrderId: "OMO1", amountMinor: "10000" });
    const refund = JSON.stringify({ event: "pg.refund.completed", payload: { merchantId: "M", merchantRefundId: "MR-1", originalMerchantOrderId: "MO-1", amount: 5000, state: "COMPLETED", timestamp: 1724866793837, refundId: "OMR1" } });
    expect(parseOne(GATEWAYS.PHONEPE, request(refund)).refund).toMatchObject({ gatewayRefundId: "OMR1", gatewayPaymentId: "MO-1", status: "PROCESSED" });
  });
});

describe("adyen", () => {
  // Not a credential: 7E57 stands for TEST. The payload is the example from Adyen's documentation, and its signature with this
  // key was computed with openssl, not with PaySync. Adyen's own key and signature for the same payload are published here:
  // https://docs.adyen.com/development-resources/webhooks/secure-webhooks/verify-hmac-signatures/
  const hmacKey = "7E57".repeat(16);
  const item = {
    additionalData: { hmacSignature: "Gi+sxkZ936fzgCTMXAMEOBzj8Vu5El3nx628xxXraT4=" }, amount: { value: 1130, currency: "EUR" }, pspReference: "7914073381342284",
    eventCode: "AUTHORISATION", eventDate: "2019-05-06T17:15:34.121+02:00", merchantAccountCode: "TestMerchant", merchantReference: "TestPayment-1407325143704", paymentMethod: "visa", success: "true",
  };
  const wrap = (...items: object[]) => JSON.stringify({ live: "false", notificationItems: items.map((entry) => ({ NotificationRequestItem: entry })) });

  it("signs the published payload as openssl does", async () => {
    expect(adyenSigningString({ ...item, originalReference: null } as Parameters<typeof adyenSigningString>[0])).toBe("7914073381342284::TestMerchant:TestPayment-1407325143704:1130:EUR:AUTHORISATION:true");
    await GATEWAYS.ADYEN.verify(request(wrap(item)), { hmacKey });
  });
  it("rejects a batch when any item is forged", async () => {
    await expectRejected(GATEWAYS.ADYEN, request(wrap(item, { ...item, amount: { value: 1, currency: "EUR" } })), { hmacKey });
  });
  it("honours the merchant's capture mode", () => {
    expect(parseOne(GATEWAYS.ADYEN, request(wrap(item)), { captureMode: "automatic" }).payment?.status).toBe("CAPTURED");
    expect(parseOne(GATEWAYS.ADYEN, request(wrap(item)), { captureMode: "manual" }).payment?.status).toBe("AUTHORIZED");
  });
  it("links modifications to the original payment", () => {
    const refund = { ...item, eventCode: "REFUND", pspReference: "R-1", originalReference: "7914073381342284" };
    expect(parseOne(GATEWAYS.ADYEN, request(wrap(refund))).refund).toMatchObject({ gatewayRefundId: "R-1", gatewayPaymentId: "7914073381342284" });
  });
});

it("reports missing and invalid credential fields", () => {
  expect(validateCredentials("ADYEN", { hmacKey: "xyz", captureMode: "sometimes" }).errors).toHaveProperty("captureMode");
  expect(validateCredentials("RAZORPAY", {}).errors).toHaveProperty("webhookSecret");
  expect(validateCredentials("STRIPE", { webhookSecret: "whsec_x", unknown: "dropped" })).toEqual({ credentials: { webhookSecret: "whsec_x" }, errors: {} });
});

describe("API sync", () => {
  const from = new Date("2026-12-20T00:00:00Z");
  const to = new Date("2026-12-26T09:00:00Z");
  const collect = async <T>(items: AsyncIterable<T>) => { const all: T[] = []; for await (const item of items) all.push(item); return all; };
  function stub(reply: (url: URL, init: RequestInit) => unknown) {
    const calls: Array<{ url: URL; headers: Record<string, string>; body: { filters: Record<string, string>; pagination: { cursor: string | null } } & Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      const url = new URL(input);
      calls.push({ url, headers: init.headers as Record<string, string>, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : null });
      const result = reply(url, init);
      return result instanceof Response ? result : Response.json(result);
    });
    return calls;
  }
  afterEach(() => { vi.unstubAllGlobals(); });

  it("reads Razorpay refunds page by page and waits when told to slow down", async () => {
    const refund = (id: number, status: string) => ({ id: `rfnd_${id}`, entity: "refund", amount: 88_800, currency: "INR", payment_id: "pay_1", status, created_at: 1_594_982_363 });
    let refused = false;
    const calls = stub((url) => {
      if (!refused) { refused = true; return new Response("", { status: 429, headers: { "retry-after": "0" } }); }
      return { items: url.searchParams.get("skip") === "0" ? Array.from({ length: 100 }, (_, i) => refund(i, "processed")) : [refund(100, "pending"), refund(101, "failed")] };
    });
    const refunds = await collect(GATEWAYS.RAZORPAY.sync!.refunds!({ credentials: { keyId: "k", keySecret: "s" }, live: false, from, to, reports: [] }));
    expect(refunds).toHaveLength(102);
    expect(refunds[0]).toEqual({ gatewayRefundId: "rfnd_0", gatewayPaymentId: "pay_1", status: "PROCESSED", amountMinor: "88800", currency: "INR", occurredAt: "2020-07-17T10:39:23.000Z" });
    expect(refunds.slice(-2).map((item) => item.status)).toEqual(["PENDING", "FAILED"]);
    expect(calls).toHaveLength(3);
  });
  it("reads Stripe refunds against the payment intent the webhook uses", async () => {
    stub(() => ({ has_more: false, data: [{ id: "re_1", object: "refund", amount: 1000, charge: "ch_1", created: seconds, currency: "usd", payment_intent: "pi_1", status: "succeeded" }] }));
    const [refund] = await collect(GATEWAYS.STRIPE.sync!.refunds!({ credentials: { secretKey: "rk" }, live: false, from, to, reports: [] }));
    expect(refund).toMatchObject({ gatewayRefundId: "re_1", gatewayPaymentId: "pi_1", status: "PROCESSED", amountMinor: "1000", currency: "USD" });
  });

  // Shapes from Cashfree's reconciliation API pages.
  const cashfreeEvent = (type: string, amount: number, sale: string, over: object = {}) => ({ event_details: { event_id: `${type}-1`, event_type: type, event_amount: amount, event_settlement_amount: amount, event_currency: "INR", event_status: "SUCCESS", sale_type: sale, event_service_charge: 0, event_service_tax: 0, ...over } });
  const cashfreeRequest = { credentials: { clientId: "id", clientSecret: "s" }, live: true, from, to, reports: [] };
  it("reads Cashfree payments with fees, following the cursor", async () => {
    const row = (id: number, status = "SUCCESS") => ({ ...cashfreeEvent("PAYMENT", 4000, "CREDIT"), order_details: { order_id: `order_${id}` }, payment_details: { cf_payment_id: String(id), payment_amount: 4000, payment_currency: "INR", payment_group: "UPI", payment_time: "2025-09-11T14:45:20+05:30", status, payment_service_charge: 40, payment_service_tax: 7.2, charges_currency: "INR" } });
    const calls = stub((_url, init) => (JSON.parse(init.body as string).pagination.cursor
      ? { cursor: "end", data: [row(2, "FAILED"), { ...cashfreeEvent("REFUND", 200, "DEBIT"), payment_details: { cf_payment_id: "1" } }] }
      : { cursor: "next", data: Array.from({ length: 1000 }, () => row(1)) }));
    const payments = await collect(GATEWAYS.CASHFREE.sync!.payments!(cashfreeRequest));
    expect(payments).toHaveLength(1001);
    expect(payments[0]).toEqual({ gatewayPaymentId: "1", gatewayOrderId: "order_1", orderRef: "order_1", status: "CAPTURED", amountMinor: "400000", currency: "INR", method: "UPI", feeMinor: "4000", taxMinor: "720", occurredAt: "2025-09-11T09:15:20.000Z" });
    expect(payments.at(-1)?.status).toBe("FAILED");
    expect(calls.map((call) => [call.url.href, call.body.pagination.cursor])).toEqual([["https://api.cashfree.com/pg/recon", null], ["https://api.cashfree.com/pg/recon", "next"]]);
    expect(calls[0]!.body.filters).toEqual({ start_date: "2026-12-20T00:00:00Z", end_date: "2026-12-26T09:00:00Z" });
  });
  it("reads Cashfree refunds under the ID the webhook uses", async () => {
    // The refund object of Cashfree's "Get all refunds for an order" page.
    const refund = { cf_refund_id: 11325632, refund_id: "refund_sampleorder0413", order_id: "order/1", cf_payment_id: 789727431, refund_amount: 2.0, refund_currency: "INR", refund_status: "SUCCESS", created_at: "2022-02-28T12:54:25+05:30", processed_at: "2022-02-28T13:04:27+05:30" };
    const event = { ...cashfreeEvent("REFUND", 2, "DEBIT"), order_details: { order_id: "order/1" } };
    const calls = stub((url) => (url.pathname === "/pg/recon" ? { cursor: null, data: [event, event, { ...event, event_details: { ...event.event_details, event_type: "PAYMENT" }, order_details: { order_id: "order_2" } }] } : [refund, { ...refund, cf_refund_id: 2, refund_status: "PENDING_APPROVAL", processed_at: null }]));
    const refunds = await collect(GATEWAYS.CASHFREE.sync!.refunds!(cashfreeRequest));
    expect(refunds[0]).toEqual({ gatewayRefundId: "11325632", gatewayPaymentId: "789727431", status: "PROCESSED", amountMinor: "200", currency: "INR", occurredAt: "2022-02-28T07:34:27.000Z" });
    expect(refunds.map((item) => item.status)).toEqual(["PROCESSED", "PENDING"]);
    expect(calls.map(({ url }) => url.pathname)).toEqual(["/pg/recon", "/pg/orders/order%2F1/refunds"]);
  });
  it("groups Cashfree settlement entries and takes direction from the sale type", async () => {
    const settlement_details = { cf_settlement_id: "1639775422", settlement_utr: "PGI45406", settlement_date: "2026-01-16T18:33:51+05:30", amount_settled: null };
    stub(() => ({ cursor: null, data: [
      { ...cashfreeEvent("PAYMENT", 1000, "CREDIT", { event_service_charge: 20, event_service_tax: 3.6 }), payment_details: { cf_payment_id: "11" }, settlement_details, refund_details: [{ refund_id: null }] },
      { ...cashfreeEvent("REFUND", 200, "DEBIT"), payment_details: { cf_payment_id: "11" }, settlement_details, refund_details: [{ refund_id: "R-9" }] },
      { ...cashfreeEvent("DISPUTE", 50, "DEBIT"), payment_details: { cf_payment_id: "11" }, settlement_details, refund_details: [] },
    ] }));
    expect(await collect(GATEWAYS.CASHFREE.sync!.settlements!(cashfreeRequest))).toEqual([{
      settlement: { gatewaySettlementId: "1639775422", currency: "INR", utr: "PGI45406", settledAt: "2026-01-16T13:03:51.000Z", reportedNetMinor: null },
      items: [
        { kind: "PAYMENT", gatewayRef: "11", gatewayPaymentId: "11", amountMinor: "100000", feeMinor: "2000", taxMinor: "360" },
        { kind: "REFUND", gatewayRef: "R-9", gatewayPaymentId: "11", amountMinor: "-20000", feeMinor: "0", taxMinor: "0" },
        { kind: "CHARGEBACK", gatewayRef: "DISPUTE-1", gatewayPaymentId: "11", amountMinor: "-5000", feeMinor: "0", taxMinor: "0" },
      ],
    }]);
  });

  // The figures of the sample on PayU's settlement range page.
  const payuSettlement = (transaction: object[]) => ({ status: 0, result: { page: 1, size: 1, totalCount: 1, data: [{ settlementId: "12127298202508260245", settlementCompletedDate: "2025-08-26 02:51:22.000000", settlementAmount: "1479.82", merchantId: 12_127_298, utrNumber: "523871332950", transaction }] } });
  const capture = { action: "capture", payuId: "24868774786", requestId: "18044765028", transactionAmount: "2480.0", merchantNetAmount: "2467.13", totalProcessingFee: "10.91000", totalServiceTax: "1.96000", transactionCurrency: "INR", settlementCurrency: "INR" };
  const payuRequest = { credentials: { merchantKey: "mkey", salt: "salt" }, live: false, from, to, reports: [] };
  it("reads PayU settlements in windows of three days, and the entries add up to the payout", async () => {
    const calls = stub((url) => (url.searchParams.get("dateFrom") === "2026-12-20" ? payuSettlement([capture, { action: "ADJ_debit", payuId: "ADJ_2574282", transactionAmount: "987.31", transactionCurrency: "INR", settlementCurrency: "INR" }]) : { status: 1, message: "No data found", result: "No data found" }));
    const [report, ...others] = await collect(GATEWAYS.PAYU.sync!.settlements!(payuRequest));
    expect(others).toEqual([]);
    expect(report!.settlement).toEqual({ gatewaySettlementId: "12127298202508260245", currency: "INR", reportedNetMinor: "147982", utr: "523871332950", settledAt: "2025-08-25T21:21:22.000Z" });
    expect(report!.items.reduce((sum, item) => sum + BigInt(item.amountMinor) - BigInt(item.feeMinor) - BigInt(item.taxMinor), 0n)).toBe(147_982n);
    expect(report!.items[0]).toMatchObject({ kind: "PAYMENT", gatewayRef: "24868774786", gatewayPaymentId: "24868774786" });
    expect(calls.map(({ url }) => [url.searchParams.get("dateFrom"), url.searchParams.get("dateTo")])).toEqual([["2026-12-20", "2026-12-22"], ["2026-12-23", "2026-12-25"], ["2026-12-26", "2026-12-26"]]);
    const { date, authorization } = calls[0]!.headers;
    expect(authorization).toBe(`hmac username="mkey", algorithm="sha512", headers="date", signature="${createHash("sha512").update(`|${date}|salt`).digest("hex")}"`);
  });
  it("stops rather than guess the direction of an unknown PayU entry", async () => {
    stub(() => payuSettlement([{ ...capture, action: "mystery" }]));
    await expect(collect(GATEWAYS.PAYU.sync!.settlements!(payuRequest))).rejects.toThrow(/cannot read \(mystery\)/);
  });
  it("finds PayU refunds through settlements, then reads each one's details", async () => {
    // The nested reply of PayU's check_action_status page.
    const entry = (request_id: string, action: string, status: string) => ({ mihpayid: "24868774786", request_id, amt: "10.00", action, status });
    const calls = stub((url) => (url.hostname === "test.payu.in" && url.pathname.endsWith("postservice")
      ? { status: 1, msg: "ok", transaction_details: { "24868774786": { "131278418": entry("131278418", "capture", "SUCCESS"), "131278422": entry("131278422", "refund", "success"), "131278423": entry("131278423", "refund", "QUEUED") } } }
      : url.searchParams.get("dateFrom") === "2026-12-20" ? payuSettlement([capture, { ...capture, action: "refund", transactionAmount: "10.0", requestId: "131278422" }]) : { status: 1, message: "No data found", result: "No data found" }));
    expect(await collect(GATEWAYS.PAYU.sync!.refunds!(payuRequest))).toEqual([
      { gatewayRefundId: "131278422", gatewayPaymentId: "24868774786", status: "PROCESSED", amountMinor: "1000", currency: "INR", occurredAt: "2025-08-25T21:21:22.000Z" },
      { gatewayRefundId: "131278423", gatewayPaymentId: "24868774786", status: "PENDING", amountMinor: "1000", currency: "INR", occurredAt: "2025-08-25T21:21:22.000Z" },
    ]);
    const posted = calls.filter(({ body }) => body);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.body).toEqual({ key: "mkey", command: "check_action_status", var1: "24868774786", var2: "payuid", hash: createHash("sha512").update("mkey|check_action_status|24868774786|salt").digest("hex") });
  });

  it("takes PayPal records from the Payments API and only their IDs from the search", async () => {
    const request = { credentials: { clientId: "id", clientSecret: "s" }, live: false, from: new Date("2026-11-20T00:00:00Z"), to, reports: [] };
    const row = (transaction_id: string, transaction_event_code: string) => ({ transaction_info: { transaction_id, transaction_event_code, transaction_amount: { currency_code: "USD", value: "-999.00" } } });
    const calls = stub((url) => {
      if (url.pathname === "/v1/oauth2/token") return { access_token: "token" };
      if (url.pathname === "/v1/reporting/transactions") return url.searchParams.get("start_date")!.startsWith("2026-11-20") ? { total_pages: 1, transaction_details: [row("CAP1", "T0006"), row("CAP1", "T0006"), row("GONE", "T0000"), row("REF1", "T1107"), row("W1", "T0400")] } : { total_pages: 0, transaction_details: [] };
      if (url.pathname.endsWith("/captures/CAP1")) return { id: "CAP1", status: "PARTIALLY_REFUNDED", amount: { currency_code: "USD", value: "100.00" }, invoice_id: "A-1", create_time: "2026-11-21T20:55:19Z", seller_receivable_breakdown: { paypal_fee: { currency_code: "USD", value: "3.98" } }, supplementary_data: { related_ids: { order_id: "ORD1" } } };
      if (url.pathname.endsWith("/refunds/REF1")) return { id: "REF1", status: "COMPLETED", amount: { currency_code: "USD", value: "10.99" }, create_time: "2026-11-22T23:24:19Z", links: [{ rel: "up", href: "https://api-m.paypal.com/v2/payments/captures/CAP1" }] };
      return new Response("{}", { status: 404 });
    });
    expect(await collect(GATEWAYS.PAYPAL.sync!.payments!(request))).toEqual([
      { gatewayPaymentId: "CAP1", gatewayOrderId: "ORD1", orderRef: "A-1", status: "CAPTURED", amountMinor: "10000", currency: "USD", method: "paypal", feeMinor: "398", taxMinor: "0", occurredAt: "2026-11-21T20:55:19.000Z" },
    ]);
    // 36 days need two searches of at most 31.
    expect(calls.filter(({ url }) => url.pathname === "/v1/reporting/transactions").map(({ url }) => url.searchParams.get("end_date"))).toEqual(["2026-12-21T00:00:00.000Z", "2026-12-26T09:00:00.000Z"]);
    expect(await collect(GATEWAYS.PAYPAL.sync!.refunds!(request))).toEqual([{ gatewayRefundId: "REF1", gatewayPaymentId: "CAP1", status: "PROCESSED", amountMinor: "1099", currency: "USD", occurredAt: "2026-11-22T23:24:19.000Z" }]);
  });

  describe("Adyen settlement reports", () => {
    // Column names and figures from the sample on Adyen's settlement details report page.
    const header = "Company Account,Merchant Account,Psp Reference,Merchant Reference,Payment Method,Creation Date,TimeZone,Type,Modification Reference,Gross Currency,Gross Debit (GC),Gross Credit (GC),Exchange Rate,Net Currency,Net Debit (NC),Net Credit (NC),Commission (NC),Markup (NC),Scheme Fees (NC),Interchange (NC),Payment Method Variant,Modification Merchant Reference,Batch Number";
    const line = (psp: string, type: string, modification: string, money: string) => `Co,Shop,${psp},A-1,visa,2026-12-20 10:00:00,CET,${type},${modification},${money},visa,,12`;
    const csv = [header,
      line("PSP1", "Settled", "MOD1", "GBP,,5.00,1,GBP,,4.88,,0.04,0.01,0.07"),
      line("PSP2", "Refunded", "MOD2", "GBP,2.00,,1,GBP,2.10,,0.10,,,"),
      line("PSP3", "Settled", "MOD3", "USD,,5.00,0.8,GBP,,3.90,,0.03,0.01,0.06"),
      line("", "Fee", "Transaction Fees December", ",,,,GBP,0.50,,,,,"),
      line("", "MerchantPayout", "TX123456XT batch 12", ",,,,GBP,6.18,,,,,"),
    ].join("\n");
    const name = "settlement_detail_report_batch_12.csv";
    const report = { name, url: `https://ca-test.adyen.com/reports/download/MerchantAccount/Shop/${name}`, availableAt: "2026-12-21T04:00:00.000Z" };
    const adyenRequest = { credentials: { reportUser: "report@Company.Co", reportPassword: "pw" }, live: false, from, to };

    it("reads entries that add up to the payout", async () => {
      const calls = stub(() => new Response(csv));
      const [settlement, ...others] = await collect(GATEWAYS.ADYEN.sync!.settlements!({ ...adyenRequest, reports: [report, { ...report, name: "payments_accounting_report.csv" }] }));
      expect(others).toEqual([]);
      expect(settlement!.settlement).toEqual({ gatewaySettlementId: "Shop:12:GBP", currency: "GBP", reportedNetMinor: "618", utr: "TX123456XT", settledAt: "2026-12-21T04:00:00.000Z" });
      expect(settlement!.items.map(({ kind, gatewayPaymentId, amountMinor, feeMinor }) => [kind, gatewayPaymentId, amountMinor, feeMinor])).toEqual([["PAYMENT", "PSP1", "500", "12"], ["REFUND", "PSP2", "-200", "10"], ["PAYMENT", "PSP3", "400", "10"], ["ADJUSTMENT", null, "-50", "0"]]);
      expect(settlement!.items.reduce((sum, item) => sum + BigInt(item.amountMinor) - BigInt(item.feeMinor), 0n)).toBe(618n);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from("report@Company.Co:pw").toString("base64")}`);
    });
    it("stops when the fees do not explain the net amount", async () => {
      stub(() => new Response(csv.replace("4.88", "4.80")));
      await expect(collect(GATEWAYS.ADYEN.sync!.settlements!({ ...adyenRequest, reports: [report] }))).rejects.toThrow(/do not add up on line 2/);
    });
    it("never sends the password anywhere but Adyen", async () => {
      const notification = (reason: string) => request(JSON.stringify({ live: "false", notificationItems: [{ NotificationRequestItem: { eventCode: "REPORT_AVAILABLE", success: "true", eventDate: "2026-12-21T05:00:00+01:00", merchantAccountCode: "Shop", pspReference: name, merchantReference: "", amount: { value: 0, currency: "EUR" }, reason } }] }));
      expect(parseOne(GATEWAYS.ADYEN, notification(report.url)).report).toEqual({ name, url: report.url });
      const calls = stub(() => new Response(csv));
      for (const url of [`https://evil.example/${name}`, `https://ca-test.adyen.com.evil.example/${name}`, `http://ca-test.adyen.com/${name}`, `https://ca-test.adyen.com:8443/${name}`, "https://ca-test.adyen.com/other.csv", "not a url"]) {
        expect(parseOne(GATEWAYS.ADYEN, notification(url)).report).toBeUndefined();
        expect(await collect(GATEWAYS.ADYEN.sync!.settlements!({ ...adyenRequest, reports: [{ ...report, url }] }))).toEqual([]);
      }
      expect(calls).toEqual([]);
    });
  });

  it("offers no sync where the provider's API does not support a safe one", () => {
    expect(Object.entries(GATEWAYS).filter(([, adapter]) => !adapter.sync).map(([id]) => id).sort()).toEqual(["PHONEPE"]);
  });
});
