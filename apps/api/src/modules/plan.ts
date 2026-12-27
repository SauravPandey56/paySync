import { effectivePlan, PLANS, usagePeriod, type Plan, type PlanId } from "@paysync/core";
import type { Db, Tx } from "@paysync/database";
import { planLimit } from "../http/errors.js";

export async function planFor(db: Db | Tx, tenantId: string): Promise<{ id: PlanId; limits: Plan }> {
  const id = effectivePlan(await db.subscription.findUnique({ where: { tenantId } }));
  return { id, limits: PLANS[id] };
}

const COUNTED = {
  gateways: { noun: "gateways", count: (tx: Tx, tenantId: string) => tx.gatewayConnection.count({ where: { tenantId, status: "ACTIVE" } }) },
  endpoints: { noun: "destinations", count: (tx: Tx, tenantId: string) => tx.webhookEndpoint.count({ where: { tenantId, deletedAt: null } }) },
  stores: { noun: "stores", count: (tx: Tx, tenantId: string) => tx.store.count({ where: { tenantId } }) },
  members: {
    noun: "members, including pending invitations",
    count: async (tx: Tx, tenantId: string) =>
      (await tx.membership.count({ where: { tenantId } })) + (await tx.invitation.count({ where: { tenantId, acceptedAt: null, expiresAt: { gt: new Date() } } })),
  },
};

/** Call inside the transaction that adds the resource; the row lock stops parallel requests from overshooting. */
export async function assertWithinPlan(tx: Tx, tenantId: string, resource: keyof typeof COUNTED): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "Tenant" WHERE "id" = ${tenantId}::uuid FOR UPDATE`;
  const { limits } = await planFor(tx, tenantId);
  const { noun, count } = COUNTED[resource];
  if ((await count(tx, tenantId)) >= limits[resource]) throw planLimit(`The ${limits.name} plan allows ${limits[resource]} ${noun}. Upgrade to add more`);
}

export async function usageFor(db: Db, tenantId: string): Promise<number> {
  return (await db.usageCounter.findUnique({ where: { tenantId_period: { tenantId, period: usagePeriod() } } }))?.events ?? 0;
}
