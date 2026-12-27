"use client";

import Link from "next/link";
import { Table } from "@/components/table";
import { buttonClass, Empty, Load, PageHeader, Panel, Status } from "@/components/ui";
import { ago, sentence } from "@/lib/format";
import { useApi, useSession } from "@/lib/session";
import type { Gateway } from "@/lib/types";

export default function GatewaysPage() {
  const { can } = useSession();
  const state = useApi<{ data: Gateway[] }>("/gateways", { refreshInterval: 15_000 });
  const add = can("gateways:write") && <Link href="/app/gateways/new" className={buttonClass()}>Connect a gateway</Link>;
  return (
    <>
      <PageHeader title="Gateways" description="Each connection has its own webhook address and credentials." actions={add} />
      <Panel flush>
        <Load state={state}>{({ data }) => (data.length === 0 ? <Empty title="No gateways connected" action={add}>Connect Razorpay, Stripe, Cashfree, PayPal, PayU, PhonePe or Adyen to start receiving events.</Empty> : (
          <Table caption="Gateways" rows={data} columns={[
            { header: "Name", cell: (row) => <><Link href={`/app/gateways/${row.id}`} className="font-medium underline-offset-4 hover:underline">{row.name}</Link><span className="block text-caption text-muted">{row.label}</span></> },
            { header: "Mode", cell: (row) => sentence(row.mode) }, { header: "Store", secondary: true, cell: (row) => row.store.name },
            { header: "Health", cell: (row) => <Status value={row.health} label={row.health === "waiting" ? "No events yet" : sentence(row.health)} /> }, { header: "Last event", numeric: true, cell: (row) => <span className="whitespace-nowrap">{ago(row.lastEventAt)}</span> },
          ]} />
        ))}</Load>
      </Panel>
    </>
  );
}
