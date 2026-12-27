import { createLogger, createMailer, SecretBox, type Logger, type SendMail, type WorkerEnv } from "@paysync/core";
import { createDb, type Db } from "@paysync/database";

export interface WorkerContext { env: WorkerEnv; db: Db; box: SecretBox; sendMail: SendMail; log: Logger }

export const createWorkerContext = (env: WorkerEnv): WorkerContext => ({
  env, db: createDb(env.DATABASE_URL, env.DATABASE_POOL_SIZE), box: new SecretBox(env.ENCRYPTION_KEY, env.ENCRYPTION_KEYS_PREVIOUS),
  sendMail: createMailer(env), log: createLogger(env, "worker"),
});
