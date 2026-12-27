import { createInterface } from "node:readline/promises";
import { loadEnv, unwrapKeys } from "@paysync/core";
import { createContext } from "../context.js";
import { newAdminCredentials, passwordSchema } from "../modules/admin.js";

/**
 * Creates an administrator, or with --reset replaces the password, TOTP secret and
 * recovery codes of an existing one. Needs shell access and the production
 * environment, which is the point: there is no way to do this over HTTP.
 */
const args = process.argv.slice(2);
const option = (name: string) => args[args.indexOf(`--${name}`) + 1];
const username = args.includes("--username") ? option("username")?.toLowerCase() : undefined;
const role = args.includes("--role") ? option("role")?.toUpperCase() : "SUPERADMIN";
if (!username || !/^[a-z0-9._-]{3,64}$/.test(username) || (role !== "SUPERADMIN" && role !== "OPERATOR" && role !== "AUDITOR")) {
  console.error("Usage: pnpm admin:create --username <name> [--role superadmin|operator|auditor] [--reset]\nThe password is read from standard input.");
  process.exit(2);
}

const prompt = createInterface({ input: process.stdin, output: process.stdin.isTTY ? process.stderr : undefined });
const password = passwordSchema.safeParse(await prompt.question("New admin password: "));
prompt.close();
if (!password.success) {
  console.error(password.error.issues.map((issue) => issue.message).join("\n"));
  process.exit(2);
}

const ctx = createContext(await unwrapKeys(loadEnv()));
try {
  const { data, otpauthUrl, recoveryCodes } = await newAdminCredentials(ctx, username, password.data);
  if (args.includes("--reset")) {
    const admin = await ctx.db.adminUser.update({ where: { username }, data: { ...data, disabledAt: null } });
    await ctx.db.adminSession.deleteMany({ where: { adminId: admin.id } });
  } else {
    await ctx.db.adminUser.create({ data: { ...data, username, role } });
  }
  await ctx.db.auditLog.create({ data: { actorType: "SYSTEM", actorName: "cli", action: args.includes("--reset") ? "admin.credentials_reset" : "admin.created", targetType: "admin", targetId: username } });
  process.stdout.write(`${JSON.stringify({ username, otpauthUrl, recoveryCodes }, null, 2)}\n`);
  console.error("\nAdd otpauthUrl to an authenticator app and store the recovery codes offline. They are not shown again.");
} finally {
  await ctx.close();
}
