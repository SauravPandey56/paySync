"use client";

import { useParams } from "next/navigation";
import { AccessPanel } from "@/components/admin/access";
import { AuditList } from "@/components/admin/audit";
import { Code, Muted, To } from "@/components/admin/cells";
import { Figures } from "@/components/admin/kpi";
import { Table } from "@/components/table";
import { buttonClass, Details, Load, Notice, PageHeader, Panel, Status } from "@/components/ui";
import { useAdmin, useAdminApi } from "@/lib/admin";
import type { AdminAuditRow } from "@/lib/admin-types";
import { ago, count, date, dateTime, providerLabel, sentence } from "@/lib/format";
import { useList } from "@/lib/use-list";

interface TenantDetail {
  id: string; name: string; status: "ACTIVE" | "SUSPENDED"; suspendedReason: string | null; timezone: string; createdAt: string; plan: string; openDeadLetters: number; usage: Array<{ period: string; events: number }>;
  subscription: { plan: string; status: string; provider: string | null; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean } | null;
  memberships: Array<{ id: string; role: string; user: { id: string; name: string; email: string; disabledAt: string | null } }>;
  connections: Array<{ id: string; name: string; provider: string; mode: string; status: string; lastEventAt: string | null; signatureFailures: number }>;
  endpoints: Array<{ id: string; url: string; active: boolean; consecutiveFailures: number; lastSuccessAt: string | null }>;
}
const LISTS = [["payments", "Payments"], ["events", "Webhook events"], ["dead-letters", "Deliveries"], ["reconciliation", "Reconciliation"]] as const;

export default function TenantPage() {
  const { id } = useParams<{ id: string }>();
  const { base } = useAdmin();
  const state = useAdminApi<TenantDetail>(`/admin/tenants/${id}`);
  return (
    <Load state={state} rows={10}>{(tenant) => (
      <>
        <PageHeader back={{ href: `${base}/tenants`, label: "All workspaces" }} tab={tenant.name} title={<span className="flex flex-wrap items-center gap-3">{tenant.name}<Status after value={tenant.status} /></span>}
          actions={LISTS.map(([path, label]) => <To key={path} to={`/${path}?tenantId=${id}`} className={buttonClass("secondary", true)}>{label}</To>)} />
        <div className="grid gap-4">
          {tenant.suspendedReason && <Notice>Suspended: {tenant.suspendedReason}</Notice>}
          <Figures items={[
            { label: "Plan in force", value: sentence(tenant.plan), note: !tenant.subscription?.provider ? "Not billed" : tenant.subscription.status === "PAST_DUE" ? "Payment is past due" : tenant.subscription.currentPeriodEnd ? `${tenant.subscription.cancelAtPeriodEnd ? "Ends" : "Renews"} ${date(tenant.subscription.currentPeriodEnd)}` : `Billed by ${providerLabel(tenant.subscription.provider)}`, bad: tenant.subscription?.status === "PAST_DUE" },
            { label: "Events this month", value: count(tenant.usage.find((row) => row.period === new Date().toISOString().slice(0, 7))?.events ?? 0), note: tenant.usage[1] ? `${count(tenant.usage[1].events)} in ${tenant.usage[1].period}` : "First month with events" },
            { label: "Failures to replay", value: count(tenant.openDeadLetters), note: tenant.openDeadLetters > 0 ? "Its members can replay them" : "Nothing is waiting", bad: tenant.openDeadLetters > 0 },
            { label: "Gateways", value: count(tenant.connections.filter((row) => row.status === "ACTIVE").length), note: `${count(tenant.connections.filter((row) => row.mode === "LIVE" && row.status === "ACTIVE").length)} in live mode` },
          ]} />
          <Panel title="Gateways" flush>{tenant.connections.length === 0 ? <p className="p-5 text-sm text-ink-2">None connected.</p> : <Table caption="Gateways" rows={tenant.connections} columns={[{ header: "Name", cell: (row) => <>{row.name}<Muted>{providerLabel(row.provider)}</Muted></> }, { header: "Mode", cell: (row) => sentence(row.mode) }, { header: "Status", cell: (row) => <Status value={row.status} /> }, { header: "Last event", numeric: true, cell: (row) => ago(row.lastEventAt) }, { header: "Signature failures", numeric: true, cell: (row) => count(row.signatureFailures) }]} />}</Panel>
          <Panel title="Destinations" flush>{tenant.endpoints.length === 0 ? <p className="p-5 text-sm text-ink-2">None added.</p> : <Table caption="Destinations" rows={tenant.endpoints} columns={[{ header: "URL", cell: (row) => <Code>{row.url}</Code> }, { header: "Sending", cell: (row) => (row.active ? "On" : "Paused") }, { header: "Failures in a row", numeric: true, cell: (row) => row.consecutiveFailures }, { header: "Last success", numeric: true, cell: (row) => ago(row.lastSuccessAt) }]} />}</Panel>
          <Panel title="Members" flush><Table caption="Members" rows={tenant.memberships} columns={[
            { header: "Name", cell: (row) => <><To to={`/users/${row.user.id}`}>{row.user.name}</To><span className="block break-all text-caption text-muted">{row.user.email}</span></> }, { header: "Role", cell: (row) => sentence(row.role) }, { header: "Account", numeric: true, cell: (row) => <Status value={row.user.disabledAt ? "SUSPENDED" : "ACTIVE"} label={row.user.disabledAt ? "Disabled" : "Active"} /> },
          ]} /></Panel>
          <Panel title="Activity" flush><Activity tenantId={id} /></Panel>
          <Panel title="Record"><Details items={[["Workspace ID", <Code key="id">{tenant.id}</Code>], ["Created", dateTime(tenant.createdAt)], ["Timezone", tenant.timezone], ["Events by month", tenant.usage.length ? tenant.usage.map((row) => `${row.period}: ${count(row.events)}`).join(", ") : "None"]]} /></Panel>
          <AccessPanel title="Workspace access" open={tenant.status === "ACTIVE"} onDone={() => state.mutate()} body={tenant.status === "ACTIVE" ? "Suspending locks every member out of the dashboard and API. Incoming webhooks are still stored." : "Members are locked out. Reactivating gives them their access back."}
            take={{ label: "Suspend", title: `Suspend ${tenant.name}`, path: `/admin/tenants/${id}/suspend`, body: "Members lose access to the dashboard and API. Incoming webhooks are still stored." }}
            give={{ label: "Reactivate", title: `Reactivate ${tenant.name}`, path: `/admin/tenants/${id}/reactivate`, body: "Members get their access back." }} />
        </div>
      </>
    )}</Load>
  );
}
const Activity = ({ tenantId }: { tenantId: string }) => <AuditList linked={false} state={useList<AdminAuditRow>("/admin/audit-logs", { tenantId, limit: "10" }, null)} />;
