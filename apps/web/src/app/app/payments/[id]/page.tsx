"use client";

import { useParams } from "next/navigation";
import { Table } from "@/components/table";
import { Details, Load, PageHeader, Panel, Status } from "@/components/ui";
import { dateTime, money, sentence, type Minor } from "@/lib/format";
import { useApi, useSession } from "@/lib/session";
import type { PaymentDetail } from "@/lib/types";

const TRACKED = ["status", "amountMinor", "refundedMinor", "feeMinor", "taxMinor", "orderRef", "gatewayOrderId", "method"] as const;
const LABELS: Record<string, string> = { amountMinor: "Amount", refundedMinor: "Refunded", feeMinor: "Fee", taxMinor: "Tax on fee", orderRef: "Order reference", gatewayOrderId: "Gateway order", method: "Method", status: "Status" };

export default function PaymentPage() {
  const { id } = useParams<{ id: string }>();
  const { workspace } = useSession();
  const state = useApi<PaymentDetail>(`/payments/${id}`);
  return (
    <Load state={state} rows={10}>{(payment) => {
      const { currency } = payment;
      const show = (key: string, value: unknown) => (value === null || value === undefined ? "none" : key.endsWith("Minor") ? money(value as Minor, currency) : key === "status" ? sentence(String(value)) : String(value));
      return (
        <>
          <PageHeader back={{ href: "/app/payments", label: "Payments" }} tab={payment.gatewayPaymentId} title={<span className="num font-sans">{money(payment.amountMinor, currency)}</span>} description={<span className="font-mono text-caption">{payment.gatewayPaymentId}</span>} actions={<Status value={payment.status} />} />
          <div className="grid gap-4">
            <Panel><Details items={[
              ["Gateway", payment.connection.name], ["Your order", payment.orderRef], ["Gateway order", payment.gatewayOrderId], ["Method", payment.method], ["Paid", dateTime(payment.occurredAt, workspace.timezone)],
              ["Refunded", money(payment.refundedMinor, currency)], ["Gateway fee before tax", money(payment.feeMinor, currency)], ["Tax on fee", money(payment.taxMinor, currency)],
            ]} /></Panel>
            <Panel title="Refunds" flush>{payment.refunds.length === 0 ? <p className="p-5 text-sm text-ink-2">No refunds.</p> : <Table caption="Refunds" rows={payment.refunds} columns={[
              { header: "Refund", cell: (row) => <span className="font-mono text-caption">{row.gatewayRefundId}</span> }, { header: "Amount", numeric: true, cell: (row) => money(row.amountMinor, row.currency) }, { header: "Status", cell: (row) => <Status value={row.status} /> }, { header: "When", numeric: true, secondary: true, cell: (row) => dateTime(row.occurredAt, workspace.timezone) },
            ]} />}</Panel>
            <Panel title="Settlement entries" flush>{payment.settlementItems.length === 0 ? <p className="p-5 text-sm text-ink-2">Not in any settlement PaySync knows about yet.</p> : <Table caption="Settlement entries" rows={payment.settlementItems} columns={[
              { header: "Settlement", cell: (row) => <span className="font-mono text-caption">{row.settlement.gatewaySettlementId}</span> }, { header: "Kind", cell: (row) => sentence(row.kind) }, { header: "Amount", numeric: true, cell: (row) => money(row.amountMinor, currency) },
              { header: "Fee", numeric: true, secondary: true, cell: (row) => money(row.feeMinor, currency) }, { header: "Tax", numeric: true, secondary: true, cell: (row) => money(row.taxMinor, currency) }, { header: "Net", numeric: true, cell: (row) => money(row.netMinor, currency) },
            ]} />}</Panel>
            <Panel title="Change history" flush>
              <ol>{payment.history.map((entry) => {
                const changes = TRACKED.filter((key) => (entry.before ? String(entry.before[key]) !== String(entry.after[key]) : false));
                return (
                  <li key={entry.id} className="grid gap-1 border-b border-rule px-5 py-3 text-sm last:border-0 sm:grid-cols-[180px_100px_minmax(0,1fr)]">
                    <time dateTime={entry.createdAt} className="num text-ink-2">{dateTime(entry.createdAt, workspace.timezone)}</time><span className="apart text-muted">{sentence(entry.sourceType)}</span>
                    <span className="apart">{entry.before ? changes.map((key) => `${LABELS[key]}: ${show(key, entry.before?.[key])} to ${show(key, entry.after[key])}`).join("; ") : `Recorded as ${show("status", entry.after.status).toLowerCase()}`}</span>
                  </li>
                );
              })}</ol>
            </Panel>
          </div>
        </>
      );
    }}</Load>
  );
}
