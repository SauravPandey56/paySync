import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const sha256Hex = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

export const hmacSha256 = (key: string | Buffer, value: string | Buffer) =>
  createHmac("sha256", key).update(value).digest();

/** Constant-time comparison. Hashing first hides the length of the expected value. */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

export const keyId = (key: Buffer) => sha256Hex(key).slice(0, 8);

/**
 * AES-256-GCM for stored secrets. `context` is authenticated but not stored, so
 * a ciphertext copied to another row or tenant fails to decrypt.
 */
export class SecretBox {
  private readonly keys: Map<string, Buffer>;
  private readonly current: Buffer;

  constructor(currentKey: string, previousKeys: string[] = []) {
    const keys = [currentKey, ...previousKeys].map((key) => Buffer.from(key, "base64"));
    if (keys.some((key) => key.length !== 32)) throw new Error("Encryption keys must be 32 bytes, base64 encoded");
    this.current = keys[0]!;
    this.keys = new Map(keys.map((key) => [keyId(key), key]));
  }

  /** Whether `sealed` was made with a key this box holds. */
  canOpen(sealed: string): boolean {
    return this.keys.has(sealed.split(".")[1] ?? "");
  }

  /** What every value sealed with the current key starts with. */
  get currentPrefix(): string {
    return `v1.${keyId(this.current)}.`;
  }

  seal(plaintext: string, context: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.current, iv).setAAD(Buffer.from(context));
    const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return this.currentPrefix + [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
  }

  open(sealed: string, context: string): string {
    const [version, id, iv, tag, body] = sealed.split(".");
    const key = this.keys.get(id ?? "");
    if (version !== "v1" || !key || !iv || !tag || body === undefined) throw new Error("Secret cannot be decrypted with the configured keys");
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"), { authTagLength: 16 })
      .setAAD(Buffer.from(context))
      .setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  }
}
