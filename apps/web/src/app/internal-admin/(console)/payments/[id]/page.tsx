"use client";

import { useParams } from "next/navigation";
import { Code, To, Workspace } from "@/components/admin/cells";
import { Figures } from "@/components/admin/kpi";
import { Table } from "@/components/table";
import { buttonClass, Details, Load, PageHeader, Panel, Status } from "@/components/ui";
import { useAdmin, useAdminApi } from "@/lib/admin";
import type { AdminPaymentDetail } from "@/lib/admin-types";
import { dateTime, money, providerLabel, sentence } from "@/lib/format";

const LABELS = { status: "Status", amountMinor: "Amount", refundedMinor: "Refunded", feeMinor: "Fee", taxMinor: "Tax on fee" };

export default function PaymentPage() {
  const { id } = useParams<{ id: string }>();
  const { base } = useAdmin();
  const state = useAdminApi<AdminPaymentDetail>(`/admin/payments/${id}`);
  return (
    <Load state={state} rows={10}>{(payment) => {
      const { currency } = payment;
      const show = (key: string, value: string | number | null | undefined) => (value === null || value === undefined ? "none" : key === "status" ? sentence(String(value)).toLowerCase() : money(value, currency));
      return (
        <>
          <PageHeader back={{ href: `${base}/payments`, label: "All payments" }} tab={payment.gatewayPaymentId} title={<span className="flex flex-wrap items-center gap-3"><span className="num">{money(payment.amountMinor, currency)}</span><Status after value={payment.status} /></span>} description={<Code>{payment.gatewayPaymentId}</Code>}
            actions={<To to={`/events?q=${encodeURIComponent(payment.gatewayPaymentId)}`} className={buttonClass("secondary", true)}>Its webhook events</To>} />
          <div className="grid gap-4">
            <Figures items={[{ label: "Amount", value: money(payment.amountMinor, currency) }, { label: "Refunded", value: money(payment.refundedMinor, currency) }, { label: "Gateway fee before tax", value: money(payment.feeMinor, currency) }, { label: "Tax on the fee", value: money(payment.taxMinor, currency) }]} />
            <Panel><Details items={[["Workspace", <Workspace key="workspace" tenant={payment.tenant} />], ["Gateway", `${payment.gateway} (${providerLabel(payment.provider)})`], ["When", dateTime(payment.occurredAt)], ["Merchant's order", payment.orderRef], ["Gateway order", payment.gatewayOrderId], ["Method", payment.method]]} /></Panel>
            <Panel title="Refunds" flush>{payment.refunds.length === 0 ? <p className="p-5 text-sm text-ink-2">No refunds.</p> : <Table caption="Refunds" rows={payment.refunds} columns={[{ header: "Refund", cell: (row) => <Code>{row.gatewayRefundId}</Code> }, { header: "Status", cell: (row) => <Status value={row.status} /> }, { header: "When", secondary: true, cell: (row) => dateTime(row.occurredAt) }, { header: "Amount", numeric: true, cell: (row) => money(row.amountMinor, row.currency) }]} />}</Panel>
            <Panel title="Settlement entries" flush>{payment.settlementItems.length === 0 ? <p className="p-5 text-sm text-ink-2">Not in any settlement PaySync knows about yet.</p> : <Table caption="Settlement entries" rows={payment.settlementItems} columns={[
              { header: "Settlement", cell: (row) => <Code>{row.settlement.gatewaySettlementId}</Code> }, { header: "Kind", cell: (row) => sentence(row.kind) }, { header: "Amount", numeric: true, cell: (row) => money(row.amountMinor, currency) },
              { header: "Fee", numeric: true, secondary: true, cell: (row) => money(row.feeMinor, currency) }, { header: "Tax", numeric: true, secondary: true, cell: (row) => money(row.taxMinor, currency) }, { header: "Net", numeric: true, cell: (row) => <span className="font-medium">{money(row.netMinor, currency)}</span> },
            ]} />}</Panel>
            <Panel title="Change history" flush>{payment.history.length === 0 ? <p className="p-5 text-sm text-ink-2">No changes recorded.</p> : (
              <ol>{payment.history.map(({ id: entry, before, after, createdAt, sourceType }) => (
                <li key={entry} className="grid gap-1 border-b border-rule px-5 py-3 text-sm last:border-0 sm:grid-cols-[180px_110px_minmax(0,1fr)]">
                  <time dateTime={createdAt} className="num text-ink-2">{dateTime(createdAt)}</time><span className="apart text-muted">{sentence(sourceType)}</span>
                  <span className="apart">{before && after ? Object.entries(LABELS).filter(([key]) => String(before[key]) !== String(after[key])).map(([key, label]) => `${label}: ${show(key, before[key])} to ${show(key, after[key])}`).join("; ") || "Other details updated" : `Recorded as ${show("status", after?.status)}`}</span>
                </li>
              ))}</ol>
            )}</Panel>
          </div>
        </>
      );
    }}</Load>
  );
}
