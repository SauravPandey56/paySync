"use client";

import { To } from "@/components/admin/cells";
import { Table } from "@/components/table";
import { Load, PageHeader, Panel } from "@/components/ui";
import { useAdminApi } from "@/lib/admin";
import type { Revenue } from "@/lib/admin-types";
import { count } from "@/lib/format";
import { PLAN_IDS, PLANS, type Plan, type PlanId } from "@paysync/core/plans";

const ROWS: Array<[string, (plan: Plan) => string]> = [
  ["Events a month", (plan) => count(plan.eventsPerMonth)], ["Gateway connections", (plan) => count(plan.gateways)], ["Destinations", (plan) => count(plan.endpoints)], ["Members", (plan) => count(plan.members)], ["Stores", (plan) => count(plan.stores)],
  ["Event contents kept", (plan) => `${count(plan.payloadRetentionDays)} days`], ["Sync from gateway APIs", (plan) => (plan.apiSync ? "Yes" : "No")],
];
export default function PlansPage() {
  const state = useAdminApi<Revenue>("/admin/revenue");
  const using = (data: Revenue, id: PlanId) => { const row = data.plans.find(({ plan }) => plan === id); return (row?.active ?? 0) + (row?.pastDue ?? 0); };
  return (
    <>
      <PageHeader title="Plans" description="The limits the server enforces for every workspace. They are part of the code, so they change with a release. Prices are set at Stripe and Razorpay." />
      <Load state={state} rows={8}>{(data) => (
        <Panel flush><Table caption="Plan limits" rows={[
          { id: "using", label: "Workspaces on it", cells: Object.fromEntries(PLAN_IDS.map((id) => [id, <To key={id} to={`/subscriptions?plan=${id}`} className="font-medium underline underline-offset-4">{count(using(data, id))}</To>])) },
          ...ROWS.map(([label, show]) => ({ id: label, label, cells: Object.fromEntries(PLAN_IDS.map((id) => [id, show(PLANS[id])])) })),
        ]} columns={[{ header: "Limit", cell: (row) => row.label }, ...PLAN_IDS.map((id) => ({ header: PLANS[id].name, numeric: true, cell: (row: { cells: Record<string, React.ReactNode> }) => row.cells[id] }))]} /></Panel>
      )}</Load>
    </>
  );
}
