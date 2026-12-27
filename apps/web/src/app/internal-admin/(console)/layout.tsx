import type { ReactNode } from "react";
import { AdminShell, PlaceTitle } from "@/components/admin/shell";
import { AdminProvider } from "@/lib/admin";

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  const base = process.env.ADMIN_PANEL_PATH ?? "/";
  return <AdminProvider base={base} title={<PlaceTitle base={base} />}><AdminShell>{children}</AdminShell></AdminProvider>;
}
