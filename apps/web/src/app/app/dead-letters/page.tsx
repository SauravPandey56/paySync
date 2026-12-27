"use client";

import Link from "next/link";
import { useState } from "react";
import { ReasonDialog } from "@/components/app/replay-dialog";
import { List } from "@/components/table";
import { Button, Empty, PageHeader, Panel, Status, useToast } from "@/components/ui";
import { ago, sentence } from "@/lib/format";
import { useSend, useSession } from "@/lib/session";
import type { DeadLetter } from "@/lib/types";
import { useFilters, useList } from "@/lib/use-list";

export default function DeadLettersPage() {
  const { workspace, can } = useSession();
  const send = useSend();
  const toast = useToast();
  const [{ state: view }, setFilter] = useFilters("state");
  const resolved = view === "resolved";
  const state = useList<DeadLetter>("/dead-letters", { state: resolved ? "resolved" : "open" }, workspace.id, { refreshInterval: 10_000 });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<"replay" | "discard" | null>(null);
  const rows = state.data?.data ?? [];
  // Rows can leave the list while selected, so only count what is still visible.
  const ids = rows.filter((row) => selected.has(row.id)).map((row) => row.id);
  const selectable = !resolved && can("events:replay");
  const toggle = (id: string) => setSelected((current) => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });
  const finish = async (message: string, failed = false) => { toast(message, failed); setSelected(new Set()); await state.mutate(); };

  return (
    <>
      <PageHeader title="Dead letter queue" description="Events that ran out of retries, or failed in a way retrying cannot fix. Fix the cause, then replay them." />
      <Panel flush>
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 border-b border-rule px-5 py-2.5">
          <div role="group" aria-label="State" className="flex gap-1">
            {[["", "Open"], ["resolved", "Resolved"]].map(([value, label]) => <button key={label} type="button" aria-pressed={resolved === (value === "resolved")} onClick={() => setFilter("state", value!)} className="press h-8 rounded-control px-3 text-sm text-ink-2 hover:text-ink aria-pressed:bg-brand-soft aria-pressed:font-medium aria-pressed:text-brand">{label}</button>)}
          </div>
          {selectable && rows.length > 0 && <div className="flex items-center gap-2">
            <Button tone="quiet" small onClick={() => setSelected(ids.length === rows.length ? new Set() : new Set(rows.map((row) => row.id)))}>{ids.length === rows.length ? "Clear selection" : "Select page"}</Button>
            <Button tone="secondary" small disabled={ids.length === 0} onClick={() => setDialog("discard")}>Discard</Button>
            <Button small disabled={ids.length === 0} onClick={() => setDialog("replay")}>Replay{ids.length > 0 && ` ${ids.length}`}</Button>
          </div>}
        </div>
        <List state={state} caption="Dead letters" empty={<Empty title={resolved ? "Nothing resolved yet" : "The queue is empty"}>{resolved ? "Replayed and discarded events are listed here." : "Every event was processed and delivered, or is still being retried."}</Empty>}
          columns={[
            ...(selectable ? [{ header: "Select", cell: (row: DeadLetter) => <input type="checkbox" className="size-4 accent-brand" aria-label={`Select ${row.eventType} ${row.paymentRef ?? ""}`} checked={selected.has(row.id)} onChange={() => toggle(row.id)} /> }] : []),
            { header: "Event", cell: (row) => <><Link href={`/app/events/${row.eventId}`} className="font-medium underline-offset-4 hover:underline">{row.eventType}</Link><span className="block font-mono text-caption text-muted">{row.paymentRef}</span></> },
            { header: "Why", cell: (row) => <span className="block min-w-48 max-w-md">{sentence(row.errorClass)}<span className="apart block text-caption text-ink-2">{row.reason}</span></span> },
            { header: "Destination", secondary: true, cell: (row) => <span className="block max-w-xs truncate font-mono text-caption">{row.destination ?? "Not reached"}</span> },
            ...(resolved ? [{ header: "Outcome", cell: (row: DeadLetter) => <Status value={row.resolution ?? ""} /> }] : []),
            { header: "Since", numeric: true, cell: (row) => <span className="whitespace-nowrap text-ink-2">{ago(row.resolvedAt ?? row.createdAt)}</span> },
          ]} />
      </Panel>
      <ReasonDialog open={dialog === "replay"} title={`Replay ${ids.length} ${ids.length === 1 ? "event" : "events"}`} confirm="Replay" body="Each event is sent to its original destination with its original ID and a fresh set of retries." onClose={() => setDialog(null)}
        onConfirm={async (reason) => {
          const result = await send<{ queued: number; skipped: Array<{ reason: string }> }>("POST", "/dead-letters/replay", { ids, reason });
          const [first] = result.skipped;
          await finish(first ? `${result.queued} queued, ${result.skipped.length} skipped: ${first.reason}` : `${result.queued} queued`, result.queued === 0);
        }} />
      <ReasonDialog open={dialog === "discard"} danger title={`Discard ${ids.length} ${ids.length === 1 ? "event" : "events"}`} confirm="Discard" body="They leave this queue without being sent. The events themselves stay stored and can still be sent from their own page." onClose={() => setDialog(null)}
        onConfirm={async (reason) => { const { discarded } = await send<{ discarded: number }>("POST", "/dead-letters/discard", { ids, reason }); await finish(`${discarded} discarded`); }} />
    </>
  );
}
