import { Check, FileDown, FileSpreadsheet, Minus, RefreshCw, Webhook } from "lucide-react";
import { GATEWAYS, type Channel } from "./gateways";
import { Tabs } from "./tabs";
import { Section } from "./section";

const RECORDS = [["payments", "Payments"], ["refunds", "Refunds"], ["settlements", "Settlements"]] as const;
const CHANNELS = [["webhook", "Webhook", Webhook], ["api", "API", RefreshCw], ["file", "File", FileSpreadsheet]] as const;

/** One way in: there, not there, or fetched as a report where the provider has no API for it. */
function Way({ offered, channel }: { offered: Channel[]; channel: Channel }) {
  const report = channel === "api" && offered.includes("report");
  const Icon = report ? FileDown : offered.includes(channel) ? Check : Minus;
  return <><Icon aria-hidden size={18} strokeWidth={Icon === Check ? 2.5 : 1.75} className={`mx-auto ${Icon === Minus ? "text-on-deep-2/70" : "text-signal"}`} /><span className="sr-only">{report ? "As a report" : Icon === Check ? "Yes" : "No"}</span></>;
}

export function Gateways() {
  return (
    <div className="on-deep overflow-x-clip bg-deep text-on-deep"><Section id="gateways" title="Seven gateways, one event format" intro="Each integration follows the provider's published documentation and is tested with sample data, not yet with a provider's sandbox account. PhonePe does not sign the body of its webhooks, so PaySync tells you that when you connect it.">
      {/* Positioned, so the words for screen readers stay inside it and cannot widen the page. */}
      <div className="relative">
        <table className="w-full table-fixed text-center">
          <caption className="sr-only">How the records of each gateway reach PaySync</caption>
          <colgroup />{RECORDS.map(([key]) => <colgroup key={key} span={CHANNELS.length} className="w-6 even:bg-on-deep/5 sm:w-12 lg:w-20" />)}<colgroup className="max-md:hidden lg:w-60" />
          <thead>
            <tr>
              <th scope="col" rowSpan={2} className="pb-3 text-left align-bottom font-normal text-on-deep-2 md:px-4">Gateway</th>
              {RECORDS.map(([key, label]) => <th key={key} scope="colgroup" colSpan={CHANNELS.length} className="rounded-t-control px-0.5 pt-3 text-caption font-medium sm:text-body">{label}</th>)}
              <th scope="col" rowSpan={2} className="hidden px-4 pb-3 text-left align-bottom font-normal text-on-deep-2 md:table-cell">Webhooks verified by</th>
            </tr>
            <tr>{RECORDS.map(([key]) => CHANNELS.map(([channel, label, Icon]) => <th key={key + channel} scope="col" className="pb-3 pt-2 text-caption font-normal text-on-deep-2 lg:px-2"><Icon aria-hidden size={15} strokeWidth={1.75} className="mx-auto lg:hidden" /><span className="max-lg:sr-only">{label}</span></th>))}</tr>
          </thead>
          <tbody>{GATEWAYS.map((gateway) => (
            <tr key={gateway.name} className="line last:border-b hover:bg-on-deep/4">
              <th scope="row" className="py-3 pr-1 text-left text-body font-medium sm:text-lg md:px-4 md:py-3.5">{gateway.name}<span className="apart block text-caption font-normal text-on-deep-2 md:hidden">{gateway.verified}</span></th>
              {RECORDS.map(([key]) => CHANNELS.map(([channel]) => <td key={key + channel}><Way offered={gateway[key]} channel={channel} /></td>))}
              <td className="hidden px-4 text-left text-on-deep-2 md:table-cell">{gateway.verified}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <ul className="mt-6 flex flex-wrap gap-x-8 gap-y-3 text-caption text-on-deep-2">
        {([[Webhook, "Webhook: sent as it happens"], [RefreshCw, "API: fetched by PaySync"], [FileSpreadsheet, "File: imported from Excel or CSV"], [FileDown, "Report: fetched when Adyen announces one"], [Minus, "Not available"]] as const).map(([Icon, text]) => <li key={text} className="flex items-center gap-2"><Icon aria-hidden size={16} strokeWidth={1.75} className={`shrink-0 ${Icon === FileDown ? "text-signal" : ""}`} />{text}</li>)}
      </ul>
    </Section></div>
  );
}

// The wording matches what the engine writes for each kind of difference.
const CASES = [
  { label: "Paid, but the order is pending", yours: ["Order KS-2051", "₹849.00", "Pending"], theirs: ["pay_Nq8aB1", "₹849.00", "Captured"], status: "Status mismatch", why: "The gateway captured this payment but the order is still marked pending. A webhook was probably missed." },
  { label: "The payout charged more", yours: ["Fee quoted", "₹40.10", "Including tax"], theirs: ["Fee deducted", "₹55.10", "In settlement"], status: "Fee mismatch", why: "The payment reported a fee of INR 40.10 including tax, but the settlement deducted INR 55.10." },
  { label: "The customer paid twice", yours: ["Order KS-2063", "₹2,450.00", "Paid"], theirs: ["2 payments", "₹4,900.00", "Captured"], status: "Duplicate record", why: "The gateway captured 2 payments for this order: pay_Nq9cT4, pay_Nq9dK8. The customer may have been charged twice." },
  { label: "Nobody knows this payment", yours: ["No order", "₹0.00", "Missing"], theirs: ["pay_Nr02Lm", "₹2,899.00", "Captured"], status: "Missing internal record", why: "The gateway captured INR 2899.00 but no order carries this payment ID, gateway order ID or order reference." },
];
function Side({ title, rows: [name, amount, state] }: { title: string; rows: string[] }) {
  return <div className="min-w-0 p-5 sm:p-8"><h3 className="text-body text-muted">{title}</h3><p className="num mt-3 text-2xl font-medium tracking-tight sm:text-3xl">{amount}</p><p className="mt-2 break-words text-body text-ink-2">{name}</p><p className="text-body text-ink-2">{state}</p></div>;
}
export function Reconciliation() {
  return (
    <div>
      <Section id="reconciliation" title="It says what is wrong, not just that something is" intro="Records are matched by payment ID, order or reference, never by amount alone.">
        <Tabs side label="Kinds of difference" tabs={CASES.map((item) => ({
          label: item.label, panel: (
            <div className="overflow-hidden rounded-card border border-rule bg-sheet">
              <div className="grid grid-cols-2 divide-x divide-rule"><Side title="You" rows={item.yours} /><Side title="Gateway" rows={item.theirs} /></div>
              <div className="border-t border-rule bg-signal-soft p-5 sm:p-8"><p className="font-medium">{item.status}</p><p className="mt-1 max-w-[52ch] text-lg leading-snug">{item.why}</p></div>
            </div>
          ),
        }))} />
      </Section>
    </div>
  );
}

const PARTS = ["Gateway", "API", "PostgreSQL", "Queue", "Worker", "Your server"];
const OUTAGES = [
  { label: "Your server goes down", broken: 5, text: "The event is kept. It waits about 30 seconds, then a minute, then two, up to 6 hours between tries. After the last attempt it goes to the dead letter queue, ready to replay." },
  { label: "The queue loses its data", broken: 3, text: "The queue is only a fast lane. Every event and every pending retry is in PostgreSQL, so the worker finds what was in flight and sends it again." },
  { label: "A worker crashes mid-delivery", broken: 4, text: "Its claim on the delivery expires and another worker takes over. Your server may see the same event twice, always with the same event ID." },
  { label: "The database goes down", broken: 2, text: "PaySync answers the gateway with an error instead of pretending. The gateway keeps the event and sends it again on its own schedule." },
];
export function Reliability() {
  return (
    <Section title="Pick a part and break it" intro="Every one of these outages is an automated test that has to pass.">
      <Tabs side label="Outages" tabs={OUTAGES.map(({ label, broken, text }) => ({
        label, panel: (
          <div className="on-deep rounded-card bg-deep p-6 text-on-deep sm:p-8">
            <ol className="grid grid-cols-2 gap-px overflow-hidden rounded-control border border-rule-deep bg-rule-deep sm:grid-cols-3">{PARTS.map((part, index) => (
              <li key={part} className={`flex h-24 flex-col justify-between p-3.5 text-body font-medium ${index === broken ? "bg-signal text-signal-ink" : "bg-deep"}`}><span className={`num text-caption ${index === broken ? "font-medium" : "font-normal text-on-deep-2"}`}>{index === broken ? "Down" : index + 1}</span><span className="apart">{part}</span></li>
            ))}</ol>
            <p className="mt-6 text-lg/relaxed">{text}</p>
          </div>
        ),
      }))} />
    </Section>
  );
}
