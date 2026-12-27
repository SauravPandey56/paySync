import { z } from "zod";
import { sha256Hex } from "../crypto.js";
import type { NormalizedEvent, NormalizedPayment, NormalizedRefund, NormalizedSettlement, NormalizedSettlementItem } from "../events.js";

export class SignatureError extends Error {}
export class PayloadError extends Error {}
export class GatewayApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export interface WebhookRequest {
  rawBody: Buffer;
  headers: Record<string, string | undefined>;
  now: Date;
}

export interface CredentialField {
  key: string;
  label: string;
  help: string;
  secret: boolean;
  required: boolean;
  options?: string[];
}

export type Credentials = Record<string, string>;

export interface SettlementReport {
  settlement: NormalizedSettlement;
  items: NormalizedSettlementItem[];
}

/** A report the provider announced by webhook. */
export interface AvailableReport { name: string; url: string; availableAt: string }
export interface SyncRequest { credentials: Credentials; live: boolean; from: Date; to: Date; reports: AvailableReport[] }

export interface GatewayAdapter {
  label: string;
  docsUrl: string;
  credentialFields: CredentialField[];
  /** False when the provider authenticates the sender but does not sign the body. */
  signsBody: boolean;
  /** Throws SignatureError unless the request is authentic. */
  verify(request: WebhookRequest, credentials: Credentials): void | Promise<void>;
  parse(request: WebhookRequest, credentials: Credentials): NormalizedEvent[];
  checkCredentials?(credentials: Credentials, live: boolean): Promise<void>;
  /** What the provider's API can be asked for. Absent when PaySync has no sync for it. */
  sync?: {
    /** Credential fields the API needs. */
    needs: string[];
    payments?(request: SyncRequest): AsyncIterable<NormalizedPayment>;
    refunds?(request: SyncRequest): AsyncIterable<NormalizedRefund>;
    settlements?(request: SyncRequest): AsyncIterable<SettlementReport>;
  };
}

export function parseJson<T extends z.ZodType>(rawBody: Buffer, schema: T): z.infer<T> {
  let json: unknown;
  try {
    json = JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw new PayloadError("Body is not valid JSON");
  }
  return validate(json, schema);
}

export function validate<T extends z.ZodType>(value: unknown, schema: T): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new PayloadError(`Unexpected payload at "${issue?.path.join(".")}": ${issue?.message}`);
  }
  return result.data;
}

export const text = z.string().nullish().transform((value) => value || null);
export const idText = z.union([z.string(), z.number()]).transform(String);
export const wholeNumber = z.number().int().nonnegative();
/**
 * A decimal amount sent as a JSON number or string. String(number) returns the
 * shortest text that round-trips, so the digits the provider sent are recovered.
 */
export const decimalText = z.union([z.string(), z.number()]).transform(String);

export const fromUnix = (seconds: number) => new Date(seconds * 1000).toISOString();

export function toIso(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new PayloadError(`"${value}" is not a timestamp`);
  return date.toISOString();
}

/** Event id for providers that send none, built from signed fields so retries collapse. */
export const derivedId = (...parts: Array<string | null | undefined>) => sha256Hex(parts.map((part) => part ?? "").join("|"));

const MAX_WAIT_SECONDS = 30;

/** Calls a provider API. When the provider says it is too busy, waits as asked, up to three times. */
export async function apiRequest<T extends z.ZodType>(url: string, headers: Record<string, string>, schema: T, body?: object | URLSearchParams): Promise<z.infer<T>> {
  let response: Response;
  for (let attempt = 1; ; attempt += 1) {
    try {
      response = await fetch(url, {
        headers: { ...headers, ...(body && !(body instanceof URLSearchParams) && { "content-type": "application/json" }) }, redirect: "error", signal: AbortSignal.timeout(20_000),
        ...(body && { method: "POST", body: body instanceof URLSearchParams ? body : JSON.stringify(body) }),
      });
    } catch {
      throw new GatewayApiError("The gateway API could not be reached");
    }
    if (response.status !== 429 || attempt > 3) break;
    const asked = Number(response.headers.get("retry-after") ?? response.headers.get("x-ratelimit-retry") ?? 2 ** attempt);
    await new Promise((resolve) => setTimeout(resolve, Math.min(Number.isFinite(asked) ? Math.max(asked, 0) : MAX_WAIT_SECONDS, MAX_WAIT_SECONDS) * 1000));
  }
  if (response.status === 401 || response.status === 403) throw new GatewayApiError("The gateway rejected these API credentials");
  if (!response.ok) throw new GatewayApiError(`The gateway API returned HTTP ${response.status}`, response.status);
  const result = schema.safeParse(await response.json());
  if (!result.success) throw new GatewayApiError("The gateway API returned an unexpected response");
  return result.data;
}

export const apiGet = <T extends z.ZodType>(url: string, headers: Record<string, string>, schema: T) => apiRequest(url, headers, schema);

/** Downloads a report file, stopping at `maxBytes`. */
export async function downloadText(url: string, headers: Record<string, string>, maxBytes: number): Promise<string> {
  const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(120_000) }).catch(() => { throw new GatewayApiError("The report could not be downloaded"); });
  if (response.status === 401 || response.status === 403) throw new GatewayApiError("The gateway rejected the report credentials");
  if (!response.ok || !response.body) throw new GatewayApiError(`The report download returned HTTP ${response.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new GatewayApiError(`The report is larger than ${Math.floor(maxBytes / 1_048_576)} MB. Import it from a file`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const basicAuth = (user: string, password: string) => ({
  authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`,
});
