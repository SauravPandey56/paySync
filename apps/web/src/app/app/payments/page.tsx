"use client";

import Link from "next/link";
import { Filters, FilterSearch, FilterSelect, List } from "@/components/table";
import { buttonClass, Empty, PageHeader, Panel, Status } from "@/components/ui";
import { dateTime, money, PROVIDER_LABELS } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { Payment } from "@/lib/types";
import { useFilters, useList } from "@/lib/use-list";

export default function PaymentsPage() {
  const { workspace } = useSession();
  const [filters, setFilter] = useFilters("q", "status", "provider", "sort");
  const state = useList<Payment>("/payments", filters, workspace.id, { refreshInterval: 15_000 });
  return (
    <>
      <PageHeader title="Payments" description="Built from webhooks, API sync and CSV imports. Every change keeps a record of what it replaced." />
      <Panel flush>
        <Filters>
          <FilterSearch label="Payment, order or reference" value={filters.q} onChange={(value) => setFilter("q", value)} />
          <FilterSelect label="Status" value={filters.status} onChange={(value) => setFilter("status", value)} options={[["CAPTURED", "Captured"], ["AUTHORIZED", "Authorised"], ["FAILED", "Failed"], ["CREATED", "Created"]]} />
          <FilterSelect label="Gateway" value={filters.provider} onChange={(value) => setFilter("provider", value)} options={Object.entries(PROVIDER_LABELS)} />
          <select aria-label="Sort" value={filters.sort} onChange={(event) => setFilter("sort", event.target.value)} className="h-9 rounded-control border border-rule-strong bg-sheet px-3 text-sm"><option value="">Newest first</option><option value="amountMinor">Largest first</option></select>
        </Filters>
        <List state={state} caption="Payments" empty={filters.q || filters.status || filters.provider ? <Empty title="No payments match these filters">Search looks for exact IDs.</Empty> : <Empty title="No payments yet" action={<Link href="/app/reconciliation/import" className={buttonClass("secondary")}>Import a CSV</Link>}>They appear when a gateway sends its first payment event. You can also import past payments from a file.</Empty>}
          columns={[
            { header: "Payment", cell: (row) => <><Link href={`/app/payments/${row.id}`} className="font-mono text-caption underline-offset-4 hover:underline">{row.gatewayPaymentId}</Link>{row.orderRef && <span className="block text-caption text-muted">Order {row.orderRef}</span>}</> },
            { header: "Amount", numeric: true, cell: (row) => <span className="font-medium">{money(row.amountMinor, row.currency)}</span> },
            { header: "Refunded", numeric: true, secondary: true, cell: (row) => (BigInt(row.refundedMinor) === 0n ? <span className="text-muted">None</span> : money(row.refundedMinor, row.currency)) },
            { header: "Status", cell: (row) => <Status value={row.status} /> },
            { header: "Gateway", secondary: true, cell: (row) => row.connection.name },
            { header: "Paid", numeric: true, secondary: true, cell: (row) => <span className="whitespace-nowrap">{dateTime(row.occurredAt, workspace.timezone)}</span> },
          ]} />
      </Panel>
    </>
  );
}
