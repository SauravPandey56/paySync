"use client";

import { AuditList } from "@/components/admin/audit";
import { To, WorkspaceFilter } from "@/components/admin/cells";
import { Figures } from "@/components/admin/kpi";
import { Filters } from "@/components/table";
import { Load, PageHeader, Panel } from "@/components/ui";
import { useAdminApi } from "@/lib/admin";
import type { AdminAuditRow, Security } from "@/lib/admin-types";
import { count } from "@/lib/format";
import { useFilters, useList } from "@/lib/use-list";

const SCOPES = [["", "Everything"], ["admin", "Administrator actions"], ["logins", "Console sign-ins"], ["security", "Merchant sign-ins and security"], ["roles", "Members and roles"]] as const;

export default function AuditPage() {
  const [filters, setFilter] = useFilters("scope", "tenantId");
  const security = useAdminApi<Security>("/admin/security", { refreshInterval: 60_000 });
  return (
    <>
      <PageHeader title="Security and audit logs" description="Entries cannot be edited or deleted, including by administrators of this console." />
      <div className="grid gap-4">
        <Load state={security} rows={2}>{(data) => <Figures items={[
          { label: "Refused console sign-ins", value: count(data.adminFailures), note: "In the last 24 hours", bad: data.adminFailures > 0 }, { label: "Refused merchant sign-ins", value: count(data.userFailures), note: "In the last 24 hours" },
          { label: "Accounts locked now", value: count(data.lockedUsers), note: <To to="/users?status=locked" className="underline underline-offset-4">Too many wrong passwords</To> }, { label: "Accounts disabled", value: count(data.disabledUsers), note: <To to="/users?status=disabled" className="underline underline-offset-4">By an administrator</To> },
        ]} />}</Load>
        <Panel flush>
          <Filters><select aria-label="Show" value={filters.scope} onChange={(event) => setFilter("scope", event.target.value)} className="h-9 min-w-0 rounded-control border border-rule-strong bg-sheet px-3 text-sm">{SCOPES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select><WorkspaceFilter id={filters.tenantId} onClear={() => setFilter("tenantId", "")} /></Filters>
          <AuditList state={useList<AdminAuditRow>("/admin/audit-logs", filters, null)} />
        </Panel>
      </div>
    </>
  );
}
