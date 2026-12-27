"use client";

import { To, UserStatus, Workspace } from "@/components/admin/cells";
import { Filters, FilterSearch, FilterSelect, List } from "@/components/table";
import { Empty, PageHeader, Panel } from "@/components/ui";
import type { AdminUserRow } from "@/lib/admin-types";
import { ago, date, sentence } from "@/lib/format";
import { useFilters, useList } from "@/lib/use-list";

export default function UsersPage() {
  const [filters, setFilter] = useFilters("q", "status");
  const state = useList<AdminUserRow>("/admin/users", filters, null);
  return (
    <>
      <PageHeader title="Users and roles" description="People with an account, and the role each one holds in their workspaces. Owners and admins of a workspace change roles there." />
      <Panel flush>
        <Filters><FilterSearch label="Name or email" value={filters.q} onChange={(value) => setFilter("q", value)} /><FilterSelect label="Account" value={filters.status} onChange={(value) => setFilter("status", value)} options={[["active", "Active"], ["disabled", "Disabled"], ["locked", "Locked for now"], ["unconfirmed", "Email not confirmed"]]} /></Filters>
        <List state={state} caption="Users" empty={<Empty title="No users found">{filters.q || filters.status ? "Try another name, email or status." : "Accounts appear here when people sign up."}</Empty>} columns={[
          { header: "Name", cell: (row) => <><To to={`/users/${row.id}`}>{row.name}</To><span className="block break-all text-caption text-muted">{row.email}</span></> },
          { header: "Workspaces and roles", cell: (row) => (row.memberships.length === 0 ? <span className="text-muted">None</span> : <ul>{row.memberships.slice(0, 3).map(({ role, tenant }) => <li key={tenant.id}><Workspace tenant={tenant} /> <span className="text-muted">as {sentence(role).toLowerCase()}</span></li>)}{row.memberships.length > 3 && <li className="text-muted">and {row.memberships.length - 3} more</li>}</ul>) },
          { header: "Account", cell: (row) => <UserStatus user={row} /> }, { header: "Last seen", numeric: true, secondary: true, cell: (row) => (row.lastSeenAt ? ago(row.lastSeenAt) : "Signed out") }, { header: "Joined", numeric: true, secondary: true, cell: (row) => date(row.createdAt) },
        ]} />
      </Panel>
    </>
  );
}
