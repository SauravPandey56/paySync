import { notify } from "@paysync/core";
import type { Db, Prisma, Tx } from "@paysync/database";
import type { Request } from "express";
import type { AdminActor, WorkspaceActor } from "./http/session.js";

interface Entry { action: string; targetType?: string; targetId?: string; metadata?: Prisma.InputJsonObject }

export const auditWorkspace = (db: Db | Tx, req: Request, { tenantId, actor }: Pick<WorkspaceActor, "tenantId" | "actor">, entry: Entry) =>
  db.auditLog.create({ data: { tenantId, actorType: actor.type, actorId: actor.id, actorName: actor.name, ip: req.ip ?? null, ...entry } });

/** For changes an intruder would make: recorded like any other, and the owners and admins are told. */
export async function auditSensitive(tx: Tx, req: Request, workspace: Pick<WorkspaceActor, "tenantId" | "actor">, entry: Entry, title: string): Promise<void> {
  const { id } = await auditWorkspace(tx, req, workspace, entry);
  await notify(tx, workspace.tenantId, { type: "security.change", title, body: `Done by ${workspace.actor.name}. If you did not expect this, change your password and review the audit log.`, link: "/app/settings/audit", dedupeKey: `security:${id}` });
}

export const auditAdmin = (db: Db | Tx, req: Request, { admin }: Pick<AdminActor, "admin">, entry: Entry & { tenantId?: string }) =>
  db.auditLog.create({ data: { actorType: "ADMIN", actorId: admin.id, actorName: admin.username, ip: req.ip ?? null, ...entry } });

/** Security events that happen before anyone is authenticated. */
export const auditSecurity = (db: Db | Tx, req: Request, actorName: string, entry: Entry & { actorId?: string; admin?: boolean }) => {
  const { admin, ...rest } = entry;
  return db.auditLog.create({ data: { actorType: admin ? "ADMIN" : "USER", actorName: actorName.slice(0, 200), ip: req.ip ?? null, ...rest } });
};
