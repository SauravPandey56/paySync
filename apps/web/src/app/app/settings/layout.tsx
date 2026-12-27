"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/ui";
import { useSession } from "@/lib/session";

const TABS: Array<[href: string, label: string, permission?: string]> = [["/app/settings", "Workspace"], ["/app/settings/billing", "Plan and billing"], ["/app/settings/notifications", "Notifications"], ["/app/settings/audit", "Audit log", "audit:read"], ["/app/settings/account", "Your account"]];

export default function SettingsLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { can } = useSession();
  return (
    <>
      <PageHeader title="Settings" tab={`${TABS.find(([href]) => href === pathname)?.[1] ?? "Workspace"}, Settings`} />
      <nav aria-label="Settings" className="mb-5 flex gap-1 overflow-x-auto border-b border-rule pb-2">
        {TABS.filter(([, , permission]) => !permission || can(permission)).map(([href, label]) => <Link key={href} href={href} aria-current={pathname === href ? "page" : undefined} className="press shrink-0 rounded-control px-3 py-1.5 text-sm text-ink-2 hover:bg-paper-2 hover:text-ink aria-[current=page]:bg-brand-soft aria-[current=page]:font-medium aria-[current=page]:text-brand">{label}</Link>)}
      </nav>
      {children}
    </>
  );
}
