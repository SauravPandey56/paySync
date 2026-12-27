"use client";

import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axis } from "@/components/app/charts";
import { count, percent } from "@/lib/format";
import { currencyExponent } from "@paysync/core/money";

export interface Series { key: string; label: string; color: string }
type Row = Record<string, string | number>;
const PARTS = { hour: { hour: "2-digit", minute: "2-digit" }, day: { day: "numeric", month: "short" }, month: { month: "short", year: "numeric" } } as const;
type Unit = keyof typeof PARTS;
/** Buckets arrive as local wall-clock time, so they are formatted without shifting them again. */
const bucket = (at: string, unit: Unit) => new Date(`${at.length === 7 ? `${at}-01T00:00` : at}Z`).toLocaleString("en-GB", { ...PARTS[unit], timeZone: "UTC" });
const motion = { isAnimationActive: "auto", animationDuration: 500, animationEasing: "ease-out" } as const;

const Swatch = ({ color }: { color: string }) => <span aria-hidden className="forced-color-adjust-none size-2.5 shrink-0 rounded-xs" style={{ background: color }} />;

/** One or more counts over time on a single scale. The figures are always one click away as a table. */
export function TimeChart({ label, rows, unit, series, kind = "bars", className = "h-56", show = (value) => count(value), currency }: {
  label: string; rows: Row[]; unit: Unit; series: Series[]; kind?: "bars" | "area"; className?: string; show?: (value: number, row: Row) => string; /** Set when the values are minor units of this currency. */ currency?: string;
}) {
  const common = { data: rows, margin: { top: 8, right: 8, left: -12, bottom: 0 } };
  const frame = (
    <>
      <CartesianGrid stroke="var(--rule)" vertical={false} />
      <XAxis dataKey="at" tickFormatter={(at: string) => bucket(at, unit)} minTickGap={36} {...axis} />
      <YAxis allowDecimals={false} width={52} tickFormatter={(value: number) => (currency ? new Intl.NumberFormat("en-IN", { notation: "compact", style: "currency", currency, currencyDisplay: "narrowSymbol" }).format(value / 10 ** currencyExponent(currency)) : new Intl.NumberFormat("en-IN", { notation: "compact" }).format(value))} {...axis} />
      <Tooltip cursor={kind === "bars" ? { fill: "var(--paper-2)" } : { stroke: "var(--rule-strong)" }} content={({ active, payload, label: at }) => {
        const row = payload?.[0]?.payload as Row | undefined;
        return active && row ? (
          <div className="rounded-control border border-rule bg-sheet px-3 py-2 text-caption shadow-float">
            <p className="font-medium">{bucket(String(at), unit)}</p>
            {series.map(({ key, label: name, color }) => <p key={key} className="flex items-center gap-2 text-ink-2"><Swatch color={color} />{name}<span className="num ml-auto pl-3 text-ink">{show(Number(row[key]), row)}</span></p>)}
          </div>
        ) : null;
      }} />
    </>
  );
  return (
    <div className="min-w-0">
      {series.length > 1 && <p aria-hidden className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-caption text-ink-2">{series.map(({ key, label: name, color }) => <span key={key} className="flex items-center gap-1.5"><Swatch color={color} />{name}</span>)}</p>}
      <div className={className} role="img" aria-label={`${label}. The table below has the figures.`}>
        <ResponsiveContainer width="100%" height="100%">
          {kind === "area" ? (
            <AreaChart {...common}>{frame}{series.map(({ key, label: name, color }) => <Area key={key} name={name} dataKey={key} type="monotone" stroke={color} strokeWidth={2} fill={color} fillOpacity={0.1} activeDot={{ r: 5, stroke: "var(--sheet)", strokeWidth: 2 }} {...motion} />)}</AreaChart>
          ) : (
            <BarChart {...common} maxBarSize={24}>{frame}{series.map(({ key, label: name, color }, index) => <Bar key={key} name={name} dataKey={key} stackId="all" fill={color} stroke="var(--sheet)" strokeWidth={1} {...(index === series.length - 1 && { radius: [3, 3, 0, 0] as [number, number, number, number] })} {...motion} />)}</BarChart>
          )}
        </ResponsiveContainer>
      </div>
      <details className="mt-2 text-sm">
        <summary className="inline-flex w-fit items-center text-caption text-muted underline-offset-4 hover:underline">Show as table</summary>
        <div className="mt-2 max-h-64 overflow-auto" tabIndex={0}>
          <table className="num w-full">
            <caption className="sr-only">{label}</caption>
            <thead><tr className="text-caption text-muted"><th scope="col" className="text-left font-medium">{unit === "hour" ? "Hour" : unit === "day" ? "Day" : "Month"}</th>{series.map(({ key, label: name }) => <th key={key} scope="col" className="pl-3 text-right font-medium">{name}</th>)}</tr></thead>
            <tbody>{rows.map((row) => <tr key={String(row.at)}><td>{bucket(String(row.at), unit)}</td>{series.map(({ key }) => <td key={key} className="pl-3 text-right">{show(Number(row[key]), row)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/** Parts of a whole, as one bar with every part named under it. */
export function Shares({ parts }: { parts: Array<{ label: string; value: number; color: string }> }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  return (
    <div>
      <div aria-hidden className="flex h-3.5 gap-0.5 overflow-hidden rounded-full bg-paper-2">{parts.filter((part) => part.value > 0).map((part) => <span key={part.label} className="forced-color-adjust-none min-w-1" style={{ background: part.color, flexGrow: part.value, flexBasis: 0 }} />)}</div>
      <ul className="mt-3 grid gap-1.5 text-sm">
        {parts.map((part) => <li key={part.label} className="flex items-center gap-2"><Swatch color={part.color} /><span className="min-w-0">{part.label}</span><span className="apart num ml-auto">{count(part.value)}</span><span className="apart num w-14 text-right text-muted">{percent(part.value, total) ?? "0%"}</span></li>)}
      </ul>
    </div>
  );
}
