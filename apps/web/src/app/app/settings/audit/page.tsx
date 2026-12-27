"use client";

import { AuditTable } from "@/components/audit-table";
import { Panel } from "@/components/ui";
import { useSession } from "@/lib/session";
import type { AuditRow } from "@/lib/types";
import { useList } from "@/lib/use-list";

export default function AuditPage() {
  const { workspace } = useSession();
  return <Panel flush><AuditTable state={useList<AuditRow>("/audit-logs", {}, workspace.id)} zone={workspace.timezone} /></Panel>;
}
