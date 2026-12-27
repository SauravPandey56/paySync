"use client";

import { Figures } from "@/components/admin/kpi";
import { QueueTable } from "@/components/admin/queue-table";
import { Load, PageHeader, Panel } from "@/components/ui";
import { useAdminApi } from "@/lib/admin";
import type { PlatformOverview, Queues } from "@/lib/admin-types";
import { count } from "@/lib/format";

export default function QueuesPage() {
  const state = useAdminApi<Queues>("/admin/queues", { refreshInterval: 5000 });
  const overview = useAdminApi<PlatformOverview>("/admin/overview", { refreshInterval: 15_000 });
  return (
    <>
      <PageHeader title="Queue monitoring" description="Background work, refreshed every 5 seconds. Everything in a queue is also saved in the database, so a restart loses nothing." />
      <Load state={state} rows={8}>{(queues) => {
        const total = (key: "waiting" | "active" | "failed") => queues.data.reduce((sum, row) => sum + row[key], 0);
        return (
          <div className="grid gap-4">
            {queues.available && <Figures items={[{ label: "Waiting", value: count(total("waiting")) }, { label: "Running", value: count(total("active")) }, { label: "Failed jobs", value: count(total("failed")), bad: total("failed") > 0 }, { label: "Saved, not queued yet", value: overview.data ? count(overview.data.outboxBacklog) : "–", note: "Normally close to zero" }]} />}
            <Panel flush><QueueTable queues={queues} detailed /></Panel>
          </div>
        );
      }}</Load>
    </>
  );
}
