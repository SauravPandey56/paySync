"use client";

import { useState } from "react";
import { To } from "@/components/admin/cells";
import { TimeChart } from "@/components/admin/charts";
import { Figures } from "@/components/admin/kpi";
import { Ranked } from "@/components/app/charts";
import { Empty, Load, PageHeader, Panel } from "@/components/ui";
import { useAdminApi } from "@/lib/admin";
import type { Revenue } from "@/lib/admin-types";
import { count, money, type Minor } from "@/lib/format";
import { PLANS } from "@paysync/core/plans";

const add = (rows: Array<{ amountMinor: Minor }>) => rows.reduce((sum, row) => sum + BigInt(row.amountMinor), 0n).toString();

export default function RevenuePage() {
  const state = useAdminApi<Revenue>("/admin/revenue");
  const [picked, setPicked] = useState("");
  return (
    <>
      <PageHeader title="Revenue analytics" description="Built from invoices that were actually paid. Monthly recurring revenue is not shown, because plan prices live at Stripe and Razorpay and PaySync would have to guess it." />
      <Load state={state} rows={9}>{(data) => {
        const currencies = [...new Set(data.invoiced.map((row) => row.currency))];
        const currency = currencies.includes(picked) ? picked : (currencies[0] ?? "INR");
        const own = data.invoiced.filter((row) => row.currency === currency);
        const month = (at: string | undefined) => own.find((row) => row.month === at);
        const thisMonth = month(data.months.at(-1));
        const plans = data.byPlan.filter((row) => row.currency === currency);
        return (
          <div className="grid gap-4">
            <Figures items={[
              { label: "Paid this month", value: thisMonth ? money(thisMonth.amountMinor, currency) : money(0, currency), note: month(data.months.at(-2)) ? `${money(month(data.months.at(-2))!.amountMinor, currency)} last month` : "Nothing last month" }, { label: "Paid in 12 months", value: money(add(own), currency), note: `${count(own.reduce((sum, row) => sum + row.invoices, 0))} invoices` },
              { label: "Failed invoices", value: count(data.failedInvoices), note: "In 12 months, all currencies", bad: data.failedInvoices > 0 }, { label: "Billed subscriptions", value: count(data.billed), note: data.pastDue > 0 ? `${count(data.pastDue)} more past due` : "None past due" },
            ]} />
            <Panel title="Paid invoices by month" action={currencies.length > 1 && <select aria-label="Currency" value={currency} onChange={(event) => setPicked(event.target.value)} className="h-9 rounded-control border border-rule-strong bg-sheet px-3 text-sm">{currencies.map((id) => <option key={id}>{id}</option>)}</select>}>
              {own.length === 0 ? <Empty title="No paid invoices yet">When Stripe or Razorpay reports a paid subscription invoice, it is counted in the month it was issued.</Empty>
                : <TimeChart label={`Paid invoices in ${currency}`} className="h-64" unit="month" rows={data.months.map((at) => ({ at, amount: Number(month(at)?.amountMinor ?? 0) }))} currency={currency} show={(value) => money(value, currency)} series={[{ key: "amount", label: "Paid", color: "var(--chart-1)" }]} />}
            </Panel>
            <div className="grid gap-4 lg:grid-cols-2">
              <Panel title="Paid by plan, 12 months">{plans.length === 0 ? <p className="text-sm text-ink-2">No paid invoices in {currency}.</p> : <><Ranked rows={plans.map((row) => ({ label: PLANS[row.plan]?.name ?? row.plan, value: Number(row.amountMinor), text: money(row.amountMinor, currency) }))} /><p className="mt-4 text-caption text-muted">Grouped by the plan each workspace is on today. An invoice does not record the plan it was for.</p></>}</Panel>
              <Panel title="Subscriptions by plan" action={<To to="/subscriptions" className="text-sm text-ink-2 underline underline-offset-4 hover:text-ink">See all</To>}><Ranked rows={data.plans.map((row) => ({ label: PLANS[row.plan].name, value: row.active + row.pastDue, text: `${count(row.active + row.pastDue)}${row.pastDue ? ` (${count(row.pastDue)} past due)` : ""}` }))} /></Panel>
            </div>
          </div>
        );
      }}</Load>
    </>
  );
}
