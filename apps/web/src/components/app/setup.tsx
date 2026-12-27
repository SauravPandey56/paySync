"use client";

import Link from "next/link";
import { buttonClass, Panel } from "@/components/ui";
import { useApi } from "@/lib/session";
import type { Endpoint } from "@/lib/types";

/** Shown until the first real event arrives. */
export function Setup({ hasGateway }: { hasGateway: boolean }) {
  const { data } = useApi<{ data: Endpoint[] }>("/endpoints");
  const steps = [
    { title: "Connect a gateway", body: "Choose your provider and enter its webhook secret. You get an address to paste into the provider's dashboard.", href: "/app/gateways/new", action: "Connect a gateway", done: hasGateway },
    { title: "Add a destination", body: "Your server's webhook address. PaySync signs every delivery and retries when your server is down.", href: "/app/destinations", action: "Add a destination", done: Boolean(data?.data.length) },
    { title: "Send a test payment", body: "Make a test-mode payment with your provider. The event appears here within seconds.", href: "/app/events", action: "Watch for events", done: false },
  ];
  return (
    <Panel flush>
      <ol>
        {steps.map((step, index) => (
          <li key={step.title} className="grid gap-3 border-b border-rule p-5 last:border-0 sm:grid-cols-[32px_minmax(0,1fr)_auto] sm:items-center">
            <span className="num text-xl font-medium text-muted">{index + 1}</span>
            <div><h2 className="font-medium">{step.title}</h2><p className="max-w-[60ch] text-sm text-ink-2">{step.body}</p></div>
            {step.done ? <span className="text-sm font-medium text-ok">Done</span> : <Link href={step.href} className={buttonClass(index === steps.findIndex((item) => !item.done) ? "primary" : "secondary")}>{step.action}</Link>}
          </li>
        ))}
      </ol>
    </Panel>
  );
}
