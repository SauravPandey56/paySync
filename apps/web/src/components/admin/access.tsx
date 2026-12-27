"use client";

import { useState } from "react";
import { ReasonDialog } from "@/components/app/replay-dialog";
import { Button, useToast } from "@/components/ui";
import { useAdmin } from "@/lib/admin";
import { api } from "@/lib/api";

/** Taking access away or giving it back, kept apart from everything that only reads. */
export function AccessPanel({ title, open, body, take, give, onDone }: {
  title: string; open: boolean; body: string; onDone: () => unknown; take: { label: string; title: string; body: string; path: string }; give: { label: string; title: string; body: string; path: string };
}) {
  const { canOperate } = useAdmin();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const action = open ? take : give;
  return (
    <section className={`flex flex-wrap items-center justify-between gap-4 rounded-card border bg-sheet p-5 ${open ? "border-bad/35" : "border-rule"}`}>
      <div className="max-w-[62ch]"><h2 className="text-body font-medium">{title}</h2><p className="mt-0.5 text-sm text-ink-2">{canOperate ? body : "Your role can read this page but cannot change access."}</p></div>
      {canOperate && <Button tone={open ? "danger" : "primary"} onClick={() => setAsking(true)}>{action.label}</Button>}
      <ReasonDialog open={asking} title={action.title} body={action.body} confirm={action.label} danger={open} onClose={() => setAsking(false)} onConfirm={async (reason) => { await api(action.path, { method: "POST", body: { reason } }); toast("Done. Recorded in the audit log"); await onDone(); }} />
    </section>
  );
}
