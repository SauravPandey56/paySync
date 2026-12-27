"use client";

import { useState } from "react";
import { TIMEZONES } from "@/components/create-workspace";
import { Table } from "@/components/table";
import { Button, Input, Load, Panel, Select, useAction } from "@/components/ui";
import { date } from "@/lib/format";
import { useApi, useSend, useSession } from "@/lib/session";
import type { Store, WorkspaceDetail } from "@/lib/types";

export default function WorkspaceSettingsPage() {
  const { can, refresh, workspace } = useSession();
  const send = useSend();
  const general = useAction();
  const slack = useAction();
  const store = useAction();
  const [formKey, setFormKey] = useState(0);
  const state = useApi<WorkspaceDetail>("/workspace");
  const stores = useApi<{ data: Store[] }>("/stores");
  const mayManage = can("settings:manage");
  return (
    <div className="grid gap-4">
      <Panel title="General"><Load state={state} rows={3}>{(detail) => (
        <form className="grid max-w-md gap-4" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void general.run(async () => { await send("PATCH", "/workspace", { name: form.get("name"), timezone: form.get("timezone") }); await Promise.all([state.mutate(), refresh()]); }, "Workspace saved");
        }}>
          <Input label="Name" name="name" required maxLength={80} defaultValue={detail.name} disabled={!mayManage} error={general.fields.name} />
          <Select label="Timezone" name="timezone" defaultValue={detail.timezone} disabled={!mayManage} hint="Daily totals and imported dates without an offset use this">{[...new Set([detail.timezone, ...TIMEZONES])].map((zone) => <option key={zone}>{zone}</option>)}</Select>
          {mayManage && <Button type="submit" busy={general.busy} className="justify-self-start">Save</Button>}
        </form>
      )}</Load></Panel>
      <Panel title="Stores" flush>
        <Load state={stores} rows={2}>{({ data }) => <Table caption="Stores" rows={data} columns={[{ header: "Name", cell: (row) => row.name }, { header: "Gateways", numeric: true, cell: (row) => row.gateways }, { header: "Created", numeric: true, cell: (row) => date(row.createdAt, workspace.timezone) }]} />}</Load>
        {mayManage && <form key={formKey} className="flex flex-wrap items-end gap-2 border-t border-rule p-5" onSubmit={(event) => {
          event.preventDefault();
          const name = new FormData(event.currentTarget).get("name");
          void store.run(async () => { await send("POST", "/stores", { name }); setFormKey((key) => key + 1); await stores.mutate(); }, "Store added");
        }}><div className="w-full max-w-xs"><Input label="Add a store" name="name" required maxLength={80} error={store.fields.name} /></div><Button type="submit" tone="secondary" busy={store.busy}>Add store</Button></form>}
      </Panel>
      <Panel title="Slack">
        <p className="max-w-[60ch] text-sm text-ink-2">{state.data?.slackConnected ? "Alerts are posted to your Slack channel. The address is stored encrypted and is not shown." : "Post alerts to a channel with a Slack incoming webhook."}</p>
        {mayManage && <form className="mt-4 grid max-w-xl gap-4" onSubmit={(event) => {
          event.preventDefault();
          const element = event.currentTarget;
          void slack.run(async () => { await send("PATCH", "/workspace", { slackWebhookUrl: new FormData(element).get("url") }); element.reset(); await state.mutate(); }, "Slack connected");
        }}>
          <Input label="Incoming webhook address" name="url" type="url" required autoComplete="off" placeholder="https://hooks.slack.com/services/…" error={slack.fields.slackWebhookUrl} />
          <div className="flex gap-2"><Button type="submit" tone="secondary" busy={slack.busy}>{state.data?.slackConnected ? "Replace" : "Connect Slack"}</Button>{state.data?.slackConnected && <Button tone="quiet" onClick={() => void slack.run(async () => { await send("PATCH", "/workspace", { slackWebhookUrl: "" }); await state.mutate(); }, "Slack disconnected")}>Disconnect</Button>}</div>
        </form>}
      </Panel>
    </div>
  );
}
