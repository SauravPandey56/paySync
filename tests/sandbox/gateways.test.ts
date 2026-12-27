import { randomUUID } from "node:crypto";
import { GATEWAYS, type NormalizedPayment, type NormalizedRefund } from "@paysync/core";
import type { Provider } from "@paysync/database";
import { describe, expect, it } from "vitest";
import { sandboxCredentials, stripeApi } from "./keys.js";

const DAY = 86_400_000;
const request = (provider: Provider) => ({ credentials: sandboxCredentials(provider), live: false, from: new Date(Date.now() - 7 * DAY), to: new Date(Date.now() + 60_000), reports: [] });
async function all<T>(rows: AsyncIterable<T> | undefined): Promise<T[]> {
  const found: T[] = [];
  if (rows) for await (const row of rows) found.push(row);
  return found;
}

// Adyen is left out: its reports are only reachable through a webhook. See docs/sandbox-testing.md.
describe.each((Object.keys(GATEWAYS) as Provider[]).filter((provider) => GATEWAYS[provider].sync && provider !== "ADYEN"))("%s sandbox", (provider) => {
  const { sync, checkCredentials } = GATEWAYS[provider];
  const credentials = sandboxCredentials(provider);
  const ready = sync!.needs.every((field) => credentials[field]);

  it.skipIf(!ready || !checkCredentials)("accepts the credentials and refuses altered ones", async () => {
    await checkCredentials!(credentials, false);
    const secret = sync!.needs.at(-1)!;
    await expect(checkCredentials!({ ...credentials, [secret]: `${credentials[secret]!.slice(0, -4)}zzzz` }, false)).rejects.toThrow();
  });

  it.skipIf(!ready)("reads the last seven days in the documented format", async () => {
    const [payments, refunds, settlements] = await Promise.all([all(sync!.payments?.(request(provider))), all(sync!.refunds?.(request(provider))), all(sync!.settlements?.(request(provider)))]);
    // Compare these with the provider's dashboard. Zero proves only that the request was accepted.
    console.info(`${provider}: ${payments.length} payments, ${refunds.length} refunds, ${settlements.length} settlements`);
    for (const { amountMinor, currency } of [...payments, ...refunds]) {
      expect(BigInt(amountMinor)).toBeGreaterThan(0n);
      expect(currency).toMatch(/^[A-Z]{3}$/);
    }
    for (const rows of [payments.map((row) => row.gatewayPaymentId), refunds.map((row) => row.gatewayRefundId)]) expect(new Set(rows).size).toBe(rows.length);
  });
});

describe("Stripe sandbox payment", () => {
  it.skipIf(!sandboxCredentials("STRIPE").secretKey)("gives a payment and its refund the same IDs and amounts by webhook event and by API", async () => {
    const orderRef = `sandbox-${randomUUID()}`;
    const { id } = await stripeApi("POST", "/payment_intents", { amount: "12999", currency: "usd", payment_method: "pm_card_visa", confirm: "true", "automatic_payment_methods[enabled]": "true", "automatic_payment_methods[allow_redirects]": "never", "metadata[order_ref]": orderRef });
    const refund = await stripeApi("POST", "/refunds", { payment_intent: id, amount: "2999" });

    interface Listed { data: Array<{ data: { object: { id: string } } }> }
    const event = async (type: string, objectId: string) => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const { data } = await stripeApi<Listed>("GET", `/events?type=${type}&limit=50`);
        const found = data.find((row) => row.data.object.id === objectId);
        if (found) return GATEWAYS.STRIPE.parse({ rawBody: Buffer.from(JSON.stringify(found)), headers: {}, now: new Date() }, {})[0]!;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      throw new Error(`No ${type} event`);
    };
    const paid = await event("payment_intent.succeeded", id);
    const refunded = await event("refund.created", refund.id);
    expect(paid).toMatchObject({ eventType: "payment.captured", payment: { gatewayPaymentId: id, orderRef, amountMinor: "12999", currency: "USD" } });
    expect(refunded.refund).toMatchObject({ gatewayRefundId: refund.id, gatewayPaymentId: id, amountMinor: "2999", currency: "USD" });

    const { sync } = GATEWAYS.STRIPE;
    const same = ({ occurredAt: _, method: _method, ...row }: NormalizedPayment) => row;
    const payment = (await all(sync!.payments!(request("STRIPE")))).find((row) => row.gatewayPaymentId === id);
    expect(same(payment!)).toEqual(same(paid.payment!));
    const synced = (await all(sync!.refunds!(request("STRIPE")))).find((row) => row.gatewayRefundId === refund.id) as NormalizedRefund;
    expect(synced).toMatchObject({ gatewayPaymentId: id, amountMinor: "2999", status: "PROCESSED" });
  });
});
