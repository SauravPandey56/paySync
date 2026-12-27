"use client";

import Link from "next/link";
import { Menu } from "lucide-react";
import { SkipLink } from "@/components/skip-link";
import { Wordmark } from "@/components/wordmark";
import { signUp } from "./section";

const LINKS = [["#how", "How it works"], ["#gateways", "Gateways"], ["#reconciliation", "Reconciliation"], ["#security", "Security"], ["#pricing", "Pricing"]] as const;

export function Nav() {
  return (
    <header className="on-deep sticky top-0 z-20 border-b border-rule-deep bg-deep text-on-deep">
      <SkipLink />
      <div className="wrap flex h-16 items-center gap-6">
        <Link href="/" aria-label="PaySync home" className="flex min-h-11 items-center rounded-control"><Wordmark /></Link>
        <nav aria-label="Main" className="ml-6 hidden flex-1 gap-1 lg:flex">
          {LINKS.map(([href, label]) => <a key={href} href={href} className="press path flex min-h-11 items-center rounded-control px-3 text-body text-on-deep-2 [--path-bottom:6px] [--path-inset:12px] hover:text-on-deep">{label}</a>)}
        </nav>
        <Link href="/login" className="press path -mr-2 ml-auto flex min-h-11 items-center rounded-control px-2 text-body [--path-bottom:6px] [--path-inset:8px] text-on-deep-2 hover:text-on-deep lg:ml-0">Sign in</Link>
        <Link href="/register" className={`${signUp} h-10! px-4! max-sm:hidden`}>Get Started</Link>
        <details className="relative lg:hidden"
          onKeyDown={(event) => { if (event.key !== "Escape" || !event.currentTarget.open) return; event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); }}
          onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}>
          <summary aria-label="Menu" className="grid size-11 list-none place-items-center rounded-control hover:bg-deep-2 [&::-webkit-details-marker]:hidden"><Menu aria-hidden size={18} /></summary>
          <nav aria-label="Main" className="absolute right-0 top-12 grid w-52 rounded-card bg-sheet p-2 text-ink shadow-float">
            {LINKS.map(([href, label]) => <a key={href} href={href} onClick={(event) => event.currentTarget.closest("details")?.removeAttribute("open")} className="flex min-h-11 items-center rounded-control px-3 text-body hover:bg-paper-2">{label}</a>)}
          </nav>
        </details>
      </div>
    </header>
  );
}
