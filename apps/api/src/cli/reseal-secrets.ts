import { loadEnv, unwrapKeys } from "@paysync/core";
import { createContext } from "../context.js";
import { resealSecrets } from "../reseal.js";

/** Run after changing ENCRYPTION_KEY, with the old key in ENCRYPTION_KEYS_PREVIOUS. Fails unless the old key can go. */
const ctx = createContext(await unwrapKeys(loadEnv()));
try {
  const result = await resealSecrets(ctx);
  await ctx.db.auditLog.create({ data: { actorType: "SYSTEM", actorName: "cli", action: "admin.secrets_resealed", metadata: result } });
  console.error(`${result.changed} stored secrets re-encrypted. ${result.checked - result.unreadable} of ${result.checked} can be read with the current key alone.`);
  console.error(result.unreadable === 0 ? "ENCRYPTION_KEYS_PREVIOUS can now be emptied. Backups made before today still need the old key." : "Keep ENCRYPTION_KEYS_PREVIOUS: some secrets could not be read.");
  if (result.unreadable > 0) process.exitCode = 1;
} finally {
  await ctx.close();
}
