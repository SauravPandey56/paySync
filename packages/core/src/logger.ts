import pino from "pino";
import type { Env } from "./env.js";

const SECRET_KEYS = ["password", "token", "secret", "authorization", "cookie", "credentials", "code"];

export function createLogger(env: Pick<Env, "LOG_LEVEL">, service: string) {
  return pino({
    level: env.LOG_LEVEL,
    base: { service },
    redact: { paths: [...SECRET_KEYS.flatMap((key) => [key, `*.${key}`]), "req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'], censor: "[redacted]" },
  });
}
export type Logger = ReturnType<typeof createLogger>;
