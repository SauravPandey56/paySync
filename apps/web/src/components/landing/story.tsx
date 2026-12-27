import Image from "next/image";
import { Tabs } from "./tabs";
import { Code, Section } from "./section";

const TIMELINE = [["14:02:07", "A customer pays ₹2,450."], ["14:02:09", "Your server is halfway through a deploy, so the webhook gets a 502."], ["14:02:40", "The customer sees “Payment pending” and pays again."], ["Friday", "Someone finds both payments in a spreadsheet."]];

export function Problem() {
  return (
    <Section beside title="The money moved. Your system never heard.">
      <ol>{TIMELINE.map(([time, text]) => <li key={time} className="line grid gap-1 py-5 last:border-b sm:grid-cols-[7rem_minmax(0,1fr)] sm:py-6"><span className="num text-body text-muted sm:pt-0.5">{time}</span><span className="apart text-lg/snug sm:text-xl/snug">{text}</span></li>)}</ol>
    </Section>
  );
}

const FIXES = [
  ["Your server is down", "The event is already stored. PaySync retries on a widening schedule, then holds it for you."], ["The gateway sends an event twice", "One event is kept. The repeat is counted and dropped."], ["Events arrive out of order", "A late “authorized” never overwrites a “captured”."],
  ["An endpoint keeps failing", "Sending pauses, then the event waits for you in a queue you can replay."], ["The payout looks short", "Fees, tax and refunds are traced to the exact payment."],
];
export function Solution() {
  return (
      <Section title="PaySync sits between them and keeps count" intro="Point your gateway's webhooks at PaySync, and PaySync at your server.">
        <table aria-label="What goes wrong, and what PaySync does" className="w-full text-left">
          <thead className="sr-only"><tr><th scope="col">What goes wrong</th><th scope="col">What PaySync does</th></tr></thead>
          <tbody>{FIXES.map(([problem, fix]) => <tr key={problem} className="line grid gap-1 py-5 last:border-b hover:bg-sheet md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-14"><th scope="row" className="text-lg font-medium">{problem}</th><td className="text-lg text-ink-2">{fix}</td></tr>)}</tbody>
        </table>
      </Section>
  );
}

const SCREENS = [["Overview", "overview", "Overview with events, delivery results, captured payments and the last reconciliation"], ["One event", "event", "An event page showing a failed first attempt and a successful second one"], ["Dead letters", "dead-letters", "The dead letter queue with the reason each event stopped"], ["Reconciliation", "reconciliation", "A reconciliation run listing four explained differences"]] as const;
export function Showcase() {
  return (
    <Section title="See every event, and why it is where it is" intro="These screens come from a demo workspace with test payments.">
      <Tabs label="Product screens" tabs={SCREENS.map(([label, file, alt]) => ({
        label, panel: <div className="rounded-panel border border-rule bg-paper-2 p-2 sm:p-4 lg:p-6"><Image src={`/product/${file}.png`} alt={alt} width={2560} height={1600} sizes="(min-width: 1240px) 1160px, 94vw" className="h-auto w-full rounded-control shadow-stage" /></div>,
      }))} />
    </Section>
  );
}

const STEPS = [
  { label: "Verify", note: "The signature is checked on the raw bytes, with each gateway's own method.", code: `POST /ingest/9fK2…\nx-razorpay-event-id: evt_Nq81xT\nx-razorpay-signature: 5d1c0be7…\n\nHMAC-SHA256(raw body, your secret)\nmatches, so the event is genuine` },
  { label: "Store", note: "The event and its next job are saved in one transaction. Only then does the gateway get its 200.", code: `BEGIN\n  INSERT WebhookEvent    unique per gateway event\n  INSERT ProcessingJob   the outbox entry\nCOMMIT\n\n200 OK` },
  { label: "Normalise", note: "Seven formats become one. Amounts are whole minor units, never decimals.", code: `{\n  "type": "payment.captured",\n  "gateway": "razorpay",\n  "data": {\n    "payment": {\n      "id": "pay_Nq7Zk2",\n      "orderRef": "KS-2044",\n      "amountMinor": 245000,\n      "currency": "INR"\n    }\n  }\n}` },
  { label: "Deliver", note: "Your server gets a signed request. Anything but a 2xx is retried, or set aside if retrying cannot help.", code: `POST https://api.yourshop.com/webhooks\npaysync-event-id: 01a2af3d-00bc-720c…\npaysync-attempt: 2\npaysync-signature: t=1798236222,v1=8be0…\n\n200 OK in 44 ms` },
  { label: "Reconcile", note: "Payments, orders and payouts are compared. What differs is explained.", code: `KS-2044   MATCHED\nKS-2045   FEE_MISMATCH\n\nquoted    ₹40.10\ndeducted  ₹55.10` },
];
export function Lifecycle() {
  return (
      <Section id="how" title="What happens to a webhook, step by step">
        <Tabs side label="Webhook lifecycle" tabs={STEPS.map(({ code, ...step }) => ({ ...step, panel: <Code label={`${step.label}, as an example`}>{code}</Code> }))} />
      </Section>
  );
}
