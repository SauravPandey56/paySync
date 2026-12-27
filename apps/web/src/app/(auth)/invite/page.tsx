"use client";

import Link from "next/link";
import useSWR from "swr";
import { Button, buttonClass, Loading, PageTitle, useAction } from "@/components/ui";
import { api } from "@/lib/api";
import { useFragmentToken } from "@/lib/links";
import type { Me } from "@/lib/types";

export default function InvitePage() {
  // The token stays in the address so it survives signing in and coming back.
  const token = useFragmentToken({ keep: true });
  const { data: me, isLoading } = useSWR<Me, unknown>("/auth/me", () => api<Me>("/auth/me"), { shouldRetryOnError: false });
  const { run, busy } = useAction();
  if (token === undefined || isLoading) return <Loading rows={3} />;
  if (token === null) return <div className="grid gap-3"><PageTitle>This link is incomplete</PageTitle><p className="text-sm text-ink-2">Open it again from the invitation, or ask for a new one.</p></div>;
  const next = encodeURIComponent(`/invite#${token}`);
  return (
    <div className="grid justify-items-start gap-4">
      <PageTitle>You have been invited to a workspace</PageTitle>
      {me ? <>
        <p className="text-sm text-ink-2">You are signed in as {me.user.email}. The invitation works only for the address it was sent to.</p>
        <Button busy={busy} onClick={() => void run(async () => {
          const { workspaceId } = await api<{ workspaceId: string }>("/invitations/accept", { method: "POST", body: { token } });
          localStorage.setItem("paysync.workspace", workspaceId);
          location.assign("/app");
        })}>Accept invitation</Button>
      </> : <>
        <p className="text-sm text-ink-2">Sign in or create an account with the address the invitation was sent to.</p>
        <div className="flex gap-2"><Link href={`/register?next=${next}`} className={buttonClass()}>Create account</Link><Link href={`/login?next=${next}`} className={buttonClass("secondary")}>Sign in</Link></div>
      </>}
    </div>
  );
}
