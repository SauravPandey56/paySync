"use client";

import { useState } from "react";
import { Table } from "@/components/table";
import { Button, Checkbox, Dialog, Empty, Input, Load, PageHeader, Panel, SecretReveal, Select, Status, useAction } from "@/components/ui";
import { ago, date } from "@/lib/format";
import { useApi, useSend, useSession } from "@/lib/session";
import type { ApiKey } from "@/lib/types";

const stateOf = (key: ApiKey) => (key.revokedAt ? "Revoked" : key.expiresAt && new Date(key.expiresAt) < new Date() ? "Expired" : "Active");

export default function ApiKeysPage() {
  const { can, workspace } = useSession();
  const send = useSend();
  const { run, busy, fields } = useAction();
  const allowed = can("keys:manage");
  const state = useApi<{ data: ApiKey[]; scopes: string[] }>(allowed ? "/api-keys" : null);
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ key: ApiKey; action: "rotate" | "revoke" } | null>(null);
  if (!allowed) return <Panel flush><Empty title="You cannot manage API keys">Ask an owner, admin or developer in this workspace.</Empty></Panel>;
  const add = <Button onClick={() => setCreating(true)}>Create a key</Button>;
  return (
    <>
      <PageHeader title="API keys" description={<>For your servers and scripts. Send the key as a bearer token. <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer" className="underline underline-offset-4">OpenAPI description</a></>} actions={add} />
      <Panel flush><Load state={state}>{({ data }) => (data.length === 0 ? <Empty title="No API keys yet" action={add}>Give each script its own key with only the scopes it needs.</Empty> : (
        <Table caption="API keys" rows={data} columns={[
          { header: "Name", cell: (row) => <>{row.name}<span className="apart block font-mono text-caption text-muted">{row.prefix}…</span></> }, { header: "State", cell: (row) => <Status value={stateOf(row)} /> },
          { header: "Scopes", secondary: true, cell: (row) => <span className="block max-w-sm text-caption text-ink-2">{row.scopes.join(", ")}</span> }, { header: "Last used", cell: (row) => ago(row.lastUsedAt) }, { header: "Expires", secondary: true, cell: (row) => (row.expiresAt ? date(row.expiresAt, workspace.timezone) : "Never") },
          { header: "Actions", numeric: true, cell: (row) => stateOf(row) === "Active" && <span className="flex justify-end gap-1"><Button tone="quiet" small onClick={() => setConfirm({ key: row, action: "rotate" })}>Rotate</Button><Button tone="quiet" small onClick={() => setConfirm({ key: row, action: "revoke" })}>Revoke</Button></span> },
        ]} />
      ))}</Load></Panel>
      <Dialog title="Create an API key" open={creating} onClose={() => setCreating(false)}>
        <form className="grid gap-5" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const days = String(form.get("expires"));
          void run(async () => { const { key } = await send<{ key: string }>("POST", "/api-keys", { name: form.get("name"), scopes: form.getAll("scopes"), expiresInDays: days ? Number(days) : null }); setCreating(false); setSecret(key); await state.mutate(); });
        }}>
          <Input label="Name" name="name" required maxLength={80} placeholder="Nightly export" error={fields.name} />
          <fieldset><legend className="mb-2 text-sm font-medium">Scopes</legend><div className="grid gap-2 sm:grid-cols-2">{state.data?.scopes.map((scope) => <Checkbox key={scope} name="scopes" value={scope} label={scope} />)}</div>{fields.scopes && <p className="mt-2 text-caption text-bad">{fields.scopes}</p>}</fieldset>
          <Select label="Expires" name="expires" defaultValue="90"><option value="30">In 30 days</option><option value="90">In 90 days</option><option value="365">In a year</option><option value="">Never</option></Select>
          <Button type="submit" busy={busy} className="justify-self-end">Create key</Button>
        </form>
      </Dialog>
      <Dialog title="Your new API key" open={secret !== null} onClose={() => setSecret(null)}>{secret && <SecretReveal value={secret} onDone={() => setSecret(null)} note="Copy it now. PaySync keeps only a hash, so it cannot be shown again." />}</Dialog>
      <Dialog title={confirm?.action === "rotate" ? "Rotate this key" : "Revoke this key"} open={confirm !== null} onClose={() => setConfirm(null)}>
        <p className="text-sm text-ink-2">{confirm?.key.name} stops working immediately{confirm?.action === "rotate" ? ". You get a replacement with the same scopes and expiry." : " and cannot be restored."}</p>
        <div className="mt-4 flex justify-end gap-2"><Button tone="quiet" onClick={() => setConfirm(null)}>Cancel</Button><Button tone={confirm?.action === "rotate" ? "primary" : "danger"} busy={busy} onClick={() => void run(async () => {
          if (confirm!.action === "rotate") setSecret((await send<{ key: string }>("POST", `/api-keys/${confirm!.key.id}/rotate`)).key);
          else await send("DELETE", `/api-keys/${confirm!.key.id}`);
          setConfirm(null);
          await state.mutate();
        }, confirm?.action === "rotate" ? "Key rotated" : "Key revoked")}>{confirm?.action === "rotate" ? "Rotate" : "Revoke"}</Button></div>
      </Dialog>
    </>
  );
}
