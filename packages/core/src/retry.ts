export type FailureClass =
  | "NETWORK" | "TIMEOUT" | "SERVER_ERROR" | "RATE_LIMITED"
  | "AUTH_FAILED" | "INVALID_DESTINATION" | "INVALID_PAYLOAD" | "REJECTED";

const RETRYABLE: readonly FailureClass[] = ["NETWORK", "TIMEOUT", "SERVER_ERROR", "RATE_LIMITED"];
export const isRetryable = (failure: FailureClass) => RETRYABLE.includes(failure);

/** Null means the merchant accepted the event. */
export function classifyStatus(status: number): FailureClass | null {
  if (status >= 200 && status < 300) return null;
  if (status >= 300 && status < 400) return "INVALID_DESTINATION";
  if (status === 401 || status === 403) return "AUTH_FAILED";
  if (status === 404 || status === 405 || status === 410) return "INVALID_DESTINATION";
  if (status === 408 || status === 425) return "TIMEOUT";
  if (status === 429) return "RATE_LIMITED";
  if (status === 400 || status === 413 || status === 415 || status === 422) return "INVALID_PAYLOAD";
  return status >= 500 ? "SERVER_ERROR" : "REJECTED";
}

const MAX_DELAY_MS = 6 * 3_600_000;

/** Retry-After as seconds or an HTTP date, capped so an endpoint cannot park a delivery forever. */
export function parseRetryAfter(value: string | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_DELAY_MS) : null;
}

/** Exponential backoff with 20% jitter. `attempt` is the attempt that just failed, from 1. */
export function retryDelayMs(attempt: number, baseMs: number, retryAfterMs: number | null = null, random = Math.random): number {
  const backoff = Math.min(baseMs * 2 ** (attempt - 1), MAX_DELAY_MS);
  const jittered = Math.round(backoff * (0.8 + random() * 0.4));
  return Math.max(jittered, retryAfterMs ?? 0);
}

export const CIRCUIT_FAILURE_THRESHOLD = 10;
export const CIRCUIT_OPEN_MS = 5 * 60_000;
