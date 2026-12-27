import type { DecryptCommandOutput, EncryptCommandOutput } from "@aws-sdk/client-kms";
import { z } from "zod";
import type { KmsSettings } from "./env.js";

/**
 * Envelope encryption: a key-encryption key that never leaves the external service wraps the
 * keys PaySync works with. Only wrapped keys are configured; they are unwrapped into memory at start.
 */
export interface KeyManager {
  wrap(key: Buffer): Promise<string>;
  unwrap(wrapped: string): Promise<Buffer>;
}

/** Authenticated by the service with every wrapped key, so one made for something else is refused. */
const PURPOSE = "paysync";
const AWS_PREFIX = "aws-kms:";

const unavailable = (service: string, reason: unknown) => new Error(`${service} refused or could not be reached (${reason instanceof Error ? reason.name : String(reason)})`);

async function awsKms({ KMS_KEY_ID: KeyId, AWS_REGION: region }: KmsSettings): Promise<KeyManager> {
  // Loaded only when used. Credentials come from the usual AWS chain, ideally the server's role.
  const { DecryptCommand, EncryptCommand, KMSClient } = await import("@aws-sdk/client-kms");
  const client = new KMSClient({ ...(region && { region }) });
  const EncryptionContext = { purpose: PURPOSE };
  return {
    async wrap(key) {
      const { CiphertextBlob }: EncryptCommandOutput = await client.send(new EncryptCommand({ KeyId, Plaintext: key, EncryptionContext })).catch((error: unknown) => { throw unavailable("AWS KMS", error); });
      return AWS_PREFIX + Buffer.from(CiphertextBlob!).toString("base64");
    },
    async unwrap(wrapped) {
      const CiphertextBlob = Buffer.from(wrapped.slice(AWS_PREFIX.length), "base64");
      const { Plaintext }: DecryptCommandOutput = await client.send(new DecryptCommand({ KeyId, CiphertextBlob, EncryptionContext })).catch((error: unknown) => { throw unavailable("AWS KMS", error); });
      return Buffer.from(Plaintext!);
    },
  };
}

function vaultTransit({ KMS_KEY_ID, VAULT_ADDR, VAULT_TOKEN }: KmsSettings): KeyManager {
  const associated_data = Buffer.from(PURPOSE).toString("base64");
  async function call(operation: "encrypt" | "decrypt", body: object): Promise<unknown> {
    const response = await fetch(new URL(`/v1/transit/${operation}/${encodeURIComponent(KMS_KEY_ID!)}`, VAULT_ADDR), {
      method: "POST", headers: { "x-vault-token": VAULT_TOKEN!, "content-type": "application/json" }, body: JSON.stringify({ ...body, associated_data }), redirect: "error", signal: AbortSignal.timeout(10_000),
    }).catch((error: unknown) => { throw unavailable("Vault", error); });
    if (!response.ok) throw unavailable("Vault", `HTTP ${response.status}`);
    return response.json();
  }
  return {
    wrap: async (key) => z.object({ data: z.object({ ciphertext: z.string() }) }).parse(await call("encrypt", { plaintext: key.toString("base64") })).data.ciphertext,
    unwrap: async (ciphertext) => Buffer.from(z.object({ data: z.object({ plaintext: z.string() }) }).parse(await call("decrypt", { ciphertext })).data.plaintext, "base64"),
  };
}

/** To support another service, add its adapter here and its name and key prefix in env.ts. */
export async function createKeyManager(settings: KmsSettings): Promise<KeyManager | null> {
  switch (settings.KMS_PROVIDER) {
    case "none": return null;
    case "aws": return awsKms(settings);
    case "vault": return vaultTransit(settings);
  }
}

type KeyVariables = KmsSettings & { ENCRYPTION_KEY: string; ENCRYPTION_KEYS_PREVIOUS: string[]; PASSWORD_PEPPER?: string; PASSWORD_PEPPERS_PREVIOUS?: string[] };

/** Replaces each wrapped key with the key itself, in memory only. Without a KMS, nothing changes. */
export async function unwrapKeys<T extends KeyVariables>(env: T, manager?: KeyManager | null): Promise<T> {
  const kms = manager ?? (await createKeyManager(env));
  if (!kms) return env;
  const open = async (value: string) => {
    if (!isWrapped(value)) return value;
    const key = await kms.unwrap(value);
    if (key.length !== 32) throw new Error("The key management service returned a key that is not 32 bytes");
    return key.toString("base64");
  };
  const all = (values: string[]) => Promise.all(values.map(open));
  const opened = {
    ...env, ENCRYPTION_KEY: await open(env.ENCRYPTION_KEY), ENCRYPTION_KEYS_PREVIOUS: await all(env.ENCRYPTION_KEYS_PREVIOUS),
    ...(env.PASSWORD_PEPPER && { PASSWORD_PEPPER: await open(env.PASSWORD_PEPPER), PASSWORD_PEPPERS_PREVIOUS: await all(env.PASSWORD_PEPPERS_PREVIOUS ?? []) }),
  };
  if (opened.PASSWORD_PEPPER && [opened.ENCRYPTION_KEY, ...opened.ENCRYPTION_KEYS_PREVIOUS].includes(opened.PASSWORD_PEPPER)) throw new Error("PASSWORD_PEPPER must differ from the encryption keys");
  return opened;
}

export const isWrapped = (value: string) => value.startsWith(AWS_PREFIX) || value.startsWith("vault:v");
