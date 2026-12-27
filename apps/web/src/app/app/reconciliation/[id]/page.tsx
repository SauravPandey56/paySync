"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { Ranked } from "@/components/app/charts";
import { Filters, FilterSelect, List } from "@/components/table";
import { Button, Dialog, Empty, Load, Loading, Notice, PageHeader, Panel, Select, Status, Textarea, useAction } from "@/components/ui";
import { download, toQuery } from "@/lib/api";
import { count, money, percent, period, sentence } from "@/lib/format";
import { useApi, useSend, useSession } from "@/lib/session";
import type { Review, Run, RunItem } from "@/lib/types";
import { useFilters, useList } from "@/lib/use-list";

const STATUSES = ["MATCHED", "MISSING_INTERNAL_RECORD", "MISSING_GATEWAY_RECORD", "AMOUNT_MISMATCH", "CURRENCY_MISMATCH", "STATUS_MISMATCH", "REFUND_MISMATCH", "FEE_MISMATCH", "SETTLEMENT_MISMATCH", "DUPLICATE_RECORD"];

export default function RunPage() {
  const { id } = useParams<{ id: string }>();
  const { workspace, can } = useSession();
  const send = useSend();
  const { run: act, busy } = useAction();
  const [filters, setFilter] = useFilters("status", "review", "view");
  const state = useApi<Run>(`/reconciliation/runs/${id}`, { refreshInterval: (run) => (run?.status === "QUEUED" || run?.status === "RUNNING" ? 1000 : 0) });
  // Differences first: that is what someone opens a run to see.
  const params: Record<string, string> = { status: filters.status, review: filters.review, onlyMismatches: filters.status || filters.view === "all" ? "" : "true" };
  return (
    <Load state={state}>{(run) => (
      <>
        <PageHeader back={{ href: "/app/reconciliation", label: "Reconciliation" }} title={period(run, run.timezone)}
          description={`Days in ${run.timezone}, with ${run.settlementLagDays} days allowed for settlement`}
          actions={run.status === "COMPLETED" && <Button tone="secondary" busy={busy} onClick={() => void act(() => download(`/reconciliation/runs/${id}/export${toQuery(params)}`, `paysync-reconciliation-${id}.csv`, workspace.id), "Report downloaded")}>Export this view</Button>} />
        {run.status === "FAILED" && <Notice tone="bad">{run.error ?? "This run failed. Start a new one"}</Notice>}
        {run.status === "CANCELED" && <Notice tone="info">This run was canceled, so it has no results.</Notice>}
        {(run.status === "QUEUED" || run.status === "RUNNING") && (
          <Panel title="Comparing records" action={can("reconciliation:write") && <Button tone="secondary" small busy={busy} onClick={() => void act(async () => { await send("POST", `/reconciliation/runs/${id}/cancel`); await state.mutate(); }, "Run canceled")}>Cancel run</Button>}><Loading rows={4} /></Panel>
        )}
        {run.status === "COMPLETED" && run.summary && (
          <div className="grid gap-4">
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <Panel title="Result">
                <p className="num text-4xl font-medium tracking-tight"><span data-testid="match-rate" className={run.summary.records > 0 && run.summary.mismatched === 0 ? "closed" : ""}>{percent(run.summary.matched, run.summary.records) ?? "—"}</span></p>
                <p className="mt-1 text-sm text-ink-2">{run.summary.records === 0 ? "There were no records in this period" : `${count(run.summary.matched)} of ${count(run.summary.records)} records matched`}</p>
                <p className="num mt-4 text-caption text-muted">Compared {count(run.summary.orders)} orders, {count(run.summary.payments)} payments and {count(run.summary.settlements)} settlements.</p>
              </Panel>
              <Panel title="By result"><Ranked rows={Object.entries(run.summary.counts).filter(([, value]) => value > 0).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label: sentence(label), value }))} /></Panel>
            </div>
            <Panel flush>
              <Filters>
                <FilterSelect label="Result" value={filters.status} onChange={(value) => setFilter("status", value)} options={STATUSES.map((status) => [status, sentence(status)])} />
                <FilterSelect label="Review" value={filters.review} onChange={(value) => setFilter("review", value)} options={[["OPEN", "Open"], ["UNDER_REVIEW", "Under review"], ["RESOLVED", "Resolved"]]} />
                {!filters.status && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-brand" checked={filters.view !== "all"} onChange={(event) => setFilter("view", event.target.checked ? "" : "all")} />Differences only</label>}
              </Filters>
              <Items runId={id} params={params} />
            </Panel>
          </div>
        )}
      </>
    )}</Load>
  );
}

function Items({ runId, params }: { runId: string; params: Record<string, string> }) {
  const { workspace, can } = useSession();
  const state = useList<RunItem>(`/reconciliation/runs/${runId}/items`, params, workspace.id);
  const [reviewing, setReviewing] = useState<RunItem | null>(null);
  return (
    <>
      <List state={state} caption="Results" empty={params.onlyMismatches && !params.review ? <Empty title="Everything agrees">Every record in this period matched on amount, currency, refunds and settlement.</Empty> : <Empty title="No results match these filters" />}
        columns={[
          { header: "Record", cell: (row) => <span className="font-mono text-caption">{row.orderRef ?? row.gatewayPaymentId ?? row.settlementRef}{row.orderRef && row.gatewayPaymentId && <span className="apart block text-muted">{row.gatewayPaymentId}</span>}</span> },
          { header: "Result", cell: (row) => <><Status value={row.status} /><span className="apart mt-1.5 block text-caption text-ink-2 lg:hidden">{row.explanation}</span></> },
          { header: "Explanation", secondary: true, cell: (row) => <span className="block min-w-64 max-w-xl">{row.explanation}{row.reviewNote && <span className="apart mt-1 block text-caption text-muted">Note: {row.reviewNote}</span>}</span> },
          { header: "Expected", numeric: true, secondary: true, cell: (row) => money(row.expectedMinor, row.currency) },
          { header: "Actual", numeric: true, secondary: true, cell: (row) => money(row.actualMinor, row.currency) },
          { header: "Review", cell: (row) => (row.status === "MATCHED" ? <span className="text-muted">Not needed</span> : can("reconciliation:write") ? <Button tone="secondary" small onClick={() => setReviewing(row)}>{sentence(row.review)}</Button> : <Status value={row.review} />) },
        ]} />
      <ReviewDialog item={reviewing} onClose={() => setReviewing(null)} onSaved={() => state.mutate()} />
    </>
  );
}

function ReviewDialog({ item, onClose, onSaved }: { item: RunItem | null; onClose: () => void; onSaved: () => unknown }) {
  const send = useSend();
  const { run, busy, fields } = useAction();
  return (
    <Dialog title="Review this difference" open={item !== null} onClose={onClose}>
      {item && <form className="grid gap-4" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void run(async () => { await send("PATCH", `/reconciliation/items/${item.id}`, { review: form.get("review") as Review, note: form.get("note") }); onClose(); await onSaved(); }, "Review saved");
      }}>
        <p className="text-sm text-ink-2">{item.explanation}</p>
        <Select label="State" name="review" defaultValue={item.review}><option value="OPEN">Open</option><option value="UNDER_REVIEW">Under review</option><option value="RESOLVED">Resolved</option></Select>
        <Textarea label="Note" name="note" defaultValue={item.reviewNote ?? ""} maxLength={1000} hint="Required when you mark it resolved. The result itself is never changed" error={fields.note} />
        <Button type="submit" busy={busy} className="justify-self-end">Save review</Button>
      </form>}
    </Dialog>
  );
}
