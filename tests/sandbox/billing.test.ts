import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, type TestClient } from "../integration/harness.js";
import { sandboxCredentials, stripeApi } from "./keys.js";

const DAY = 86_400;
const { secretKey } = sandboxCredentials("STRIPE");
const { keyId, keySecret } = sandboxCredentials("RAZORPAY");
const WEBHOOK_SECRET = "whsec_sandbox_test";

describe.skipIf(!secretKey)("Stripe billing in a sandbox", () => {
  let app: Harness;
  let client: TestClient;
  let clock: { id: string; status: string; frozen_time: number };
  let customer: string;
  const started = Math.floor(Date.now() / 1000) - 60;
  const prices: Record<string, string> = {};

  beforeAll(async () => {
    for (const [plan, amount] of [["STARTER", "1900"], ["GROWTH", "4900"]] as const) prices[plan] = (await stripeApi("POST", "/prices", { currency: "usd", unit_amount: amount, "recurring[interval]": "month", "product_data[name]": `PaySync sandbox ${plan.toLowerCase()}` })).id;
    app = await createHarness({ env: { STRIPE_BILLING_SECRET_KEY: secretKey!, STRIPE_BILLING_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_PRICE_STARTER: prices.STARTER!, STRIPE_PRICE_GROWTH: prices.GROWTH! } });
    client = app.client();
  });
  afterAll(async () => {
    // Also deletes the customer and the subscription.
    if (clock) await stripeApi("DELETE", `/test_helpers/test_clocks/${clock.id}`);
    await app?.close();
  });

  /** Sends Stripe's own events to PaySync, twice each. Only the signature is made here, because Stripe cannot reach this computer. */
  async function receive() {
    interface Listed { data: Array<{ id: string; data: { object: { customer?: string } } }> }
    const { data } = await stripeApi<Listed>("GET", `/events?limit=100&created[gte]=${started}`);
    let waiting = data.filter((event) => event.data.object.customer === customer).reverse();
    for (let round = 0; waiting.length > 0; round += 1) {
      if (round === 5) throw new Error("PaySync kept refusing an event");
      const refused: typeof waiting = [];
      for (const event of waiting) {
        const body = JSON.stringify(event);
        const at = Math.floor(Date.now() / 1000);
        const signature = `t=${at},v1=${createHmac("sha256", WEBHOOK_SECRET).update(`${at}.${body}`).digest("hex")}`;
        for (let i = 0; i < 2; i += 1) {
          const { status } = await fetch(`${app.base}/billing-webhooks/stripe`, { method: "POST", body, headers: { "content-type": "application/json", "stripe-signature": signature } });
          if (status !== 200 && !refused.includes(event)) refused.push(event);
        }
      }
      waiting = refused;
    }
  }
  /** Repeats until Stripe has published the events that lead to the expected state. */
  async function becomes(expected: object) {
    await expect.poll(async () => { await receive(); return (await client.get("/billing")).body; }, { timeout: 60_000, interval: 2000 }).toMatchObject(expected);
    return (await client.get("/billing")).body;
  }
  async function advance(days: number) {
    clock = await stripeApi("POST", `/test_helpers/test_clocks/${clock.id}/advance`, { frozen_time: String(clock.frozen_time + days * DAY) });
    while (clock.status === "advancing") {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      clock = await stripeApi("GET", `/test_helpers/test_clocks/${clock.id}`);
    }
    expect(clock.status).toBe("ready");
  }
  async function useCard(card: string) {
    const { id } = await stripeApi("POST", `/payment_methods/${card}/attach`, { customer });
    await stripeApi("POST", `/customers/${customer}`, { "invoice_settings[default_payment_method]": id });
  }

  it("follows a subscription from checkout to renewal, failure and cancellation", async () => {
    const { workspaceId } = await client.setUp();
    const checkout = await client.post("/billing/checkout", { plan: "starter", provider: "STRIPE" });
    expect(new URL(checkout.body.url).hostname).toBe("checkout.stripe.com");
    expect((await client.get("/billing")).body.plan).toBe("free");

    // What the checkout page would create, on a clock that can be moved.
    clock = await stripeApi("POST", "/test_helpers/test_clocks", { frozen_time: String(Math.floor(Date.now() / 1000)) });
    customer = (await stripeApi("POST", "/customers", { test_clock: clock.id })).id;
    await useCard("pm_card_visa");
    const { id: subscription } = await stripeApi("POST", "/subscriptions", { customer, "items[0][price]": prices.STARTER!, "metadata[tenant_id]": workspaceId });
    const first = await becomes({ plan: "starter", status: "ACTIVE", invoices: [{ status: "paid", amountMinor: 1900, currency: "USD" }] });

    expect((await client.post("/billing/checkout", { plan: "growth", provider: "STRIPE" })).body).toEqual({ url: null });
    await becomes({ plan: "growth", status: "ACTIVE" });

    await advance(32);
    const renewed = await becomes({ plan: "growth", status: "ACTIVE", invoices: [{ status: "paid" }, { status: "paid" }] });
    expect(Date.parse(renewed.currentPeriodEnd)).toBeGreaterThan(Date.parse(first.currentPeriodEnd));

    await useCard("pm_card_chargeCustomerFail");
    await advance(32);
    await becomes({ status: "PAST_DUE" });

    expect((await client.post("/billing/cancel")).body).toEqual({ cancelAtPeriodEnd: true });
    await stripeApi("DELETE", `/subscriptions/${subscription}`);
    await becomes({ status: "CANCELED" });
  }, 300_000);
});

describe.skipIf(!keyId || !keySecret)("Razorpay billing in test mode", () => {
  it("creates a subscription that waits for the buyer, and does not change the plan", async () => {
    const response = await fetch("https://api.razorpay.com/v1/plans", {
      method: "POST", headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}` },
      body: JSON.stringify({ period: "monthly", interval: 1, item: { name: "PaySync sandbox starter", amount: 49900, currency: "INR" } }),
    });
    expect(response.status).toBe(200);
    const app = await createHarness({ env: { RAZORPAY_BILLING_KEY_ID: keyId!, RAZORPAY_BILLING_KEY_SECRET: keySecret!, RAZORPAY_BILLING_WEBHOOK_SECRET: "unused", RAZORPAY_PLAN_STARTER: (await response.json() as { id: string }).id } });
    try {
      const client = app.client();
      await client.setUp();
      const checkout = await client.post("/billing/checkout", { plan: "starter", provider: "RAZORPAY" });
      expect(new URL(checkout.body.url).protocol).toBe("https:");
      expect((await client.get("/billing")).body).toMatchObject({ plan: "free", provider: null });
    } finally {
      await app.close();
    }
  }, 60_000);
});
