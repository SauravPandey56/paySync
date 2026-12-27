"use client";

import type { PlanId } from "@paysync/core/plans";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Table } from "@/components/table";
import { Button, Dialog, Load, Notice, Panel, Status, useAction, useToast } from "@/components/ui";
import { count, date, money, sentence } from "@/lib/format";
import { useApi, useSend, useSession } from "@/lib/session";
import type { Billing } from "@/lib/types";

export default function BillingPage() {
  const { can, workspace } = useSession();
  const send = useSend();
  const toast = useToast();
  const { run, busy } = useAction();
  const returned = useSearchParams().get("checkout") === "done";
  const [plan, setPlan] = useState<PlanId | null>(null);
  const [cancelling, setCancelling] = useState(false);
  // The plan changes when the provider's signed webhook arrives, not when the browser returns.
  const state = useApi<Billing>("/billing", { refreshInterval: returned ? 3000 : 0 });
  const mayManage = can("billing:manage");
  return (
    <Load state={state}>{(billing) => {
      const configured = billing.available.STRIPE || billing.available.RAZORPAY;
      const subscribed = billing.provider !== null && billing.subscribedPlan !== "free" && billing.status !== "CANCELED";
      const used = Math.min(100, (billing.eventsThisMonth / billing.limits.eventsPerMonth) * 100);
      const checkout = (provider: "STRIPE" | "RAZORPAY") => run(async () => {
        const { url } = await send<{ url: string | null }>("POST", "/billing/checkout", { plan, provider });
        if (url) return location.assign(url);
        toast("Plan change sent. It shows here once the provider confirms it");
        setPlan(null);
      });
      return (
        <div className="grid gap-4">
          {returned && billing.plan === "free" && <Notice tone="info">Waiting for the payment provider to confirm. This usually takes a few seconds.</Notice>}
          {billing.status === "PAST_DUE" && <Notice tone="bad">The last payment failed. Update your payment method with {sentence(billing.provider ?? "")}, or this workspace moves to the Free limits after 7 days.</Notice>}
          <Panel title="Current plan" action={mayManage && subscribed && !billing.cancelAtPeriodEnd && <Button tone="quiet" small onClick={() => setCancelling(true)}>Cancel subscription</Button>}>
            <p className="display text-2xl">{billing.limits.name}</p>
            {billing.currentPeriodEnd && <p className="text-sm text-ink-2">{billing.cancelAtPeriodEnd ? "Ends" : "Renews"} {date(billing.currentPeriodEnd, workspace.timezone)}</p>}
            <div className="mt-5 max-w-md">
              <p className="num flex justify-between text-sm"><span>Events this month</span><span className="apart">{count(billing.eventsThisMonth)} of {count(billing.limits.eventsPerMonth)}</span></p>
              <div role="progressbar" aria-label="Events used this month" aria-valuenow={Math.round(used)} aria-valuemin={0} aria-valuemax={100} className="mt-1.5 h-2 rounded-full bg-paper-2"><div className={`forced-color-adjust-none h-full rounded-full ${used >= 100 ? "bg-bad" : "bg-brand"}`} style={{ width: `${used}%` }} /></div>
              <p className="mt-1.5 text-caption text-muted">Webhooks over the limit are still accepted and processed. You get an alert to upgrade.</p>
            </div>
          </Panel>
          <Panel title="Plans" flush>
            <Table caption="Plans" rows={(Object.entries(billing.plans) as Array<[PlanId, Billing["limits"]]>).map(([id, item]) => ({ id, ...item }))} columns={[
              { header: "Plan", cell: (row) => <span className="font-medium">{row.name}</span> }, { header: "Events a month", numeric: true, cell: (row) => count(row.eventsPerMonth) }, { header: "Gateways", numeric: true, secondary: true, cell: (row) => row.gateways }, { header: "Destinations", numeric: true, secondary: true, cell: (row) => row.endpoints },
              { header: "Members", numeric: true, secondary: true, cell: (row) => row.members }, { header: "Payload history", numeric: true, secondary: true, cell: (row) => `${row.payloadRetentionDays} days` }, { header: "API sync", secondary: true, cell: (row) => (row.apiSync ? "Yes" : "No") },
              { header: "", numeric: true, cell: (row) => (row.id === billing.plan ? <span className="text-caption text-muted">Current</span> : row.id !== "free" && mayManage && configured && <Button tone="secondary" small onClick={() => setPlan(row.id)}>Choose</Button>) },
            ]} />
            {!configured && <p className="border-t border-rule px-5 py-3 text-sm text-ink-2">Paid plans are not open on this installation yet. The operator has not connected a billing provider.</p>}
          </Panel>
          <Panel title="Invoices" flush>{billing.invoices.length === 0 ? <p className="p-5 text-sm text-ink-2">No invoices.</p> : <Table caption="Invoices" rows={billing.invoices} columns={[
            { header: "Issued", cell: (row) => date(row.issuedAt, workspace.timezone) }, { header: "Amount", numeric: true, cell: (row) => money(row.amountMinor, row.currency) }, { header: "Status", cell: (row) => <Status value={row.status} /> }, { header: "Document", numeric: true, cell: (row) => (row.hostedUrl ? <a href={row.hostedUrl} target="_blank" rel="noreferrer" className="underline underline-offset-4">Open</a> : "—") },
          ]} />}</Panel>
          <Dialog title={plan ? `Move to ${billing.plans[plan].name}` : ""} open={plan !== null} onClose={() => setPlan(null)}>
            <p className="text-sm text-ink-2">{subscribed ? "Your existing subscription changes now and the provider adjusts the charge." : "You confirm the price and pay on the provider's own page. PaySync never sees your card."}</p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              {billing.available.RAZORPAY && (!subscribed || billing.provider === "RAZORPAY") && <Button busy={busy} onClick={() => void checkout("RAZORPAY")}>Continue with Razorpay</Button>}
              {billing.available.STRIPE && (!subscribed || billing.provider === "STRIPE") && <Button busy={busy} onClick={() => void checkout("STRIPE")}>Continue with Stripe</Button>}
            </div>
          </Dialog>
          <Dialog title="Cancel subscription" open={cancelling} onClose={() => setCancelling(false)}>
            <p className="text-sm text-ink-2">You keep {billing.limits.name} until {billing.currentPeriodEnd ? date(billing.currentPeriodEnd, workspace.timezone) : "the end of the paid period"}, then move to Free. Your data stays.</p>
            <div className="mt-4 flex justify-end gap-2"><Button tone="quiet" onClick={() => setCancelling(false)}>Keep it</Button><Button tone="danger" busy={busy} onClick={() => void run(async () => { await send("POST", "/billing/cancel"); setCancelling(false); await state.mutate(); }, "Subscription will end with the paid period")}>Cancel subscription</Button></div>
          </Dialog>
        </div>
      );
    }}</Load>
  );
}
