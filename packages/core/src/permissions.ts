import type { Role } from "@paysync/database";

const READ = ["events:read", "endpoints:read", "gateways:read", "payments:read", "reconciliation:read"] as const;
const WRITE = ["events:replay", "endpoints:write", "gateways:write", "reconciliation:write"] as const;

/** Permissions an API key may carry. The rest need a signed-in member. */
export const API_SCOPES = [...READ, ...WRITE] as const;

export const PERMISSIONS = [...API_SCOPES, "workspace:read", "keys:manage", "team:manage", "settings:manage", "audit:read", "billing:manage"] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEWER: readonly Permission[] = [...READ, "workspace:read"];
const DEVELOPER: readonly Permission[] = [...VIEWER, ...WRITE, "keys:manage"];
const ADMIN: readonly Permission[] = [...DEVELOPER, "team:manage", "settings:manage", "audit:read"];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  VIEWER,
  DEVELOPER,
  ADMIN,
  OWNER: [...ADMIN, "billing:manage"],
};

export const roleCan = (role: Role, permission: Permission) => ROLE_PERMISSIONS[role].includes(permission);

const RANK: Record<Role, number> = { VIEWER: 0, DEVELOPER: 1, ADMIN: 2, OWNER: 3 };

/** Members may only grant or manage roles up to their own; owners alone touch owners. */
export const canManageRole = (actor: Role, target: Role) => RANK[actor] >= RANK[target] && roleCan(actor, "team:manage");
