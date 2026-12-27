"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { List, Table } from "@/components/table";
import { Button, buttonClass, Dialog, Empty, Input, Load, PageHeader, Panel, Select, Status, useAction } from "@/components/ui";
import { count, dateTime, percent, period } from "@/lib/format";
import { useApi, useSend, useSession } from "@/lib/session";
import type { Gateway, Run, Schedule, Store } from "@/lib/types";
import { useList } from "@/lib/use-list";
import { dayStart, today, shiftDay } from "@/lib/zoned";

const isRunning = (run: Run) => run.status === "QUEUED" || run.status === "RUNNING";

export default function ReconciliationPage() {
  const { workspace, can } = useSession();
  const [open, setOpen] = useState(false);
  const state = useList<Run>("/reconciliation/runs", {}, workspace.id, { refreshInterval: (page: { data: Run[] } | undefined) => (page?.data.some(isRunning) ? 1500 : 0) });
  const mayWrite = can("reconciliation:write");
  const start = mayWrite && <Button onClick={() => setOpen(true)}>New run</Button>;
  return (
    <>
      <PageHeader title="Reconciliation" description="Compares your orders with gateway payments, refunds and settlements, and explains every difference."
        actions={<>{mayWrite && <Link href="/app/reconciliation/import" className={buttonClass("secondary")}>Import a file</Link>}{start}</>} />
      <Panel flush>
        <List state={state} caption="Reconciliation runs" empty={<Empty title="No runs yet" action={mayWrite && <><Link href="/app/reconciliation/import" className={buttonClass("secondary")}>Import your orders</Link>{start}</>}>Import your orders first, so there is something to compare the gateway&apos;s payments with.</Empty>}
          columns={[
            { header: "Period", cell: (row) => <Link href={`/app/reconciliation/${row.id}`} className="font-medium underline-offset-4 hover:underline">{period(row, row.timezone)}</Link> },
            { header: "Status", cell: (row) => <Status value={row.status} /> },
            { header: "Records", numeric: true, secondary: true, cell: (row) => (row.summary ? count(row.summary.records) : "—") },
            { header: "Matched", numeric: true, cell: (row) => (row.summary && percent(row.summary.matched, row.summary.records)) ?? "—" },
            { header: "Differences", numeric: true, cell: (row) => (row.summary ? count(row.summary.mismatched) : "—") },
            { header: "Started", numeric: true, secondary: true, cell: (row) => <span className="whitespace-nowrap">{dateTime(row.createdAt, workspace.timezone)}</span> },
          ]} />
      </Panel>
      <Schedules />
      <NewRun open={open} onClose={() => setOpen(false)} />
    </>
  );
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const timing = ({ frequency, weekday, dayOfMonth, timeOfDay }: Schedule) =>
  `${frequency === "DAILY" ? "Every day" : frequency === "WEEKLY" ? `Every ${WEEKDAYS[weekday! - 1]}` : `Day ${dayOfMonth} of each month`} at ${timeOfDay}`;

function Schedules() {
  const { workspace, can } = useSession();
  const send = useSend();
  const { run, busy } = useAction();
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Schedule | null>(null);
  const state = useApi<{ data: Schedule[] }>("/reconciliation/schedules");
  const gateways = useApi<{ data: Gateway[] }>("/gateways");
  const stores = useApi<{ data: Store[] }>("/stores");
  const mayWrite = can("reconciliation:write");
  const scope = (row: Schedule) => [
    row.connectionId ? gateways.data?.data.find((item) => item.id === row.connectionId)?.name ?? "One gateway" : "All gateways",
    row.storeId ? stores.data?.data.find((item) => item.id === row.storeId)?.name ?? "One store" : "all stores",
  ].join(", ");
  return (
    <div className="mt-6">
      <Panel title="Schedules" flush action={mayWrite && <Button tone="secondary" small onClick={() => setAdding(true)}>New schedule</Button>}>
        <Load state={state} rows={2}>{({ data }) => (data.length === 0
          ? <Empty title="No schedules">Reconcile automatically every day, week or month. You are told when a run finds differences.</Empty>
          : <Table caption="Reconciliation schedules" rows={data} columns={[
            { header: "Runs", cell: (row) => <><span className="font-medium">{timing(row)}</span><span className="apart block text-caption text-muted">{scope(row)}</span></> },
            { header: "Covers", secondary: true, cell: (row) => (row.lookbackDays === 1 ? "The day before" : `The ${row.lookbackDays} days before`) },
            { header: "Next run", cell: (row) => (row.active ? <span className="whitespace-nowrap">{dateTime(row.nextRunAt, workspace.timezone)}</span> : <Status value="PAUSED" />) },
            { header: "Last run", secondary: true, cell: (row) => (row.lastRun ? <Link href={`/app/reconciliation/${row.lastRun.id}`} className="underline-offset-4 hover:underline"><Status value={row.lastRun.status} /></Link> : "—") },
            { header: "Actions", numeric: true, cell: (row) => mayWrite && (
              <span className="flex flex-wrap justify-end gap-2">
                <Button tone="secondary" small busy={busy} onClick={() => void run(async () => { const { id } = await send<{ id: string }>("POST", `/reconciliation/schedules/${row.id}/run`); router.push(`/app/reconciliation/${id}`); })}>Run now</Button>
                <Button tone="secondary" small busy={busy} onClick={() => void run(async () => { await send("PATCH", `/reconciliation/schedules/${row.id}`, { active: !row.active }); await state.mutate(); }, row.active ? "Schedule paused" : "Schedule resumed")}>{row.active ? "Pause" : "Resume"}</Button>
                <Button tone="secondary" small busy={busy} onClick={() => setDeleting(row)}>Delete</Button>
              </span>
            ) },
          ]} />)}</Load>
      </Panel>
      <Dialog title="Delete this schedule" open={deleting !== null} onClose={() => setDeleting(null)}>
        <p className="text-sm text-ink-2">It will not run again. Its past runs and their results are kept.</p>
        <div className="mt-4 flex justify-end"><Button tone="danger" busy={busy} onClick={() => void run(async () => { await send("DELETE", `/reconciliation/schedules/${deleting!.id}`); setDeleting(null); await state.mutate(); }, "Schedule deleted")}>Delete</Button></div>
      </Dialog>
      <NewSchedule open={adding} onClose={() => setAdding(false)} onSaved={() => state.mutate()} gateways={gateways.data?.data ?? []} stores={stores.data?.data ?? []} />
    </div>
  );
}

function NewSchedule({ open, onClose, onSaved, gateways, stores }: { open: boolean; onClose: () => void; onSaved: () => unknown; gateways: Gateway[]; stores: Store[] }) {
  const send = useSend();
  const { workspace } = useSession();
  const { run, busy, fields } = useAction();
  const [frequency, setFrequency] = useState<Schedule["frequency"]>("DAILY");
  return (
    <Dialog title="New schedule" open={open} onClose={onClose}>
      <form className="grid gap-4" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const text = (name: string) => String(form.get(name) ?? "");
        void run(async () => {
          await send("POST", "/reconciliation/schedules", {
            frequency, timeOfDay: text("timeOfDay"), weekday: Number(text("weekday")) || null, dayOfMonth: Number(text("dayOfMonth")) || null,
            lookbackDays: Number(text("lookbackDays")), settlementLagDays: Number(text("lag")), connectionId: text("connectionId") || null, storeId: text("storeId") || null,
          });
          onClose();
          await onSaved();
        }, "Schedule created");
      }}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Select label="Repeat" value={frequency} onChange={(event) => setFrequency(event.target.value as Schedule["frequency"])}><option value="DAILY">Every day</option><option value="WEEKLY">Every week</option><option value="MONTHLY">Every month</option></Select>
          <Input label="Time" name="timeOfDay" type="time" required defaultValue="06:30" error={fields.timeOfDay} />
        </div>
        {frequency === "WEEKLY" && <Select label="Day of the week" name="weekday" error={fields.weekday}>{WEEKDAYS.map((day, index) => <option key={day} value={index + 1}>{day}</option>)}</Select>}
        {frequency === "MONTHLY" && <Input label="Day of the month" name="dayOfMonth" type="number" min={1} max={28} defaultValue={1} required error={fields.dayOfMonth} />}
        <Input key={frequency} label="Days to cover" name="lookbackDays" type="number" min={1} max={93} required defaultValue={frequency === "MONTHLY" ? 31 : 7} hint="Whole days before the run. Overlapping days catch late settlements and refunds" error={fields.lookbackDays} />
        <Select label="Gateway" name="connectionId"><option value="">All gateways</option>{gateways.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</Select>
        <Select label="Store" name="storeId"><option value="">All stores</option>{stores.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</Select>
        <Input label="Days to wait for settlement" name="lag" type="number" min={0} max={60} defaultValue={3} required error={fields.settlementLagDays} />
        <p className="text-caption text-muted">Times are in {workspace.timezone}.</p>
        <Button type="submit" busy={busy} className="justify-self-end">Create schedule</Button>
      </form>
    </Dialog>
  );
}

function NewRun({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const send = useSend();
  const { workspace } = useSession();
  const { run, busy, fields } = useAction();
  const gateways = useApi<{ data: Gateway[] }>(open ? "/gateways" : null);
  const stores = useApi<{ data: Store[] }>(open ? "/stores" : null);
  const zone = workspace.timezone;
  return (
    <Dialog title="New reconciliation run" open={open} onClose={onClose}>
      <form className="grid gap-4" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const text = (name: string) => String(form.get(name) ?? "");
        void run(async () => {
          const { id } = await send<{ id: string }>("POST", "/reconciliation/runs", {
            periodStart: dayStart(text("from"), zone), periodEnd: dayStart(shiftDay(text("to"), 1), zone), connectionId: text("connectionId") || null, storeId: text("storeId") || null, settlementLagDays: Number(text("lag")),
          });
          router.push(`/app/reconciliation/${id}`);
        });
      }}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="First day" name="from" type="date" required defaultValue={shiftDay(today(zone), -30)} max={today(zone)} error={fields.periodStart} />
          <Input label="Last day" name="to" type="date" required defaultValue={today(zone)} max={today(zone)} error={fields.periodEnd} />
        </div>
        <Select label="Gateway" name="connectionId"><option value="">All gateways</option>{gateways.data?.data.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</Select>
        <Select label="Store" name="storeId"><option value="">All stores</option>{stores.data?.data.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</Select>
        <Input label="Days to wait for settlement" name="lag" type="number" min={0} max={60} defaultValue={3} required hint="A captured payment is only reported as unsettled after this many days" error={fields.settlementLagDays} />
        <p className="text-caption text-muted">Days are in {zone}. A run covers up to 93 days.</p>
        <Button type="submit" busy={busy} className="justify-self-end">Start run</Button>
      </form>
    </Dialog>
  );
}
