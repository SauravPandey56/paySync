"use client";

import Link from "next/link";
import { DeliveryChart, EventsChart, Ranked } from "@/components/app/charts";
import { Setup } from "@/components/app/setup";
import { buttonClass, Load, PageHeader, Panel, Status } from "@/components/ui";
import { count, money, percent, period, sentence } from "@/lib/format";
import { useApi, useSession } from "@/lib/session";
import type { Overview } from "@/lib/types";
import { useFilters } from "@/lib/use-list";

const RANGES = [["7", "7 days"], ["30", "30 days"], ["90", "90 days"]] as const;

export default function OverviewPage() {
  const [{ days }, setFilter] = useFilters("days");
  const range = RANGES.some(([value]) => value === days) ? days : "7";
  const state = useApi<Overview>(`/overview?days=${range}`, { refreshInterval: 15_000, keepPreviousData: true });
  return (
    <>
      <PageHeader title="Overview" actions={
        <div role="group" aria-label="Period" className="flex rounded-control border border-rule bg-sheet p-0.5">
          {RANGES.map(([value, label]) => <button key={value} type="button" aria-pressed={range === value} onClick={() => setFilter("days", value)} className="press h-8 rounded-tag px-3 text-caption text-ink-2 hover:text-ink aria-pressed:bg-brand-soft aria-pressed:font-medium aria-pressed:text-brand">{label}</button>)}
        </div>
      } />
      <Load state={state} rows={10}>{(data) => (data.gateways.length === 0 || (data.events === 0 && !data.lastRun && data.volume.length === 0) ? <Setup hasGateway={data.gateways.length > 0} /> : <Figures data={data} />)}</Load>
    </>
  );
}

function Figures({ data }: { data: Overview }) {
  const { workspace } = useSession();
  const finished = data.delivered + data.failed;
  const run = data.lastRun;
  const stats: Array<[label: string, value: string, note: string, href: string]> = [
    ["Events received", count(data.events), `Last ${data.days} days`, "/app/events"],
    ["Delivered", count(data.delivered), finished ? `${percent(data.delivered, finished)} of finished deliveries` : "No deliveries finished yet", "/app/deliveries?status=DELIVERED"],
    ["Waiting to retry", count(data.retrying), `${count(data.pending)} more on their first attempt`, "/app/deliveries?status=RETRYING"],
    ["Failed deliveries", count(data.failed), `${count(data.openDeadLetters)} open in the dead letter queue`, "/app/dead-letters"],
  ];
  return (
    <div className="grid gap-4">
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-rule bg-rule lg:grid-cols-4">
        {stats.map(([label, value, note, href]) => (
          <div key={label} className="min-w-0 bg-sheet p-4 sm:p-5">
            <dt className="text-sm text-ink-2"><Link href={href} className="underline-offset-4 hover:underline">{label}</Link></dt>
            <dd className="num mt-1 text-3xl font-medium tracking-tight">{value}</dd>
            <dd className="mt-1 text-caption text-muted">{note}</dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="grid content-start gap-4">
          <Panel title="Events received"><EventsChart daily={data.daily} /></Panel>
          <Panel title="Delivery results"><DeliveryChart daily={data.daily} /></Panel>
        </div>
        <div className="grid grid-rows-[auto_1fr] gap-4">
        <Panel title="Captured payments">
          {data.volume.length === 0 ? <p className="text-sm text-ink-2">No captured payments in this period.</p> : (
            <ul className="grid gap-5">{data.volume.map((row) => (
              <li key={row.currency}>
                <p className="num text-2xl font-medium tracking-tight">{money(row.captured, row.currency)}</p>
                <p className="num text-caption text-muted">{count(row.payments)} {row.payments === 1 ? "payment" : "payments"} in {row.currency}, {money(row.refunded, row.currency)} refunded</p>
              </li>
            ))}</ul>
          )}
        </Panel>
        <Panel title="Last reconciliation" action={run && <Link href={`/app/reconciliation/${run.id}`} className="text-caption underline underline-offset-4">Open run</Link>}>
          {run ? (
            <div className="grid gap-4">
              <div>
                <p className="num text-2xl font-medium tracking-tight"><span className={run.summary.records > 0 && run.summary.mismatched === 0 ? "closed" : ""}>{percent(run.summary.matched, run.summary.records) ?? "No records"}{run.summary.records > 0 && " matched"}</span></p>
                <p className="text-caption text-muted">{count(run.summary.records)} records, {period(run, workspace.timezone)}</p>
              </div>
              <Ranked rows={Object.entries(run.summary.counts).filter(([, value]) => value > 0).sort((a, b) => b[1] - a[1]).map(([status, value]) => ({ label: sentence(status), value }))} />
            </div>
          ) : <div className="grid justify-items-start gap-3 text-sm text-ink-2"><p>Compare your orders with what the gateways captured and paid out.</p><Link href="/app/reconciliation" className={buttonClass("secondary", true)}>Set up a run</Link></div>}
        </Panel>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Events by gateway">{data.providers.length ? <Ranked rows={[...data.providers].sort((a, b) => b.events - a.events).map((row) => ({ label: row.label, value: row.events }))} /> : <p className="text-sm text-ink-2">No events in this period.</p>}</Panel>
        <Panel title="Gateway health" flush>
          <ul>{data.gateways.map((row) => <li key={row.id} className="flex items-center justify-between gap-3 border-b border-rule px-5 py-3 last:border-0"><Link href={`/app/gateways/${row.id}`} className="truncate text-sm underline-offset-4 hover:underline">{row.name}</Link><Status value={row.health} label={row.health === "waiting" ? "No events yet" : sentence(row.health)} /></li>)}</ul>
        </Panel>
      </div>
    </div>
  );
}
