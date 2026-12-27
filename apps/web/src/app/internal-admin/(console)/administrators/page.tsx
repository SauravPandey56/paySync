"use client";

import { useState } from "react";
import { ReasonDialog } from "@/components/app/replay-dialog";
import { Table } from "@/components/table";
import { Button, Load, Notice, PageHeader, Panel, Status, useToast } from "@/components/ui";
import { useAdmin, useAdminApi } from "@/lib/admin";
import { api } from "@/lib/api";
import { ago, sentence } from "@/lib/format";

interface AdminRow { id: string; username: string; role: string; disabledAt: string | null; lockedUntil: string | null; sessions: Array<{ ip: string | null; lastSeenAt: string }> }

export default function AdministratorsPage() {
  const { admin, canConfigure } = useAdmin();
  const toast = useToast();
  const admins = useAdminApi<{ data: AdminRow[] }>(canConfigure ? "/admin/admins" : null);
  const [disabling, setDisabling] = useState<AdminRow | null>(null);
  return (
    <>
      <PageHeader title="Administrators" description="People who can open this console. New ones are created from the server's command line, never from a browser." />
      {!canConfigure ? <Notice tone="info">Only a superadmin can see the other administrators.</Notice> : (
        <Panel flush><Load state={admins}>{({ data }) => <Table caption="Administrators" rows={data} columns={[
          { header: "Username", cell: (row) => <span className="font-medium">{row.username}{row.username === admin.username && <span className="font-normal text-muted"> (you)</span>}</span> }, { header: "Role", cell: (row) => sentence(row.role) }, { header: "Account", cell: (row) => { const locked = !row.disabledAt && row.lockedUntil !== null && new Date(row.lockedUntil) > new Date(); return <Status value={row.disabledAt ? "SUSPENDED" : locked ? "PENDING" : "ACTIVE"} label={row.disabledAt ? "Disabled" : locked ? "Locked for now" : "Active"} />; } }, { header: "Last seen", cell: (row) => ago(row.sessions[0]?.lastSeenAt ?? null) },
          { header: "Actions", numeric: true, cell: (row) => (row.disabledAt || row.username === admin.username ? <span className="text-muted">None</span> : <Button tone="secondary" small onClick={() => setDisabling(row)}>Disable</Button>) },
        ]} />}</Load></Panel>
      )}
      <ReasonDialog open={disabling !== null} danger title={`Disable ${disabling?.username ?? ""}`} confirm="Disable" body="They are signed out and cannot sign in again until reset from the command line." onClose={() => setDisabling(null)}
        onConfirm={async (reason) => { await api(`/admin/admins/${disabling!.id}/disable`, { method: "POST", body: { reason } }); toast("Administrator disabled"); await admins.mutate(); }} />
    </>
  );
}
