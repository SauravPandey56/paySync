import { execFileSync, spawn } from "node:child_process";
import { cpSync } from "node:fs";
import { Redis } from "ioredis";
import { Client } from "pg";
import { DATABASE, DATABASE_SERVER, E2E } from "./env.js";

const admin = new Client({ connectionString: `${DATABASE_SERVER}/postgres` });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
await admin.query(`CREATE DATABASE "${DATABASE}"`);
await admin.end();
const redis = new Redis(E2E.REDIS_URL);
const keys = await redis.keys(`${E2E.QUEUE_PREFIX}:*`);
if (keys.length > 0) await redis.del(keys);
redis.disconnect();

const env = { ...process.env, ...E2E, NODE_OPTIONS: "" };
execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { cwd: "packages/database", env, stdio: "pipe" });

// The standalone server expects its static files beside it, as the Docker image arranges.
const web = "apps/web/.next/standalone/apps/web";
cpSync("apps/web/.next/static", `${web}/.next/static`, { recursive: true });
cpSync("apps/web/public", `${web}/public`, { recursive: true });

const children = [
  spawn(process.execPath, ["dist/server.js"], { cwd: "apps/api", env, stdio: "inherit" }),
  spawn(process.execPath, ["dist/main.js"], { cwd: "apps/worker", env, stdio: "inherit" }),
];
while (!(await fetch(`${E2E.API_ORIGIN}/readyz`).then((response) => response.ok, () => false))) await new Promise((resolve) => setTimeout(resolve, 100));
children.push(spawn(process.execPath, ["server.js"], { cwd: web, env: { ...env, NODE_ENV: "production", PORT: "3200", HOSTNAME: "localhost" }, stdio: "inherit" }));
const stop = () => { for (const child of children) child.kill(); process.exit(0); };
for (const child of children) child.on("exit", (code) => { process.stderr.write(`A server exited with ${code}\n`); stop(); });
process.on("SIGTERM", stop).on("SIGINT", stop);
