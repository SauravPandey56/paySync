import { GATEWAYS, type Credentials } from "@paysync/core";
import type { Provider } from "@paysync/database";

/** SANDBOX_RAZORPAY_KEY_ID and so on: the credential fields of each gateway, read from .env.sandbox. */
export function sandboxCredentials(provider: Provider): Credentials {
  const entries = GATEWAYS[provider].credentialFields.map(({ key }) => [key, process.env[`SANDBOX_${provider}_${key.replace(/[A-Z]/g, "_$&").toUpperCase()}`] ?? ""] as const);
  return Object.fromEntries(entries.filter(([, value]) => value));
}

// These providers use the same address for both modes, so the key alone decides whether money moves.
const { secretKey } = sandboxCredentials("STRIPE");
const { keyId } = sandboxCredentials("RAZORPAY");
if (secretKey && !/^(sk|rk)_test_/.test(secretKey)) throw new Error("SANDBOX_STRIPE_SECRET_KEY is not a test key. Nothing was sent");
if (keyId && !keyId.startsWith("rzp_test_")) throw new Error("SANDBOX_RAZORPAY_KEY_ID is not a test key. Nothing was sent");

/** The Stripe API, for what the test buyer does. PaySync itself never creates payments. */
export async function stripeApi<T = { id: string }>(method: "GET" | "POST" | "DELETE", path: string, form?: Record<string, string>): Promise<T> {
  const response = await fetch(`https://api.stripe.com/v1${path}`, { method, headers: { authorization: `Bearer ${secretKey}` }, ...(form && { body: new URLSearchParams(form) }) });
  const body = await response.json() as T & { error?: { message: string } };
  if (!response.ok) throw new Error(`Stripe ${method} ${path.split("?")[0]}: ${body.error?.message ?? response.status}`);
  return body;
}
