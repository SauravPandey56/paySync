"use client";

import Link from "next/link";
import { useState } from "react";
import { linkClass } from "@/components/auth-form";
import { Button, Loading, PageTitle, useAction } from "@/components/ui";
import { api } from "@/lib/api";
import { useFragmentToken } from "@/lib/links";

export default function VerifyEmailPage() {
  const token = useFragmentToken();
  const { run, busy } = useAction();
  const [done, setDone] = useState(false);
  if (token === undefined) return <Loading rows={3} />;
  if (token === null) return <div className="grid gap-3"><PageTitle>This link is incomplete</PageTitle><p className="text-sm text-ink-2">Open it again from the email, or <Link href="/app" className={linkClass}>send a new one</Link> from the dashboard.</p></div>;
  if (done) return <div className="grid gap-3"><PageTitle focus>Email confirmed</PageTitle><Link href="/app" className={linkClass}>Open the dashboard</Link></div>;
  // A button, not an automatic request, so mail scanners that open links do not use up the token.
  return (
    <div className="grid justify-items-start gap-4">
      <PageTitle>Confirm your email</PageTitle>
      <Button busy={busy} onClick={() => void run(async () => { await api("/auth/verify-email", { method: "POST", body: { token } }); setDone(true); })}>Confirm this address</Button>
    </div>
  );
}
