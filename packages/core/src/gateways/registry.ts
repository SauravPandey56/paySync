import type { Provider } from "@paysync/database";
import { adyen } from "./adyen.js";
import { cashfree } from "./cashfree.js";
import { paypal } from "./paypal.js";
import { payu } from "./payu.js";
import { phonepe } from "./phonepe.js";
import { razorpay } from "./razorpay.js";
import { stripe } from "./stripe.js";
import type { Credentials, GatewayAdapter } from "./types.js";

export const GATEWAYS: Record<Provider, GatewayAdapter> = {
  RAZORPAY: razorpay,
  STRIPE: stripe,
  CASHFREE: cashfree,
  PAYPAL: paypal,
  PAYU: payu,
  PHONEPE: phonepe,
  ADYEN: adyen,
};

/** Returns the accepted credentials, or a message for each invalid field. */
export function validateCredentials(provider: Provider, input: Record<string, string>): { credentials: Credentials; errors: Record<string, string> } {
  const credentials: Credentials = {};
  const errors: Record<string, string> = {};
  for (const field of GATEWAYS[provider].credentialFields) {
    const value = input[field.key]?.trim() ?? "";
    if (!value) {
      if (field.required) errors[field.key] = `${field.label} is required`;
    } else if (field.options && !field.options.includes(value)) {
      errors[field.key] = `${field.label} must be one of ${field.options.join(", ")}`;
    } else {
      credentials[field.key] = value;
    }
  }
  if (provider === "ADYEN" && credentials.hmacKey && !/^([0-9a-f]{2}){32}$/i.test(credentials.hmacKey)) errors.hmacKey = "HMAC key must be 64 hex characters";
  return { credentials, errors };
}
