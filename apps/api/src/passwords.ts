import { hash, verify } from "@node-rs/argon2";
import { keyId } from "@paysync/core";
import { z } from "zod";

// OWASP minimum for Argon2id: 19 MiB, 2 iterations, 1 lane. The library defaults to Argon2id.
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

/**
 * Argon2id with a random salt per password and a pepper kept outside the database, so
 * a stolen database alone is not enough to start guessing passwords. Stored as
 * `p1:<pepper id>:<argon2 hash>`; a value without that prefix predates the pepper.
 */
export class PasswordHasher {
  private readonly peppers: Map<string, Buffer>;
  private readonly current: Buffer;
  private readonly decoy: Promise<string>;

  constructor(pepper: string, previous: string[] = []) {
    const keys = [pepper, ...previous].map((key) => Buffer.from(key, "base64"));
    this.current = keys[0]!;
    this.peppers = new Map(keys.map((key) => [keyId(key), key]));
    this.decoy = hash("a password no account uses", { ...OPTIONS, secret: this.current });
  }

  async hash(password: string): Promise<string> {
    return `p1:${keyId(this.current)}:${await hash(password, { ...OPTIONS, secret: this.current })}`;
  }

  /**
   * Spends the same time whether or not the account exists. `outdated` tells the caller to
   * store a fresh hash, which is only possible while the password itself is at hand.
   */
  async verify(stored: string | null, password: string): Promise<{ matches: boolean; outdated: boolean }> {
    const [, id, digest] = /^p1:([0-9a-f]{8}):(.+)$/.exec(stored ?? "") ?? [];
    const pepper = id === undefined ? undefined : this.peppers.get(id);
    if (stored === null || (id !== undefined && !pepper)) {
      await verify(await this.decoy, password, { secret: this.current });
      return { matches: false, outdated: false };
    }
    const matches = await verify(digest ?? stored, password, pepper && { secret: pepper });
    return { matches, outdated: matches && id !== keyId(this.current) };
  }
}

const COMMON = ["password", "qwerty", "123456", "letmein", "paysync", "welcome", "abc123"];
export const passwordSchema = z.string().min(12, "Use at least 12 characters").max(128, "Use at most 128 characters")
  .refine((value) => new Set(value).size >= 6, "Use a wider mix of characters")
  .refine((value) => !COMMON.some((word) => value.toLowerCase().replaceAll(word, "").length < 6), "This password is too easy to guess");

/** After 5 failures the account locks for 1, 2, 4… minutes, up to an hour. */
export function lockoutUntil(failures: number, now = Date.now()): Date | null {
  return failures < 5 ? null : new Date(now + Math.min(2 ** (failures - 5), 60) * 60_000);
}
