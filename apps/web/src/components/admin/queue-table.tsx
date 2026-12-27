import { Table } from "@/components/table";
import type { Queues } from "@/lib/admin-types";
import { count } from "@/lib/format";
import { Muted } from "./cells";

const ABOUT: Record<string, [string, string]> = {
  events: ["Events", "Reads each accepted webhook and updates payments"], deliveries: ["Deliveries", "Sends events to merchants' servers"], reconciliation: ["Reconciliation", "Compares gateway records with orders"],
  sync: ["Gateway sync", "Fetches records from gateway APIs"], notifications: ["Notifications", "Sends email and Slack messages"],
};
export function QueueTable({ queues, detailed = false }: { queues: Queues; detailed?: boolean }) {
  if (!queues.available) return <p role="alert" className="p-5 text-sm text-bad">Redis is not reachable. Incoming webhooks are still stored and will be processed when it returns.</p>;
  return (
    <Table caption="Queues" rows={queues.data.map((row) => ({ ...row, id: row.name }))} columns={[
      { header: "Queue", cell: (row) => <>{ABOUT[row.name]?.[0] ?? row.name}{detailed && <Muted>{ABOUT[row.name]?.[1]}</Muted>}</> },
      { header: "Workers", numeric: true, cell: (row) => <span className={row.workers === 0 ? "font-medium text-bad" : ""}>{row.workers === 0 ? "None" : row.workers}</span> },
      { header: "Waiting", numeric: true, cell: (row) => count(row.waiting) }, { header: "Running", numeric: true, cell: (row) => count(row.active) },
      ...(detailed ? [{ header: "Scheduled for later", numeric: true, cell: (row: Queues["data"][number]) => count(row.delayed) }] : []),
      { header: "Failed jobs", numeric: true, cell: (row) => count(row.failed) },
    ]} />
  );
}
