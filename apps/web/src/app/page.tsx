import type { Metadata } from "next";
import Link from "next/link";
import { Capabilities, Faq, Pricing, Security, UseCases } from "@/components/landing/details";
import { Ecosystem } from "@/components/landing/ecosystem";
import { Footer } from "@/components/landing/footer";
import { Nav } from "@/components/landing/nav";
import { Gateways, Reconciliation, Reliability } from "@/components/landing/proof";
import { ghost, headline, signUp } from "@/components/landing/section";
import { Simulator } from "@/components/landing/simulator";
import { Lifecycle, Problem, Showcase, Solution } from "@/components/landing/story";

export const metadata: Metadata = { title: "PaySync: every payment, always in sync" };

export default function HomePage() {
  return (
    <div className="bg-deep">
      <Nav />
      <main id="content">
        <div className="on-deep overflow-x-clip bg-linear-to-b from-deep to-deep-3 text-on-deep">
        <section>
          <div className="wrap grid items-center gap-x-6 gap-y-10 pb-12 pt-10 lg:grid-cols-[minmax(0,46fr)_minmax(0,54fr)] lg:pb-12 lg:pt-6">
            <div>
              <h1 className="display text-[clamp(2.5rem,12.5vw,5.25rem)] leading-none tracking-[-0.03em] lg:whitespace-nowrap lg:text-[min(5.7vw,5.25rem)]">
                <span className="hero-line"><span className="whitespace-pre-wrap">{"Every Payment. "}</span></span>
                <span className="hero-line"><span>Always in Sync.</span></span>
              </h1>
              <p className="hero-rise mt-6 max-w-[42ch] text-lg leading-relaxed text-on-deep-2">Unify payment events, automate reconciliation, and keep every transaction accountable across your payment gateways.</p>
              <div className="hero-rise mt-8 flex flex-wrap gap-3">
                <Link href="/register" className={signUp}>Get Started</Link>
                <a href="#how" className={ghost}>Explore Platform</a>
              </div>
            </div>
            <div className="min-w-0 lg:[--bleed:clamp(2rem,50vw_-_596px,6rem)] lg:-mr-(--bleed)"><Ecosystem /></div>
          </div>
        </section>
        <section>
          <div className="wrap pb-20 lg:pb-28">
            <div className="grid items-end gap-4 border-t border-rule-deep pt-14 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-16 lg:pt-20">
              <h2 className={`max-w-[20ch] ${headline}`}>Your server can go down. The payments still arrive.</h2>
              <p className="max-w-[48ch] text-lg leading-relaxed text-on-deep-2">Webhooks wait out the outage, then both ledgers agree again.</p>
            </div>
            <div className="mt-10 lg:mt-12"><Simulator /></div>
          </div>
        </section>
        </div>
        <div className="bg-paper">
          <Problem />
          <Solution />
          <Showcase />
          <Lifecycle />
        </div>
        <Gateways />
        <div className="bg-paper">
          <Reconciliation />
          <Reliability />
          <Capabilities />
        </div>
        <div className="on-deep bg-deep text-on-deep"><Security /></div>
        <div className="bg-paper">
          <UseCases />
          <Pricing />
          <Faq />
        </div>
      </main>
      <Footer />
    </div>
  );
}
