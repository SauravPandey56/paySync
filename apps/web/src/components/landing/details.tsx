import { PLANS, type PlanId } from "@paysync/core/plans";
import Link from "next/link";
import { Section, signUp } from "./section";

const CAPABILITIES = [
  ["Choose what you receive", "Subscribe each destination to the event types it needs."], ["Replay with a reason", "Every replay records who asked and why, and keeps the original event ID."], ["Rotate without a gap", "Old and new secrets both work for 24 hours."],
  ["Know before customers do", "Email, Slack and in-app alerts, grouped so one outage is one message."], ["Import what you have", "Orders, payments, refunds and payouts from CSV, checked line by line."], ["Build on the API", "Scoped keys and an OpenAPI description for every endpoint."],
];
export function Capabilities() {
  return (
    <Section title="The parts you would otherwise build yourself">
      <dl className="grid gap-x-14 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">{CAPABILITIES.map(([title, text]) => <div key={title} className="border-t border-ink pt-5"><dt className="text-lg font-medium">{title}</dt><dd className="mt-2 text-ink-2">{text}</dd></div>)}</dl>
    </Section>
  );
}

const SECURITY = [
  ["Card numbers", "PaySync never asks for them. Gateways send references and, at most, card details they have already masked."], ["Gateway credentials", "Encrypted with AES-256-GCM and tied to one connection. Never shown again, to you or to us."], ["API keys and sessions", "Stored only as hashes. Shown once."],
  ["Outgoing requests", "Private, loopback and cloud metadata addresses are refused, and the checked address is the one used."], ["Workspaces", "Every query is limited to one workspace, and tests try to cross that line."], ["History", "Financial records and the audit log cannot be edited. The database refuses."],
];
export function Security() {
  return (
    <Section id="security" beside title="Built like it holds money, though it never does">
      <dl>{SECURITY.map(([title, text]) => <div key={title} className="line grid gap-1 py-5 last:border-b md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-8"><dt className="text-lg/7 font-medium">{title}</dt><dd className="text-on-deep-2 md:pt-0.5">{text}</dd></div>)}</dl>
    </Section>
  );
}

const USES = [["Online stores", "Orders stop hanging in “pending” because a deploy happened at checkout."], ["Subscription products", "Renewals from Stripe and Razorpay reach your billing code in one format."], ["Finance teams", "Month end starts from a list of explained differences, not two exports."]];
export function UseCases() {
  return (
    <Section title="Who puts it to work">
      <ul className="grid gap-8 lg:grid-cols-3 lg:gap-0 lg:divide-x lg:divide-rule">{USES.map(([title, text]) => <li key={title} className="lg:px-8 lg:first:pl-0 lg:last:pr-0"><h3 className="display text-2xl">{title}</h3><p className="mt-3 text-lg/relaxed text-ink-2">{text}</p></li>)}</ul>
    </Section>
  );
}

const number = new Intl.NumberFormat("en");
const priceOf = (id: PlanId) => (id === "free" ? "No card needed" : process.env[`PRICE_LABEL_${id.toUpperCase()}`] || "Price at checkout");
const ROWS: Array<[string, (plan: (typeof PLANS)[PlanId]) => string]> = [
  ["Events a month", (plan) => number.format(plan.eventsPerMonth)], ["Gateways", (plan) => String(plan.gateways)], ["Destinations", (plan) => String(plan.endpoints)], ["Team members", (plan) => String(plan.members)], ["Stores", (plan) => String(plan.stores)],
  ["Payload history", (plan) => `${plan.payloadRetentionDays} days`], ["Gateway API sync", (plan) => (plan.apiSync ? "Included" : "Files only")],
];
export function Pricing() {
  const plans = Object.entries(PLANS) as Array<[PlanId, (typeof PLANS)[PlanId]]>;
  return (
    <Section id="pricing" title="Start free. Pay when volume does." intro="Retries, replay and reconciliation are in every plan. Go over your events and we still accept them; you get a message, not an outage.">
      <div className="grid gap-4 md:hidden">{plans.map(([id, plan]) => <div key={id} className="rounded-card border border-rule bg-sheet p-5"><h3 className="display text-2xl">{plan.name}</h3><p className="text-ink-2">{priceOf(id)}</p><dl className="mt-4">{ROWS.map(([label, value]) => <div key={label} className="num flex justify-between border-t border-rule py-2 text-body"><dt className="text-ink-2">{label}</dt><dd>{value(plan)}</dd></div>)}</dl></div>)}</div>
      <div className="hidden rounded-card border border-rule bg-sheet px-4 pb-2 pt-7 md:block lg:px-7"><table aria-label="What each plan includes" className="w-full text-left">
        <thead><tr><td />{plans.map(([id, plan]) => <th key={id} scope="col" className="pb-5 pl-4 align-top"><span className="display block text-2xl">{plan.name}</span><span className="apart block text-body font-normal text-ink-2">{priceOf(id)}</span></th>)}</tr></thead>
        <tbody>{ROWS.map(([label, value]) => <tr key={label} className="line hover:bg-paper"><th scope="row" className="py-3.5 font-normal text-ink-2">{label}</th>{plans.map(([id, plan]) => <td key={id} className="num pl-4">{value(plan)}</td>)}</tr>)}</tbody>
      </table></div>
      <div className="on-deep mt-4 flex flex-wrap items-center justify-between gap-x-10 gap-y-5 rounded-card bg-deep p-6 text-on-deep sm:p-8">
        <div><h3 className="display text-2xl">Start on the {PLANS.free.name} plan</h3><p className="mt-1 text-on-deep-2">{number.format(PLANS.free.eventsPerMonth)} events a month. No card needed.</p></div>
        <Link href="/register" className={`${signUp} max-sm:w-full max-sm:justify-center`}>Get Started</Link>
      </div>
    </Section>
  );
}

const FAQ = [
  ["Does PaySync process payments?", "No. Your gateway does. PaySync receives its webhooks, passes them on and checks the numbers. Money never moves through it."],
  ["Will my server ever get the same event twice?", "It can. Delivery is at least once, because a network can fail after your server has already accepted an event. Every repeat carries the same paysync-event-id, so store it and skip what you have seen."],
  ["What do I change in my code?", "Point the gateway's webhook at the address PaySync gives you, and verify one signature on your side instead of one per gateway."],
  ["Which gateways can sync by API?", "On the Growth and Business plans, Razorpay, Stripe and Cashfree sync payments, refunds and settlements. PayPal syncs payments and refunds. PayU syncs settlements, and refunds once they are settled. Adyen settlement reports are fetched when Adyen announces them. PhonePe has no API sync. Whatever is not synced can be imported from Excel or CSV files. These syncs are tested with sample data, not yet with real gateway accounts."],
  ["Can I trust the reconciliation result?", "It compares the records you and your gateway provide, using whole minor units. If an import is missing payments, those show up as differences, so check that a file covers the period first."],
];
export function Faq() {
  return (
    <Section beside title="Questions people ask first">
      <div>{FAQ.map(([question, answer]) => (
        <details key={question} className="line group last:border-b">
          <summary className="flex list-none items-baseline justify-between gap-6 py-5 text-lg font-medium [&::-webkit-details-marker]:hidden">{question}<svg aria-hidden viewBox="0 0 16 16" className="size-4 shrink-0 stroke-current transition-transform duration-200 ease-(--ease-settle) group-open:rotate-45" strokeWidth="1.75" fill="none"><path d="M8 2v12M2 8h12" /></svg></summary>
          <p className="max-w-[62ch] pb-6 text-ink-2">{answer}</p>
        </details>
      ))}</div>
    </Section>
  );
}
