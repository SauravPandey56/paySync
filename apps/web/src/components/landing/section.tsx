import type { ReactNode } from "react";

/** The two ways a button looks on the public pages. The first is for signing up only. */
const action = "h-12 items-center rounded-control px-6 text-body font-medium";
export const signUp = `cta inline-flex ${action}`;
export const ghost = `ghost inline-flex ${action}`;
/** A square button that holds one icon. */
export const iconButton = "press grid size-11 shrink-0 place-items-center rounded-control hover:bg-deep-2";
export const headline = "display text-4xl/[1.08] sm:text-5xl/[1.06]";

/** A headline over its content, or, with `beside`, next to it and in sight while the content passes. */
export function Section({ id, title, intro, beside = false, children }: { id?: string; title: string; intro?: ReactNode; beside?: boolean; children: ReactNode }) {
  const note = intro && <p className="max-w-[48ch] text-lg leading-relaxed text-ink-2 in-[.on-deep]:text-on-deep-2">{intro}</p>;
  return (
    <section id={id} className="group/section wrap"><div className={`border-t border-rule py-18 group-first/section:border-transparent lg:py-28 ${beside ? "grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]" : ""}`}>
      <div className={`reveal grid gap-5 ${beside ? "content-start lg:sticky lg:top-28 lg:self-start" : "items-end lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-16"}`}>
        <h2 className={`max-w-[20ch] ${headline}`}>{title}</h2>
        {note}
      </div>
      <div className={beside ? "min-w-0" : "mt-10 lg:mt-14"}>{children}</div>
    </div></section>
  );
}
/** Scrolls sideways on a phone, so it can be focused and has a name. */
export const Code = ({ label, children }: { label: string; children: string }) => <pre tabIndex={0} role="region" aria-label={label} className="on-deep overflow-x-auto rounded-card bg-deep p-5 focus-visible:-outline-offset-4 font-mono text-caption leading-7 text-on-deep sm:p-8 sm:text-body">{children}</pre>;
