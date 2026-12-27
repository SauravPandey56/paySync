"use client";

import { ChevronDown, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Search, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Loading, Notice, TabTitle, useAction } from "@/components/ui";
import { SkipLink } from "@/components/skip-link";
import { Mark, Wordmark } from "@/components/wordmark";
import { useAdmin, type Admin } from "@/lib/admin";
import { api } from "@/lib/api";
import { sentence } from "@/lib/format";
import { locate, SECTIONS } from "./nav";

const NARROW_KEY = "paysync.console.narrow";
const CLOSED_KEY = "paysync.console.closed";
const ROLE_NOTES: Record<Admin["role"], string> = {
  SUPERADMIN: "Full administration, including settings and other administrators.",
  OPERATOR: "Can suspend workspaces and disable users. Cannot change settings.",
  AUDITOR: "Can read everything here and change nothing.",
};
const iconButton = "press grid size-10 shrink-0 place-items-center rounded-control hover:bg-paper-2";

/** The groups someone has closed. Opening a page opens its group again. */
function useGroups(current: string | undefined) {
  const [closed, setClosed] = useState<string[]>(() => (localStorage.getItem(CLOSED_KEY) ?? "").split(",").filter((label) => label && label !== current));
  const [last, setLast] = useState(current);
  if (last !== current) {
    setLast(current);
    setClosed(closed.filter((label) => label !== current));
  }
  const toggle = (label: string) => {
    const next = closed.includes(label) ? closed.filter((other) => other !== label) : [...closed, label];
    localStorage.setItem(CLOSED_KEY, next.join(","));
    setClosed(next);
  };
  return { closed, toggle };
}

function Sections({ groups: { closed, toggle }, narrow = false }: { groups: ReturnType<typeof useGroups>; narrow?: boolean }) {
  const { base, canConfigure } = useAdmin();
  const current = locate(usePathname(), base);
  const nav = useRef<HTMLElement>(null);
  const id = useId();
  // Only the menu scrolls, never the page. Its size also changes when the drawer opens, so this covers that too.
  useEffect(() => {
    const list = nav.current!;
    const reveal = () => {
      const link = list.querySelector<HTMLElement>("[aria-current=page]");
      if (!link) return;
      const top = link.offsetTop - list.scrollTop;
      if (top < 0 || top + link.offsetHeight > list.clientHeight) list.scrollTop = link.offsetTop - (list.clientHeight - link.offsetHeight) / 2;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    reveal();
    return () => observer.disconnect();
  }, [current?.item.path, narrow]);
  return (
    <nav ref={nav} aria-label="Console" className="relative min-h-0 flex-1 overflow-y-auto px-3 pb-4 [scrollbar-color:var(--on-deep-2)_transparent] [scrollbar-width:thin]">
      {SECTIONS.map((section, index) => {
        const { label, items } = section;
        const open = narrow || !closed.includes(label);
        const here = current?.section === section;
        return (
          <div key={label} className="mt-3 first:mt-0 [@media(max-height:900px)]:lg:mt-1.5">
            {narrow ? <p className="mx-2 mb-2 h-px overflow-hidden bg-on-deep/14 text-transparent">{label}</p> : (
              <button type="button" aria-expanded={open} aria-controls={`${id}-${index}`} onClick={() => toggle(label)}
                className={`press group flex h-8 w-full items-center justify-between rounded-control px-3 text-caption hover:bg-on-deep/7 hover:text-on-deep [@media(max-height:900px)]:lg:h-7 ${here && !open ? "font-medium text-signal" : "text-on-deep-2"}`}>
                {label}<ChevronDown aria-hidden size={14} className="transition-transform duration-200 group-aria-[expanded=false]:-rotate-90" />
              </button>
            )}
            <ul id={`${id}-${index}`} hidden={!open} className="grid gap-0.5 [&[hidden]]:hidden">
              {items.filter((item) => !item.superadminOnly || canConfigure).map(({ path, label: name, icon: Icon }) => (
                <li key={path}>
                  <Link href={base + path} title={narrow ? name : undefined} aria-current={current?.item.path === path ? "page" : undefined}
                    className={`press group flex h-9 items-center gap-3 rounded-control text-sm text-on-deep-2 hover:bg-on-deep/7 hover:text-on-deep aria-[current=page]:bg-deep-2 aria-[current=page]:font-medium aria-[current=page]:text-on-deep [@media(max-height:900px)]:lg:h-8 ${narrow ? "justify-center" : "px-3"}`}>
                    <Icon aria-hidden size={18} strokeWidth={1.75} className="shrink-0 group-aria-[current=page]:text-signal" />
                    <span className={narrow ? "sr-only" : "truncate"}>{name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function Profile() {
  const { base, admin } = useAdmin();
  const { run, busy } = useAction();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <div className="relative" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="press flex h-10 items-center gap-2.5 rounded-control pl-1.5 pr-2 hover:bg-paper-2">
        <span aria-hidden className="grid size-8 place-items-center rounded-full bg-brand text-caption font-medium text-sheet">{admin.username.charAt(0).toUpperCase()}</span>
        <span className="sr-only">Your account</span>
        <span className="apart max-w-40 text-left leading-tight max-md:sr-only"><span className="block truncate text-sm font-medium">{admin.username}</span><span className="apart block text-caption text-muted">{sentence(admin.role)}</span></span>
        <ChevronDown aria-hidden size={16} className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div tabIndex={-1} className="absolute right-0 top-12 z-40 w-72 animate-(--animate-appear) rounded-card border border-rule bg-sheet p-4 shadow-float">
          <p className="break-words font-medium">{admin.username}</p>
          <p className="mt-0.5 text-sm text-ink-2">{sentence(admin.role)}. {ROLE_NOTES[admin.role]}</p>
          <p className="mt-3 text-caption text-muted">{admin.recoveryCodesLeft} recovery codes left</p>
          <button type="button" disabled={busy} className="press mt-3 flex h-10 w-full items-center gap-2 rounded-control border border-rule-strong/30 px-3 text-sm font-medium hover:bg-paper-2" onClick={() => void run(async () => { await api("/admin/auth/logout", { method: "POST" }); location.assign(`${base}/login`); })}><LogOut aria-hidden size={16} />Sign out</button>
        </div>
      )}
    </div>
  );
}

/** Names the tab after the menu item. It needs no session, so the first thing a screen reader says is already the right page. */
export function PlaceTitle({ base }: { base: string }) {
  return <TabTitle>{locate(usePathname(), base)?.item.label ?? "Console"}</TabTitle>;
}

export function AdminShell({ children }: { children: ReactNode }) {
  const { base, admin } = useAdmin();
  const pathname = usePathname();
  const router = useRouter();
  const drawer = useRef<HTMLDialogElement>(null);
  // Safe to read here: the provider shows nothing but a placeholder until it is running in a browser.
  const [narrow, setNarrow] = useState(() => localStorage.getItem(NARROW_KEY) === "1");
  useEffect(() => drawer.current?.close(), [pathname]);
  const place = locate(pathname, base);
  const groups = useGroups(place?.section.label);
  const toggle = () => { localStorage.setItem(NARROW_KEY, narrow ? "0" : "1"); setNarrow(!narrow); };
  const brand = <Link href={base} aria-label="PaySync console dashboard" className="rounded-control">{narrow ? <Mark size={26} /> : <Wordmark size={21} />}</Link>;
  return (
    <div className={`lg:grid lg:min-h-dvh ${narrow ? "lg:grid-cols-[72px_minmax(0,1fr)]" : "lg:grid-cols-[256px_minmax(0,1fr)]"}`}>
      <PlaceTitle base={base} />
      <SkipLink />
      <aside className="on-deep bg-deep text-on-deep sticky top-0 hidden h-dvh flex-col lg:flex">
        <div className={`flex h-16 shrink-0 items-center ${narrow ? "justify-center" : "px-6"}`}>{brand}</div>
        <Sections groups={groups} narrow={narrow} />
      </aside>
      <dialog ref={drawer} aria-label="Menu" onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }} className="on-deep drawer bg-deep text-on-deep m-0 h-dvh max-h-none w-[min(300px,84vw)] max-w-none flex-col shadow-float open:flex">
        <div className="flex h-16 shrink-0 items-center justify-between pl-6 pr-3"><Wordmark size={21} /><button type="button" aria-label="Close menu" onClick={() => drawer.current?.close()} className="press grid size-11 place-items-center rounded-control hover:bg-on-deep/10"><X aria-hidden size={18} /></button></div>
        <Sections groups={groups} />
      </dialog>

      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-rule bg-paper px-3 sm:gap-3 sm:px-6">
          <button type="button" aria-label="Open menu" onClick={() => drawer.current?.showModal()} className={`${iconButton} lg:hidden`}><Menu aria-hidden size={20} /></button>
          <button type="button" aria-label={narrow ? "Widen the sidebar" : "Narrow the sidebar"} onClick={toggle} className={`${iconButton} -ml-2 hidden lg:grid`}>{narrow ? <PanelLeftOpen aria-hidden size={18} strokeWidth={1.75} /> : <PanelLeftClose aria-hidden size={18} strokeWidth={1.75} />}</button>
          <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
            <ol className="flex items-center gap-2 text-sm">
              {place && <li className="hidden text-muted after:ml-2 after:text-rule-strong after:content-['/'_/_''] md:block">{place.section.crumb ?? place.section.label}</li>}
              <li className="truncate font-medium" aria-current={place?.exact === false ? undefined : "page"}>{place && !place.exact ? <Link href={base + place.item.path} className="underline-offset-4 hover:underline">{place.item.label}</Link> : (place?.item.label ?? "Search")}</li>
              {place && !place.exact && <li aria-current="page" className="hidden text-muted before:mr-2 before:text-rule-strong before:content-['/'_/_''] sm:block">Details</li>}
            </ol>
          </nav>
          <form role="search" aria-label="Platform" className="relative hidden w-60 shrink-0 md:block lg:w-88" onSubmit={(event) => {
            event.preventDefault();
            const q = String(new FormData(event.currentTarget).get("q") ?? "").trim();
            if (q) router.push(`${base}/search?q=${encodeURIComponent(q)}`);
          }}>
            <Search aria-hidden size={16} className="pointer-events-none absolute left-3 top-3 text-muted" />
            <input name="q" type="search" maxLength={200} aria-label="Search the platform" placeholder="Workspace, person or payment ID" className="h-10 w-full rounded-control border border-rule-strong bg-sheet pl-9 pr-3 text-sm placeholder:text-muted hover:border-ink" />
          </form>
          <Link href={`${base}/search`} aria-label="Search the platform" className={`${iconButton} md:hidden`}><Search aria-hidden size={18} /></Link>
          <Profile />
        </header>
        <main id="content" className="mx-auto grid w-full max-w-[1400px] gap-4 px-4 pb-20 pt-6 sm:px-6 lg:px-8 lg:pt-8">
          {admin.recoveryCodesLeft < 3 && <Notice>You have {admin.recoveryCodesLeft} recovery codes left. Ask for your account to be reset from the command line to get new ones.</Notice>}
          <div key={pathname} className="page min-w-0"><Suspense fallback={<Loading />}>{children}</Suspense></div>
        </main>
      </div>
    </div>
  );
}
