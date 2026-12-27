"use client";

import { Bell, Inbox, KeyRound, Landmark, LayoutDashboard, LogOut, Menu, Plug, RotateCcw, Scale, Send, Server, Settings, Undo2, Users, WalletCards, Webhook, X, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { mutate } from "swr";
import { Button, Notice, TabTitle, useAction } from "@/components/ui";
import { SkipLink } from "@/components/skip-link";
import { Wordmark } from "@/components/wordmark";
import { api } from "@/lib/api";
import { ago } from "@/lib/format";
import { useApi, useSend, useSession } from "@/lib/session";
import type { Notification, Page, WorkspaceDetail } from "@/lib/types";

const NAV: Array<{ label: string; items: Array<[href: string, label: string, icon: LucideIcon, permission?: string]> }> = [
  { label: "Events", items: [["/app", "Overview", LayoutDashboard], ["/app/events", "Events", Webhook], ["/app/deliveries", "Deliveries", Send], ["/app/dead-letters", "Dead letter queue", Inbox], ["/app/replays", "Replay history", RotateCcw]] },
  { label: "Money", items: [["/app/payments", "Payments", WalletCards], ["/app/refunds", "Refunds", Undo2], ["/app/settlements", "Settlements", Landmark], ["/app/reconciliation", "Reconciliation", Scale]] },
  { label: "Setup", items: [["/app/gateways", "Gateways", Plug], ["/app/destinations", "Destinations", Server], ["/app/api-keys", "API keys", KeyRound, "keys:manage"], ["/app/team", "Team", Users], ["/app/settings", "Settings", Settings]] },
];

const isActive = (href: string, pathname: string) => (href === "/app" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`));

/** Names the tab after the menu item. It needs no session, so the first thing a screen reader says is already the right page. */
export function PlaceTitle() {
  const pathname = usePathname();
  return <TabTitle>{NAV.flatMap((group) => group.items).find(([href]) => isActive(href, pathname))?.[1] ?? "Dashboard"}</TabTitle>;
}

export function Shell({ children }: { children: ReactNode }) {
  const { me, workspace, can, switchTo, signOut } = useSession();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const { run, busy } = useAction();
  const detail = useApi<WorkspaceDetail>("/workspace");
  useEffect(() => setOpen(false), [pathname]);

  return (
    <div className="app relative lg:grid lg:min-h-dvh lg:grid-cols-[248px_minmax(0,1fr)]">
      <PlaceTitle />
      <SkipLink />
      <aside className="border-b border-rule bg-paper lg:sticky lg:top-0 lg:z-30 lg:flex lg:h-dvh lg:flex-col lg:border-b-0 lg:border-r">
        <div className="flex h-14 items-center gap-1 px-4 lg:h-16 lg:pl-5 lg:pr-3">
          <Link href="/app" aria-label="PaySync overview" className="mr-auto rounded-control"><Wordmark size={20} /></Link>
          <Notifications />
          <button type="button" className="press grid size-9 place-items-center rounded-control hover:bg-paper-2 lg:hidden" aria-expanded={open} aria-controls="app-nav" aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen(!open)}>{open ? <X aria-hidden size={18} /> : <Menu aria-hidden size={18} />}</button>
        </div>
        <div id="app-nav" className={`${open ? "block" : "hidden"} px-3 pb-4 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col`}>
          <label className="mb-4 block">
            <span className="sr-only">Workspace</span>
            <select value={workspace.id} onChange={(event) => switchTo(event.target.value)} className="h-9 w-full rounded-control border border-rule-strong bg-sheet px-2 text-sm font-medium">
              {me.workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <nav aria-label="Workspace" className="lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
            {NAV.map((group) => (
              <div key={group.label} className="mb-5">
                <p className="mb-1 px-3 text-caption text-muted">{group.label}</p>
                <ul className="grid gap-0.5">
                  {group.items.filter(([, , , permission]) => !permission || can(permission)).map(([href, label, Icon]) => (
                    <li key={href}><Link href={href} aria-current={isActive(href, pathname) ? "page" : undefined} className="press group flex h-9 items-center gap-3 rounded-control px-3 text-sm text-ink-2 hover:bg-paper-2 hover:text-ink aria-[current=page]:bg-brand aria-[current=page]:font-medium aria-[current=page]:text-on-deep [@media(max-height:820px)]:lg:h-8"><Icon aria-hidden size={18} strokeWidth={1.75} className="shrink-0 text-muted group-hover:text-ink group-aria-[current=page]:text-signal" />{label}</Link></li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <div className="mt-2 flex items-center gap-2 border-t border-rule pl-3 pt-3">
            <div className="min-w-0 flex-1">
              <Link href="/app/settings/account" className="block truncate text-sm font-medium underline-offset-4 hover:underline">{me.user.name}</Link>
              <p className="truncate text-caption text-muted">{me.user.email}</p>
            </div>
            <button type="button" aria-label="Sign out" title="Sign out" className="press grid size-9 shrink-0 place-items-center rounded-control text-ink-2 hover:bg-paper-2 hover:text-ink" onClick={() => void run(signOut)}><LogOut aria-hidden size={18} strokeWidth={1.75} /></button>
          </div>
        </div>
      </aside>
      <div className="min-w-0">
        <main id="content" className="mx-auto grid w-full max-w-[1320px] gap-4 px-4 pb-16 pt-6 sm:px-8 lg:pt-8">
          {detail.data?.statusMessage && <Notice tone="info">{detail.data.statusMessage}</Notice>}
          {!me.user.emailVerified && (
            <Notice><span className="flex flex-wrap items-center justify-between gap-3">Confirm {me.user.email} so you can recover this account.
              <Button small tone="secondary" busy={busy} onClick={() => void run(() => api("/auth/resend-verification", { method: "POST" }), "Confirmation email sent")}>Send the email again</Button></span></Notice>
          )}
          <div className="min-w-0">{children}</div>
        </main>
      </div>
    </div>
  );
}

function Notifications() {
  const { workspace } = useSession();
  const send = useSend();
  const [open, setOpen] = useState(false);
  const { data } = useApi<Page<Notification> & { unread: number }>("/notifications?limit=10", { refreshInterval: 30_000 });
  const { run } = useAction();
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open]);
  const unread = data?.unread ?? 0;
  return (
    <div className="relative" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <button type="button" aria-expanded={open} aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"} onClick={() => setOpen(!open)} className="press relative grid size-9 place-items-center rounded-control hover:bg-paper-2">
        <Bell aria-hidden size={18} strokeWidth={1.75} />
        {unread > 0 && <span aria-hidden className="num absolute -right-1 -top-0.5 min-w-4.5 rounded-full bg-signal px-1 text-center text-[11px] font-semibold leading-4.5 text-signal-ink">{Math.min(unread, 99)}</span>}
      </button>
      {open && (
        <div tabIndex={-1} className="absolute -right-10 top-11 z-40 w-[min(380px,calc(100vw-32px))] lg:left-0 lg:right-auto rounded-card border border-rule bg-sheet shadow-float">
          <div className="flex items-center justify-between border-b border-rule px-4 py-2">
            <h2 className="text-sm font-medium">Notifications</h2>
            <Button tone="quiet" small disabled={unread === 0} onClick={() => void run(async () => { await send("POST", "/notifications/read", {}); await mutate(["/notifications?limit=10", workspace.id]); })}>Mark all read</Button>
          </div>
          {data?.data.length ? (
            <ul className="max-h-[60dvh] overflow-y-auto">
              {data.data.map((item) => (
                <li key={item.id} className={`border-b border-rule px-4 py-3 last:border-0 ${item.readAt ? "" : "bg-signal-soft/50"}`}>
                  <p className="text-sm font-medium">{item.link ? <Link href={item.link} onClick={() => setOpen(false)} className="underline-offset-4 hover:underline">{item.title}</Link> : item.title}{item.count > 1 && <span className="num ml-1 font-normal text-muted">({item.count} times)</span>}</p>
                  <p className="break-words text-caption text-ink-2">{item.body}</p>
                  <p className="mt-0.5 text-caption text-muted">{ago(item.lastSeenAt)}</p>
                </li>
              ))}
            </ul>
          ) : <p className="px-4 py-6 text-sm text-ink-2">Nothing needs your attention. Failed deliveries, signature problems and mismatches will show up here.</p>}
        </div>
      )}
    </div>
  );
}
