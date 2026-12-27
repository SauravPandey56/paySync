"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, type ReactNode } from "react";
import useSWR, { type SWRConfiguration } from "swr";
import { Loading, LoadError } from "@/components/ui";
import { api, ApiError } from "./api";

export interface Admin { username: string; role: "SUPERADMIN" | "OPERATOR" | "AUDITOR"; recoveryCodesLeft: number }
interface AdminSession { base: string; admin: Admin; canOperate: boolean; canConfigure: boolean }
const AdminContext = createContext<AdminSession | null>(null);
export function useAdmin(): AdminSession {
  const session = useContext(AdminContext);
  if (!session) throw new Error("useAdmin needs an AdminProvider");
  return session;
}

/** `base` comes from the server, so the configured path is never part of the shared bundle. */
export function AdminProvider({ base, title, children }: { base: string; /** Names the tab until the page can. */ title: ReactNode; children: ReactNode }) {
  const router = useRouter();
  const { data: admin, error, mutate } = useSWR<Admin, unknown>("/admin/auth/me", () => api<Admin>("/admin/auth/me"), { refreshInterval: 60_000 });
  const signedOut = error instanceof ApiError && error.status === 401;
  useEffect(() => { if (signedOut) router.replace(`${base}/login`); }, [signedOut, router, base]);
  if (signedOut || (!admin && !error)) return <>{title}<Loading /></>;
  if (!admin) return <>{title}<LoadError error={error} retry={() => void mutate()} /></>;
  return <AdminContext value={{ base, admin, canOperate: admin.role !== "AUDITOR", canConfigure: admin.role === "SUPERADMIN" }}>{children}</AdminContext>;
}

/** Nothing is requested while `path` is null. */
export const useAdminApi = <T,>(path: string | null, options?: SWRConfiguration<T, unknown>) => useSWR<T, unknown>(path, (url: string) => api<T>(url), options);
