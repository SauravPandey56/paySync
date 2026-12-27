import { execFileSync } from "node:child_process";
import { Client } from "pg";

const SERVER = process.env.TEST_DATABASE_SERVER ?? "postgresql://paysync:paysync_dev@127.0.0.1:5455";
const TEMPLATE = "paysync_test_template";

export const appServer = (server: string) => Object.assign(new URL(server), { username: "paysync_test_app", password: "paysync_test_app" }).href.replace(/\/$/, "");

/** Migrates one template database. Each test file then clones it, so files run in parallel without sharing rows. */
export default async function setup() {
  const admin = new Client({ connectionString: `${SERVER}/postgres` });
  await admin.connect();
  const stale = await admin.query<{ datname: string }>("SELECT datname FROM pg_database WHERE datname LIKE 'paysync_test_%'");
  for (const { datname } of stale.rows) await admin.query(`DROP DATABASE "${datname}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${TEMPLATE}"`);
  await admin.end();
  // As in production: migrations as the owner, then the restricted user the applications run as.
  const env = { ...process.env, MIGRATE_DATABASE_URL: `${SERVER}/${TEMPLATE}`, DATABASE_URL: `${appServer(SERVER)}/${TEMPLATE}` };
  for (const args of [["node_modules/prisma/build/index.js", "migrate", "deploy"], ["roles.mjs"]]) execFileSync(process.execPath, args, { cwd: "packages/database", env, stdio: "pipe" });
}
