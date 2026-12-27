import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { Loading, ToastProvider } from "@/components/ui";
import { Mark, Wordmark } from "@/components/wordmark";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <div className="app grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="grid grid-rows-[auto_1fr]">
          <header className="flex h-18 items-center px-4 sm:px-8"><Link href="/" aria-label="PaySync home" className="rounded-control"><Wordmark /></Link></header>
          <main className="mx-auto w-full max-w-md content-center px-4 pb-20 pt-8"><Suspense fallback={<Loading />}>{children}</Suspense></main>
        </div>
        <aside aria-label="About PaySync" className="on-deep hidden flex-col justify-between bg-deep p-12 text-on-deep lg:flex xl:p-16">
          <div className="-ml-2.75"><Mark size={132} /></div>
          <div>
            <p className="display max-w-[16ch] text-5xl/[1.06]">Every payment. Always in sync.</p>
            <p className="mt-5 max-w-[46ch] text-on-deep-2">Webhook delivery, recovery and reconciliation across your payment gateways.</p>
          </div>
        </aside>
      </div>
    </ToastProvider>
  );
}
