"use client";

import { Code, GatewayFilter, Muted, PeriodFilter, To, Workspace, WorkspaceFilter } from "@/components/admin/cells";
import { Filters, FilterSearch, FilterSelect, List } from "@/components/table";
import { Empty, PageHeader, Panel, Status } from "@/components/ui";
import type { AdminPayment } from "@/lib/admin-types";
import { dateTime, money, providerLabel } from "@/lib/format";
import { useFilters, useList } from "@/lib/use-list";

export default function PaymentsPage() {
  const [filters, setFilter] = useFilters("q", "status", "provider", "period", "tenantId");
  const state = useList<AdminPayment>("/admin/payments", filters, null);
  return (
    <>
      <PageHeader title="Payments" description="Payments recorded from every connected gateway. PaySync records them; the money itself never passes through it." />
      <Panel flush>
        <Filters>
          <FilterSearch label="Payment ID or order reference" value={filters.q} onChange={(value) => setFilter("q", value)} />
          <FilterSelect label="Status" value={filters.status} onChange={(value) => setFilter("status", value)} options={[["CAPTURED", "Captured"], ["AUTHORIZED", "Authorized"], ["CREATED", "Created"], ["FAILED", "Failed"]]} />
          <GatewayFilter value={filters.provider} onChange={(value) => setFilter("provider", value)} /><PeriodFilter value={filters.period} onChange={(value) => setFilter("period", value)} /><WorkspaceFilter id={filters.tenantId} onClear={() => setFilter("tenantId", "")} />
        </Filters>
        <List state={state} caption="Payments" empty={<Empty title="No payments found">{Object.values(filters).some(Boolean) ? "Nothing matches these filters. A search needs the whole ID, exactly as the gateway shows it." : "Payments appear here when a gateway reports them."}</Empty>} columns={[
          { header: "Payment", cell: (row) => <><To to={`/payments/${row.id}`} className="break-all font-mono text-caption underline-offset-4 hover:underline">{row.gatewayPaymentId}</To>{row.orderRef && <Muted>Order {row.orderRef}</Muted>}</> },
          { header: "Workspace", cell: (row) => <Workspace tenant={row.tenant} /> }, { header: "Gateway", secondary: true, cell: (row) => providerLabel(row.provider) }, { header: "Status", cell: (row) => <Status value={row.status} /> },
          { header: "Refunded", numeric: true, secondary: true, cell: (row) => (Number(row.refundedMinor) === 0 ? <span className="text-muted">None</span> : money(row.refundedMinor, row.currency)) }, { header: "Amount", numeric: true, cell: (row) => <span className="font-medium">{money(row.amountMinor, row.currency)}</span> },
          { header: "When", numeric: true, secondary: true, cell: (row) => <span className="whitespace-nowrap">{dateTime(row.occurredAt)}</span> },
        ]} />
      </Panel>
      <p className="mt-3 text-caption text-muted">Card numbers are never stored. <Code>created</Code> means the gateway has started the payment but not taken it.</p>
    </>
  );
}
