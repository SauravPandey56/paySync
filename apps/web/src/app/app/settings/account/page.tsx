"use client";

import useSWR from "swr";
import { Table } from "@/components/table";
import { Button, Details, Input, Load, Panel, useAction } from "@/components/ui";
import { api } from "@/lib/api";
import { ago } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { SessionRow } from "@/lib/types";

export default function AccountPage() {
  const { me } = useSession();
  const { run, busy, fields } = useAction();
  const sessions = useSWR<{ data: SessionRow[] }, unknown>("/auth/sessions", () => api<{ data: SessionRow[] }>("/auth/sessions"));
  return (
    <div className="grid gap-4">
      <Panel title="You"><Details items={[["Name", me.user.name], ["Email", me.user.email], ["Email confirmed", me.user.emailVerified ? "Yes" : "Not yet"]]} /></Panel>
      <Panel title="Change password">
        <form className="grid max-w-md gap-4" onSubmit={(event) => {
          event.preventDefault();
          const element = event.currentTarget;
          const form = new FormData(element);
          void run(async () => { await api("/auth/password", { method: "POST", body: { currentPassword: form.get("current"), newPassword: form.get("next") } }); element.reset(); await sessions.mutate(); }, "Password changed. Other sessions were signed out");
        }}>
          <input type="text" name="username" autoComplete="username" defaultValue={me.user.email} hidden readOnly />
          <Input label="Current password" name="current" type="password" required autoComplete="current-password" error={fields.currentPassword} />
          <Input label="New password" name="next" type="password" required minLength={12} autoComplete="new-password" hint="At least 12 characters" error={fields.newPassword} />
          <Button type="submit" busy={busy} className="justify-self-start">Change password</Button>
        </form>
      </Panel>
      <Panel title="Where you are signed in" flush><Load state={sessions} rows={2}>{({ data }) => <Table caption="Sessions" rows={data} columns={[
        { header: "Browser", cell: (row) => <span className="block max-w-md truncate" title={row.userAgent ?? ""}>{row.userAgent ?? "Unknown"}</span> }, { header: "Address", secondary: true, cell: (row) => row.ip ?? "—" }, { header: "Last active", cell: (row) => ago(row.lastSeenAt) },
        { header: "Actions", numeric: true, cell: (row) => (row.current ? <span className="text-caption text-muted">This session</span> : <Button tone="quiet" small disabled={busy} onClick={() => void run(async () => { await api(`/auth/sessions/${row.id}`, { method: "DELETE" }); await sessions.mutate(); }, "Session ended")}>Sign out</Button>) },
      ]} />}</Load></Panel>
    </div>
  );
}
