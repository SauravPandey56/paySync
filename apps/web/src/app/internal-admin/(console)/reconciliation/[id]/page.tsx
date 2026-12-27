"use client";

import { useParams } from "next/navigation";
import { Code, Workspace } from "@/components/admin/cells";
import { Figures } from "@/components/admin/kpi";
import { Ranked } from "@/components/app/charts";
import { Filters, FilterSelect, List } from "@/components/table";
import { Details, Empty, Load, Notice, PageHeader, Panel, Status } from "@/components/ui";
import { useAdmin, useAdminApi } from "@/lib/admin";
import type { AdminRunDetail, AdminRunItem } from "@/lib/admin-types";
import { count, dateTime, money, percent, period, sentence } from "@/lib/format";
import { useFilters, useList } from "@/lib/use-list";

const DIFFERENCES = ["MISSING_INTERNAL_RECORD", "MISSING_GATEWAY_RECORD", "AMOUNT_MISMATCH", "CURRENCY_MISMATCH", "STATUS_MISMATCH", "REFUND_MISMATCH", "FEE_MISMATCH", "SETTLEMENT_MISMATCH", "DUPLICATE_RECORD"];

export default function RunPage() {
  const { id } = useParams<{ id: string }>();
  const { base } = useAdmin();
  const state = useAdminApi<AdminRunDetail>(`/admin/runs/${id}`, { refreshInterval: (run) => (run?.status === "QUEUED" || run?.status === "RUNNING" ? 2000 : 0) });
  return (
    <Load state={state} rows={10}>{(run) => (
      <>
        <PageHeader back={{ href: `${base}/reconciliation`, label: "All runs" }} tab={period(run, run.timezone)} title={<span className="flex flex-wrap items-center gap-3">{period(run, run.timezone)}<Status after value={run.status} /></span>} description={<>For <Workspace tenant={run.tenant} />, using days in {run.timezone}.</>} />
        <div className="grid gap-4">
          {run.status === "FAILED" && <Notice tone="bad">{run.error ?? "This run failed. The merchant can start a new one"}</Notice>}
          {(run.status === "QUEUED" || run.status === "RUNNING") && <Notice tone="info">Records are still being compared. This page updates by itself.</Notice>}
          {run.summary && <Figures items={[
            { label: "Matched", value: percent(run.summary.matched, run.summary.records) ?? "—", note: run.summary.records === 0 ? "No records in this period" : `${count(run.summary.matched)} of ${count(run.summary.records)} records` }, { label: "Differences", value: count(run.summary.mismatched), bad: run.summary.mismatched > 0 },
            { label: "Not reviewed yet", value: count(run.toReview), note: run.toReview > 0 ? "Its members review these" : run.summary.mismatched > 0 ? "Every difference was reviewed" : "Nothing to review" }, { label: "Compared", value: count(run.summary.payments), note: `payments with ${count(run.summary.orders)} orders and ${count(run.summary.settlements)} settlements` },
          ]} />}
          {run.summary && run.summary.mismatched > 0 && <Panel title="Kinds of difference"><Ranked rows={DIFFERENCES.filter((key) => (run.summary!.counts[key] ?? 0) > 0).map((key) => ({ label: sentence(key), value: run.summary!.counts[key]! })).sort((a, b) => b.value - a.value)} /></Panel>}
          <Panel title="Record"><Details items={[["Gateway", run.gateway ?? "All connected gateways"], ["Started by", run.scheduleId ? "A schedule" : "A member"], ["Settlement allowance", `${run.settlementLagDays} days`], ["Started", dateTime(run.createdAt)], ["Finished", run.completedAt ? dateTime(run.completedAt) : "Not yet"]]} /></Panel>
          {run.status === "COMPLETED" && (run.summary?.records ?? 0) > 0 && <Panel title="Results" flush><Items runId={id} /></Panel>}
        </div>
      </>
    )}</Load>
  );
}

function Items({ runId }: { runId: string }) {
  const [filters, setFilter] = useFilters("status", "review");
  // Differences come first: they are the reason to open a run.
  const state = useList<AdminRunItem>(`/admin/runs/${runId}/items`, { ...filters, onlyMismatches: filters.status ? "" : "true" }, null);
  return (
    <>
      <Filters>
        <FilterSelect label="Differences" value={filters.status} onChange={(value) => setFilter("status", value)} options={[...DIFFERENCES.map((id): [string, string] => [id, sentence(id)]), ["MATCHED", "Matched records"]]} />
        <FilterSelect label="Review" value={filters.review} onChange={(value) => setFilter("review", value)} options={[["OPEN", "Open"], ["UNDER_REVIEW", "Under review"], ["RESOLVED", "Resolved"]]} />
      </Filters>
      <List state={state} caption="Results" empty={<Empty title={filters.status || filters.review ? "No results match these filters" : "Every record agreed"} />} columns={[
        { header: "Record", cell: (row) => <Code>{row.orderRef ?? row.gatewayPaymentId ?? row.settlementRef}{row.orderRef && row.gatewayPaymentId && <span className="apart block text-muted">{row.gatewayPaymentId}</span>}</Code> }, { header: "Result", cell: (row) => <Status value={row.status} /> },
        { header: "Explanation", cell: (row) => <span className="block max-w-xl sm:min-w-56">{row.explanation}{row.reviewNote && <span className="apart mt-1 block text-caption text-muted">Note: {row.reviewNote}</span>}</span> },
        { header: "Expected", numeric: true, secondary: true, cell: (row) => money(row.expectedMinor, row.currency) }, { header: "Actual", numeric: true, secondary: true, cell: (row) => money(row.actualMinor, row.currency) }, { header: "Review", numeric: true, cell: (row) => (row.status === "MATCHED" ? <span className="text-muted">Not needed</span> : <Status value={row.review} />) },
      ]} />
    </>
  );
}
