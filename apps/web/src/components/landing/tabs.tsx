"use client";

import { useId, useState, type ReactNode } from "react";

export interface Tab { label: string; note?: string; panel: ReactNode }

/** One-of-many picker. Every panel is in the HTML, so the content is there without scripting and for search engines.
 *  Panels are tied to their tab by name only: with `aria-controls` as well, NVDA reads each chosen tab twice. */
export function Tabs({ label, tabs, side = false }: { label: string; tabs: Tab[]; side?: boolean }) {
  const [active, setActive] = useState(0);
  const id = useId();
  const [back, forward] = side ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
  return (
    <div className={side ? "grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-14" : "grid gap-6"}>
      <div role="tablist" aria-label={label} aria-orientation={side ? "vertical" : "horizontal"} className={side ? "grid content-start" : "grid grid-cols-2 gap-x-8 border-rule sm:flex sm:border-b"}
        onKeyDown={(event) => {
          const next = { [back!]: (active - 1 + tabs.length) % tabs.length, [forward!]: (active + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          setActive(next);
          event.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[next]?.focus();
        }}>
        {tabs.map((tab, index) => (
          <button key={tab.label} type="button" role="tab" id={`${id}-t${index}`} aria-selected={index === active} tabIndex={index === active ? 0 : -1} onClick={() => setActive(index)}
            className={side ? "choice px-5 py-4" : "choice-row min-h-12 text-body font-medium max-sm:border-b max-sm:border-rule max-sm:text-left"}>
            {side ? (
              <>
                <span className="block text-lg/snug font-medium text-ink">{tab.label}</span>
                {tab.note && <span className={`apart mt-0.5 block text-body text-ink-2 ${index === active ? "" : "hidden lg:block"}`}>{tab.note}</span>}
              </>
            ) : tab.label}
          </button>
        ))}
      </div>
      <div className={`min-w-0 ${side ? "lg:sticky lg:top-24 lg:self-start" : ""}`}>{tabs.map((tab, index) => <div key={tab.label} role="tabpanel" aria-labelledby={`${id}-t${index}`} hidden={index !== active} className="animate-(--animate-appear)">{tab.panel}</div>)}</div>
    </div>
  );
}
