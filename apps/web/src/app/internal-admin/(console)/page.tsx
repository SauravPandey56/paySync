"use client";

import { Band, type Concern } from "@/components/admin/band";
import { To } from "@/components/admin/cells";
import { Shares, TimeChart } from "@/components/admin/charts";
import { change, Kpi, type Note } from "@/components/admin/kpi";
import { QueueTable } from "@/components/admin/queue-table";
import { Ranked } from "@/components/app/charts";
import { Table } from "@/components/table";
import { Load, Panel, Status } from "@/components/ui";
import { useAdminApi } from "@/lib/admin";
import { RANGES, type Activity, type PlatformHealth, type PlatformOverview, type Queues, type Revenue } from "@/lib/admin-types";
import { ago, count, money } from "@/lib/format";
import { useFilters } from "@/lib/use-list";
import { PLANS } from "@paysync/core/plans";

const more = "text-sm text-ink-2 underline underline-offset-4 hover:text-ink";
const of = (counts: Record<string, number>, ...keys: string[]) => keys.reduce((total, key) => total + (counts[key] ?? 0), 0);
const plural = (value: number, one: string, many: string) => `${count(value)} ${value === 1 ? one : many}`;

export default function DashboardPage() {
  const [filters, setFilter] = useFilters("range");
  const [range, span] = RANGES.find(([id]) => id === filters.range) ?? RANGES[1]!;
  const activity = useAdminApi<Activity>(`/admin/activity?range=${range}&timezone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, { refreshInterval: 60_000, keepPreviousData: true });
  const overview = useAdminApi<PlatformOverview>("/admin/overview", { refreshInterval: 15_000 });
  const queues = useAdminApi<Queues>("/admin/queues", { refreshInterval: 10_000 });
  const health = useAdminApi<PlatformHealth>("/admin/health", { refreshInterval: 15_000 });
  const revenue = useAdminApi<Revenue>("/admin/revenue", { refreshInterval: 300_000 });

  const sources = [activity, overview, queues, health, revenue];
  const status = sources.some((source) => source.error) ? "incomplete" : sources.some((source) => source.data === undefined) ? "checking" : "ready";
  const idle = queues.data?.available ? queues.data.data.filter((queue) => queue.workers === 0).length : 0;
  const badSignatures = overview.data?.gateways.reduce((total, gateway) => total + gateway.failing, 0) ?? 0;
  const concerns: Concern[] = [
    queues.data?.available === false && { text: "Redis is not reachable, so background work has stopped", to: "/health" },
    idle > 0 && { text: `${plural(idle, "queue has", "queues have")} no worker running`, to: "/queues" },
    (overview.data?.stuckEvents ?? 0) > 0 && { text: `${plural(overview.data!.stuckEvents, "event has", "events have")} waited more than 10 minutes to be processed`, to: "/events?status=RECEIVED" },
    (overview.data?.deadLetters ?? 0) > 0 && { text: `${plural(overview.data!.deadLetters, "failure is", "failures are")} waiting for a merchant to replay`, to: "/dead-letters" },
    badSignatures > 0 && { text: `${plural(badSignatures, "gateway connection is", "gateway connections are")} failing the signature check`, to: "/gateways" },
    (activity.data?.reconciliation.toReview ?? 0) > 0 && { text: `${plural(activity.data!.reconciliation.toReview, "difference is", "differences are")} waiting for a merchant to review`, to: `/reconciliation?period=${range}` },
    (overview.data?.runs.FAILED ?? 0) > 0 && { text: `${plural(overview.data!.runs.FAILED!, "reconciliation run", "reconciliation runs")} failed in the last 30 days`, to: "/reconciliation?status=FAILED" },
    (revenue.data?.pastDue ?? 0) > 0 && { text: `${plural(revenue.data!.pastDue, "subscription is", "subscriptions are")} past due`, to: "/subscriptions?status=PAST_DUE" },
  ].filter((concern) => concern !== false);

  /** What a figure says while its source has not answered, or did not. */
  const pendingNote = (source: { error: unknown }): Note => ({ kind: "none", text: source.error ? "Not available" : "Checking" });
  const infra = health.error ? "Not available" : "Checking";
  const now = activity.data?.current;
  const counts = activity.data?.reconciliation.counts ?? {};
  const compared = of(counts, ...Object.keys(counts));
  const last = health.data?.lastScheduledRun;
  return (
    <div className="grid gap-4">
      <Band status={status} concerns={concerns}
        range={(
          <div role="group" aria-label="Period" className="grid grid-cols-4 gap-1 rounded-card bg-deep-2 p-1 sm:w-fit">
            {RANGES.map(([id, label]) => <button key={id} type="button" aria-pressed={range === id} onClick={() => setFilter("range", id)} className="press h-8 whitespace-nowrap rounded-tag px-1 text-caption text-on-deep-2 hover:text-on-deep aria-pressed:bg-on-deep aria-pressed:font-medium aria-pressed:text-ink sm:px-3">{label}</button>)}
          </div>
        )}
        lines={now ? [
          { label: "Webhooks processed", part: now.processed, whole: now.events, noun: "received", empty: "No webhooks in this period" },
          { label: "Deliveries accepted", part: now.delivered, whole: now.delivered + now.failed, noun: "finished", empty: "No finished deliveries in this period" },
          { label: "Transactions matched", part: counts.MATCHED ?? 0, whole: compared, noun: "compared", empty: "No reconciliation finished in this period" },
        ] : null}
        infrastructure={[
          ["API", health.data ? "Responding" : health.error ? "Not answering" : "Checking", !health.error],
          ["Database", health.data ? (health.data.databaseMs === null ? "Not reachable" : `${health.data.databaseMs} ms`) : infra, health.data?.databaseMs !== null],
          ["Redis", health.data ? (health.data.redisMs === null ? "Not reachable" : `${health.data.redisMs} ms`) : infra, health.data?.redisMs !== null],
          ["Workers", queues.data ? (queues.data.available ? `${queues.data.data.length - idle} of ${queues.data.data.length} queues covered` : "Unknown") : queues.error ? "Not available" : "Checking", !queues.data || (queues.data.available && idle === 0)],
          ["Last scheduled reconciliation", health.data ? (last ? ago(last.completedAt) : "None yet") : infra, true],
        ]} />

      <Load state={overview}>{(platform) => {
        const active = platform.tenants.ACTIVE ?? 0;
        const suspended = platform.tenants.SUSPENDED ?? 0;
        const before = activity.data?.previous;
        const paid = revenue.data?.plans.filter((plan) => plan.plan !== "free").reduce((total, plan) => total + plan.active, 0);
        const month = revenue.data?.invoiced.filter((row) => row.month === revenue.data?.months.at(-1)) ?? [];
        const waiting = of(platform.runs, "QUEUED", "RUNNING");
        const pending = activity.data?.reconciliation;
        return (
          <section aria-label="Key figures" className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
            <Kpi label="Total workspaces" value={count(active + suspended)} to="/tenants" open="Open the workspace list" note={now ? { kind: now.workspaces > 0 ? "up" : "none", text: now.workspaces > 0 ? `${count(now.workspaces)} new in ${span}` : `None new in ${span}` } : pendingNote(activity)} />
            <Kpi label="Active workspaces" value={count(active)} to="/tenants?status=ACTIVE" open="Open active customers" note={suspended > 0 ? { kind: "bad", text: `${count(suspended)} suspended` } : { kind: "ok", text: "None suspended" }} />
            <Kpi label="Total users" value={count(platform.users)} to="/users" open="Open the user list" note={{ kind: "none", text: `${count(platform.activeUsers)} signed in within 7 days` }} />
            <Kpi label="Webhook events" value={now ? count(now.events) : "–"} to={`/events?period=${range}`} open="Open received webhooks" note={now && before ? change(now.events, before.events, span) : pendingNote(activity)} />
            <Kpi label="Successful deliveries" value={now ? count(now.delivered) : "–"} to={`/dead-letters?status=DELIVERED&period=${range}`} open="Open accepted deliveries" note={now && before ? change(now.delivered, before.delivered, span) : pendingNote(activity)} />
            <Kpi label="Failed deliveries" value={now ? count(now.failed) : "–"} to={`/dead-letters?status=DEAD&period=${range}`} open="Open deliveries that gave up" note={!now || !before ? pendingNote(activity) : now.failed === 0 ? { kind: "ok", text: `None in ${span}` } : { kind: "bad", text: before.failed === 0 ? `None in the ${span} before` : `${count(before.failed)} in the ${span} before` }} />
            <Kpi label="Pending reconciliation" value={pending ? count(pending.toReview) : "–"} to={`/reconciliation?period=${range}`} open="Open reconciliation runs"
              note={!pending ? pendingNote(activity) : waiting > 0 ? { kind: "none", text: `${plural(waiting, "run", "runs")} still working` } : pending.runs === 0 ? { kind: "none", text: `No run finished in ${span}` } : pending.toReview > 0 ? { kind: "bad", text: "Differences not reviewed yet" } : { kind: "ok", text: "Nothing left to review" }} />
            <Kpi label="Active subscriptions" value={paid === undefined ? "–" : count(paid)} to="/subscriptions?status=ACTIVE" open="Open active plans" note={!revenue.data ? pendingNote(revenue) : revenue.data.pastDue > 0 ? { kind: "bad", text: `${count(revenue.data.pastDue)} past due` } : { kind: "ok", text: "None past due" }} />
            <Kpi className="col-span-2 lg:col-span-1" label="Paid invoices this month" value={!revenue.data ? "–" : month.length === 0 ? "None yet" : month.map((row) => <span key={row.currency} className="mr-3">{money(row.amountMinor, row.currency)}</span>)} to="/revenue" open="Open revenue"
              note={!revenue.data ? pendingNote(revenue) : revenue.data.failedInvoices > 0 ? { kind: "bad", text: `${plural(revenue.data.failedInvoices, "invoice", "invoices")} failed in 12 months` } : { kind: "ok", text: "No failed invoices in 12 months" }} />
          </section>
        );
      }}</Load>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="Webhook events" action={<To to={`/events?period=${range}`} className={more}>See events</To>}><Load state={activity}>{(data) => (data.current.events === 0 ? <None>No webhooks arrived in the last {span}.</None> : <TimeChart label="Webhook events received" kind="area" className="h-64" rows={data.series} unit={data.unit} series={[{ key: "events", label: "Received", color: "var(--chart-1)" }]} />)}</Load></Panel>
        <Panel title="Deliveries to merchants" action={<To to="/dead-letters" className={more}>See failures</To>}><Load state={activity}>{(data) => (data.current.deliveries === 0 ? <None>Nothing was sent to a merchant in the last {span}.</None> : <TimeChart label="Deliveries that were accepted or failed" className="h-56" rows={data.series} unit={data.unit} series={[{ key: "delivered", label: "Accepted", color: "var(--chart-1)" }, { key: "failed", label: "Failed", color: "var(--chart-2)" }]} />)}</Load></Panel>
      </div>

      <Panel title="Payment operations" action={<To to={`/payments?period=${range}`} className={more}>See payments</To>}>
        <Load state={activity}>{(data) => (
          <div className="grid gap-x-8 gap-y-6 md:grid-cols-3">
            {([["payments", "Payments"], ["refunds", "Refunds"], ["settlements", "Settlements"]] as const).map(([key, label]) => (
              <div key={key} className="min-w-0">
                <h3 className="text-sm text-ink-2">{label}</h3>
                <p className="num mb-2 text-2xl font-medium tracking-tight">{count(data.current[key])}</p>
                {data.current[key] === 0 ? <None>None in the last {span}.</None> : <TimeChart label={label} className="h-36" rows={data.series} unit={data.unit} series={[{ key, label, color: "var(--chart-1)" }]} />}
              </div>
            ))}
          </div>
        )}</Load>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Panel title="Reconciliation" action={<To to="/reconciliation" className={more}>See runs</To>}>
          <Load state={activity} rows={4}>{({ reconciliation }) => (reconciliation.runs === 0 || compared === 0 ? <None>No reconciliation with records finished in the last {span}.</None> : (
            <>
              <p className="mb-4 text-sm text-ink-2">{plural(compared, "transaction", "transactions")} compared in {plural(reconciliation.runs, "run", "runs")}.</p>
              <Shares parts={[
                { label: "Matched", value: of(counts, "MATCHED"), color: "var(--chart-1)" }, { label: "Missing on one side", value: of(counts, "MISSING_INTERNAL_RECORD", "MISSING_GATEWAY_RECORD"), color: "var(--chart-2)" },
                { label: "Amount, fee or refund differs", value: compared - of(counts, "MATCHED", "MISSING_INTERNAL_RECORD", "MISSING_GATEWAY_RECORD"), color: "var(--chart-3)" },
              ]} />
            </>
          ))}</Load>
        </Panel>
        <Panel title="Workspaces" action={<To to="/tenants" className={more}>See all</To>}>
          <Load state={activity} rows={4}>{(data) => (
            <>
              <TimeChart label="Workspaces on the platform" kind="area" className="h-32" rows={data.series} unit={data.unit} series={[{ key: "workspaces", label: "Workspaces", color: "var(--chart-1)" }]} />
              {overview.data && <div className="mt-5"><Shares parts={[{ label: "Active", value: overview.data.tenants.ACTIVE ?? 0, color: "var(--chart-1)" }, { label: "Suspended", value: overview.data.tenants.SUSPENDED ?? 0, color: "var(--chart-2)" }]} /></div>}
            </>
          )}</Load>
        </Panel>
        <Panel title="Plans in use" action={<To to="/plans" className={more}>See plans</To>}>
          <Load state={revenue} rows={4}>{(data) => <Ranked rows={data.plans.map((row) => ({ label: PLANS[row.plan].name, value: row.active + row.pastDue }))} />}</Load>
        </Panel>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="Queues" flush action={<To to="/queues" className={more}>Details</To>}><Load state={queues} rows={5}>{(data) => <QueueTable queues={data} />}</Load></Panel>
        <Panel title="Gateways" flush action={<To to="/gateways" className={more}>Details</To>}><Load state={overview} rows={5}>{(data) => (
          <Table caption="Gateways" rows={data.gateways.map((row) => ({ ...row, id: row.provider }))} columns={[
            { header: "Gateway", cell: (row) => row.label }, { header: "Connections", numeric: true, cell: (row) => count(row.connections) },
            { header: "State", cell: (row) => (row.connections === 0 ? <span className="text-muted">Not in use</span> : <Status value={row.failing > 0 ? "failing" : "healthy"} label={row.failing > 0 ? "Failing signatures" : "Healthy"} />) },
          ]} />
        )}</Load></Panel>
      </div>
    </div>
  );
}
const None = ({ children }: { children: React.ReactNode }) => <p className="py-6 text-sm text-ink-2">{children}</p>;
