"use client";

import { X } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { FilterSelect } from "@/components/table";
import { Status } from "@/components/ui";
import { useAdmin, useAdminApi } from "@/lib/admin";
import { RANGES, type AdminUserRow, type TenantRef } from "@/lib/admin-types";
import { PROVIDER_LABELS } from "@/lib/format";

/** A link inside the console. `to` is the path after the console's own address. */
export function To({ to, children, className = "font-medium underline-offset-4 hover:underline" }: { to: string; children: ReactNode; className?: string }) {
  return <Link href={useAdmin().base + to} className={className}>{children}</Link>;
}
export const Workspace = ({ tenant }: { tenant: TenantRef }) => <To to={`/tenants/${tenant.id}`} className="underline-offset-4 hover:underline">{tenant.name}</To>;
export const Code = ({ children }: { children: ReactNode }) => <span className="break-all font-mono text-caption">{children}</span>;
export const Muted = ({ children }: { children: ReactNode }) => <span className="apart block text-caption text-muted">{children}</span>;

export const UserStatus = ({ user, after }: { user: Pick<AdminUserRow, "disabledAt" | "locked" | "emailVerifiedAt">; after?: boolean }) =>
  user.disabledAt ? <Status after={after} value="SUSPENDED" label="Disabled" /> : user.locked ? <Status after={after} value="PENDING" label="Locked for now" /> : user.emailVerifiedAt ? <Status after={after} value="ACTIVE" /> : <Status after={after} value="PENDING" label="Email not confirmed" />;

type Set = (value: string) => void;
export const PeriodFilter = ({ value, onChange }: { value: string; onChange: Set }) => <FilterSelect label="Period" value={value} onChange={onChange} options={RANGES.map(([id, label]) => [id, `Last ${label}`])} />;
export const GatewayFilter = ({ value, onChange }: { value: string; onChange: Set }) => <FilterSelect label="Gateway" value={value} onChange={onChange} options={Object.entries(PROVIDER_LABELS)} />;

/** Shown when a list was opened from one workspace, with the way back to all of them. */
export function WorkspaceFilter({ id, onClear }: { id: string; onClear: () => void }) {
  const { data } = useAdminApi<TenantRef>(id ? `/admin/tenants/${id}` : null);
  if (!id) return null;
  return <button type="button" onClick={onClear} className="press inline-flex h-9 max-w-full items-center gap-2 rounded-control bg-brand-soft px-3 text-sm font-medium hover:bg-paper-2"><span className="truncate">{data?.name ?? "One workspace"}</span><X aria-hidden size={14} /><span className="sr-only">Show every workspace</span></button>;
}
