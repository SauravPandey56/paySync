"use client";

import Link from "next/link";
import { Filters, FilterSearch, FilterSelect, List } from "@/components/table";
import { buttonClass, Empty, PageHeader, Panel, Status } from "@/components/ui";
import { ago, count, EVENT_TYPES, PROVIDER_LABELS, providerLabel, sentence } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { DeliveryStatus, EventRow } from "@/lib/types";
import { useFilters, useList } from "@/lib/use-list";


const WORST_FIRST: DeliveryStatus[] = ["DEAD", "RETRYING", "DELIVERING", "PENDING", "DELIVERED"];
function DeliverySummary({ statuses }: { statuses: DeliveryStatus[] }) {
  const worst = WORST_FIRST.find((status) => statuses.includes(status));
  if (!worst) return <span className="text-muted">No destination</span>;
  return <Status value={worst} label={statuses.length > 1 ? `${sentence(worst)}, ${statuses.filter((status) => status === worst).length} of ${statuses.length}` : sentence(worst)} />;
}

export default function EventsPage() {
  const { workspace } = useSession();
  const [filters, setFilter] = useFilters("q", "status", "eventType", "provider", "order");
  const state = useList<EventRow>("/events", filters, workspace.id, { refreshInterval: 5000 });
  const filtered = Boolean(filters.q || filters.status || filters.eventType || filters.provider);
  return (
    <>
      <PageHeader title="Events" description="Every webhook your gateways have sent. Each one is stored before the gateway gets its answer." />
      <Panel flush>
        <Filters>
          <FilterSearch label="Payment, event or gateway ID" value={filters.q} onChange={(value) => setFilter("q", value)} />
          <FilterSelect label="Status" value={filters.status} onChange={(value) => setFilter("status", value)} options={[["RECEIVED", "Received"], ["PROCESSED", "Processed"], ["FAILED", "Failed"]]} />
          <FilterSelect label="Type" value={filters.eventType} onChange={(value) => setFilter("eventType", value)} options={EVENT_TYPES.map((type) => [type, type])} />
          <FilterSelect label="Gateway" value={filters.provider} onChange={(value) => setFilter("provider", value)} options={Object.entries(PROVIDER_LABELS)} />
          <select aria-label="Sort" value={filters.order} onChange={(event) => setFilter("order", event.target.value)} className="h-9 rounded-control border border-rule-strong bg-sheet px-3 text-sm"><option value="">Newest first</option><option value="asc">Oldest first</option></select>
        </Filters>
        <List state={state} caption="Events" empty={filtered
          ? <Empty title="No events match these filters">Search looks for exact IDs. Try clearing a filter.</Empty>
          : <Empty title="No events yet" action={<Link href="/app/gateways" className={buttonClass()}>Open gateways</Link>}>Events appear here as soon as a connected gateway sends its first webhook.</Empty>}
          columns={[
            { header: "Event", cell: (row) => <><Link href={`/app/events/${row.id}`} className="font-medium underline-offset-4 hover:underline">{row.eventType === "other" ? row.providerEventType : row.eventType}</Link>{row.duplicateCount > 0 && <span className="num block text-caption text-muted">{count(row.duplicateCount)} {row.duplicateCount === 1 ? "duplicate" : "duplicates"} ignored</span>}</> },
            { header: "Payment", cell: (row) => <span className="font-mono text-caption">{row.paymentRef ?? "—"}</span> },
            { header: "Gateway", secondary: true, cell: (row) => <>{row.gateway}{row.gateway !== providerLabel(row.provider) && <span className="apart block text-caption text-muted">{providerLabel(row.provider)}</span>}</> },
            { header: "Status", cell: (row) => <Status value={row.status} /> },
            { header: "Delivery", cell: (row) => <DeliverySummary statuses={row.deliveries} /> },
            { header: "Received", secondary: true, numeric: true, cell: (row) => <time dateTime={row.receivedAt} title={row.receivedAt} className="whitespace-nowrap text-ink-2">{ago(row.receivedAt)}</time> },
          ]} />
      </Panel>
    </>
  );
}
