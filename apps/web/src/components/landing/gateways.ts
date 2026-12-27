export type Channel = "webhook" | "api" | "report" | "file";
const NAMES: Record<Channel, string> = { webhook: "Webhook", api: "API", report: "Report fetch", file: "File" };

/** How each gateway's records reach PaySync, as its adapter does it today. Keep in step with docs/gateway-integrations.md. */
export const GATEWAYS: ReadonlyArray<{ name: string; verified: string; payments: Channel[]; refunds: Channel[]; settlements: Channel[] }> = [
  { name: "Razorpay", verified: "HMAC of the body", payments: ["webhook", "api", "file"], refunds: ["webhook", "api", "file"], settlements: ["webhook", "api", "file"] },
  { name: "Stripe", verified: "HMAC with timestamp", payments: ["webhook", "api", "file"], refunds: ["webhook", "api", "file"], settlements: ["webhook", "api", "file"] },
  { name: "Cashfree", verified: "HMAC with timestamp", payments: ["webhook", "api", "file"], refunds: ["webhook", "api", "file"], settlements: ["webhook", "api", "file"] },
  { name: "PayPal", verified: "Certificate signature", payments: ["webhook", "api", "file"], refunds: ["webhook", "api", "file"], settlements: ["file"] },
  { name: "PayU", verified: "Reverse hash", payments: ["webhook", "file"], refunds: ["api", "file"], settlements: ["api", "file"] },
  { name: "PhonePe", verified: "Shared credentials", payments: ["webhook", "file"], refunds: ["webhook", "file"], settlements: ["file"] },
  { name: "Adyen", verified: "HMAC per item", payments: ["webhook", "file"], refunds: ["webhook", "file"], settlements: ["report", "file"] },
];

/** "Webhook, API or file" */
export function say(channels: Channel[]): string {
  const names = channels.map((channel) => NAMES[channel]);
  const last = names.pop()!;
  return names.length > 0 ? `${names.join(", ")} or ${last.toLowerCase()}` : last;
}
