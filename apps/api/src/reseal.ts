import type { AppContext } from "./context.js";
import { totpContext } from "./modules/admin.js";
import { endpointContext } from "./modules/endpoints.js";
import { credentialContext } from "./modules/ingest.js";

/** Every column that holds a sealed secret, and what each value is bound to. */
const SEALED: Array<{ table: string; column: string; owner: string; context: (owner: string) => string }> = [
  { table: "GatewayConnection", column: "credentialsEnc", owner: "id", context: credentialContext },
  { table: "GatewayConnection", column: "previousCredentialsEnc", owner: "id", context: credentialContext },
  { table: "WebhookEndpoint", column: "secretEnc", owner: "id", context: endpointContext },
  { table: "WebhookEndpoint", column: "previousSecretEnc", owner: "id", context: endpointContext },
  { table: "Tenant", column: "slackWebhookEnc", owner: "id", context: (id) => `slack:${id}` },
  { table: "AdminUser", column: "totpSecretEnc", owner: "username", context: totpContext },
];
type Keys = Pick<AppContext, "db" | "box">;

/**
 * Re-encrypts every stored secret that was sealed with an older key, then reads all of them back
 * with the current key alone. `unreadable` must be 0 before the old key is retired.
 * Safe to run while PaySync is live: a row changed in the meantime is left alone and was sealed
 * with the current key anyway.
 */
export async function resealSecrets({ db, box }: Keys): Promise<{ changed: number; checked: number; unreadable: number }> {
  const result = { changed: 0, checked: 0, unreadable: 0 };
  for (const { table, column, owner, context } of SEALED) {
    const read = () => db.$queryRawUnsafe<Array<{ id: string; owner: string; sealed: string }>>(`SELECT "id", "${owner}"::text AS owner, "${column}" AS sealed FROM "${table}" WHERE "${column}" IS NOT NULL`);
    for (const row of await read()) {
      if (row.sealed.startsWith(box.currentPrefix) || !box.canOpen(row.sealed)) continue;
      const sealed = box.seal(box.open(row.sealed, context(row.owner)), context(row.owner));
      result.changed += await db.$executeRawUnsafe(`UPDATE "${table}" SET "${column}" = $1 WHERE "id" = $2::uuid AND "${column}" = $3`, sealed, row.id, row.sealed);
    }
    for (const row of await read()) {
      result.checked += 1;
      try {
        if (!row.sealed.startsWith(box.currentPrefix)) throw new Error("still sealed with an older key");
        box.open(row.sealed, context(row.owner));
      } catch {
        result.unreadable += 1;
      }
    }
  }
  return result;
}

/** Stops a start with a key missing, which would otherwise surface as refused webhooks. */
export async function assertKeysCoverSecrets({ db, box }: Keys): Promise<void> {
  for (const { table, column } of SEALED) {
    // One example of each key in use. The key's ID is the second part of a sealed value.
    const used = await db.$queryRawUnsafe<Array<{ sealed: string }>>(`SELECT min("${column}") AS sealed FROM "${table}" WHERE "${column}" IS NOT NULL GROUP BY split_part("${column}", '.', 2)`);
    if (used.some(({ sealed }) => !box.canOpen(sealed))) throw new Error(`${table}.${column} holds secrets sealed with a key that is not configured. Put that key back in ENCRYPTION_KEYS_PREVIOUS and run reseal-secrets before removing it`);
  }
}
