import { hmacSha256 } from "./crypto.js";

/** `t=<unix>,v1=<hex>`, one v1 per active secret so merchants can rotate without downtime. */
export function signDelivery(body: string, secrets: string[], timestamp = Math.floor(Date.now() / 1000)): string {
  const signatures = secrets.map((secret) => `v1=${hmacSha256(secret, `${timestamp}.${body}`).toString("hex")}`);
  return [`t=${timestamp}`, ...signatures].join(",");
}
