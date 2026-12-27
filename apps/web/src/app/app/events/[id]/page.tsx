"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { ReasonDialog } from "@/components/app/replay-dialog";
import { Button, CopyButton, Details, Dialog, Empty, Load, Notice, PageHeader, Panel, Select, Status, Textarea, useAction, useToast } from "@/components/ui";
import { request } from "@/lib/api";
import { ago, count, dateTime, providerLabel, sentence } from "@/lib/format";
import { useApi, useSend, useSession } from "@/lib/session";
import type { Attempt, Delivery, Endpoint, EventDetail } from "@/lib/types";

const isMoving = (event: EventDetail | undefined) => event?.status === "RECEIVED" || event?.deliveries.some((delivery) => ["PENDING", "DELIVERING", "RETRYING"].includes(delivery.status));

export default function EventPage() {
  const { id } = useParams<{ id: string }>();
  const { workspace, can } = useSession();
  const send = useSend();
  const toast = useToast();
  const state = useApi<EventDetail>(`/events/${id}`, { refreshInterval: (data) => (isMoving(data) ? 1500 : 0) });
  const [dialog, setDialog] = useState<"send" | "reprocess" | null>(null);
  const [replaying, setReplaying] = useState<Delivery | null>(null);
  const mayReplay = can("events:replay");
  const done = async (message: string) => { toast(message); await state.mutate(); };

  return (
    <Load state={state} rows={12}>{(event) => (
      <>
        <PageHeader back={{ href: "/app/events", label: "Events" }} title={event.eventType === "other" ? event.providerEventType : event.eventType}
          description={`From ${event.connection.name}, received ${ago(event.receivedAt)}`}
          actions={mayReplay && (event.status === "FAILED" ? <Button onClick={() => setDialog("reprocess")}>Process again</Button> : event.status === "PROCESSED" && <Button tone="secondary" onClick={() => setDialog("send")}>Send to a destination</Button>)} />
        <div className="grid gap-4">
          {event.processError && <Notice tone="bad">{event.processError}</Notice>}
          <Panel><Details items={[
            ["Status", <Status key="s" value={event.status} />], ["Payment", event.paymentRef && <Mono key="p" value={event.paymentRef} />], ["PaySync event ID", <Mono key="i" value={event.id} />],
            ["Gateway event ID", <Mono key="g" value={event.gatewayEventId} />], [`${providerLabel(event.provider)} event name`, event.providerEventType], ["Happened", dateTime(event.occurredAt, workspace.timezone)],
            ["Received", dateTime(event.receivedAt, workspace.timezone)], ["Processed", dateTime(event.processedAt, workspace.timezone)],
            ["Duplicates ignored", event.duplicateCount === 0 ? "None" : `${count(event.duplicateCount)}, last ${ago(event.lastDuplicateAt)}`],
          ]} /></Panel>

          <Panel title="Deliveries" flush>
            {event.deliveries.length === 0 ? <Empty title="Not sent anywhere">No active destination was subscribed to this event type when it arrived.</Empty> : event.deliveries.map((delivery) => (
              <article key={delivery.id} className="border-b border-rule p-5 last:border-0">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="break-all font-mono text-caption">{delivery.endpoint.url}</h3>
                    <p className="num mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-2"><Status value={delivery.status} /><span className="apart">{delivery.attemptCount} of {delivery.attemptLimit} attempts{delivery.status === "RETRYING" && delivery.nextAttemptAt && `, next ${ago(delivery.nextAttemptAt)}`}</span></p>
                  </div>
                  {mayReplay && ["DELIVERED", "DEAD"].includes(delivery.status) && !delivery.endpoint.deletedAt && <Button tone="secondary" small onClick={() => setReplaying(delivery)}>Replay</Button>}
                </div>
                {delivery.lastError && <p className="mt-2 text-sm text-bad">{delivery.lastError}</p>}
                {delivery.attempts.length > 0 && <Attempts attempts={delivery.attempts} zone={workspace.timezone} />}
              </article>
            ))}
          </Panel>

          <div className="grid gap-4 xl:grid-cols-2">
            <Panel title="Normalised event" action={<CopyButton value={JSON.stringify(event.normalized, null, 2)} label="Copy normalised event" />}><Code>{JSON.stringify(event.normalized, null, 2)}</Code></Panel>
            <Panel title="Original payload">{event.payloadPurgedAt ? <p className="text-sm text-ink-2">Deleted {dateTime(event.payloadPurgedAt, workspace.timezone)} at the end of your plan&apos;s retention period. The normalised event is kept.</p> : <Payload id={event.id} />}</Panel>
          </div>
          {event.replays.length > 0 && <Panel title="Replays" flush><ul>{event.replays.map((replay) => <li key={replay.id} className="border-b border-rule px-5 py-3 text-sm last:border-0">{replay.operatorName}, {dateTime(replay.createdAt, workspace.timezone)}<span className="apart block text-ink-2">{replay.reason}</span></li>)}</ul></Panel>}
        </div>

        <ReasonDialog open={dialog === "reprocess"} title="Process this event again" confirm="Process again" body="PaySync applies the stored event from the start. Payments and refunds it already recorded are not counted twice." onClose={() => setDialog(null)}
          onConfirm={async (reason) => { await send("POST", `/events/${id}/replay`, { reason }); await done("Event queued"); }} />
        <ReasonDialog open={replaying !== null} title="Replay this delivery" confirm="Replay" onClose={() => setReplaying(null)}
          body={`The same event is sent again to ${replaying?.endpoint.url ?? ""} with the same event ID, so a server that checks PaySync-Event-Id will not act twice.`}
          onConfirm={async (reason) => { await send("POST", `/deliveries/${replaying!.id}/replay`, { reason }); await done("Replay queued"); }} />
        <SendDialog open={dialog === "send"} eventId={id} onClose={() => setDialog(null)} onSent={() => done("Delivery queued")} />
      </>
    )}</Load>
  );
}

const Mono = ({ value }: { value: string }) => <span className="flex items-center gap-1"><span className="min-w-0 break-all font-mono text-caption">{value}</span><CopyButton value={value} /></span>;
const Code = ({ children }: { children: string }) => <pre tabIndex={0} className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-control bg-paper p-3 font-mono text-caption leading-relaxed">{children}</pre>;

function Attempts({ attempts, zone }: { attempts: Attempt[]; zone: string }) {
  return (
    <ol className="mt-4 grid gap-2">
      {attempts.map((attempt) => (
        <li key={attempt.id} className="grid gap-x-4 gap-y-1 rounded-control bg-paper px-3 py-2 text-caption sm:grid-cols-[88px_minmax(0,1fr)_auto]">
          <span className="num font-medium">Attempt {attempt.number}</span>
          <span className="apart min-w-0"><span className={attempt.errorClass ? "text-bad" : "text-ok"}>{attempt.statusCode ? `HTTP ${attempt.statusCode}` : attempt.error}</span>{attempt.errorClass && <span className="text-muted">, {sentence(attempt.errorClass).toLowerCase()}</span>}{attempt.responseSnippet && <span className="apart mt-1 block break-all font-mono text-muted">{attempt.responseSnippet}</span>}</span>
          <span className="apart num text-muted">{count(attempt.durationMs)} ms, {dateTime(attempt.createdAt, zone)}</span>
        </li>
      ))}
    </ol>
  );
}

/** Loaded on request: raw payloads can hold customer contact details. */
function Payload({ id }: { id: string }) {
  const { workspace } = useSession();
  const { run, busy } = useAction();
  const [text, setText] = useState<string | null>(null);
  if (text === null) {
    return <div className="grid justify-items-start gap-3 text-sm text-ink-2"><p>The exact body the gateway sent. It can include customer contact details.</p>
      <Button tone="secondary" small busy={busy} onClick={() => void run(async () => setText(await (await request(`/events/${id}/payload`, { workspaceId: workspace.id })).text()))}>Show payload</Button></div>;
  }
  return <Code>{text}</Code>;
}

function SendDialog({ open, eventId, onClose, onSent }: { open: boolean; eventId: string; onClose: () => void; onSent: () => Promise<void> }) {
  const send = useSend();
  const { data } = useApi<{ data: Endpoint[] }>(open ? "/endpoints" : null);
  const { run, busy, fields } = useAction();
  const endpoints = data?.data.filter((endpoint) => endpoint.active) ?? [];
  return (
    <Dialog title="Send to a destination" open={open} onClose={onClose}>
      {data && endpoints.length === 0 ? <p className="text-sm text-ink-2">You have no active destination. Add one first.</p> : (
        <form className="grid gap-4" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void run(async () => { await send("POST", `/events/${eventId}/replay`, { endpointId: form.get("endpointId"), reason: form.get("reason") }); onClose(); await onSent(); });
        }}>
          <Select label="Destination" name="endpointId" required>{endpoints.map((endpoint) => <option key={endpoint.id} value={endpoint.id}>{endpoint.url}</option>)}</Select>
          <Textarea label="Reason" name="reason" required minLength={3} maxLength={500} hint="Recorded in the audit log" error={fields.reason} />
          <Button type="submit" busy={busy} className="justify-self-end">Send</Button>
        </form>
      )}
    </Dialog>
  );
}
