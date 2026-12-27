"use client";

import { Check, Pause, Play } from "lucide-react";
import { useEffect, useReducer, useRef, type ReactNode } from "react";
import { useHold } from "./hold";
import { ghost, iconButton } from "./section";

/** Made-up payments that show the real behaviour: stored at once, retried with doubling waits, delivered once. */
interface Row { number: number; amount: number; attempts: number; delivered: boolean }
interface State { rows: Row[]; online: boolean; playing: boolean; beat: number }
type Action = { type: "beat" } | { type: "server" } | { type: "play"; playing: boolean };

const VISIBLE = 6;
const MAX_WAITING = 4;
const AMOUNTS = [1299, 849, 2450, 599, 3199, 1750, 999, 4299];
const amountOf = (number: number) => AMOUNTS[number % AMOUNTS.length]!;
const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
/** The first waits of the real schedule, without its jitter: 30 seconds, doubling. */
const wait = (attempts: number) => (attempts <= 1 ? "30 s" : `${2 ** (attempts - 2)} min`);

const INITIAL: State = {
  online: false, playing: true, beat: 0,
  rows: [2047, 2046, 2045, 2044, 2043, 2042].map((number, index) => ({ number, amount: amountOf(number), attempts: Math.max(1, index), delivered: index > 2 })),
};

function deliverOldest(rows: Row[]): Row[] {
  const oldest = rows.findLast((row) => !row.delivered);
  return oldest ? rows.map((row) => (row === oldest ? { ...row, delivered: true } : row)) : rows;
}
const arrive = (rows: Row[]): Row[] => [{ number: rows[0]!.number + 1, amount: amountOf(rows[0]!.number + 1), attempts: 1, delivered: false }, ...rows].slice(0, VISIBLE);

function reduce(state: State, action: Action): State {
  if (action.type === "play") return { ...state, playing: action.playing };
  if (action.type === "server") {
    const online = !state.online;
    if (state.playing) return { ...state, online, beat: 0 };
    // Nothing is moving, so show the outcome straight away.
    return { ...state, online, rows: online ? state.rows.map((row) => ({ ...row, delivered: true })) : arrive(arrive(state.rows)) };
  }
  const beat = state.beat + 1;
  const waiting = state.rows.filter((row) => !row.delivered);
  if (state.online) return { ...state, beat, rows: waiting.length > 0 ? deliverOldest(state.rows) : beat % 4 === 0 ? arrive(state.rows) : state.rows };
  if (beat % 3 === 0 && waiting.length < MAX_WAITING) return { ...state, beat, rows: arrive(state.rows) };
  const retried = waiting[beat % Math.max(1, waiting.length)];
  return { ...state, beat, rows: state.rows.map((row) => (row === retried && row.attempts < 7 ? { ...row, attempts: row.attempts + 1 } : row)) };
}

/** Slides a list down by one row when a new one lands on top. */
function Rows({ top, children }: { top: number; children: ReactNode }) {
  const list = useRef<HTMLOListElement>(null);
  const previous = useRef(top);
  useEffect(() => {
    if (previous.current !== top && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      list.current?.animate([{ transform: "translateY(-44px)" }, { transform: "none" }], { duration: 520, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
    }
    previous.current = top;
  }, [top]);
  return <div className="overflow-hidden"><ol ref={list}>{children}</ol></div>;
}

export function Simulator() {
  const [{ rows, online, playing }, dispatch] = useReducer(reduce, INITIAL);
  const { held, release, pointer, focus } = useHold();
  const root = useRef<HTMLDivElement>(null);
  const waiting = rows.filter((row) => !row.delivered);
  const behind = waiting.reduce((sum, row) => sum + row.amount, 0);
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  const apart = !online || waiting.length > 1;

  useEffect(() => { if (matchMedia("(prefers-reduced-motion: reduce)").matches) dispatch({ type: "play", playing: false }); }, []);
  useEffect(() => {
    if (!playing || held) return;
    let onScreen = true;
    const observer = new IntersectionObserver(([entry]) => { onScreen = entry?.isIntersecting ?? true; });
    if (root.current) observer.observe(root.current);
    const timer = setInterval(() => { if (onScreen && !document.hidden) dispatch({ type: "beat" }); }, online && waiting.length > 0 ? 480 : 1300);
    return () => { clearInterval(timer); observer.disconnect(); };
  }, [playing, held, online, waiting.length]);

  const top = rows[0]!.number;
  const sheet = "min-w-0 bg-sheet text-ink transition-transform duration-700 ease-(--ease-settle) md:shadow-stage";
  const head = "flex h-12 items-center justify-between gap-2 px-3 text-caption sm:px-5 sm:text-body";
  const foot = "num flex h-14 items-center justify-between gap-2 border-t border-rule px-3 text-caption sm:px-5 sm:text-body";
  return (
    <div ref={root} role="group" aria-label="Simulation of a server outage">
      <div {...pointer} className="grid grid-cols-2 rounded-card shadow-stage md:shadow-none md:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,1fr)]">
        <section aria-label="Gateway records" className={`${sheet} rounded-l-card md:rounded-card ${apart ? "md:-translate-x-3" : ""}`}>
          <h3 className={head}><span className="font-medium">Your gateway</span><span className="apart hidden text-caption text-muted sm:block md:hidden lg:block">Payments captured</span></h3>
          <Rows top={top}>{rows.map((row) => <li key={row.number} className="num flex h-11 items-center justify-between gap-2 border-t border-rule px-3 text-caption sm:px-5 sm:text-body"><span className="text-ink-2">#{row.number}</span><span className="apart font-medium">{rupees.format(row.amount)}</span></li>)}</Rows>
          <p className={foot}><span className="text-ink-2">Total</span><span className={`apart text-lg/7 font-medium ${behind === 0 ? "closed" : ""}`}>{rupees.format(total)}</span></p>
        </section>

        <section aria-label="PaySync queue" className="hidden min-w-0 md:block">
          <h3 className={`${head} justify-center text-on-deep-2`}>PaySync</h3>
          <Rows top={top}>{rows.map((row) => (
            <li key={row.number} className="num flex h-11 items-center text-caption">
              {row.delivered
                ? <><span className="h-px flex-1 bg-rule-deep" /><Check aria-label="Delivered" size={14} strokeWidth={2.5} className="mx-2 text-on-deep-2" /><span className="h-px flex-1 bg-rule-deep" /></>
                : <><span className="sr-only">#{row.number}</span><span className="h-px w-6 bg-signal" /><span className="flex h-7 min-w-0 flex-1 items-center justify-between gap-2 rounded-tag bg-signal px-3 font-medium text-signal-ink">{online ? <span className="apart">Delivering</span> : <><span className="apart">Attempt {row.attempts} failed</span><span className="apart hidden font-normal lg:inline">next in {wait(row.attempts)}</span></>}</span><span className="w-6" /></>}
            </li>
          ))}</Rows>
          <p className="num flex h-14 items-center justify-center text-body font-medium">{behind > 0 ? <span className="text-signal">{rupees.format(behind)} apart</span> : "Both records agree"}</p>
        </section>

        <section aria-label="Your records" className={`${sheet} rounded-r-card border-l border-rule md:rounded-card md:border-l-0 ${apart ? "md:translate-x-3" : ""}`}>
          <h3 className={head}><span className="font-medium">Your records</span><span className={`apart text-caption ${online ? "text-brand" : "font-medium text-signal-text"}`}>{online ? "Online" : "Offline"}</span></h3>
          <Rows top={top}>{rows.map((row) => (
            <li key={row.number} className={`num flex h-11 items-center justify-between gap-2 border-t border-rule px-3 text-caption sm:px-5 sm:text-body ${row.delivered ? "animate-(--animate-settle)" : "bg-paper-2"}`}>
              {row.delivered ? <><span className="text-ink-2">#{row.number}</span><span className="apart font-medium">{rupees.format(row.amount)}</span></>
                : <><span className="sr-only">#{row.number}</span><span className="apart text-muted">No record yet</span><span className="apart hidden font-medium text-signal-text sm:inline md:hidden">Attempt {row.attempts}</span></>}
            </li>
          ))}</Rows>
          <p className={foot}><span className="text-ink-2">Total</span><span className={`apart text-lg/7 font-medium ${behind > 0 ? "text-signal-text" : "closed"}`}>{rupees.format(total - behind)}</span></p>
        </section>
      </div>

      {/* Says what the button did. The amounts change every second, so they are not read out. */}
      <p role="status" className="sr-only">{online ? "Your server is back. The payments that waited are being delivered." : "Your server is offline. Payments keep arriving and wait in PaySync."}</p>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <button type="button" {...focus} onClick={() => { release(); dispatch({ type: "server" }); }} className={ghost}>{online ? "Take your server offline" : "Bring your server back"}</button>
        <p className="flex items-center gap-3 text-caption text-on-deep-2">
          Simulated payments, with time sped up
          <button type="button" aria-label={playing ? "Pause the simulation" : "Play the simulation"} onClick={() => dispatch({ type: "play", playing: !playing })} className={iconButton}>{playing ? <Pause aria-hidden size={16} /> : <Play aria-hidden size={16} />}</button>
        </p>
      </div>
    </div>
  );
}
