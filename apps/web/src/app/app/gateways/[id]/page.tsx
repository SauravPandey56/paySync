"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { CredentialFields, readCredentials } from "@/components/app/credential-fields";
import { Button, CopyButton, Details, Dialog, Input, Load, Notice, PageHeader, Panel, Status, useAction, useToast } from "@/components/ui";
import { ago, count, dateTime, sentence } from "@/lib/format";
import { useApi, useSend, useSession } from "@/lib/session";
import type { Gateway, Provider } from "@/lib/types";

export default function GatewayPage() {
  const { id } = useParams<{ id: string }>();
  const { workspace, can } = useSession();
  const send = useSend();
  const toast = useToast();
  const check = useAction();
  const sync = useAction();
  const status = useAction();
  const revoke = useAction();
  const [dialog, setDialog] = useState<"rotate" | "rename" | "disable" | "revoke" | null>(null);
  const state = useApi<Gateway>(`/gateways/${id}`, { refreshInterval: 10_000 });
  const mayWrite = can("gateways:write");
  const setStatus = (next: Gateway["status"]) => status.run(async () => { await send("PATCH", `/gateways/${id}`, { status: next }); setDialog(null); await state.mutate(); }, next === "ACTIVE" ? "Gateway enabled" : "Gateway disabled");

  return (
    <Load state={state}>{(gateway) => (
      <>
        <PageHeader back={{ href: "/app/gateways", label: "Gateways" }} title={gateway.name} description={`${gateway.label}, ${gateway.mode.toLowerCase()} mode, ${gateway.store.name}`}
          actions={<><Status value={gateway.health} label={gateway.health === "waiting" ? "No events yet" : sentence(gateway.health)} />{mayWrite && <>
            <Button tone="secondary" small onClick={() => setDialog("rename")}>Rename</Button>
            {gateway.status === "ACTIVE" ? <Button tone="secondary" small onClick={() => setDialog("disable")}>Disable</Button> : gateway.credentialsStored && <Button small busy={status.busy} onClick={() => void setStatus("ACTIVE")}>Enable</Button>}
          </>}</>} />
        <div className="grid gap-4">
          {gateway.health === "failing" && <Notice tone="bad">The last webhook had a signature that did not match. Check that the webhook secret here is the same as in your {gateway.label} dashboard. {count(gateway.signatureFailures)} rejected so far, the latest {ago(gateway.lastSignatureFailureAt)}.</Notice>}
          {gateway.lastValidationError && <Notice>{gateway.lastValidationError}</Notice>}
          {!gateway.credentialsStored && <Notice>The credentials were revoked. Enter new ones to use this gateway again.</Notice>}
          <Panel title="Webhook address">
            <div className="flex items-center gap-2 rounded-control bg-paper p-2 pl-3"><code data-testid="webhook-url" className="min-w-0 flex-1 break-all font-mono text-caption">{gateway.webhookUrl}</code><CopyButton value={gateway.webhookUrl} label="Copy webhook address" /></div>
            <p className="mt-3 max-w-[68ch] text-sm text-ink-2">Paste this into the webhook settings of your {gateway.label} dashboard and subscribe to payment, refund and settlement events. {gateway.health === "waiting" && "This page updates when the first event arrives."}</p>
          </Panel>
          <Panel title="Credentials" action={mayWrite && <span className="flex gap-2">{gateway.credentialsStored && <Button tone="quiet" small onClick={() => setDialog("revoke")}>Revoke</Button>}<Button tone="secondary" small onClick={() => setDialog("rotate")}>{gateway.credentialsStored ? "Replace credentials" : "Enter credentials"}</Button></span>}>
            <Details items={gateway.credentials.map((credential) => [credential.label, credential.value ?? (credential.configured ? "Stored, hidden" : "Not set")])} />
            {gateway.rotationEndsAt && <p className="mt-4 text-sm text-ink-2">The previous credentials still verify webhooks until {dateTime(gateway.rotationEndsAt, workspace.timezone)}.</p>}
            {gateway.canCheck && gateway.credentialsStored && mayWrite && <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-rule pt-4">
              <Button tone="secondary" small busy={check.busy} onClick={() => void check.run(async () => { const result = await send<{ valid: boolean; message: string }>("POST", `/gateways/${id}/check`); toast(result.message, !result.valid); await state.mutate(); })}>Check with {gateway.label}</Button>
              <span className="text-caption text-muted">{gateway.lastValidatedAt ? `Last checked ${ago(gateway.lastValidatedAt)}` : "Not checked yet"}</span>
            </div>}
          </Panel>
          <Panel title="What this connection does"><Details items={[
            ["Last event", ago(gateway.lastEventAt)], ["Body signature", gateway.signsBody ? "Verified on every webhook" : "Not offered by this provider; the sender is verified instead"],
            ["API sync", gateway.syncs.length > 0 ? `Imports ${gateway.syncs.join(", ")}. ${gateway.lastSyncedAt ? `Last ran ${ago(gateway.lastSyncedAt)}` : "Not run yet"}` : "Not available. Import a file instead"],
          ]} />
            {gateway.syncs.length > 0 && mayWrite && gateway.status === "ACTIVE" && <Button tone="secondary" small className="mt-4" busy={sync.busy} onClick={() => void sync.run(() => send("POST", `/gateways/${id}/sync`), "Sync started. New records will appear shortly")}>Sync now</Button>}
          </Panel>
        </div>
        <RotateDialog gateway={gateway} open={dialog === "rotate"} onClose={() => setDialog(null)} onSaved={() => state.mutate()} />
        <RenameDialog gateway={gateway} open={dialog === "rename"} onClose={() => setDialog(null)} onSaved={() => state.mutate()} />
        <Dialog title={`Revoke the credentials of ${gateway.name}`} open={dialog === "revoke"} onClose={() => setDialog(null)}>
          <p className="text-sm text-ink-2">PaySync deletes the stored credentials now and refuses webhooks from this gateway until you enter new ones. Stored events and payments stay. If a key leaked, also revoke it in your {gateway.label} dashboard: only {gateway.label} can stop others from using it.</p>
          <div className="mt-4 flex justify-end gap-2"><Button tone="quiet" onClick={() => setDialog(null)}>Cancel</Button><Button tone="danger" busy={revoke.busy} onClick={() => void revoke.run(async () => { await send("POST", `/gateways/${id}/revoke`); setDialog(null); await state.mutate(); }, "Credentials revoked")}>Revoke credentials</Button></div>
        </Dialog>
        <Dialog title={`Disable ${gateway.name}`} open={dialog === "disable"} onClose={() => setDialog(null)}>
          <p className="text-sm text-ink-2">New webhooks to this address are refused, and {gateway.label} may retry them for a limited time. Stored events and payments stay. You can enable it again at any time.</p>
          <div className="mt-4 flex justify-end gap-2"><Button tone="quiet" onClick={() => setDialog(null)}>Cancel</Button><Button tone="danger" busy={status.busy} onClick={() => void setStatus("DISABLED")}>Disable</Button></div>
        </Dialog>
      </>
    )}</Load>
  );
}

interface DialogProps { gateway: Gateway; open: boolean; onClose: () => void; onSaved: () => Promise<unknown> }

function RenameDialog({ gateway, open, onClose, onSaved }: DialogProps) {
  const send = useSend();
  const { run, busy, fields } = useAction();
  return (
    <Dialog title="Rename gateway" open={open} onClose={onClose}>
      <form className="grid gap-4" onSubmit={(event) => {
        event.preventDefault();
        const name = new FormData(event.currentTarget).get("name");
        void run(async () => { await send("PATCH", `/gateways/${gateway.id}`, { name }); onClose(); await onSaved(); }, "Gateway renamed");
      }}><Input label="Name" name="name" required maxLength={80} defaultValue={gateway.name} error={fields.name} /><Button type="submit" busy={busy} className="justify-self-end">Save</Button></form>
    </Dialog>
  );
}

function RotateDialog({ gateway, open, onClose, onSaved }: DialogProps) {
  const send = useSend();
  const { run, busy, fields } = useAction();
  const providers = useApi<{ data: Provider[] }>(open ? "/gateways/providers" : null);
  const provider = providers.data?.data.find((item) => item.id === gateway.provider);
  return (
    <Dialog title="Replace credentials" open={open} onClose={onClose}>
      {provider && <form className="grid gap-4" onSubmit={(event) => {
        event.preventDefault();
        const credentials = readCredentials(new FormData(event.currentTarget));
        void run(async () => { await send("POST", `/gateways/${gateway.id}/rotate`, { credentials }); onClose(); await onSaved(); }, "Credentials replaced");
      }}>
        <p className="text-sm text-ink-2">{gateway.credentialsStored ? "The current credentials keep verifying webhooks for 24 hours, so events already on their way are not lost. If they leaked, revoke them first." : "After saving, enable the gateway to accept webhooks again."}</p>
        <CredentialFields fields={provider.credentialFields} errors={fields} stored={Object.fromEntries(gateway.credentials.map((item) => [item.key, item.configured]))} />
        <Button type="submit" busy={busy} className="justify-self-end">Replace credentials</Button>
      </form>}
    </Dialog>
  );
}
