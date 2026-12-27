"use client";

import { Code, Muted, To, UserStatus, Workspace } from "@/components/admin/cells";
import { Table } from "@/components/table";
import { Button, Empty, LoadError, Loading, PageHeader, Panel, Status } from "@/components/ui";
import { useAdminApi } from "@/lib/admin";
import type { AdminEvent, AdminPayment, AdminUserRow } from "@/lib/admin-types";
import { dateTime, money, sentence } from "@/lib/format";
import type { Page } from "@/lib/types";
import { useFilters } from "@/lib/use-list";

export default function SearchPage() {
  const [{ q }, setFilter] = useFilters("q");
  const path = (list: string) => (q ? `/admin/${list}?q=${encodeURIComponent(q)}&limit=5` : null);
  const tenants = useAdminApi<Page<{ id: string; name: string; status: string }>>(path("tenants"));
  const users = useAdminApi<Page<AdminUserRow>>(path("users"));
  const payments = useAdminApi<Page<AdminPayment>>(path("payments"));
  const events = useAdminApi<Page<AdminEvent>>(path("events"));
  const all = [tenants, users, payments, events];
  const failed = all.find((state) => state.error);
  const query = encodeURIComponent(q);
  const more = (list: string, state: { data?: Page<unknown> | undefined }) => state.data?.nextCursor && <To to={`/${list}?q=${query}`} className="text-sm text-ink-2 underline underline-offset-4 hover:text-ink">See all</To>;
  return (
    <>
      <PageHeader title={q ? `Results for “${q}”` : "Search the platform"} description="Finds workspaces and people by part of a name or email. Payments, orders and events need their whole ID." />
      <form role="search" className="mb-6 flex max-w-xl gap-2 md:hidden" onSubmit={(event) => { event.preventDefault(); setFilter("q", String(new FormData(event.currentTarget).get("q") ?? "").trim()); }}>
        <input key={q} name="q" type="search" defaultValue={q} maxLength={200} aria-label="Search" placeholder="Workspace, person or payment ID" className="h-11 min-w-0 flex-1 rounded-control border border-rule-strong bg-sheet px-3 text-base" /><Button type="submit" className="h-11">Search</Button>
      </form>
      {!q ? null : failed ? <Panel><LoadError error={failed.error} retry={() => all.forEach((state) => void state.mutate())} /></Panel> : all.some((state) => state.data === undefined) ? <Panel flush><Loading /></Panel> : all.every((state) => state.data?.data.length === 0) ? <Panel flush><Empty title="Nothing found">Check the spelling, or paste the whole payment ID as the gateway shows it.</Empty></Panel> : (
        <div className="grid gap-4">
          {tenants.data!.data.length > 0 && <Panel title="Workspaces" flush action={more("tenants", tenants)}><Table caption="Workspaces" rows={tenants.data!.data} columns={[{ header: "Name", cell: (row) => <To to={`/tenants/${row.id}`}>{row.name}</To> }, { header: "Status", numeric: true, cell: (row) => <Status value={row.status} /> }]} /></Panel>}
          {users.data!.data.length > 0 && <Panel title="Users" flush action={more("users", users)}><Table caption="Users" rows={users.data!.data} columns={[{ header: "Name", cell: (row) => <><To to={`/users/${row.id}`}>{row.name}</To><span className="block break-all text-caption text-muted">{row.email}</span></> }, { header: "Account", numeric: true, cell: (row) => <UserStatus user={row} /> }]} /></Panel>}
          {payments.data!.data.length > 0 && <Panel title="Payments" flush action={more("payments", payments)}><Table caption="Payments" rows={payments.data!.data} columns={[{ header: "Payment", cell: (row) => <><To to={`/payments/${row.id}`}><Code>{row.gatewayPaymentId}</Code></To>{row.orderRef && <Muted>Order {row.orderRef}</Muted>}</> }, { header: "Workspace", cell: (row) => <Workspace tenant={row.tenant} /> }, { header: "Status", cell: (row) => <Status value={row.status} /> }, { header: "Amount", numeric: true, cell: (row) => money(row.amountMinor, row.currency) }]} /></Panel>}
          {events.data!.data.length > 0 && <Panel title="Webhook events" flush action={more("events", events)}><Table caption="Webhook events" rows={events.data!.data} columns={[{ header: "Event", cell: (row) => <To to={`/events/${row.id}`}>{row.eventType}</To> }, { header: "Workspace", cell: (row) => <Workspace tenant={row.tenant} /> }, { header: "Processing", cell: (row) => <Status value={row.status} label={row.status === "RECEIVED" ? "Waiting" : sentence(row.status)} /> }, { header: "Received", numeric: true, cell: (row) => dateTime(row.receivedAt) }]} /></Panel>}
        </div>
      )}
    </>
  );
}
