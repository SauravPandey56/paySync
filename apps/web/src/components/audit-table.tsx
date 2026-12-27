import type { AuditRow } from "@/lib/types";
import { dateTime, sentence } from "@/lib/format";
import type { ListState } from "@/lib/use-list";
import { List } from "./table";
import { Empty } from "./ui";

export function AuditTable({ state, zone }: { state: ListState<AuditRow>; zone?: string }) {
  return (
    <List state={state} caption="Audit log" empty={<Empty title="Nothing recorded yet" />} columns={[
      { header: "When", cell: (row) => <span className="num whitespace-nowrap">{dateTime(row.createdAt, zone)}</span> },
      { header: "Who", cell: (row) => <>{row.actorName}<span className="apart block text-caption text-muted">{sentence(row.actorType)}</span></> },
      { header: "Action", cell: (row) => <span className="font-mono text-caption">{row.action}</span> },
      { header: "Details", secondary: true, cell: (row) => <span className="block max-w-md break-all font-mono text-caption text-ink-2">{Object.keys(row.metadata ?? {}).length > 0 ? JSON.stringify(row.metadata) : row.targetId}</span> },
      { header: "Address", secondary: true, numeric: true, cell: (row) => row.ip ?? "—" },
    ]} />
  );
}
