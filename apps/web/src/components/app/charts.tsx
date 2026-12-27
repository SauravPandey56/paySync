"use client";

import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { count } from "@/lib/format";
import type { Overview } from "@/lib/types";

export const axis = { stroke: "var(--muted)", fontSize: 12, tickLine: false, axisLine: false } as const;
const shortDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function Tip({ active, payload, label }: { active?: boolean; payload?: ReadonlyArray<{ name?: string | number; value?: number | string; color?: string }>; label?: string | number }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-control border border-rule bg-sheet px-3 py-2 text-caption shadow-float">
      <p className="font-medium">{shortDay(String(label))}</p>
      {payload.map((item) => <p key={item.name} className="num flex items-center gap-2 text-ink-2"><span className="forced-color-adjust-none h-0.5 w-3" style={{ background: item.color }} />{item.name} <span className="ml-auto pl-3 text-ink">{count(Number(item.value))}</span></p>)}
    </div>
  );
}

/** The figures behind a chart, for screen readers and anyone who wants the numbers. */
function DailyTable({ daily }: Pick<Overview, "daily">) {
  return (
    <details className="mt-3 text-sm">
      <summary className="w-fit text-caption text-muted underline-offset-4 hover:underline">Show as table</summary>
      <div className="mt-2 max-h-64 overflow-auto">
        <table aria-label="Events by day" className="num w-full"><thead><tr className="text-left text-caption text-muted"><th scope="col" className="font-medium">Day</th><th scope="col" className="text-right font-medium">Received</th><th scope="col" className="text-right font-medium">Delivered</th><th scope="col" className="text-right font-medium">Failed</th></tr></thead>
          <tbody>{daily.map((row) => <tr key={row.day}><td>{shortDay(row.day)}</td><td className="text-right">{row.events}</td><td className="text-right">{row.delivered}</td><td className="text-right">{row.failed}</td></tr>)}</tbody></table>
      </div>
    </details>
  );
}

export function EventsChart({ daily }: Pick<Overview, "daily">) {
  return (
    <div>
      <div className="h-64" role="img" aria-label="Events received per day. The table below has the figures.">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={daily} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
            <CartesianGrid stroke="var(--rule)" vertical={false} />
            <XAxis dataKey="day" tickFormatter={shortDay} minTickGap={32} {...axis} />
            <YAxis allowDecimals={false} width={48} {...axis} />
            <Tooltip content={<Tip />} cursor={{ stroke: "var(--rule-strong)", strokeWidth: 1 }} />
            <Line name="Received" dataKey="events" stroke="var(--chart-1)" strokeWidth={2} dot={false} activeDot={{ r: 5, stroke: "var(--sheet)", strokeWidth: 2 }} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <DailyTable daily={daily} />
    </div>
  );
}

export function DeliveryChart({ daily }: Pick<Overview, "daily">) {
  return (
    <div>
      <div aria-hidden className="mb-2 flex gap-4 text-caption text-ink-2">
        {([["Delivered", "--chart-1"], ["Failed", "--chart-2"]] as const).map(([label, color]) => <span key={label} className="flex items-center gap-1.5"><span className="forced-color-adjust-none size-2.5 rounded-xs" style={{ background: `var(${color})` }} />{label}</span>)}
      </div>
      <div className="h-48" role="img" aria-label="Deliveries that succeeded and failed per day. The events chart has a table with the figures.">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={daily} margin={{ top: 4, right: 4, left: -16, bottom: 0 }} maxBarSize={20}>
            <CartesianGrid stroke="var(--rule)" vertical={false} />
            <XAxis dataKey="day" tickFormatter={shortDay} minTickGap={32} {...axis} />
            <YAxis allowDecimals={false} width={48} {...axis} />
            <Tooltip content={<Tip />} cursor={{ fill: "var(--paper-2)" }} />
            <Bar name="Delivered" dataKey="delivered" stackId="a" fill="var(--chart-1)" stroke="var(--sheet)" strokeWidth={1} isAnimationActive={false} />
            <Bar name="Failed" dataKey="failed" stackId="a" fill="var(--chart-2)" stroke="var(--sheet)" strokeWidth={1} radius={[3, 3, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** A ranked list with bars: one measure, so one colour. */
export function Ranked({ rows }: { rows: Array<{ label: string; value: number; text?: string }> }) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return (
    <ul className="grid gap-3">
      {rows.map((row) => (
        <li key={row.label} className="text-sm">
          <span className="flex justify-between gap-3"><span>{row.label}</span><span className="apart num text-ink-2">{row.text ?? count(row.value)}</span></span>
          <span aria-hidden className="mt-1 block h-1.5 rounded-full bg-paper-2"><span className="forced-color-adjust-none block h-full rounded-full" style={{ background: "var(--chart-1)", width: `${(row.value / max) * 100}%`, minWidth: row.value > 0 ? 4 : 0 }} /></span>
        </li>
      ))}
    </ul>
  );
}
