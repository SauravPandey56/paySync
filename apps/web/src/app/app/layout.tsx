import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { PlaceTitle, Shell } from "@/components/app/shell";
import { Loading, ToastProvider } from "@/components/ui";
import { SessionProvider } from "@/lib/session";

export const metadata: Metadata = { robots: { index: false } };

export default function AppLayout({ children }: { children: ReactNode }) {
  return <ToastProvider><SessionProvider title={<PlaceTitle />}><Shell><Suspense fallback={<Loading />}>{children}</Suspense></Shell></SessionProvider></ToastProvider>;
}
