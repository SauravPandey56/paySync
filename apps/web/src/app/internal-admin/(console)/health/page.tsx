"use client";

import { To, Workspace } from "@/components/admin/cells";
import { QueueTable } from "@/components/admin/queue-table";
import { Load, Notice, PageHeader, Panel, Status } from "@/components/ui";
import { useAdminApi } from "@/lib/admin";
import type { PlatformHealth, PlatformOverview, Queues } from "@/lib/admin-types";
import { ago, count, dateTime } from "@/lib/format";

const uptime = (seconds: number) => (seconds < 3600 ? `${Math.max(1, Math.floor(seconds / 60))} min` : seconds < 172_800 ? `${Math.floor(seconds / 3600)} hours` : `${Math.floor(seconds / 86_400)} days`);
/** The API's readiness check calls work late after the same five minutes. */
const LATE = 300_000;

export default function HealthPage() {
  const health = useAdminApi<PlatformHealth>("/admin/health", { refreshInterval: 10_000 });
  const queues = useAdminApi<Queues>("/admin/queues", { refreshInterval: 10_000 });
  const overview = useAdminApi<PlatformOverview>("/admin/overview", { refreshInterval: 15_000 });
  return (
    <>
      <PageHeader title="System health" description="Measured by the API just now and refreshed every 10 seconds." />
      <div className="grid gap-4">
        <Panel title="Services" flush><Load state={health} rows={5}>{(data) => {
          const failed = queues.data?.data.reduce((sum, queue) => sum + queue.failed, 0) ?? 0;
          const idle = queues.data?.data.filter((queue) => queue.workers === 0).length ?? 0;
          const late = data.oldestDueAt !== null && Date.now() - new Date(data.oldestDueAt).getTime() > LATE;
          return (
            <ul>{([
              ["API", "Receives webhooks and serves every dashboard", !health.error, health.error ? "Not answering" : `Up for ${uptime(data.uptimeSeconds)}`],
              ["Database", "PostgreSQL holds every event, payment and result", data.databaseMs !== null, data.databaseMs === null ? "Not reachable" : `Answered in ${data.databaseMs} ms`],
              ["Redis", "Holds the queues. Webhooks are still stored while it is away", data.redisMs !== null, data.redisMs === null ? "Not reachable" : `Answered in ${data.redisMs} ms`],
              ["Workers", "Process events and deliver them to merchants", queues.data ? queues.data.available && idle === 0 : null, !queues.data ? "Checking" : !queues.data.available ? "Unknown while Redis is away" : idle === 0 ? "Every queue has one" : `${idle} of ${queues.data.data.length} queues have none`],
              ["Handing over work", "Moves saved work into the queues", !late, data.oldestDueAt ? `Oldest item is due since ${ago(data.oldestDueAt)}` : "Nothing is waiting"],
              ["Failed jobs", "Jobs that used up their attempts. The events themselves are kept", queues.data ? failed === 0 : null, queues.data ? (failed === 0 ? "None" : count(failed)) : "Checking"],
            ] as Array<[string, string, boolean | null, string]>).map(([name, about, good, text]) => (
              <li key={name} className="grid gap-x-4 gap-y-1 border-b border-rule px-5 py-3.5 text-sm last:border-0 sm:grid-cols-[minmax(0,1fr)_auto_110px] sm:items-center">
                <span><span className="font-medium">{name}</span><span className="apart block text-caption text-muted">{about}</span></span><span className="apart num text-ink-2">{text}</span><span className="apart sm:text-right"><Status value={good === null ? "none" : good ? "healthy" : "failing"} label={good === null ? "Checking" : good ? "Healthy" : "Needs attention"} /></span>
              </li>
            ))}</ul>
          );
        }}</Load></Panel>
        {(overview.data?.stuckEvents ?? 0) > 0 && <Notice tone="bad">{count(overview.data!.stuckEvents)} events have waited more than 10 minutes to be processed. Check that a worker is running.</Notice>}
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title="Delivery backlog"><Load state={health} rows={3}>{(data) => (
            <ul className="grid gap-3 text-sm">
              <li className="flex justify-between gap-4"><span>Waiting for a first attempt</span><span className="apart num">{count(data.waiting)}</span></li><li className="flex justify-between gap-4"><To to="/dead-letters?status=RETRYING" className="underline underline-offset-4">Waiting to be retried</To><span className="num">{count(data.retrying)}</span></li>
              <li className="flex justify-between gap-4"><To to="/dead-letters" className="underline underline-offset-4">Gave up, waiting for a merchant</To><span className="num">{overview.data ? count(overview.data.deadLetters) : "–"}</span></li>
            </ul>
          )}</Load></Panel>
          <Panel title="Last scheduled reconciliation"><Load state={health} rows={3}>{({ lastScheduledRun: last }) => (last ? (
            <p className="text-sm"><To to={`/reconciliation/${last.id}`} className="text-2xl font-medium tracking-tight underline-offset-4 hover:underline">{ago(last.completedAt)}</To><span className="mt-1 block text-ink-2">Finished {dateTime(last.completedAt)} for <Workspace tenant={last.tenant} />.</span></p>
          ) : <p className="text-sm text-ink-2">No schedule has finished a run yet. Merchants set schedules in their own dashboard.</p>)}</Load></Panel>
        </div>
        <Panel title="Queues" flush action={<To to="/queues" className="text-sm text-ink-2 underline underline-offset-4 hover:text-ink">Details</To>}><Load state={queues} rows={5}>{(data) => <QueueTable queues={data} />}</Load></Panel>
      </div>
    </>
  );
}
