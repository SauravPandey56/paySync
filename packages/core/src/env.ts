import { z } from "zod";

const flag = z.enum(["true", "false"]).default("false").transform((value) => value === "true");
const optional = z.string().optional().transform((value) => value || undefined);
const isRawKey = (value: string) => /^[A-Za-z0-9+/]{43}=$/.test(value);
const WRAPPED_BY = { aws: "aws-kms:", vault: "vault:v" } as const;
const key32 = z.string().refine((value) => isRawKey(value) || Object.values(WRAPPED_BY).some((prefix) => value.startsWith(prefix)), "must be 32 bytes, base64 encoded, or a key wrapped by the KMS");
const keyList = z.string().default("").transform((value) => value.split(",").filter(Boolean)).pipe(z.array(key32));

type Fail = (path: string, message: string) => void;
const failing = (ctx: { addIssue(issue: { code: "custom"; path: string[]; message: string }): void }): Fail => (path, message) => ctx.addIssue({ code: "custom", path: [path], message });

const kms = {
  KMS_PROVIDER: z.enum(["none", "aws", "vault"]).default("none"),
  /** The key-encryption key: an AWS key ARN, or the name of a Vault transit key. */
  KMS_KEY_ID: optional,
  AWS_REGION: optional,
  VAULT_ADDR: optional,
  VAULT_TOKEN: optional,
};
export type KmsSettings = z.infer<z.ZodObject<typeof kms>>;

function checkKms(env: KmsSettings & { NODE_ENV?: string }, fail: Fail) {
  if (env.KMS_PROVIDER === "none") return;
  const needs = ["KMS_KEY_ID", ...(env.KMS_PROVIDER === "aws" ? ["AWS_REGION"] : ["VAULT_ADDR", "VAULT_TOKEN"])] as Array<keyof KmsSettings>;
  for (const name of needs) if (!env[name]) fail(name, `is required when KMS_PROVIDER is ${env.KMS_PROVIDER}`);
  if (env.VAULT_ADDR && !URL.canParse(env.VAULT_ADDR)) fail("VAULT_ADDR", "must be a URL");
  else if (env.NODE_ENV === "production" && env.VAULT_ADDR && !env.VAULT_ADDR.startsWith("https://")) fail("VAULT_ADDR", "must be https in production");
}

/** With a KMS, the keys in use must be wrapped by it. Previous ones may be plain, so an existing key can be retired. */
function checkKeys(provider: KmsSettings["KMS_PROVIDER"], name: string, current: string, previous: string[], fail: Fail) {
  const accepted = (value: string) => provider !== "none" && value.startsWith(WRAPPED_BY[provider]);
  if (provider === "none" ? !isRawKey(current) : !accepted(current)) fail(name, provider === "none" ? "is wrapped, but KMS_PROVIDER is not set" : "must be wrapped by the KMS. Make one with wrap-key");
  if (previous.some((value) => !isRawKey(value) && !accepted(value))) fail(`${name}S_PREVIOUS`, "contains a key wrapped by another service");
}

const shared = {
  ...kms,
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error", "silent"]).default("info"),
  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  REDIS_URL: z.string().min(1),
  QUEUE_PREFIX: z.string().min(1).default("paysync"),
  APP_URL: z.url(),
  ENCRYPTION_KEY: key32,
  ENCRYPTION_KEYS_PREVIOUS: keyList,
  SMTP_URL: optional,
  EMAIL_FROM: z.string().default("PaySync <no-reply@paysync.local>"),
  SENTRY_DSN: optional,
  ALLOW_PRIVATE_DESTINATIONS: flag,
};

function checkShared(env: KmsSettings & { NODE_ENV: string; ALLOW_PRIVATE_DESTINATIONS: boolean; APP_URL: string; SMTP_URL: string | undefined; EMAIL_FROM: string; ENCRYPTION_KEY: string; ENCRYPTION_KEYS_PREVIOUS: string[] }, fail: Fail) {
  checkKms(env, fail);
  checkKeys(env.KMS_PROVIDER, "ENCRYPTION_KEY", env.ENCRYPTION_KEY, env.ENCRYPTION_KEYS_PREVIOUS, fail);
  if (env.NODE_ENV !== "production") return;
  if (env.ALLOW_PRIVATE_DESTINATIONS) fail("ALLOW_PRIVATE_DESTINATIONS", "disables SSRF protection and is refused in production");
  if (!env.APP_URL.startsWith("https://")) fail("APP_URL", "must be https in production");
  if (env.EMAIL_FROM.includes("@paysync.local")) fail("EMAIL_FROM", "must be an address your mail provider accepts");
  if (!env.SMTP_URL) fail("SMTP_URL", "is required in production for account recovery and invitations");
}

/** The worker never handles passwords or billing, so it neither needs nor is given those secrets. */
const workerSchema = z.object({
  ...shared,
  WORKER_PORT: z.coerce.number().int().default(4101),
  RETRY_BASE_MS: z.coerce.number().int().min(10).default(30_000),
}).superRefine((env, ctx) => checkShared(env, failing(ctx)));

const apiSchema = z.object({
  ...shared,
  INGEST_URL: z.url(),
  PORT: z.coerce.number().int().default(4100),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  PASSWORD_PEPPER: key32,
  PASSWORD_PEPPERS_PREVIOUS: keyList,
  ADMIN_PANEL_PATH: z.string().regex(/^\/[a-z0-9-]{8,}$/, "must be / followed by at least 8 of a-z, 0-9 or -"),
  STRIPE_BILLING_SECRET_KEY: optional,
  STRIPE_BILLING_WEBHOOK_SECRET: optional,
  STRIPE_PRICE_STARTER: optional,
  STRIPE_PRICE_GROWTH: optional,
  STRIPE_PRICE_BUSINESS: optional,
  RAZORPAY_BILLING_KEY_ID: optional,
  RAZORPAY_BILLING_KEY_SECRET: optional,
  RAZORPAY_BILLING_WEBHOOK_SECRET: optional,
  RAZORPAY_PLAN_STARTER: optional,
  RAZORPAY_PLAN_GROWTH: optional,
  RAZORPAY_PLAN_BUSINESS: optional,
}).superRefine((env, ctx) => {
  const fail = failing(ctx);
  checkShared(env, fail);
  checkKeys(env.KMS_PROVIDER, "PASSWORD_PEPPER", env.PASSWORD_PEPPER, env.PASSWORD_PEPPERS_PREVIOUS, fail);
  if ([env.ENCRYPTION_KEY, ...env.ENCRYPTION_KEYS_PREVIOUS].includes(env.PASSWORD_PEPPER)) fail("PASSWORD_PEPPER", "must differ from the encryption keys");
  if (env.STRIPE_BILLING_SECRET_KEY && !env.STRIPE_BILLING_WEBHOOK_SECRET) fail("STRIPE_BILLING_WEBHOOK_SECRET", "is required when Stripe billing is enabled");
  if (env.RAZORPAY_BILLING_KEY_ID && !(env.RAZORPAY_BILLING_KEY_SECRET && env.RAZORPAY_BILLING_WEBHOOK_SECRET)) {
    fail("RAZORPAY_BILLING_WEBHOOK_SECRET", "and RAZORPAY_BILLING_KEY_SECRET are required when Razorpay billing is enabled");
  }
  if (env.NODE_ENV === "production" && !env.INGEST_URL.startsWith("https://")) fail("INGEST_URL", "must be https in production");
});

export type Env = z.infer<typeof apiSchema>;
export type WorkerEnv = z.infer<typeof workerSchema>;

/** Reports variable names and reasons only, never values. */
function load<T extends z.ZodType>(schema: T, source: NodeJS.ProcessEnv): z.infer<T> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`);
  throw new Error(`Invalid environment configuration:\n${problems.join("\n")}`);
}

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): Env => load(apiSchema, source);
/** Only the KMS settings, for making a wrapped key before there is a full configuration. */
export const loadKmsEnv = (source: NodeJS.ProcessEnv = process.env): KmsSettings => load(z.object({ ...kms, NODE_ENV: shared.NODE_ENV }).superRefine((env, ctx) => checkKms(env, failing(ctx))), source);
export const loadWorkerEnv = (source: NodeJS.ProcessEnv = process.env): WorkerEnv => load(workerSchema, source);
