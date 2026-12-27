"use client";

import { useParams } from "next/navigation";
import { List } from "@/components/table";
import { Details, Empty, Load, Notice, PageHeader, Panel } from "@/components/ui";
import { count, dateTime, money, sentence, type Minor } from "@/lib/format";
import { useApi, useSession } from "@/lib/session";
import type { Settlement, SettlementItem } from "@/lib/types";
import { useList } from "@/lib/use-list";

const less = (minor: Minor) => (-BigInt(minor)).toString();

export default function SettlementPage() {
  const { id } = useParams<{ id: string }>();
  const { workspace } = useSession();
  const settlement = useApi<Settlement>(`/settlements/${id}`);
  const items = useList<SettlementItem>(`/settlements/${id}/items`, {}, workspace.id);
  return (
    <Load state={settlement}>{(row) => {
      const { currency } = row;
      const compared = row.reportedNetMinor !== null && row.itemCount > 0;
      const agrees = compared && BigInt(row.reportedNetMinor!) === BigInt(row.netMinor);
      const lines: Array<[string, Minor]> = [["Payments", row.paymentsMinor], ["Refunds", row.refundsMinor], ["Adjustments and chargebacks", row.adjustmentsMinor], ["Fees", less(row.feeMinor)], ["Tax on fees", less(row.taxMinor)]];
      return (
        <>
          <PageHeader back={{ href: "/app/settlements", label: "Settlements" }} tab={row.gatewaySettlementId} title={<span className="num font-sans">{money(row.itemCount > 0 ? row.netMinor : row.reportedNetMinor, currency)}</span>} description={<span className="font-mono text-caption">{row.gatewaySettlementId}</span>} />
          <div className="grid gap-4">
            {compared && !agrees && <Notice tone="bad">The entries add up to {money(row.netMinor, currency)}, but the gateway reported a payout of {money(row.reportedNetMinor, currency)}.</Notice>}
            <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <Panel title="How the payout adds up">
                <dl className="num text-sm">
                  {lines.map(([label, minor]) => <div key={label} className="flex justify-between gap-6 border-b border-rule py-2.5 first:pt-0"><dt className="text-ink-2">{label}</dt><dd className="whitespace-nowrap">{money(minor, currency)}</dd></div>)}
                  <div className="flex justify-between gap-6 pt-3.5 text-base font-medium"><dt>Net payout</dt><dd className={`whitespace-nowrap ${agrees ? "closed" : ""}`}>{money(row.netMinor, currency)}</dd></div>
                </dl>
                {agrees && <p className="mt-3 text-caption text-muted">Agrees with the payout the gateway reported.</p>}
              </Panel>
              <Panel title="Settlement"><Details columns={1} items={[["Gateway", row.connection.name], ["Settled", dateTime(row.settledAt, workspace.timezone)], ["Bank reference (UTR)", row.utr ?? "Not reported"]]} /></Panel>
            </div>
            <Panel title={`${count(row.itemCount)} entries`} flush>
              <List state={items} caption="Settlement entries" empty={<Empty title="No entries">The gateway announced this settlement but its entries have not been imported or synced yet.</Empty>}
                columns={[
                  { header: "Entry", cell: (item) => <><span className="font-mono text-caption">{item.gatewayRef}</span><span className="apart block text-caption text-muted">{sentence(item.kind)}{item.gatewayPaymentId && item.gatewayPaymentId !== item.gatewayRef && ` for ${item.gatewayPaymentId}`}</span></> },
                  { header: "Amount", numeric: true, cell: (item) => money(item.amountMinor, currency) }, { header: "Fee", numeric: true, secondary: true, cell: (item) => money(item.feeMinor, currency) },
                  { header: "Tax", numeric: true, secondary: true, cell: (item) => money(item.taxMinor, currency) }, { header: "Net", numeric: true, cell: (item) => <span className="font-medium">{money(item.netMinor, currency)}</span> },
                ]} />
            </Panel>
          </div>
        </>
      );
    }}</Load>
  );
}
