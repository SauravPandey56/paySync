"use client";

import { CircleAlert, Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { count, percent } from "@/lib/format";
import { To } from "./cells";

export interface Concern { text: string; to: string }
interface Line { label: string; part: number; whole: number; noun: string; empty: string }

/** One line of the PaySync mark, filled as far as the real share goes. */
function Meter({ line, spans }: { line: Line; /** The middle line, which spans both records. */ spans: boolean }) {
  const share = line.whole === 0 ? 0 : line.part / line.whole;
  return (
    <li>
      <p className="flex items-baseline justify-between gap-3"><span className="text-sm">{line.label}</span><span className="apart num text-xl font-medium tracking-tight sm:text-2xl">{percent(line.part, line.whole) ?? "None yet"}</span></p>
      <span aria-hidden className="meter mt-1.5 forced-color-adjust-none"><span className={spans ? "bg-signal" : "bg-on-deep forced-colors:bg-[CanvasText]"} style={{ transform: `translateX(${(share - 1) * 100}%)` }} /></span>
      <p className="num mt-1.5 text-caption text-on-deep-2">{line.whole === 0 ? line.empty : `${count(line.part)} of ${count(line.whole)} ${line.noun}`}</p>
    </li>
  );
}

/** The state of the platform in one look: a verdict, what needs a person, and the three things that must agree. */
export function Band({ status, concerns, lines, range, infrastructure }: { status: "checking" | "incomplete" | "ready"; concerns: Concern[]; lines: [Line, Line, Line] | null; range: ReactNode; infrastructure: Array<[string, string, boolean]> }) {
  const verdict = concerns.length > 0 ? `${concerns.length === 1 ? "One thing needs" : `${concerns.length} things need`} attention` : { checking: "Checking the platform", incomplete: "Some checks could not run", ready: "Everything is in sync" }[status];
  return (
    <section aria-labelledby="verdict" className="on-deep overflow-hidden rounded-card bg-deep text-on-deep">
      <div className="grid grid-cols-1 gap-8 p-5 sm:p-7 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-14 lg:p-8">
        <div className="grid min-w-0 grid-cols-1 content-start gap-4">
          <h1 id="verdict" aria-live="polite" className="flex items-center gap-3 display text-3xl/9 sm:text-4xl/11">{verdict}{status === "checking" && <Loader2 aria-hidden size={20} className="animate-spin text-on-deep-2" />}</h1>
          {concerns.length > 0 ? (
            <ul className="grid gap-1">{concerns.map((concern) => <li key={concern.text}><To to={concern.to} className="press -mx-2 flex min-h-10 items-center gap-2.5 rounded-control px-2 py-1.5 text-sm hover:bg-on-deep/8"><CircleAlert aria-hidden size={17} className="shrink-0 text-signal" /><span>{concern.text}</span></To></li>)}</ul>
          ) : (
            <p className="max-w-[46ch] text-sm text-on-deep-2">{status === "ready" ? "Webhooks are being processed, deliveries are getting through and no workspace is waiting on you." : status === "incomplete" ? "Part of the platform did not answer. The figures below may be missing or old." : "Reading the latest figures."}</p>
          )}
        </div>
        <div className="grid min-w-0 grid-cols-1 content-start gap-5">
          {range}
          {lines ? <ul className="grid gap-5">{lines.map((line, index) => <Meter key={line.label} line={line} spans={index === 1} />)}</ul> : <div className="grid h-52 content-around" role="status" aria-label="Loading">{[0, 1, 2].map((row) => <span key={row} className="meter animate-pulse" />)}</div>}
        </div>
      </div>
      <dl className="flex flex-wrap gap-x-8 gap-y-2 border-t border-rule-deep px-5 py-3.5 text-caption sm:px-7 lg:px-8">
        {infrastructure.map(([name, value, good]) => <div key={name} className="flex gap-2"><dt className="text-on-deep-2">{name}</dt><dd className={`num ${good ? "" : "font-medium text-signal"}`}>{value}</dd></div>)}
      </dl>
    </section>
  );
}
