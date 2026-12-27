"use client";

import { useState } from "react";
import { Table } from "@/components/table";
import { Button, CopyButton, Dialog, Input, Load, PageHeader, Panel, Select, useAction } from "@/components/ui";
import { date, sentence } from "@/lib/format";
import { useApi, useSend, useSession } from "@/lib/session";
import type { Invitation, Member, Role } from "@/lib/types";

const ROLES: Array<[Role, string]> = [["OWNER", "Everything, including billing"], ["ADMIN", "Team, settings and audit log"], ["DEVELOPER", "Gateways, destinations, replays and API keys"], ["VIEWER", "Read only"]];
const rank = (role: Role) => ROLES.findIndex(([id]) => id === role);

export default function TeamPage() {
  const { me, workspace, can, refresh } = useSession();
  const send = useSend();
  const { run, busy, fields } = useAction();
  const mayManage = can("team:manage");
  const members = useApi<{ data: Member[] }>("/members");
  const invitations = useApi<{ data: Invitation[] }>(mayManage ? "/invitations" : null);
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState<{ url: string; emailed: boolean } | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);
  const grantable = ROLES.filter(([role]) => rank(role) >= rank(workspace.role));
  const mayEdit = (member: Member) => mayManage && rank(member.role) >= rank(workspace.role);
  return (
    <>
      <PageHeader title="Team" description="What people can do depends on their role in this workspace." actions={mayManage && <Button onClick={() => setInviting(true)}>Invite someone</Button>} />
      <div className="grid gap-4">
        <Panel title="Members" flush><Load state={members}>{({ data }) => <Table caption="Members" rows={data} columns={[
          { header: "Name", cell: (row) => <>{row.name}{row.userId === me.user.id && <span className="text-muted"> (you)</span>}<span className="apart block text-caption text-muted">{row.email}</span></> },
          { header: "Role", cell: (row) => (mayEdit(row) ? <select aria-label={`Role of ${row.name}`} value={row.role} disabled={busy} onChange={(event) => { const role = event.target.value; void run(async () => { await send("PATCH", `/members/${row.id}`, { role }); await Promise.all([members.mutate(), refresh()]); }, "Role changed"); }} className="h-8 rounded-control border border-rule-strong bg-sheet px-2 text-sm">{grantable.map(([role]) => <option key={role} value={role}>{sentence(role)}</option>)}</select> : sentence(row.role)) },
          { header: "Joined", secondary: true, cell: (row) => date(row.joinedAt, workspace.timezone) },
          { header: "Actions", numeric: true, cell: (row) => mayEdit(row) && <Button tone="quiet" small onClick={() => setRemoving(row)}>{row.userId === me.user.id ? "Leave" : "Remove"}</Button> },
        ]} />}</Load></Panel>
        {invitations.data && invitations.data.data.length > 0 && <Panel title="Pending invitations" flush><Table caption="Pending invitations" rows={invitations.data.data} columns={[
          { header: "Email", cell: (row) => row.email }, { header: "Role", cell: (row) => sentence(row.role) }, { header: "Expires", secondary: true, cell: (row) => (row.expired ? <span className="text-bad">Expired</span> : date(row.expiresAt, workspace.timezone)) },
          { header: "Actions", numeric: true, cell: (row) => <Button tone="quiet" small disabled={busy} onClick={() => void run(async () => { await send("DELETE", `/invitations/${row.id}`); await invitations.mutate(); }, "Invitation withdrawn")}>Withdraw</Button> },
        ]} /></Panel>}
        <Panel title="Roles"><dl className="grid gap-3 sm:grid-cols-2">{ROLES.map(([role, text]) => <div key={role} className="text-sm"><dt className="font-medium">{sentence(role)}</dt><dd className="text-ink-2">{text}</dd></div>)}</dl></Panel>
      </div>
      <Dialog title="Invite someone" open={inviting} onClose={() => setInviting(false)}>
        <form className="grid gap-4" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void run(async () => { setLink(await send<{ url: string; emailed: boolean }>("POST", "/invitations", { email: form.get("email"), role: form.get("role") })); setInviting(false); await invitations.mutate(); });
        }}>
          <Input label="Email" name="email" type="email" required error={fields.email} />
          <Select label="Role" name="role" defaultValue="DEVELOPER">{grantable.map(([role, text]) => <option key={role} value={role}>{sentence(role)}: {text.toLowerCase()}</option>)}</Select>
          <Button type="submit" busy={busy} className="justify-self-end">Send invitation</Button>
        </form>
      </Dialog>
      <Dialog title="Invitation created" open={link !== null} onClose={() => setLink(null)}>{link && <div className="grid gap-4"><p className="text-sm text-ink-2">{link.emailed ? "We emailed the link. You can also share it yourself." : "The email could not be sent. Share this link yourself."} It works once, for 7 days, and only for that address.</p><div className="flex items-center gap-2 rounded-control bg-paper-2 p-2 pl-3"><code className="min-w-0 flex-1 break-all font-mono text-caption">{link.url}</code><CopyButton value={link.url} label="Copy invitation link" /></div></div>}</Dialog>
      <Dialog title={removing?.userId === me.user.id ? "Leave this workspace" : `Remove ${removing?.name ?? ""}`} open={removing !== null} onClose={() => setRemoving(null)}>
        <p className="text-sm text-ink-2">Access ends immediately. API keys they created keep working; revoke those separately if needed.</p>
        <div className="mt-4 flex justify-end gap-2"><Button tone="quiet" onClick={() => setRemoving(null)}>Cancel</Button><Button tone="danger" busy={busy} onClick={() => void run(async () => { const own = removing!.userId === me.user.id; await send("DELETE", `/members/${removing!.id}`); setRemoving(null); await (own ? refresh() : members.mutate()); })}>{removing?.userId === me.user.id ? "Leave" : "Remove"}</Button></div>
      </Dialog>
    </>
  );
}
