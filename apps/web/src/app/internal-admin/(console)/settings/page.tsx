"use client";

import { useState } from "react";
import { Button, Checkbox, Load, Notice, PageHeader, Panel, Textarea, useAction, useToast } from "@/components/ui";
import { useAdmin, useAdminApi } from "@/lib/admin";
import { api } from "@/lib/api";

interface Settings { signupsEnabled: boolean; statusMessage: string }
const read = (form: HTMLFormElement): Settings => {
  const data = new FormData(form);
  return { signupsEnabled: data.has("signups"), statusMessage: String(data.get("message") ?? "") };
};

export default function AdminSettingsPage() {
  const { canConfigure } = useAdmin();
  const { run, busy, fields } = useAction();
  const toast = useToast();
  const settings = useAdminApi<Settings>("/admin/settings", { revalidateOnFocus: false });
  const [state, setState] = useState<"clean" | "changed" | "saved">("clean");
  return (
    <>
      <PageHeader title="Admin settings" description="These apply to the whole platform at once. Every change is recorded in the audit log." />
      <Panel title="Platform" flush><Load state={settings} rows={3}>{(value) => {
        const changed = (next: Settings) => next.signupsEnabled !== value.signupsEnabled || next.statusMessage !== value.statusMessage;
        return (
          <form onChange={(event) => setState(changed(read(event.currentTarget)) ? "changed" : "clean")} onSubmit={(event) => {
            event.preventDefault();
            const next = read(event.currentTarget);
            // Pressing Save again would only add a second, empty entry to the audit log.
            if (!changed(next)) return toast("Nothing has changed since the last save");
            void run(async () => { await api("/admin/settings", { method: "PUT", body: next }); await settings.mutate(); setState("saved"); }, "Configuration saved");
          }}>
            <div className="grid max-w-xl gap-5 p-5">
              {!canConfigure && <Notice tone="info">Only a superadmin can change these.</Notice>}
              <Checkbox name="signups" label="Allow new accounts" hint="Existing users are not affected" defaultChecked={value.signupsEnabled} disabled={!canConfigure} />
              <Textarea label="Status message" name="message" maxLength={300} defaultValue={value.statusMessage} disabled={!canConfigure} hint="Shown at the top of every dashboard. Leave empty to hide it" error={fields.statusMessage} />
            </div>
            {canConfigure && (
              <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-b-card border-t border-rule bg-paper-2 px-5 py-4">
                <p className="text-sm text-ink-2">{{ clean: "Changes reach every workspace as soon as you save.", changed: "You have changes that are not saved yet.", saved: "Saved. The change is in the audit log." }[state]}</p>
                <Button type="submit" busy={busy} className="min-h-11 min-w-36 px-6 max-sm:w-full">{busy ? "Saving" : "Save changes"}</Button>
              </div>
            )}
          </form>
        );
      }}</Load></Panel>
    </>
  );
}
