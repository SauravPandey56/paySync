"use client";

import { GatewayFilter, Muted, PeriodFilter, To, Workspace, WorkspaceFilter } from "@/components/admin/cells";
import { Filters, FilterSearch, FilterSelect, List } from "@/components/table";
import { Empty, PageHeader, Panel, Status } from "@/components/ui";
import type { AdminEvent } from "@/lib/admin-types";
import { dateTime, EVENT_TYPES, providerLabel, sentence } from "@/lib/format";
import { useFilters, useList } from "@/lib/use-list";

const DELIVERY = ["DELIVERED", "RETRYING", "DEAD", "PENDING", "DELIVERING"];
export default function EventsPage() {
  const [filters, setFilter] = useFilters("q", "status", "delivery", "provider", "eventType", "period", "tenantId");
  const state = useList<AdminEvent>("/admin/events", filters, null);
  return (
    <>
      <PageHeader title="Webhook events" description="What gateways sent, and whether merchants received it. The contents of an event are visible only to the workspace that owns it." />
      <Panel flush>
        <Filters>
          <FilterSearch label="Payment ID or event ID" value={filters.q} onChange={(value) => setFilter("q", value)} />
          <FilterSelect label="Processing" value={filters.status} onChange={(value) => setFilter("status", value)} options={[["RECEIVED", "Waiting"], ["PROCESSED", "Processed"], ["FAILED", "Failed"]]} />
          <FilterSelect label="Delivery" value={filters.delivery} onChange={(value) => setFilter("delivery", value)} options={DELIVERY.map((id) => [id, id === "DEAD" ? "Gave up" : sentence(id)])} />
          <GatewayFilter value={filters.provider} onChange={(value) => setFilter("provider", value)} /><FilterSelect label="Event type" value={filters.eventType} onChange={(value) => setFilter("eventType", value)} options={EVENT_TYPES.map((type) => [type, type])} />
          <PeriodFilter value={filters.period} onChange={(value) => setFilter("period", value)} /><WorkspaceFilter id={filters.tenantId} onClear={() => setFilter("tenantId", "")} />
        </Filters>
        <List state={state} caption="Webhook events" empty={<Empty title="No events found">{Object.values(filters).some(Boolean) ? "Nothing matches these filters. A search needs the whole ID." : "Events appear here when a gateway sends its first webhook."}</Empty>} columns={[
          { header: "Event", cell: (row) => <><To to={`/events/${row.id}`}>{row.eventType}</To>{row.paymentRef && <span className="block break-all font-mono text-caption text-muted">{row.paymentRef}</span>}</> },
          { header: "Workspace", cell: (row) => <Workspace tenant={row.tenant} /> }, { header: "Gateway", secondary: true, cell: (row) => <>{providerLabel(row.provider)}{row.duplicateCount > 0 && <Muted>{row.duplicateCount} repeats ignored</Muted>}</> },
          { header: "Processing", cell: (row) => <Status value={row.status} label={row.status === "RECEIVED" ? "Waiting" : sentence(row.status)} /> },
          { header: "Delivery", cell: (row) => (row.deliveries.length === 0 ? <span className="text-muted">Not sent on</span> : <span className="flex flex-wrap gap-1">{row.deliveries.map((status, index) => <Status key={index} value={status} label={status === "DEAD" ? "Gave up" : sentence(status)} />)}</span>) },
          { header: "Received", numeric: true, secondary: true, cell: (row) => <span className="whitespace-nowrap">{dateTime(row.receivedAt)}</span> },
        ]} />
      </Panel>
    </>
  );
}
