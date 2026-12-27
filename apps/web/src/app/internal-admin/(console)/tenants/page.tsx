"use client";

import { To } from "@/components/admin/cells";
import { Filters, FilterSearch, FilterSelect, List } from "@/components/table";
import { Empty, PageHeader, Panel, Status } from "@/components/ui";
import { date, sentence } from "@/lib/format";
import { useFilters, useList } from "@/lib/use-list";

interface TenantRow { id: string; name: string; status: string; createdAt: string; members: number; gateways: number; endpoints: number; subscription: { plan: string; status: string } | null }

export default function TenantsPage() {
  const [filters, setFilter] = useFilters("q", "status");
  const state = useList<TenantRow>("/admin/tenants", filters, null);
  return (
    <>
      <PageHeader title="Workspaces" description="Every business that uses PaySync, with its plan and how far its setup has come." />
      <Panel flush>
        <Filters><FilterSearch label="Name or member email" value={filters.q} onChange={(value) => setFilter("q", value)} /><FilterSelect label="Status" value={filters.status} onChange={(value) => setFilter("status", value)} options={[["ACTIVE", "Active"], ["SUSPENDED", "Suspended"]]} /></Filters>
        <List state={state} caption="Workspaces" empty={<Empty title="No workspaces found">{filters.q || filters.status ? "Try another name, email or status." : "A workspace appears here as soon as someone creates one."}</Empty>} columns={[
          { header: "Name", cell: (row) => <To to={`/tenants/${row.id}`}>{row.name}</To> }, { header: "Status", cell: (row) => <Status value={row.status} /> },
          { header: "Plan", cell: (row) => <>{sentence(row.subscription?.plan ?? "free")}{row.subscription && row.subscription.status !== "ACTIVE" && <span className="ml-2"><Status after value={row.subscription.status} /></span>}</> },
          { header: "Members", numeric: true, secondary: true, cell: (row) => row.members }, { header: "Gateways", numeric: true, secondary: true, cell: (row) => (row.gateways === 0 ? "None" : row.gateways) }, { header: "Destinations", numeric: true, secondary: true, cell: (row) => (row.endpoints === 0 ? "None" : row.endpoints) }, { header: "Created", numeric: true, cell: (row) => date(row.createdAt) },
        ]} />
      </Panel>
    </>
  );
}
