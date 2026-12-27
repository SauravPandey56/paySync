"use client";

import { List } from "@/components/table";
import { Empty } from "@/components/ui";
import type { AdminAuditRow } from "@/lib/admin-types";
import { dateTime, sentence } from "@/lib/format";
import type { ListState } from "@/lib/use-list";
import { Muted, To } from "./cells";

/** Actions whose recorded name does not explain itself. The rest are readable once the punctuation is gone. */
const WORDS: Record<string, string> = {
  "admin.login": "Signed in to the console", "admin.login_failed": "Console sign-in refused", "admin.tenant_suspended": "Workspace suspended", "admin.tenant_reactivated": "Workspace reactivated", "admin.user_disabled": "User account disabled", "admin.user_enabled": "User account enabled",
  "admin.admin_disabled": "Administrator disabled", "admin.settings_changed": "Platform settings changed", "admin.secrets_resealed": "Stored secrets encrypted again", "auth.login": "Signed in", "auth.login_failed": "Sign-in refused", "auth.register": "Account created",
  "member.role_changed": "Role changed", "member.removed": "Member removed", "member.joined": "Member joined", "member.invited": "Member invited", "event.replayed": "Event replayed", "delivery.replayed": "Delivery replayed",
};
export const auditWords = (action: string) => WORDS[action] ?? sentence(action.replace(".", " "));
const plain = (value: unknown): string => (value === null ? "none" : typeof value === "object" ? JSON.stringify(value) : String(value));

export function AuditList({ state, empty = "Nothing recorded yet", linked = true }: { state: ListState<AdminAuditRow>; empty?: string; /** Off on a workspace's own page. */ linked?: boolean }) {
  return (
    <List state={state} caption="Audit log" empty={<Empty title={empty} />} columns={[
      { header: "Action", cell: (row) => <span className={row.action.endsWith("_failed") ? "text-bad" : ""}>{auditWords(row.action)}<span className="apart block font-mono text-caption text-muted">{row.action}</span></span> },
      { header: "Who", cell: (row) => <span className="break-words">{row.actorName}<Muted>{sentence(row.actorType)}</Muted></span> },
      { header: "Details", secondary: true, cell: (row) => <AuditDetails row={row} linked={linked} /> },
      { header: "Address", secondary: true, cell: (row) => <span className="num">{row.ip?.replace("::ffff:", "") ?? "—"}</span> },
      { header: "When", numeric: true, cell: (row) => <span className="inline-block sm:max-w-28 xl:max-w-none">{dateTime(row.createdAt)}</span> },
    ]} />
  );
}

function AuditDetails({ row, linked }: { row: AdminAuditRow; linked: boolean }) {
  const entries = Object.entries(row.metadata ?? {});
  return (
    <span className="block max-w-sm [overflow-wrap:anywhere]">
      {entries.map(([key, value], index) => <span key={key}><span className="text-muted">{sentence(key.replace(/([A-Z])/g, " $1"))}:</span> {plain(value)}{index < entries.length - 1 && ", "}</span>)}
      {linked && row.tenantId && <To to={`/tenants/${row.tenantId}`} className="block w-fit text-caption text-muted underline underline-offset-4 hover:text-ink">Open workspace</To>}
      {entries.length === 0 && !(linked && row.tenantId) && <span className="text-muted">None</span>}
    </span>
  );
}
