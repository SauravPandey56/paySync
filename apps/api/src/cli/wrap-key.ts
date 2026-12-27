import { randomBytes } from "node:crypto";
import { text } from "node:stream/consumers";
import { createKeyManager, loadKmsEnv } from "@paysync/core";

/**
 * Makes a new key, wraps it with the KMS and prints only the wrapped form, for ENCRYPTION_KEY or
 * PASSWORD_PEPPER. With --stdin it wraps an existing key instead, so a pepper can move into the KMS unchanged.
 */
const kms = await createKeyManager(loadKmsEnv());
if (!kms) {
  console.error("Set KMS_PROVIDER and its settings first. See docs/security.md.");
  process.exit(2);
}
const key = process.argv.includes("--stdin") ? Buffer.from((await text(process.stdin)).trim(), "base64") : randomBytes(32);
if (key.length !== 32) {
  console.error("The key must be 32 bytes, base64 encoded");
  process.exit(2);
}
const wrapped = await kms.wrap(key);
if (!(await kms.unwrap(wrapped)).equals(key)) throw new Error("The KMS did not return the same key");
console.info(wrapped);
