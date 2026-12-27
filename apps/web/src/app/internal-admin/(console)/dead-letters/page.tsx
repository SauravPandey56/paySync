"use client";

import { Code, Muted, PeriodFilter, To, Workspace, WorkspaceFilter } from "@/components/admin/cells";
import { Filters, List, Table } from "@/components/table";
import { Empty, Load, PageHeader, Panel, Status } from "@/components/ui";
import { useAdminApi } from "@/lib/admin";
import type { AdminDelivery } from "@/lib/admin-types";
import { ago, count, dateTime, sentence } from "@/lib/format";
import { useFilters, useList } from "@/lib/use-list";

interface Group { tenantId: string; tenant: string; errorClass: string; count: number; oldest: string }

export default function FailedDeliveriesPage() {
  const [filters, setFilter] = useFilters("status", "period", "tenantId");
  const groups = useAdminApi<{ data: Group[] }>("/admin/dead-letters", { refreshInterval: 15_000 });
  const status = filters.status || "DEAD";
  const state = useList<AdminDelivery>("/admin/deliveries", { ...filters, status }, null);
  return (
    <>
      <PageHeader title="Failed deliveries" description="Events a merchant's server did not accept. Only the workspace's own members can read or replay them, from their dashboard." />
      <div className="grid gap-4">
        <Panel title="Waiting for a merchant" flush><Load state={groups} rows={3}>{({ data }) => (data.length === 0 ? <Empty title="Nothing is waiting">Every failed event has been replayed or closed.</Empty> : <Table caption="Open failures by workspace and cause" rows={data.map((row) => ({ ...row, id: `${row.tenantId}:${row.errorClass}` }))} columns={[
          { header: "Workspace", cell: (row) => <span className="font-medium"><Workspace tenant={{ id: row.tenantId, name: row.tenant }} /></span> }, { header: "Cause", cell: (row) => sentence(row.errorClass) }, { header: "Open", numeric: true, cell: (row) => count(row.count) }, { header: "Oldest", numeric: true, cell: (row) => ago(row.oldest) },
        ]} />)}</Load></Panel>
        <Panel title="Deliveries" flush>
          <Filters>
            <select aria-label="Status" value={status} onChange={(event) => setFilter("status", event.target.value)} className="h-9 rounded-control border border-rule-strong bg-sheet px-3 text-sm"><option value="DEAD">Gave up</option><option value="RETRYING">Retrying</option><option value="PENDING">Waiting</option><option value="DELIVERED">Accepted</option></select>
            <PeriodFilter value={filters.period} onChange={(value) => setFilter("period", value)} /><WorkspaceFilter id={filters.tenantId} onClear={() => setFilter("tenantId", "")} />
          </Filters>
          <List state={state} caption="Deliveries" empty={<Empty title="No deliveries like this">Change the status or period to see others.</Empty>} columns={[
            { header: "Event", cell: (row) => <><To to={`/events/${row.eventId}`}>{row.eventType}</To><Muted><Code>{row.destination}</Code></Muted></> }, { header: "Workspace", cell: (row) => <Workspace tenant={row.tenant} /> },
            { header: "Status", cell: (row) => <Status value={row.status} label={row.status === "DEAD" ? "Gave up" : row.status === "DELIVERED" ? "Accepted" : sentence(row.status)} /> },
            { header: "Problem", cell: (row) => (row.status !== "DELIVERED" && row.lastErrorClass ? <>{sentence(row.lastErrorClass)}{row.lastStatusCode && <Muted>HTTP {row.lastStatusCode}</Muted>}</> : <span className="text-muted">None</span>) },
            { header: "Attempts", numeric: true, cell: (row) => `${row.attemptCount} of ${row.attemptLimit}` }, { header: status === "RETRYING" ? "Next attempt" : "Updated", numeric: true, secondary: true, cell: (row) => <span className="whitespace-nowrap">{status === "RETRYING" ? ago(row.nextAttemptAt) : dateTime(row.updatedAt)}</span> },
          ]} />
        </Panel>
      </div>
    </>
  );
}
