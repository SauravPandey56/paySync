"use client";

import Link from "next/link";
import { List } from "@/components/table";
import { buttonClass, Empty, PageHeader, Panel } from "@/components/ui";
import { count, dateTime, money } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { Settlement } from "@/lib/types";
import { useList } from "@/lib/use-list";

export default function SettlementsPage() {
  const { workspace } = useSession();
  const state = useList<Settlement>("/settlements", {}, workspace.id);
  return (
    <>
      <PageHeader title="Settlements" description="Payouts to your bank. Net is payments, less refunds, fees and the tax on those fees." />
      <Panel flush>
        <List state={state} caption="Settlements" empty={<Empty title="No settlements yet" action={<Link href="/app/reconciliation/import" className={buttonClass("secondary")}>Import a settlement file</Link>}>Import your gateway&apos;s settlement report, or use API sync where your gateway and plan support it.</Empty>}
          columns={[
            { header: "Settlement", cell: (row) => <><Link href={`/app/settlements/${row.id}`} className="font-mono text-caption underline-offset-4 hover:underline">{row.gatewaySettlementId}</Link><span className="block text-caption text-muted">{row.connection.name}{row.utr && `, UTR ${row.utr}`}</span></> },
            { header: "Payments", numeric: true, secondary: true, cell: (row) => money(row.paymentsMinor, row.currency) }, { header: "Refunds", numeric: true, secondary: true, cell: (row) => money(row.refundsMinor, row.currency) },
            { header: "Fees", numeric: true, secondary: true, cell: (row) => money(row.feeMinor, row.currency) }, { header: "Tax", numeric: true, secondary: true, cell: (row) => money(row.taxMinor, row.currency) },
            { header: "Net payout", numeric: true, cell: (row) => <span className="font-medium">{money(row.netMinor, row.currency)}</span> },
            { header: "Reported by gateway", numeric: true, cell: (row) => <span className={row.reportedNetMinor !== null && BigInt(row.reportedNetMinor) !== BigInt(row.netMinor) ? "font-medium text-bad" : ""}>{row.reportedNetMinor === null ? "Not reported" : money(row.reportedNetMinor, row.currency)}</span> },
            { header: "Settled", numeric: true, secondary: true, cell: (row) => <span className="whitespace-nowrap">{dateTime(row.settledAt, workspace.timezone)}<span className="apart block text-caption text-muted">{count(row.itemCount)} entries</span></span> },
          ]} />
      </Panel>
    </>
  );
}
