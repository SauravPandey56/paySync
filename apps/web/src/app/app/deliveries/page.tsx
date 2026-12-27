"use client";

import Link from "next/link";
import { Filters, FilterSelect, List } from "@/components/table";
import { buttonClass, Empty, PageHeader, Panel, Status } from "@/components/ui";
import { ago } from "@/lib/format";
import { useApi, useSession } from "@/lib/session";
import type { DeliveryRow, Endpoint } from "@/lib/types";
import { useFilters, useList } from "@/lib/use-list";

export default function DeliveriesPage() {
  const { workspace } = useSession();
  const [filters, setFilter] = useFilters("status", "endpointId");
  const endpoints = useApi<{ data: Endpoint[] }>("/endpoints");
  const state = useList<DeliveryRow>("/deliveries", filters, workspace.id, { refreshInterval: 5000 });
  return (
    <>
      <PageHeader title="Deliveries" description="What PaySync has sent to your servers, and how each one answered." />
      <Panel flush>
        <Filters>
          <FilterSelect label="Status" value={filters.status} onChange={(value) => setFilter("status", value)} options={[["PENDING", "Pending"], ["DELIVERING", "Delivering"], ["RETRYING", "Retrying"], ["DELIVERED", "Delivered"], ["DEAD", "Dead"]]} />
          <FilterSelect label="Destination" value={filters.endpointId} onChange={(value) => setFilter("endpointId", value)} options={(endpoints.data?.data ?? []).map((endpoint) => [endpoint.id, endpoint.description || endpoint.url])} />
        </Filters>
        <List state={state} caption="Deliveries" empty={filters.status || filters.endpointId ? <Empty title="No deliveries match these filters" /> : <Empty title="Nothing sent yet" action={<Link href="/app/destinations" className={buttonClass()}>Add a destination</Link>}>Add your server as a destination and PaySync forwards every subscribed event to it.</Empty>}
          columns={[
            { header: "Event", cell: (row) => <><Link href={`/app/events/${row.eventId}`} className="font-medium underline-offset-4 hover:underline">{row.event.eventType}</Link><span className="block font-mono text-caption text-muted">{row.event.paymentRef}</span></> },
            { header: "Destination", secondary: true, cell: (row) => <span className="block max-w-xs truncate font-mono text-caption" title={row.endpoint.url}>{row.endpoint.url}</span> },
            { header: "Status", cell: (row) => <Status value={row.status} /> },
            { header: "Attempts", numeric: true, cell: (row) => `${row.attemptCount} of ${row.attemptLimit}` },
            { header: "Last answer", secondary: true, cell: (row) => row.lastStatusCode ? `HTTP ${row.lastStatusCode}` : (row.lastError ?? "—") },
            { header: "Next or finished", numeric: true, cell: (row) => <span className="whitespace-nowrap text-ink-2">{ago(row.deliveredAt ?? row.nextAttemptAt ?? row.createdAt)}</span> },
          ]} />
      </Panel>
    </>
  );
}
