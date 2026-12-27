"use client";

import { Check, ChevronRight, TrendingDown, TrendingUp, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useAdmin } from "@/lib/admin";
import { count } from "@/lib/format";

export interface Note { kind: "ok" | "bad" | "up" | "down" | "none"; text: string }
const ICONS = { ok: Check, bad: TriangleAlert, up: TrendingUp, down: TrendingDown, none: null };

/** Compares with the period before, and says so plainly when there was nothing to compare with. */
export function change(now: number, before: number, label: string): Note {
  if (before === 0) return { kind: "none", text: `None in the ${label} before` };
  const difference = Math.round(((now - before) / before) * 100);
  if (difference === 0) return { kind: "none", text: `Same as the ${label} before` };
  return { kind: difference > 0 ? "up" : "down", text: `${count(Math.abs(difference))}% ${difference > 0 ? "more" : "fewer"} than the ${label} before` };
}

export function Kpi({ label, value, note, to, open, className = "" }: { label: string; value: ReactNode; note: Note; to: string; /** What the link opens, in words. */ open: string; className?: string }) {
  const { base } = useAdmin();
  const Icon = ICONS[note.kind];
  return (
    <article className={`press relative grid grid-cols-1 content-start gap-1 rounded-card border border-rule bg-sheet p-4 hover:border-rule-strong sm:p-5 ${className}`}>
      <div className="flex items-start justify-between gap-2"><h2 className="text-sm text-ink-2">{label}</h2><ChevronRight aria-hidden size={16} className="mt-0.5 shrink-0 text-muted" /></div>
      <p className="num break-words text-2xl font-medium tracking-tight sm:text-3xl/9">{value}</p>
      <p className={`flex items-start gap-1.5 text-caption ${note.kind === "bad" ? "text-bad" : note.kind === "ok" ? "text-ok" : "text-muted"}`}>{Icon && <Icon aria-hidden size={14} className="mt-0.75 shrink-0" />}{note.text}</p>
      <Link href={base + to} aria-label={open} className="absolute inset-0 rounded-card" />
    </article>
  );
}

/** Plain figures for the top of a page, without links. */
export function Figures({ items }: { items: Array<{ label: string; value: ReactNode; note?: ReactNode; bad?: boolean }> }) {
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-rule bg-rule lg:grid-cols-4">
      {items.map(({ label, value, note, bad }) => (
        <div key={label} className="grid content-start gap-0.5 bg-sheet p-4 sm:p-5">
          <dt className="text-sm text-ink-2">{label}</dt>
          <dd className={`num break-words text-2xl font-medium tracking-tight ${bad ? "text-bad" : ""}`}>{value}</dd>
          {note && <dd className="text-caption text-muted">{note}</dd>}
        </div>
      ))}
    </dl>
  );
}
