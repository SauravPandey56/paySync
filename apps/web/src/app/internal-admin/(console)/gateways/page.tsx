"use client";

import { Check, Minus } from "lucide-react";
import { Muted, To, Workspace } from "@/components/admin/cells";
import { Figures } from "@/components/admin/kpi";
import { Table } from "@/components/table";
import { Load, PageHeader, Panel, Status } from "@/components/ui";
import { useAdminApi } from "@/lib/admin";
import type { AdminGateways } from "@/lib/admin-types";
import { ago, count, providerLabel, sentence } from "@/lib/format";

const Has = ({ yes }: { yes: boolean }) => <span className={yes ? "text-ok" : "text-muted"}>{yes ? <Check aria-hidden size={16} className="inline" /> : <Minus aria-hidden size={16} className="inline" />}<span className="sr-only">{yes ? "Yes" : "No"}</span></span>;

export default function GatewaysPage() {
  const state = useAdminApi<AdminGateways>("/admin/gateways", { refreshInterval: 30_000 });
  return (
    <>
      <PageHeader title="Gateways" description="What PaySync can do with each gateway, and how the merchants' connections are doing. Credentials are never shown here." />
      <Load state={state} rows={9}>{({ providers, problems }) => {
        const total = (key: "live" | "test" | "eventsDay" | "disabled") => providers.reduce((sum, row) => sum + row[key], 0);
        return (
          <div className="grid gap-4">
            <Figures items={[{ label: "Live connections", value: count(total("live")) }, { label: "Test connections", value: count(total("test")), note: total("disabled") > 0 ? `${count(total("disabled"))} switched off` : undefined }, { label: "Events in the last day", value: count(total("eventsDay")) }, { label: "Connections with a problem", value: count(problems.length), note: problems.length === 0 ? "All are healthy" : undefined, bad: problems.length > 0 }]} />
            {problems.length > 0 && <Panel title="Needs attention" flush><Table caption="Connections with a problem" rows={problems} columns={[
              { header: "Connection", cell: (row) => <>{row.name}<Muted>{providerLabel(row.provider)}, {sentence(row.mode).toLowerCase()} mode</Muted></> }, { header: "Workspace", cell: (row) => <Workspace tenant={row.tenant} /> },
              { header: "Problem", cell: (row) => <ul>{row.signature && <li>{count(row.signatureFailures)} webhooks failed the signature check. The webhook secret is probably out of date.</li>}{row.credentials && <li>The gateway refused the API credentials when they were last used.</li>}</ul> },
              { header: "Last seen", numeric: true, cell: (row) => ago(row.signature ? row.lastSignatureFailureAt : row.lastValidatedAt) },
            ]} /></Panel>}
            <Panel title="Connections" flush><Table caption="Connections by gateway" rows={providers} columns={[
              { header: "Gateway", cell: (row) => <To to={`/events?provider=${row.id}`}>{row.label}</To> }, { header: "Live", numeric: true, cell: (row) => count(row.live) }, { header: "Test", numeric: true, cell: (row) => count(row.test) },
              { header: "State", cell: (row) => (row.live + row.test === 0 ? <span className="text-muted">Not in use</span> : row.signatureFailing + row.credentialsFailing > 0 ? <Status value="failing" label={`${count(row.signatureFailing + row.credentialsFailing)} failing`} /> : <Status value="healthy" />) },
              { header: "Events today", numeric: true, secondary: true, cell: (row) => count(row.eventsDay) }, { header: "Last event", numeric: true, cell: (row) => ago(row.lastEventAt) }, { header: "Last API sync", numeric: true, secondary: true, cell: (row) => (row.syncs.length === 0 ? <span className="text-muted">Not offered</span> : ago(row.lastSyncedAt)) },
            ]} /></Panel>
            <Panel title="What each integration supports" flush><Table caption="Capabilities by gateway" rows={providers} columns={[
              { header: "Gateway", cell: (row) => row.label }, { header: "Signed webhooks", numeric: true, cell: () => <Has yes /> }, { header: "Credential check", numeric: true, cell: (row) => <Has yes={row.credentialCheck} /> },
              ...(["payments", "refunds", "settlements"] as const).map((kind) => ({ header: `${sentence(kind)} by API`, numeric: true, cell: (row: AdminGateways["providers"][number]) => <Has yes={row.syncs.includes(kind)} /> })),
            ]} /><p className="border-t border-rule px-5 py-3 text-caption text-muted">Where an API sync is missing, the same records arrive by webhook or a file import. This lists what is built; it does not say a gateway has been tried with a live account.</p></Panel>
          </div>
        );
      }}</Load>
    </>
  );
}
