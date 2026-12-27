"use client";

import { api } from "@/lib/api";
import { Button, Input, PageTitle, Select, useAction } from "./ui";
import { Wordmark } from "./wordmark";

export const TIMEZONES = Intl.supportedValuesOf("timeZone");

export function CreateWorkspace({ onCreated, onSignOut }: { onCreated: (id: string) => void; onSignOut: () => void }) {
  const { run, busy, fields } = useAction();
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-md content-center gap-6 px-4 py-12">
      <Wordmark />
      <div className="grid gap-1">
        <PageTitle>Create your workspace</PageTitle>
        <p className="text-sm text-ink-2">A workspace holds your gateways, events and team. It starts with one store; you can add more later.</p>
      </div>
      <form className="grid gap-4" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void run(async () => onCreated((await api<{ id: string }>("/workspaces", { method: "POST", body: { name: form.get("name"), timezone: form.get("timezone") } })).id));
      }}>
        <Input label="Workspace name" name="name" required maxLength={80} autoComplete="organization" error={fields.name} />
        <Select label="Timezone" name="timezone" defaultValue={TIMEZONES.includes(local) ? local : "Asia/Kolkata"} hint="Used for daily totals and for dates in imported files" error={fields.timezone}>
          {/* Some browsers still list India under its older name. */}
          {[...new Set(["Asia/Kolkata", ...TIMEZONES])].map((zone) => <option key={zone}>{zone}</option>)}
        </Select>
        <div className="flex gap-2"><Button type="submit" busy={busy}>Create workspace</Button><Button tone="quiet" onClick={onSignOut}>Sign out</Button></div>
      </form>
    </main>
  );
}
