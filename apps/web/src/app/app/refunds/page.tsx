"use client";

import { Filters, FilterSearch, FilterSelect, List } from "@/components/table";
import { Empty, PageHeader, Panel, Status } from "@/components/ui";
import { dateTime, money } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { Refund } from "@/lib/types";
import { useFilters, useList } from "@/lib/use-list";

export default function RefundsPage() {
  const { workspace } = useSession();
  const [filters, setFilter] = useFilters("q", "status");
  const state = useList<Refund>("/refunds", filters, workspace.id, { refreshInterval: 15_000 });
  return (
    <>
      <PageHeader title="Refunds" description="Full and partial refunds reported by your gateways." />
      <Panel flush>
        <Filters>
          <FilterSearch label="Refund or payment ID" value={filters.q} onChange={(value) => setFilter("q", value)} />
          <FilterSelect label="Status" value={filters.status} onChange={(value) => setFilter("status", value)} options={[["PENDING", "Pending"], ["PROCESSED", "Processed"], ["FAILED", "Failed"]]} />
        </Filters>
        <List state={state} caption="Refunds" empty={<Empty title={filters.q || filters.status ? "No refunds match these filters" : "No refunds yet"}>{!filters.q && !filters.status && "They appear when a gateway sends a refund event, or when you import a refund file."}</Empty>}
          columns={[
            { header: "Refund", cell: (row) => <span className="font-mono text-caption">{row.gatewayRefundId}</span> }, { header: "Payment", cell: (row) => <span className="font-mono text-caption">{row.gatewayPaymentId ?? "—"}</span> },
            { header: "Amount", numeric: true, cell: (row) => <span className="font-medium">{money(row.amountMinor, row.currency)}</span> }, { header: "Status", cell: (row) => <Status value={row.status} /> },
            { header: "Gateway", secondary: true, cell: (row) => row.connection.name }, { header: "When", numeric: true, secondary: true, cell: (row) => <span className="whitespace-nowrap">{dateTime(row.occurredAt, workspace.timezone)}</span> },
          ]} />
      </Panel>
    </>
  );
}
