"use client";

import { Button, Load, Panel, useAction } from "@/components/ui";
import { useApi, useSend, useSession } from "@/lib/session";
import type { Preference } from "@/lib/types";

const CHANNELS = [["email", "Email"], ["slack", "Slack"], ["inApp", "In the app"]] as const;

export default function NotificationSettingsPage() {
  const { can } = useSession();
  const send = useSend();
  const { run, busy } = useAction();
  const state = useApi<{ data: Preference[] }>("/notifications/preferences", { revalidateOnFocus: false });
  const mayManage = can("settings:manage");
  return (
    <Panel flush><Load state={state}>{({ data }) => (
      <form onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void run(async () => { await send("PUT", "/notifications/preferences", { preferences: data.map(({ type }) => ({ type, email: form.has(`${type}.email`), slack: form.has(`${type}.slack`), inApp: form.has(`${type}.inApp`) })) }); await state.mutate(); }, "Preferences saved");
      }}>
        <div className="overflow-x-auto"><table aria-label="Where each alert is sent" className="w-full text-sm">
          <thead><tr className="border-b border-rule text-caption text-muted"><th scope="col" className="px-5 py-2.5 text-left font-medium">Alert</th>{CHANNELS.map(([key, label]) => <th key={key} scope="col" className="px-3 py-2.5 font-medium">{label}</th>)}</tr></thead>
          <tbody>{data.map((row) => <tr key={row.type} className="border-b border-rule"><th scope="row" className="px-5 py-3 text-left font-normal">{row.label}</th>{CHANNELS.map(([key, label]) => <td key={key} className="px-3 text-center"><input type="checkbox" name={`${row.type}.${key}`} defaultChecked={row[key]} disabled={!mayManage} aria-label={`${row.label}: ${label}`} className="size-4 accent-brand" /></td>)}</tr>)}</tbody>
        </table></div>
        <div className="flex flex-wrap items-center justify-between gap-3 p-5"><p className="max-w-[60ch] text-caption text-muted">Emails go to owners and admins. Repeats of the same problem join one alert instead of sending another.</p>{mayManage && <Button type="submit" busy={busy}>Save</Button>}</div>
      </form>
    )}</Load></Panel>
  );
}
