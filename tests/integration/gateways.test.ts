import { createHash, createHmac, createSign, generateKeyPairSync, type X509Certificate } from "node:crypto";
import { crc32 } from "node:zlib";
import { adyenSigningString, createPaypalAdapter, GATEWAYS } from "@paysync/core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createHarness, until, type Harness } from "./harness.js";

// Fixtures from public documentation, signed with test keys. They prove PaySync's path, not a live account.
type Hook = { body: string; headers?: Record<string, string> };
interface Fixture {
  provider: string; credentials: Record<string, string>; sign(body: string): Hook;
  payment: string; refund?: string; expected: { id: string; orderRef: string | null; amountMinor: number; currency: string }; refundedMinor?: number;
}
const hmac = (key: string | Buffer, value: string, encoding: "hex" | "base64") => createHmac("sha256", key).update(value).digest(encoding);
const now = new Date();
const seconds = Math.floor(now.getTime() / 1000);

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
// Stands in for the certificate PaySync would download from PayPal.
const certificate = { publicKey: rsa.publicKey, validFrom: "2020-01-01T00:00:00Z", validTo: "2100-01-01T00:00:00Z" } as unknown as X509Certificate;
const downloadingPaypal = GATEWAYS.PAYPAL;

const adyenKey = "AB".repeat(32);
const adyen = (over: object) => {
  const item = { amount: { value: 1130, currency: "EUR" }, pspReference: "PSP-1", originalReference: null, merchantAccountCode: "Shop", merchantReference: "ORD-AD", eventCode: "AUTHORISATION", eventDate: now.toISOString(), paymentMethod: "visa", success: "true", ...over };
  const hmacSignature = hmac(Buffer.from(adyenKey, "hex"), adyenSigningString(item as Parameters<typeof adyenSigningString>[0]), "base64");
  return JSON.stringify({ live: "false", notificationItems: [{ NotificationRequestItem: { ...item, additionalData: { hmacSignature } } }] });
};
const stripe = (id: string, type: string, object: object) => JSON.stringify({ id, type, created: seconds, data: { object } });
const cashfree = (type: string, data: string) => `{"data":${data},"event_time":"${now.toISOString()}","type":"${type}"}`;
const paypal = (id: string, event_type: string, resource: object) => JSON.stringify({ id, event_type, create_time: now.toISOString(), resource });
const payu: Record<string, string> = { mihpayid: "4039", txnid: "ORD-PU", status: "success", amount: "1299.00", key: "mkey", productinfo: "Shoes", firstname: "Asha", email: "asha@example.com", mode: "UPI" };

const FIXTURES: Fixture[] = [
  {
    provider: "RAZORPAY", credentials: { webhookSecret: "s" }, expected: { id: "pay_1", orderRef: "ORD-RZ", amountMinor: 129_900, currency: "INR" }, refundedMinor: 5000,
    sign: (body) => ({ body, headers: { "x-razorpay-signature": hmac("s", body, "hex") } }),
    payment: JSON.stringify({ event: "payment.captured", created_at: seconds, payload: { payment: { entity: { id: "pay_1", amount: 129_900, currency: "INR", status: "captured", order_id: "order_1", method: "upi", notes: { order_ref: "ORD-RZ" }, created_at: seconds } } } }),
    refund: JSON.stringify({ event: "refund.processed", created_at: seconds, payload: { refund: { entity: { id: "rfnd_1", payment_id: "pay_1", amount: 5000, currency: "INR", created_at: seconds } } } }),
  },
  {
    provider: "STRIPE", credentials: { webhookSecret: "whsec_t" }, expected: { id: "pi_1", orderRef: "ORD-ST", amountMinor: 2500, currency: "USD" }, refundedMinor: 700,
    sign: (body) => ({ body, headers: { "stripe-signature": `t=${seconds},v1=${hmac("whsec_t", `${seconds}.${body}`, "hex")}` } }),
    payment: stripe("evt_1", "payment_intent.succeeded", { id: "pi_1", amount: 2500, amount_received: 2500, currency: "usd", metadata: { order_id: "ORD-ST" } }),
    refund: stripe("evt_2", "refund.updated", { id: "re_1", amount: 700, currency: "usd", status: "succeeded", payment_intent: "pi_1", charge: "ch_1" }),
  },
  {
    provider: "CASHFREE", credentials: { clientSecret: "cf" }, expected: { id: "145", orderRef: "ORD-CF", amountMinor: 17_050, currency: "INR" }, refundedMinor: 250,
    sign: (body) => ({ body, headers: { "x-webhook-timestamp": "1617695238078", "x-webhook-signature": hmac("cf", `1617695238078${body}`, "base64") } }),
    payment: cashfree("PAYMENT_SUCCESS_WEBHOOK", `{"order":{"order_id":"ORD-CF"},"payment":{"cf_payment_id":145,"payment_status":"SUCCESS","payment_amount":170.50,"payment_currency":"INR","payment_group":"upi"}}`),
    refund: cashfree("REFUND_STATUS_WEBHOOK", `{"refund":{"cf_refund_id":11,"cf_payment_id":145,"refund_amount":2.50,"refund_currency":"INR","refund_status":"SUCCESS"}}`),
  },
  {
    provider: "PAYPAL", credentials: { webhookId: "WH" }, expected: { id: "CAP1", orderRef: "ORD-PP", amountMinor: 50_000, currency: "USD" }, refundedMinor: 1000,
    sign: (body) => ({
      body,
      headers: {
        "paypal-transmission-id": "t-1", "paypal-transmission-time": "2026-10-01T09:59:01Z", "paypal-cert-url": "https://api.paypal.com/v1/notifications/certs/CERT-1",
        "paypal-transmission-sig": createSign("SHA256").update(`t-1|2026-10-01T09:59:01Z|WH|${crc32(Buffer.from(body))}`).sign(rsa.privateKey, "base64"),
      },
    }),
    payment: paypal("WH-1", "PAYMENT.CAPTURE.COMPLETED", { id: "CAP1", amount: { value: "500.00", currency_code: "USD" }, invoice_id: "ORD-PP" }),
    refund: paypal("WH-2", "PAYMENT.CAPTURE.REFUNDED", { id: "REF1", amount: { value: "10.00", currency_code: "USD" }, links: [{ rel: "up", href: "https://api.paypal.com/v2/payments/captures/CAP1" }] }),
  },
  {
    // PayU refund webhooks are not supported, so there is nothing to send for them.
    provider: "PAYU", credentials: { merchantKey: "mkey", salt: "salt" }, expected: { id: "4039", orderRef: "ORD-PU", amountMinor: 129_900, currency: "INR" },
    sign: (body) => {
      const fields = Object.fromEntries(new URLSearchParams(body));
      const hash = createHash("sha512").update(`salt|${fields.status}|||||||||||${fields.email}|${fields.firstname}|${fields.productinfo}|${fields.amount}|${fields.txnid}|${fields.key}`).digest("hex");
      return { body: `${body}&hash=${hash}`, headers: { "content-type": "application/x-www-form-urlencoded" } };
    },
    payment: new URLSearchParams(payu).toString(),
  },
  {
    provider: "PHONEPE", credentials: { username: "u", password: "p" }, expected: { id: "ORD-PH", orderRef: "ORD-PH", amountMinor: 10_000, currency: "INR" }, refundedMinor: 5000,
    sign: (body) => ({ body, headers: { authorization: createHash("sha256").update("u:p").digest("hex") } }),
    payment: JSON.stringify({ event: "checkout.order.completed", payload: { orderId: "OMO1", merchantOrderId: "ORD-PH", state: "COMPLETED", amount: 10_000, paymentDetails: [{ paymentMode: "UPI_QR", timestamp: now.getTime() }] } }),
    refund: JSON.stringify({ event: "pg.refund.completed", payload: { merchantRefundId: "MR-1", originalMerchantOrderId: "ORD-PH", amount: 5000, state: "COMPLETED", timestamp: now.getTime(), refundId: "OMR1" } }),
  },
  {
    provider: "ADYEN", credentials: { hmacKey: adyenKey, captureMode: "automatic" }, expected: { id: "PSP-1", orderRef: "ORD-AD", amountMinor: 1130, currency: "EUR" }, refundedMinor: 130,
    sign: (body) => ({ body }), payment: adyen({}), refund: adyen({ eventCode: "REFUND", pspReference: "PSP-2", originalReference: "PSP-1", amount: { value: 130, currency: "EUR" } }),
  },
];

let app: Harness;
beforeAll(async () => {
  GATEWAYS.PAYPAL = createPaypalAdapter(async () => certificate);
  app = await createHarness({ worker: true });
});
afterAll(async () => { GATEWAYS.PAYPAL = downloadingPaypal; await app.close(); });

it("covers every gateway in the registry", () => {
  expect(FIXTURES.map((fixture) => fixture.provider).sort()).toEqual(Object.keys(GATEWAYS).sort());
});

it.each(FIXTURES)("$provider reaches the merchant's server", async ({ provider, credentials, sign, payment, refund, expected, refundedMinor }) => {
  const client = app.client();
  const { storeId } = await client.setUp(provider);
  const connected = await client.post("/gateways", { provider, storeId, name: provider, mode: "TEST", credentials });
  expect(connected.status).toBe(201);
  const connectionId = connected.body.id as string;
  const url = `${app.base}${new URL(connected.body.webhookUrl as string).pathname}`;
  const merchant = await app.merchant();
  const { secret } = await client.addEndpoint(merchant.url);
  const send = ({ body, headers }: Hook) => fetch(url, { method: "POST", body, headers: { "content-type": "application/json", ...headers } });

  // PhonePe does not sign the body, so there the forgery is a wrong Authorization header.
  const signed = sign(payment);
  const forged = provider === "PHONEPE" ? { body: payment, headers: { authorization: "0".repeat(64) } } : { ...signed, body: signed.body.replace(expected.orderRef!, "FORGED") };
  expect((await send(forged)).status).toBe(401);
  expect(await app.db.webhookEvent.count({ where: { connectionId } })).toBe(0);

  const accepted = await send(signed);
  expect([accepted.status, await accepted.text()]).toEqual([200, provider === "ADYEN" ? "[accepted]" : '{"received":true,"duplicate":false}']);
  expect((await send(signed)).status).toBe(200);
  const [hook] = await until(() => merchant.received.length > 0 && merchant.received, "the payment");
  expect(hook!.body).toMatchObject({ type: "payment.captured", gateway: provider.toLowerCase(), data: { payment: { ...expected, status: "captured" } } });
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(String(hook!.headers["paysync-signature"]))!;
  expect(v1).toBe(hmac(secret, `${t}.${hook!.raw}`, "hex"));

  if (refund) {
    expect((await send(sign(refund))).status).toBe(200);
    await until(() => merchant.received.length === 2, "the refund");
    expect(merchant.received[1]!.body).toMatchObject({ type: "refund.processed", data: { refund: { paymentId: expected.id, amountMinor: refundedMinor, currency: expected.currency } } });
  }
  expect(merchant.received).toHaveLength(refund ? 2 : 1);
  expect(await app.db.payment.findMany({ where: { connectionId } })).toMatchObject([{
    gatewayPaymentId: expected.id, status: "CAPTURED", amountMinor: BigInt(expected.amountMinor), currency: expected.currency, refundedMinor: BigInt(refundedMinor ?? 0),
  }]);
});
