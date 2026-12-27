import { createTransport } from "nodemailer";
import type { Env } from "./env.js";

export type SendMail = (message: { to: string; subject: string; text: string }) => Promise<boolean>;

const RETRY_DELAYS_MS = [1000, 4000];

/**
 * Any provider that offers SMTP works, which is all of the usual ones. Messages are plain text, so
 * names and other input cannot add markup. Resolves false when email is not configured, which is
 * only allowed outside production.
 */
export function createMailer(env: Pick<Env, "SMTP_URL" | "EMAIL_FROM" | "NODE_ENV">, retryDelays = RETRY_DELAYS_MS): SendMail {
  if (!env.SMTP_URL) return async () => false;
  // Reset links must not cross the internet readable, so production insists on TLS. A setting in SMTP_URL overrides this.
  const transport = createTransport({ url: env.SMTP_URL, requireTLS: env.NODE_ENV === "production", connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 15_000 });
  return async (message) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await transport.sendMail({ from: env.EMAIL_FROM, ...message });
        return true;
      } catch (error) {
        // SMTP uses 5xx for a final refusal, such as an address that does not exist.
        const final = ((error as { responseCode?: number }).responseCode ?? 0) >= 500;
        const delay = retryDelays[attempt];
        if (final || delay === undefined) throw error;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  };
}
