"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import useSWR, { type SWRConfiguration } from "swr";
import { api, toQuery } from "./api";
import type { Page } from "./types";

/** Reads and writes filters in the address bar. */
export function useFilters<K extends string>(...names: K[]) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const values = Object.fromEntries(names.map((name) => [name, params.get(name) ?? ""])) as Record<K, string>;
  const set = (name: K, value: string) => router.replace(`${pathname}${toQuery({ ...values, [name]: value })}`, { scroll: false });
  return [values, set] as const;
}

export interface ListState<T> { /** What is being asked for: the filters and the page. */ url: string; page: number; data: Page<T> | undefined; error: unknown; mutate: () => unknown; canGoBack: boolean; next: (cursor: string) => void; back: () => void }

export function useList<T>(path: string, params: Record<string, string>, workspaceId: string | null, options?: SWRConfiguration): ListState<T> {
  const filterKey = path + toQuery(params);
  const [position, setPosition] = useState<{ filterKey: string; cursors: string[] }>({ filterKey, cursors: [] });
  // A new filter starts again from the first page.
  const cursors = position.filterKey === filterKey ? position.cursors : [];
  const url = path + toQuery({ ...params, cursor: cursors.at(-1) });
  const { data, error, mutate } = useSWR<Page<T>, unknown>([url, workspaceId], () => api<Page<T>>(url, { workspaceId }), { keepPreviousData: false, ...options });
  return {
    url, page: cursors.length + 1, data, error, mutate: () => mutate(), canGoBack: cursors.length > 0,
    next: (cursor) => setPosition({ filterKey, cursors: [...cursors, cursor] }), back: () => setPosition({ filterKey, cursors: cursors.slice(0, -1) }),
  };
}
