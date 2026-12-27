"use client";

import { useParams } from "next/navigation";
import { AccessPanel } from "@/components/admin/access";
import { AuditList } from "@/components/admin/audit";
import { Code, UserStatus, Workspace } from "@/components/admin/cells";
import { Table } from "@/components/table";
import { Details, Load, PageHeader, Panel } from "@/components/ui";
import { useAdmin, useAdminApi } from "@/lib/admin";
import type { AdminUserDetail } from "@/lib/admin-types";
import { ago, dateTime, sentence } from "@/lib/format";

export default function UserPage() {
  const { id } = useParams<{ id: string }>();
  const { base } = useAdmin();
  const state = useAdminApi<AdminUserDetail>(`/admin/users/${id}`);
  return (
    <Load state={state} rows={8}>{(user) => (
      <>
        <PageHeader back={{ href: `${base}/users`, label: "All users" }} tab={user.name} title={<span className="flex flex-wrap items-center gap-3">{user.name}<UserStatus after user={user} /></span>} description={<span className="break-all">{user.email}</span>} />
        <div className="grid gap-4">
          <Panel><Details items={[["Joined", dateTime(user.createdAt)], ["Email confirmed", user.emailVerifiedAt ? dateTime(user.emailVerifiedAt) : "Not yet"], ["Open sessions", user.openSessions === 0 ? "None" : `${user.openSessions}, last used ${ago(user.lastSeenAt)}`], ["User ID", <Code key="id">{user.id}</Code>], ...(user.disabledAt ? [["Disabled", dateTime(user.disabledAt)] as [string, string]] : [])]} /></Panel>
          <Panel title="Workspaces and roles" flush>{user.memberships.length === 0 ? <p className="p-5 text-sm text-ink-2">Not a member of any workspace.</p> : <Table caption="Workspaces and roles" rows={user.memberships.map((row) => ({ ...row, id: row.tenant.id }))} columns={[{ header: "Workspace", cell: (row) => <Workspace tenant={row.tenant} /> }, { header: "Role", numeric: true, cell: (row) => sentence(row.role) }]} />}</Panel>
          <Panel title="Activity in the last 90 days" flush><AuditList empty="Nothing recorded in the last 90 days" state={{ data: { data: user.activity, nextCursor: null }, error: null, mutate: state.mutate, url: "", page: 1, canGoBack: false, next: () => undefined, back: () => undefined }} /></Panel>
          <AccessPanel title="Account access" open={!user.disabledAt} onDone={() => state.mutate()} body={user.disabledAt ? "This person cannot sign in to any workspace." : "Disabling signs this person out everywhere, in every workspace."}
            take={{ label: "Disable", title: `Disable ${user.name}`, path: `/admin/users/${id}/disable`, body: "They are signed out everywhere and cannot sign in, in this and every other workspace." }}
            give={{ label: "Enable", title: `Enable ${user.name}`, path: `/admin/users/${id}/enable`, body: "They can sign in again." }} />
        </div>
      </>
    )}</Load>
  );
}
