"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, Checkbox, Dialog, Empty, Input, Load, Notice, PageHeader, Panel, SecretReveal, Status, useAction, useToast } from "@/components/ui";
import { ago, dateTime, EVENT_TYPES, sentence } from "@/lib/format";
import { useApi, useSend, useSession } from "@/lib/session";
import type { Endpoint } from "@/lib/types";

const DEFAULT_EVENTS = ["payment.captured", "payment.failed", "refund.processed"];

export default function DestinationsPage() {
  const { can } = useSession();
  const state = useApi<{ data: Endpoint[] }>("/endpoints", { refreshInterval: 10_000 });
  const [editing, setEditing] = useState<Endpoint | "new" | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const mayWrite = can("endpoints:write");
  const add = mayWrite && <Button onClick={() => setEditing("new")}>Add a destination</Button>;
  return (
    <>
      <PageHeader title="Destinations" description="Your servers. PaySync sends each subscribed event here, signed, and retries until it is accepted." actions={add} />
      <Load state={state}>{({ data }) => (data.length === 0 ? <Panel flush><Empty title="No destinations yet" action={add}>Add the address on your server that should receive events.</Empty></Panel> : (
        <div className="grid gap-4">{data.map((endpoint) => <EndpointCard key={endpoint.id} endpoint={endpoint} mayWrite={mayWrite} onEdit={() => setEditing(endpoint)} onSecret={setSecret} refresh={() => state.mutate()} />)}</div>
      ))}</Load>
      <EndpointDialog endpoint={editing} onClose={() => setEditing(null)} onSaved={async (created) => { setEditing(null); if (created) setSecret(created); await state.mutate(); }} />
      <Dialog title="Signing secret" open={secret !== null} onClose={() => setSecret(null)}>
        {secret && <SecretReveal value={secret} onDone={() => setSecret(null)} note="Use this to verify the PaySync-Signature header on your server. It is shown once and cannot be read again; if you lose it, rotate it." />}
      </Dialog>
    </>
  );
}

function EndpointCard({ endpoint, mayWrite, onEdit, onSecret, refresh }: { endpoint: Endpoint; mayWrite: boolean; onEdit: () => void; onSecret: (secret: string) => void; refresh: () => Promise<unknown> }) {
  const { workspace } = useSession();
  const send = useSend();
  const toast = useToast();
  const { run, busy } = useAction();
  const [confirm, setConfirm] = useState<"rotate" | "delete" | null>(null);
  const path = `/endpoints/${endpoint.id}`;
  return (
    <Panel>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><h2 className="break-all font-mono text-sm font-medium">{endpoint.url}</h2>{endpoint.description && <p className="text-sm text-ink-2">{endpoint.description}</p>}</div>
        <Status value={endpoint.health} label={endpoint.health === "waiting" ? "Nothing sent yet" : endpoint.health === "suspended" ? "Pausing after failures" : sentence(endpoint.health)} />
      </div>
      <p className="mt-3 text-sm text-ink-2">{endpoint.eventTypes.join(", ")}</p>
      <p className="num mt-1 text-caption text-muted">Up to {endpoint.maxAttempts} attempts, {endpoint.timeoutMs / 1000} second timeout. Last success {ago(endpoint.lastSuccessAt).toLowerCase()}{endpoint.lastFailureAt && `, last failure ${ago(endpoint.lastFailureAt)}`}.</p>
      {endpoint.health === "suspended" && <div className="mt-3"><Notice>{endpoint.consecutiveFailures} failures in a row. Deliveries wait until {dateTime(endpoint.circuitOpenUntil, workspace.timezone)}, then try again. Nothing is lost.</Notice></div>}
      {endpoint.rotationEndsAt && <p className="mt-2 text-caption text-muted">Signed with the old and new secret until {dateTime(endpoint.rotationEndsAt, workspace.timezone)}.</p>}
      <div className="mt-4 flex flex-wrap gap-2 border-t border-rule pt-4">
        {mayWrite && <>
          <Button tone="secondary" small busy={busy} onClick={() => void run(async () => {
            const result = await send<{ ok: boolean; statusCode: number | null; durationMs: number; error: string | null }>("POST", `${path}/test`);
            toast(result.ok ? `Your server answered HTTP ${result.statusCode} in ${result.durationMs} ms` : (result.error ?? `Your server answered HTTP ${result.statusCode}`), !result.ok);
          })}>Send a test</Button>
          <Button tone="secondary" small onClick={onEdit}>Edit</Button>
          <Button tone="secondary" small disabled={busy} onClick={() => void run(async () => { await send("PATCH", path, { active: !endpoint.active }); await refresh(); }, endpoint.active ? "Destination paused" : "Destination resumed")}>{endpoint.active ? "Pause" : "Resume"}</Button>
          <Button tone="secondary" small onClick={() => setConfirm("rotate")}>Rotate secret</Button>
          <Button tone="quiet" small onClick={() => setConfirm("delete")}>Delete</Button>
        </>}
        <Link href={`/app/deliveries?endpointId=${endpoint.id}`} className="ml-auto self-center text-caption underline underline-offset-4">Delivery history</Link>
      </div>
      <Dialog title={confirm === "delete" ? "Delete this destination" : "Rotate the signing secret"} open={confirm !== null} onClose={() => setConfirm(null)}>
        <p className="text-sm text-ink-2">{confirm === "delete" ? "Events still waiting for it move to the dead letter queue. Its delivery history is kept." : "You get a new secret now. Every delivery carries both signatures for 24 hours, so you can update your server without missing events."}</p>
        <div className="mt-4 flex justify-end gap-2"><Button tone="quiet" onClick={() => setConfirm(null)}>Cancel</Button>
          {confirm === "delete" ? <Button tone="danger" busy={busy} onClick={() => void run(async () => { await send("DELETE", path); setConfirm(null); await refresh(); }, "Destination deleted")}>Delete</Button>
            : <Button busy={busy} onClick={() => void run(async () => { const { secret } = await send<{ secret: string }>("POST", `${path}/rotate-secret`); setConfirm(null); onSecret(secret); await refresh(); })}>Rotate secret</Button>}</div>
      </Dialog>
    </Panel>
  );
}

function EndpointDialog({ endpoint, onClose, onSaved }: { endpoint: Endpoint | "new" | null; onClose: () => void; onSaved: (secret: string | null) => Promise<void> }) {
  const send = useSend();
  const { run, busy, fields } = useAction();
  const current = endpoint === "new" ? null : endpoint;
  return (
    <Dialog wide title={current ? "Edit destination" : "Add a destination"} open={endpoint !== null} onClose={onClose}>
      <form className="grid gap-5" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const body = { url: form.get("url"), description: form.get("description"), eventTypes: form.getAll("eventTypes"), maxAttempts: Number(form.get("maxAttempts")), timeoutMs: Number(form.get("timeout")) * 1000 };
        void run(async () => {
          if (current) { await send("PATCH", `/endpoints/${current.id}`, body); await onSaved(null); } else await onSaved((await send<{ secret: string }>("POST", "/endpoints", body)).secret);
        }, current ? "Destination saved" : undefined);
      }}>
        <Input label="URL" name="url" type="url" required placeholder="https://api.example.com/webhooks/paysync" defaultValue={current?.url} hint="HTTPS on port 443 or 8443. Private and internal addresses are blocked" error={fields.url} />
        <Input label="Description (optional)" name="description" maxLength={200} defaultValue={current?.description} error={fields.description} />
        <fieldset><legend className="mb-2 text-sm font-medium">Events to send</legend>
          <div className="grid gap-2 sm:grid-cols-2">{EVENT_TYPES.map((type) => <Checkbox key={type} name="eventTypes" value={type} label={type} defaultChecked={(current?.eventTypes ?? DEFAULT_EVENTS).includes(type)} />)}</div>
          {fields.eventTypes && <p className="mt-2 text-caption text-bad">{fields.eventTypes}</p>}</fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Attempts before giving up" name="maxAttempts" type="number" min={1} max={15} required defaultValue={current?.maxAttempts ?? 8} hint="The wait doubles after each one, from about 30 seconds" error={fields.maxAttempts} />
          <Input label="Timeout in seconds" name="timeout" type="number" min={1} max={30} required defaultValue={(current?.timeoutMs ?? 10_000) / 1000} error={fields.timeoutMs} />
        </div>
        <Button type="submit" busy={busy} className="justify-self-end">{current ? "Save" : "Add destination"}</Button>
      </form>
    </Dialog>
  );
}
