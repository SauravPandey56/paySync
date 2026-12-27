"use client";

import Link from "next/link";
import { List } from "@/components/table";
import { Empty, PageHeader, Panel, Status } from "@/components/ui";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { Replay } from "@/lib/types";
import { useList } from "@/lib/use-list";

export default function ReplaysPage() {
  const { workspace } = useSession();
  const state = useList<Replay>("/replays", {}, workspace.id);
  return (
    <>
      <PageHeader title="Replay history" description="Who sent an event again, when, and why." />
      <Panel flush>
        <List state={state} caption="Replays" empty={<Empty title="No replays yet">Replay an event from its page or from the dead letter queue and it is recorded here.</Empty>}
          columns={[
            { header: "Event", cell: (row) => <Link href={`/app/events/${row.eventId}`} className="font-medium underline-offset-4 hover:underline">{row.eventType}</Link> },
            { header: "Destination", secondary: true, cell: (row) => <span className="block max-w-xs truncate font-mono text-caption">{row.destination ?? "Processed again in PaySync"}</span> },
            { header: "Now", cell: (row) => <Status value={row.outcome} /> },
            { header: "By", cell: (row) => <>{row.operatorName}{row.operatorType === "API_KEY" && <span className="apart block text-caption text-muted">API key</span>}</> },
            { header: "Reason", cell: (row) => <span className="block min-w-40 max-w-sm">{row.reason}</span> },
            { header: "When", secondary: true, numeric: true, cell: (row) => <span className="whitespace-nowrap">{dateTime(row.createdAt, workspace.timezone)}</span> },
          ]} />
      </Panel>
    </>
  );
}
