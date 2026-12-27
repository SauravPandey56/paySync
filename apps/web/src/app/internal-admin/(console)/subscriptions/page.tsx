"use client";

import { Workspace } from "@/components/admin/cells";
import { Figures } from "@/components/admin/kpi";
import { Filters, FilterSelect, List } from "@/components/table";
import { Empty, Load, PageHeader, Panel, Status } from "@/components/ui";
import { useAdminApi } from "@/lib/admin";
import type { AdminSubscription, Revenue } from "@/lib/admin-types";
import { ago, count, date, providerLabel } from "@/lib/format";
import { useFilters, useList } from "@/lib/use-list";
import { PAST_DUE_GRACE_DAYS, PLAN_IDS, PLANS } from "@paysync/core/plans";

export default function SubscriptionsPage() {
  const [filters, setFilter] = useFilters("plan", "status", "ending");
  const state = useList<AdminSubscription>("/admin/subscriptions", filters, null);
  const revenue = useAdminApi<Revenue>("/admin/revenue");
  return (
    <>
      <PageHeader title="Subscriptions" description="The plan each workspace is on. Merchants choose, change and cancel plans themselves; Stripe or Razorpay does the billing." />
      <div className="grid gap-4">
        <Load state={revenue} rows={2}>{(data) => <Figures items={[
          { label: "Billed subscriptions", value: count(data.billed), note: "Active and paid through Stripe or Razorpay" }, { label: "Renewing within 7 days", value: count(data.renewing) },
          { label: "Past due", value: count(data.pastDue), note: data.pastDue > 0 ? `Limits drop to Free after ${PAST_DUE_GRACE_DAYS} days` : "Every payment went through", bad: data.pastDue > 0 }, { label: "Ending soon", value: count(data.ending), note: "Canceled, running to the end of the period" },
        ]} />}</Load>
        <Panel flush>
          <Filters>
            <FilterSelect label="Plan" value={filters.plan} onChange={(value) => setFilter("plan", value)} options={PLAN_IDS.map((id) => [id, PLANS[id].name])} /><FilterSelect label="Status" value={filters.status} onChange={(value) => setFilter("status", value)} options={[["ACTIVE", "Active"], ["PAST_DUE", "Past due"], ["CANCELED", "Canceled"]]} />
            <label className="flex min-h-9 items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-brand" checked={filters.ending === "true"} onChange={(event) => setFilter("ending", event.target.checked ? "true" : "")} />Ending soon only</label>
          </Filters>
          <List state={state} caption="Subscriptions" empty={<Empty title="No subscriptions found">{Object.values(filters).some(Boolean) ? "Nothing matches these filters." : undefined}</Empty>} columns={[
            { header: "Workspace", cell: (row) => <span className="font-medium"><Workspace tenant={row.tenant} /></span> }, { header: "Plan", cell: (row) => <>{PLANS[row.plan]?.name ?? row.plan}{row.effectivePlan !== row.plan && <span className="apart block text-caption text-bad">Limited to {PLANS[row.effectivePlan].name}</span>}</> }, { header: "Status", cell: (row) => <Status value={row.status} /> },
            { header: "Billed by", secondary: true, cell: (row) => (row.provider ? providerLabel(row.provider) : <span className="text-muted">Not billed</span>) },
            { header: "What happens next", cell: (row) => (row.status === "PAST_DUE" ? `Unpaid since ${row.pastDueSince ? ago(row.pastDueSince) : "recently"}` : !row.currentPeriodEnd ? <span className="text-muted">Nothing planned</span> : row.status === "CANCELED" || row.cancelAtPeriodEnd ? `Ends ${date(row.currentPeriodEnd)}` : `Renews ${date(row.currentPeriodEnd)}`) },
            { header: "Since", numeric: true, secondary: true, cell: (row) => date(row.createdAt) },
          ]} />
        </Panel>
      </div>
    </>
  );
}
