"use client";

import { PeriodFilter, To, Workspace, WorkspaceFilter } from "@/components/admin/cells";
import { Filters, FilterSelect, List } from "@/components/table";
import { Empty, PageHeader, Panel, Status } from "@/components/ui";
import type { AdminRun } from "@/lib/admin-types";
import { count, dateTime, percent, period, sentence } from "@/lib/format";
import { useFilters, useList } from "@/lib/use-list";

export default function ReconciliationPage() {
  const [filters, setFilter] = useFilters("status", "period", "tenantId");
  const state = useList<AdminRun>("/admin/runs", filters, null);
  return (
    <>
      <PageHeader title="Reconciliation" description="Each run compares what the gateways reported with a merchant's own orders and settlements. Merchants start runs and review the differences." />
      <Panel flush>
        <Filters><FilterSelect label="Status" value={filters.status} onChange={(value) => setFilter("status", value)} options={["COMPLETED", "FAILED", "RUNNING", "QUEUED", "CANCELED"].map((id) => [id, sentence(id)])} /><PeriodFilter value={filters.period} onChange={(value) => setFilter("period", value)} /><WorkspaceFilter id={filters.tenantId} onClear={() => setFilter("tenantId", "")} /></Filters>
        <List state={state} caption="Reconciliation runs" empty={<Empty title="No runs found">{Object.values(filters).some(Boolean) ? "Nothing matches these filters." : "Runs appear here when a merchant starts one or a schedule does."}</Empty>} columns={[
          { header: "Days compared", cell: (row) => <To to={`/reconciliation/${row.id}`}>{period(row, row.timezone)}</To> }, { header: "Workspace", cell: (row) => <Workspace tenant={row.tenant} /> }, { header: "Status", cell: (row) => <Status value={row.status} /> },
          { header: "Matched", numeric: true, cell: (row) => (row.summary ? (row.summary.records === 0 ? <span className="text-muted">No records</span> : <>{percent(row.summary.matched, row.summary.records)}<span className="apart block text-caption text-muted">{count(row.summary.matched)} of {count(row.summary.records)}</span></>) : "—") },
          { header: "Differences", numeric: true, cell: (row) => (row.summary ? <span className={row.summary.mismatched > 0 ? "font-medium text-bad" : ""}>{count(row.summary.mismatched)}</span> : "—") },
          { header: "Started by", secondary: true, cell: (row) => (row.scheduleId ? "A schedule" : "A member") }, { header: "Started", numeric: true, secondary: true, cell: (row) => <span className="whitespace-nowrap">{dateTime(row.createdAt)}</span> },
        ]} />
      </Panel>
    </>
  );
}
