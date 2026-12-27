import Link from "next/link";
import { Mail } from "lucide-react";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/wordmark";
import { headline, signUp } from "./section";

/** Only addresses that exist. Add documentation, support and legal pages here once they do. */
const NAV: Array<{ title: string; links: Array<[label: string, href: string]>; note?: string }> = [
  { title: "Product", links: [["How it works", "#how"], ["Gateways", "#gateways"], ["Reconciliation", "#reconciliation"], ["Security", "#security"], ["Pricing", "#pricing"]] },
  { title: "Resources", links: [["OpenAPI Description", "/api/v1/openapi.json"]], note: "Every endpoint, as JSON" },
  { title: "Account", links: [["Get Started", "/register"], ["Sign In", "/login"], ["Reset Password", "/forgot-password"]] },
];

/** Lucide has no brand icons. These two are drawn to match its line weight. */
const Brand = ({ children }: { children: ReactNode }) => <svg aria-hidden viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
const CONTACT = [
  { name: "LinkedIn", handle: "sauravpandey56", href: "https://www.linkedin.com/in/sauravpandey56", icon: <Brand><path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-4 0v7h-4v-7a6 6 0 0 1 6-6zM2 9h4v12H2z" /><circle cx="4" cy="4" r="2" /></Brand> },
  { name: "Email", handle: "pandeysaurav108@gmail.com", href: "mailto:pandeysaurav108@gmail.com", icon: <Mail aria-hidden size={18} strokeWidth={1.75} /> },
  { name: "GitHub", handle: "SauravPandey56", href: "https://github.com/SauravPandey56", icon: <Brand><path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4M9 18c-4.51 2-5-2-7-2" /></Brand> },
];

function NavLink({ href, children }: { href: string; children: string }) {
  const Anchor = href.startsWith("/") && !href.startsWith("/api/") ? Link : "a";
  return <Anchor href={href} className="press path inline-flex min-h-11 items-center rounded-control text-body text-on-deep-2 [--path-bottom:8px] hover:text-on-deep lg:pointer-fine:min-h-9 lg:pointer-fine:[--path-bottom:4px]">{children}</Anchor>;
}

/** Laid out as two ledgers, like the product: the company on one side, the person on the other, a line between them. */
export function Footer() {
  return (
    <footer className="on-deep overflow-clip bg-deep text-on-deep">
      <div className="wrap pb-8 pt-20 lg:pt-28">
        <div className="flex flex-wrap items-end justify-between gap-x-16 gap-y-10">
          <h2 className={`max-w-[16ch] ${headline}`}>Let the next outage be a quiet one.</h2>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3 lg:flex-row-reverse"><Link href="/register" className={signUp}>Get Started</Link><p className="text-on-deep-2">The Free plan needs no card.</p></div>
        </div>

        <div aria-hidden className="seam mt-16 lg:mt-20" />
        <div className="grid gap-y-14 pt-12 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:pt-16">
          <div className="grid content-between gap-y-12 lg:pr-14">
            <div>
              <Wordmark size={24} />
              <p className="display mt-6 text-2xl">Every Payment. Always in Sync.</p>
              <p className="mt-3 max-w-[46ch] leading-relaxed text-on-deep-2">Payment operations, webhook reliability and reconciliation — bringing every transaction into sync.</p>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-8 gap-y-8 sm:grid-cols-[repeat(3,auto)] sm:justify-between">
              {NAV.map(({ title, links, note }) => (
                <nav key={title} aria-label={title} className="max-sm:first:row-span-2">
                  <h3 className="text-body font-medium">{title}</h3>
                  <ul className="mt-1.5">{links.map(([label, href]) => <li key={label}><NavLink href={href}>{label}</NavLink></li>)}</ul>
                  {note && <p className="text-caption text-on-deep-2">{note}</p>}
                </nav>
              ))}
            </div>
          </div>

          <section aria-labelledby="connect" className="md:grid md:max-lg:grid-cols-2 md:max-lg:gap-x-8 lg:content-start lg:gap-y-8 lg:border-l lg:border-rule-deep lg:pl-14">
            <div>
              <h2 id="connect" className="display text-2xl">Connect with me</h2>
              <p className="mt-3 max-w-[36ch] leading-relaxed text-on-deep-2">Building PaySync with a passion for reliable payment infrastructure.</p>
            </div>
            <ul className="max-md:mt-7">
              {CONTACT.map(({ name, handle, href, icon }) => (
                <li key={name} className="line last:border-b hover:bg-on-deep/5">
                  <a href={href} {...(href.startsWith("https") && { target: "_blank", rel: "noopener noreferrer" })} className="contact group flex min-h-14 items-center gap-4 rounded-control px-2">
                    <span className="press text-on-deep-2 group-hover:text-signal">{icon}</span>
                    <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-4 py-2.5">
                      <span className="font-medium">{name}</span>
                      <span className="apart text-caption text-on-deep-2 [overflow-wrap:anywhere]">{handle}</span>
                    </span>
                    {href.startsWith("https") && <span className="apart sr-only">opens in a new tab</span>}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <div className="mt-14 flex flex-wrap items-center justify-between gap-x-8 gap-y-2 border-t border-rule-deep pt-6 text-caption text-on-deep-2 lg:mt-20">
          <p>© 2026 PaySync. All rights reserved.</p>
          <p>Designed &amp; Engineered by Saurav Pandey</p>
        </div>
      </div>
    </footer>
  );
}
