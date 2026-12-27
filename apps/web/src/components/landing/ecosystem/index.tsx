"use client";

import { Check, Pause, Play, TriangleAlert, X } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";
import { GATEWAYS, say } from "../gateways";
import { useHold } from "../hold";
import { iconButton } from "../section";
import { Fallback } from "./fallback";
import { LABEL_ANCHORS, placeLabel, project } from "./geometry";
import type { EcosystemScene } from "./scene";
import { amountOf, FIRST, next, STAGE_MS, type Story } from "./story";

type Action = { type: "advance"; chosen: number | null } | { type: "start"; gateway: number };
const reduce = (story: Story, action: Action): Story => (action.type === "advance" ? next(story, action.chosen) : { gateway: action.gateway, stage: 0, flagged: false });
const at = LABEL_ANCHORS.map((anchor, index) => ({ "--at": placeLabel(index, ...project(anchor)) }) as React.CSSProperties);
const FADE_MS = 700;
/** High contrast mode would paint every part of the scene black, so there it stays a picture with its own colours. */
const ground = "forced-color-adjust-none forced-colors:bg-deep";
/** The headline and copy finish arriving, and are painted, first. Starting WebGL can block a cold browser for a second or two. */
const entrance = async () => {
  await Promise.allSettled([...document.querySelectorAll(".hero-rise")].flatMap((element) => element.getAnimations()).map((animation) => animation.finished));
  await new Promise((resolve) => setTimeout(resolve, 150));
};

export function Ecosystem() {
  const [story, dispatch] = useReducer(reduce, FIRST);
  const [chosen, setChosen] = useState<number | null>(null);
  const [pointed, setPointed] = useState<number | null>(null);
  const [playing, setPlaying] = useState(true);
  const [onScreen, setOnScreen] = useState(true);
  const [view, setView] = useState<"flat" | "fading" | "solid">("flat");
  const { held, release, pointer, focus } = useHold();
  const [scene, setScene] = useState<EcosystemScene | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const labels = useRef<(HTMLElement | null)[]>([]);
  const active = pointed ?? chosen ?? story.gateway;
  // Both pictures show during the fade, so nothing may move until it is over.
  const alive = playing && onScreen && view !== "fading";
  // Pointing holds the story so it can be read. The light keeps running, so the gateway pointed at can answer.
  const moving = alive && !held;

  useEffect(() => { if (matchMedia("(prefers-reduced-motion: reduce)").matches) setPlaying(false); }, []);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setOnScreen(entry?.isIntersecting ?? true));
    if (stage.current) observer.observe(stage.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => { if (!document.hidden) dispatch({ type: "advance", chosen }); }, STAGE_MS);
    return () => clearInterval(timer);
  }, [moving, chosen]);

  // Phones keep the flat drawing and never download three.js.
  useEffect(() => {
    const wide = matchMedia("(min-width: 768px)");
    let current: EcosystemScene | null = null;
    let run = 0;
    const stop = () => { run++; current?.dispose(); current = null; setScene(null); setView("flat"); };
    const start = async () => {
      const mine = ++run;
      try {
        await entrance();
        if (mine !== run) return;
        const { createScene } = await import("./scene");
        if (mine !== run || !host.current) return;
        current = createScene(host.current, {
          labels: labels.current,
          detailed: matchMedia("(min-width: 1024px)").matches,
          still: matchMedia("(prefers-reduced-motion: reduce)").matches,
          onReady: () => setView("fading"),
          onLost: stop,
        });
        setScene(current);
      } catch { /* No usable WebGL: the drawing underneath tells the same story. */ }
    };
    const update = () => { stop(); if (wide.matches) void start(); };
    update();
    wide.addEventListener("change", update);
    return () => { wide.removeEventListener("change", update); stop(); };
  }, []);

  useEffect(() => { scene?.show(story, active); }, [scene, story, active]);
  // Not before the fade is over: the camera has to sit exactly where the drawing was made from.
  useEffect(() => { scene?.setMoving(alive && view === "solid"); }, [scene, alive, view]);

  useEffect(() => {
    if (view !== "fading") return;
    const timer = setTimeout(() => setView("solid"), FADE_MS);
    return () => clearTimeout(timer);
  }, [view]);

  const choose = (index: number) => {
    const same = chosen === index;
    release();
    setChosen(same ? null : index);
    if (!same && playing) dispatch({ type: "start", gateway: index });
  };
  /** Closing removes what may hold the focus, so it goes back to the gateway that opened it. */
  const close = () => {
    if (chosen !== null && panel.current?.contains(document.activeElement)) labels.current[chosen]?.querySelector("button")?.focus();
    setChosen(null);
  };
  const details = chosen === null ? null : GATEWAYS[chosen]!;
  const steps = ["Received", "Signature verified", story.flagged ? "Amounts differ, sent for review" : "Matched to the order", "Delivered to your server"];

  return (
    <div role="group" aria-label="How a payment moves through PaySync" onKeyDown={(event) => { if (event.key === "Escape") close(); }}>
      <div {...pointer} {...focus}>
        <div ref={stage} className="relative mt-22 aspect-[1.25] w-full md:mt-0 md:@container-size">
          <div className={`absolute inset-0 transition-opacity duration-700 ${ground} ${view === "flat" ? "" : "opacity-0"}`}><Fallback story={story} active={active} moving={alive && view === "flat"} /></div>
          <div ref={host} className={`absolute inset-0 ${ground} mask-x-from-94% transition-opacity duration-700 ${view === "flat" ? "opacity-0" : ""}`} />
          <ul aria-label="Gateways" className="absolute inset-x-0 bottom-full z-10 flex flex-wrap justify-center gap-x-1 md:static md:block">
            {GATEWAYS.map(({ name }, index) => (
              <li key={name} ref={(element) => { labels.current[index] = element; }} style={at[index]} className="md:absolute md:left-0 md:top-0 md:transform-(--at)">
                <button type="button" aria-expanded={chosen === index} aria-controls="gateway-details" onClick={() => choose(index)}
                  onPointerEnter={(event) => { if (event.pointerType === "mouse") setPointed(index); }} onPointerLeave={() => setPointed(null)} onFocus={() => setPointed(index)} onBlur={() => setPointed(null)}
                  className="grid h-11 place-items-center rounded-control focus-visible:bg-deep-3 focus-visible:shadow-[0_0_0_5px_var(--deep-3)]"><span className={`chip text-caption font-medium lg:max-xl:px-1.5 ${index === active && chosen !== index ? "border-signal text-signal" : ""}`}>{name}</span></button>
              </li>
            ))}
          </ul>
          <span aria-hidden ref={(element) => { labels.current[8] = element; }} style={at[8]} className="pointer-events-none absolute left-0 top-0 hidden whitespace-nowrap text-caption text-on-deep-2 transform-(--at) md:block lg:max-xl:-ml-6">Needs review</span>
        </div>

        <div className="relative z-10 mr-(--bleed,0px) border-t border-rule-deep pt-4">
          <div>
            <p className="num flex items-baseline gap-3 text-body"><span className="font-medium">{GATEWAYS[story.gateway]!.name}</span><span className="apart text-on-deep-2">{amountOf(story.gateway)}</span></p>
            <ol className="mt-1 grid text-caption sm:grid-cols-[4fr_5fr_6fr_7fr] sm:gap-x-3">
              {steps.map((step, index) => {
                const done = index <= story.stage;
                const warn = index === 2 && story.flagged;
                return (
                  <li key={index} aria-current={index === story.stage ? "step" : undefined} data-done={done} className={`path flex items-center gap-1.5 border-b border-rule-deep py-2.5 leading-snug transition-colors duration-300 sm:items-start ${done ? (warn ? "text-signal" : "text-on-deep") : "text-on-deep-2/80"}`}>
                    <span className="grid size-4 shrink-0 place-items-center">{done ? (warn ? <TriangleAlert aria-hidden size={14} /> : <Check aria-hidden size={14} strokeWidth={2.5} className="animate-(--animate-appear)" />) : <span className="h-px w-2.5 bg-current" />}</span>{step}
                  </li>
                );
              })}
            </ol>
          </div>
          <div id="gateway-details" ref={panel} className="mt-3 sm:min-h-11">
            {details ? (
              <div className="relative animate-(--animate-appear) pr-10">
                <p className="sr-only">{details.name}</p>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-caption sm:grid-cols-3">
                  {[["Verified by", details.verified], ["Payments", say(details.payments)], ["Settlements", say(details.settlements)]].map(([term, value]) => <div key={term} className="contents sm:block"><dt className="text-on-deep-2">{term}</dt><dd>{value}</dd></div>)}
                </dl>
                <button type="button" aria-label="Close gateway details" onClick={close} className={`${iconButton} absolute! -right-2 -top-2`}><X aria-hidden size={16} /></button>
              </div>
            ) : <p className="text-caption text-on-deep-2">Choose a gateway to see how it connects</p>}
          </div>
        </div>
      </div>
      <p className="mt-2 flex items-center gap-2 text-caption text-on-deep-2">
        <button type="button" aria-label={playing ? "Pause the illustration" : "Play the illustration"} onClick={() => setPlaying(!playing)} className={`${iconButton} -ml-3`}>{playing ? <Pause aria-hidden size={16} /> : <Play aria-hidden size={16} />}</button>
        Illustration with made-up payments
      </p>
    </div>
  );
}
