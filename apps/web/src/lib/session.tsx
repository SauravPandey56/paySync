"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import useSWR, { type SWRConfiguration } from "swr";
import { Button, LoadError, Loading, PageTitle } from "@/components/ui";
import { CreateWorkspace } from "@/components/create-workspace";
import { api, ApiError } from "./api";
import type { Me, Workspace } from "./types";

interface Session {
  me: Me; workspace: Workspace; can: (permission: string) => boolean;
  switchTo: (id: string) => void; refresh: () => Promise<unknown>; signOut: () => Promise<void>;
}
const SessionContext = createContext<Session | null>(null);
export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession needs a SessionProvider");
  return session;
}

const STORAGE_KEY = "paysync.workspace";

export function SessionProvider({ title, children }: { /** Names the tab until the page can. */ title: ReactNode; children: ReactNode }) {
  const router = useRouter();
  const { data: me, error, mutate } = useSWR<Me, unknown>("/auth/me", () => api<Me>("/auth/me"));
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => setSelected(localStorage.getItem(STORAGE_KEY)), []);

  const signedOut = error instanceof ApiError && error.status === 401;
  useEffect(() => {
    if (signedOut) router.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
  }, [signedOut, router]);

  const switchTo = useCallback((id: string) => {
    localStorage.setItem(STORAGE_KEY, id);
    setSelected(id);
    router.push("/app");
  }, [router]);
  const signOut = useCallback(async () => {
    await api("/auth/logout", { method: "POST" });
    // A full load drops every cached response of the old session.
    location.assign("/login");
  }, []);

  const workspace = me?.workspaces.find((item) => item.id === selected) ?? me?.workspaces[0];
  const value = useMemo<Session | null>(() => (me && workspace ? { me, workspace, can: (permission) => workspace.permissions.includes(permission), switchTo, refresh: () => mutate(), signOut } : null), [me, workspace, switchTo, signOut, mutate]);

  if (error && !signedOut && !me) return <>{title}<LoadError error={error} retry={() => void mutate()} /></>;
  if (!me || signedOut) return <>{title}<Loading /></>;
  if (!value) return <CreateWorkspace onCreated={(id) => { switchTo(id); void mutate(); }} onSignOut={() => void signOut()} />;
  if (value.workspace.status === "SUSPENDED") {
    return (
      <main className="wrap grid min-h-dvh content-center justify-items-start gap-3">
        <PageTitle>{`${value.workspace.name} is suspended`}</PageTitle>
        <p className="max-w-[60ch] text-ink-2">Incoming webhooks are still stored. Contact support to restore access.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {me.workspaces.filter((item) => item.status === "ACTIVE").map((item) => <Button key={item.id} tone="secondary" onClick={() => switchTo(item.id)}>Open {item.name}</Button>)}
          <Button tone="quiet" onClick={() => void signOut()}>Sign out</Button>
        </div>
      </main>
    );
  }
  return <SessionContext value={value}>{children}</SessionContext>;
}

/** Reads from the current workspace. */
export function useApi<T>(path: string | null, options?: SWRConfiguration<T, unknown>) {
  const { workspace } = useSession();
  return useSWR<T, unknown>(path && [path, workspace.id], () => api<T>(path!, { workspaceId: workspace.id }), options);
}
/** Writes to the current workspace. */
export function useSend() {
  const { workspace } = useSession();
  return useCallback(<T = void,>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown) => api<T>(path, { method, body, workspaceId: workspace.id }), [workspace.id]);
}
