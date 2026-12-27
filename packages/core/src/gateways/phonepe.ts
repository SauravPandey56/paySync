import { z } from "zod";
import { safeEqual, sha256Hex } from "../crypto.js";
import { derivedId, parseJson, PayloadError, SignatureError, text, wholeNumber, type GatewayAdapter } from "./types.js";

const schema = z.object({
  event: z.string(),
  payload: z.object({
    orderId: text, merchantOrderId: text, originalMerchantOrderId: text, merchantRefundId: text, refundId: text,
    state: z.string(), amount: wholeNumber, timestamp: z.number().nullish(),
    paymentDetails: z.array(z.object({ paymentMode: text, timestamp: z.number().nullish() })).nullish(),
  }),
});

export const phonepe: GatewayAdapter = {
  label: "PhonePe",
  docsUrl: "https://developer.phonepe.com/payment-gateway/website-integration/standard-checkout/api-integration/api-reference/webhook",
  signsBody: false,
  credentialFields: [
    { key: "username", label: "Webhook username", help: "The username you set on the PhonePe webhook.", secret: false, required: true },
    { key: "password", label: "Webhook password", help: "The password you set on the PhonePe webhook.", secret: true, required: true },
  ],
  verify({ headers }, credentials) {
    const expected = sha256Hex(`${credentials.username}:${credentials.password}`);
    const received = headers.authorization?.replace(/^SHA256\s+/i, "").toLowerCase();
    if (!received || !safeEqual(received, expected)) throw new SignatureError("PhonePe Authorization header does not match");
  },
  parse({ rawBody, now }) {
    const { event, payload } = parseJson(rawBody, schema);
    const last = payload.paymentDetails?.at(-1);
    const millis = payload.timestamp ?? last?.timestamp;
    const occurredAt = (millis ? new Date(millis) : now).toISOString();
    const base = { providerEventType: event, occurredAt };
    // PhonePe documents payload.state as the only field to trust for the outcome.
    const completed = payload.state === "COMPLETED";
    if (!completed && payload.state !== "FAILED") return [{ ...base, gatewayEventId: derivedId(rawBody.toString("utf8")), eventType: "other" }];
    if (event.startsWith("checkout.order.")) {
      if (!payload.merchantOrderId) throw new PayloadError("PhonePe order event has no merchantOrderId");
      return [{
        ...base,
        gatewayEventId: derivedId(event, payload.merchantOrderId, payload.state),
        eventType: completed ? "payment.captured" : "payment.failed",
        payment: {
          // Refund events reference the merchant order id only, so it identifies the payment.
          gatewayPaymentId: payload.merchantOrderId, gatewayOrderId: payload.orderId, orderRef: payload.merchantOrderId,
          status: completed ? "CAPTURED" : "FAILED", amountMinor: String(payload.amount), currency: "INR",
          method: last?.paymentMode ?? null, feeMinor: null, taxMinor: null, occurredAt,
        },
      }];
    }
    if (event.startsWith("pg.refund.")) {
      const refundId = payload.refundId ?? payload.merchantRefundId;
      if (!refundId) throw new PayloadError("PhonePe refund event has no refundId");
      return [{
        ...base,
        gatewayEventId: derivedId(event, refundId, payload.state),
        eventType: completed ? "refund.processed" : "refund.failed",
        refund: {
          gatewayRefundId: refundId, gatewayPaymentId: payload.originalMerchantOrderId, status: completed ? "PROCESSED" : "FAILED",
          amountMinor: String(payload.amount), currency: "INR", occurredAt,
        },
      }];
    }
    return [{ ...base, gatewayEventId: derivedId(rawBody.toString("utf8")), eventType: "other" }];
  },
};
