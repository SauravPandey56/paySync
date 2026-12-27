"use client";

import { useParams } from "next/navigation";
import { Code, Workspace } from "@/components/admin/cells";
import { Table } from "@/components/table";
import { Details, Load, Notice, PageHeader, Panel, Status } from "@/components/ui";
import { useAdmin, useAdminApi } from "@/lib/admin";
import type { AdminEventDetail } from "@/lib/admin-types";
import { ago, count, dateTime, providerLabel, sentence } from "@/lib/format";

export default function EventPage() {
  const { id } = useParams<{ id: string }>();
  const { base } = useAdmin();
  const state = useAdminApi<AdminEventDetail>(`/admin/events/${id}`);
  return (
    <Load state={state} rows={10}>{(event) => (
      <>
        <PageHeader back={{ href: `${base}/events`, label: "All webhook events" }} tab={event.eventType} title={<span className="flex flex-wrap items-center gap-3">{event.eventType}<Status after value={event.status} label={event.status === "RECEIVED" ? "Waiting" : sentence(event.status)} /></span>} description={`${providerLabel(event.provider)} sent this ${ago(event.receivedAt)} as ${event.providerEventType}.`} />
        <div className="grid gap-4">
          {event.processError && <Notice tone="bad">Processing failed: {event.processError}</Notice>}
          <Panel><Details items={[
            ["Workspace", <Workspace key="workspace" tenant={event.tenant} />], ["Gateway connection", event.gateway], ["Payment", event.paymentRef && <Code key="payment">{event.paymentRef}</Code>], ["Received", dateTime(event.receivedAt)], ["Processed", event.processedAt ? dateTime(event.processedAt) : "Not yet"], ["Happened at the gateway", dateTime(event.occurredAt)],
            ["Repeats ignored", event.duplicateCount === 0 ? "None" : `${count(event.duplicateCount)}, last ${ago(event.lastDuplicateAt)}`], ["Processing attempts", event.processAttempts], ["Gateway event ID", <Code key="id">{event.gatewayEventId}</Code>],
          ]} /></Panel>
          {event.deliveries.length === 0 && <Panel title="Delivery"><p className="text-sm text-ink-2">This event was not sent on: the workspace had no destination that asked for this event type.</p></Panel>}
          {event.deliveries.map((delivery) => (
            <Panel key={delivery.id} title={<span className="flex flex-wrap items-center gap-2"><Code>{delivery.endpoint.url}</Code><Status after value={delivery.status} label={delivery.status === "DEAD" ? "Gave up" : sentence(delivery.status)} /></span>} flush>
              <p className="px-5 py-4 text-sm text-ink-2">
                {delivery.status === "DEAD" ? `Gave up after ${delivery.attemptCount} of ${delivery.attemptLimit} attempts. ` : delivery.status === "DELIVERED" ? `Accepted ${dateTime(delivery.deliveredAt)} on attempt ${delivery.attemptCount}. ` : `${delivery.attemptCount} of ${delivery.attemptLimit} attempts used. `}
                {delivery.status !== "DELIVERED" && delivery.lastErrorClass && `Last problem: ${sentence(delivery.lastErrorClass).toLowerCase()}${delivery.lastStatusCode ? ` (HTTP ${delivery.lastStatusCode})` : ""}. `}
                {delivery.status === "RETRYING" && delivery.nextAttemptAt && `Next attempt ${ago(delivery.nextAttemptAt)}. `}
                {delivery.status === "DEAD" && "A member of the workspace can replay it from their dashboard."}
              </p>
              {delivery.attempts.length > 0 && <div className="border-t border-rule"><Table caption={`Attempts to ${delivery.endpoint.url}`} rows={delivery.attempts} columns={[
                { header: "Attempt", cell: (row) => `Attempt ${row.number}` }, { header: "Answer", cell: (row) => (row.statusCode ? `HTTP ${row.statusCode}` : "No answer") }, { header: "Problem", cell: (row) => (row.errorClass ? <>{sentence(row.errorClass)}{row.error && <span className="apart block max-w-md break-words text-caption text-muted">{row.error}</span>}</> : <span className="text-muted">None</span>) },
                { header: "Took", numeric: true, cell: (row) => `${count(row.durationMs)} ms` }, { header: "When", numeric: true, cell: (row) => <span className="whitespace-nowrap">{dateTime(row.createdAt)}</span> },
              ]} /></div>}
            </Panel>
          ))}
          {event.replays.length > 0 && <Panel title="Replays" flush><Table caption="Replays" rows={event.replays} columns={[{ header: "Who", cell: (row) => row.operatorName }, { header: "Reason", cell: (row) => row.reason }, { header: "When", numeric: true, cell: (row) => dateTime(row.createdAt) }]} /></Panel>}
        </div>
      </>
    )}</Load>
  );
}
