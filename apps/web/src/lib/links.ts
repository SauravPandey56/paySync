"use client";

import { useEffect, useState } from "react";

/** Only same-site paths, so a crafted link cannot send someone elsewhere after sign in. */
export function safeNext(next: string | null): string {
  if (!next?.startsWith("/")) return "/app";
  const url = new URL(next, location.origin);
  return url.origin === location.origin ? url.pathname + url.search + url.hash : "/app";
}

/**
 * One-time tokens travel in the fragment, which browsers never send to a server.
 * It is removed from the address bar as soon as it is read.
 * Undefined while loading, null when the link has no token.
 */
export function useFragmentToken({ keep = false } = {}): string | null | undefined {
  const [token, setToken] = useState<string | null>();
  useEffect(() => {
    const value = location.hash.slice(1);
    setToken((current) => current ?? (value || null));
    if (value && !keep) history.replaceState(null, "", location.pathname);
  }, [keep]);
  return token;
}
