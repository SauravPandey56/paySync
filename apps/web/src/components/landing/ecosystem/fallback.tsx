import { INBOUND, LEDGER, MERCHANT, NODES, ORBIT, pointOn, project, REVIEW, SPINE, TO_MERCHANT, TO_REVIEW, type Curve, type Vec } from "./geometry";
import type { Story } from "./story";

const xy = (point: Vec) => { const [x, y] = project(point); return `${x},${y}`; };
const line = (curve: Curve) => Array.from({ length: 21 }, (_, step) => xy(pointOn(curve, step / 20))).join(" ");

/** A box as the camera sees it: its top, front and left faces. */
function box([x, y, z]: Vec, width: number, height: number, depth: number) {
  const corner = (i: number, j: number, k: number): Vec => [x + (i * width) / 2, y + (j * height) / 2, z + (k * depth) / 2];
  const face = (...corners: Vec[]) => corners.map(xy).join(" ");
  return {
    top: face(corner(-1, 1, -1), corner(1, 1, -1), corner(1, 1, 1), corner(-1, 1, 1)),
    front: face(corner(-1, 1, 1), corner(1, 1, 1), corner(1, -1, 1), corner(-1, -1, 1)),
    left: face(corner(-1, 1, -1), corner(-1, 1, 1), corner(-1, -1, 1), corner(-1, -1, -1)),
  };
}
function Box({ faces, fill, className }: { faces: ReturnType<typeof box>; fill: string; className?: string }) {
  return (
    <g className={className} style={{ fill }}>
      <polygon points={faces.top} />
      <polygon points={faces.top} style={{ fill: "url(#eco-sheen)" }} />
      <polygon points={faces.front} style={{ filter: "brightness(0.78)" }} />
      <polygon points={faces.left} style={{ filter: "brightness(0.62)" }} />
    </g>
  );
}

const INBOUND_LINES = INBOUND.map(line);
const OUT = line(TO_MERCHANT);
const REVIEW_LINE = line(TO_REVIEW);
const circle = (radius: number) => Array.from({ length: 73 }, (_, step) => xy([Math.cos((step / 72) * 2 * Math.PI) * radius, 0, Math.sin((step / 72) * 2 * Math.PI) * radius])).join(" ");
const DESK = circle(ORBIT + 1.5);
const ORBIT_LINE = circle(ORBIT);
const POOLS = NODES.map(project);
const HEARTH = project([0, 0, 0]);
const NODE_BOXES = NODES.map(([x, , z]) => box([x, 0.22, z], 0.92, 0.36, 0.66));
const PLINTH = box([0, 0.12, 0], 4.9, 0.2, 3.5);
const SPINE_BOX = box([0, SPINE.y, 0], SPINE.width, SPINE.height, SPINE.depth);
const ledger = (z: number, offset: number) => box([offset, LEDGER.y, z], LEDGER.width, LEDGER.height, LEDGER.depth);
const APART = [ledger(-LEDGER.z, -LEDGER.apart), ledger(LEDGER.z, LEDGER.apart)] as const;
const ALIGNED = [ledger(-LEDGER.z, 0), ledger(LEDGER.z, 0)] as const;
const MERCHANT_BOX = box([MERCHANT[0], 0.3, MERCHANT[2]], 1.3, 0.55, 0.8);
const REVIEW_BOX = box([REVIEW[0], 0.14, REVIEW[2]], 1.1, 0.2, 0.7);

/** The same scene drawn flat: shown first, on phones, and wherever WebGL is missing. */
export function Fallback({ story, active, moving }: { story: Story; active: number; moving: boolean }) {
  const [back, front] = story.stage >= 2 && !story.flagged ? ALIGNED : APART;
  const flow = "fill-none [vector-effect:non-scaling-stroke]";
  const pulse = `${flow} stroke-signal stroke-[4] [stroke-linecap:round] animate-(--animate-travel)`;
  return (
    <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full">
      <defs>
        <radialGradient id="eco-desk"><stop offset="0" stopColor="var(--forest-600)" stopOpacity="0.55" /><stop offset="1" stopColor="var(--forest-600)" stopOpacity="0" /></radialGradient>
        <radialGradient id="eco-pool"><stop offset="0" stopColor="var(--champagne)" stopOpacity="0.4" /><stop offset="1" stopColor="var(--champagne)" stopOpacity="0" /></radialGradient>
        <linearGradient id="eco-sheen" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="var(--ivory)" stopOpacity="0.22" /><stop offset="0.6" stopColor="var(--ivory)" stopOpacity="0" /></linearGradient>
      </defs>
      <polygon points={DESK} fill="url(#eco-desk)" />
      <polyline points={ORBIT_LINE} className={`${flow} stroke-1 stroke-on-deep-2/35`} />
      <ellipse cx={HEARTH[0]} cy={HEARTH[1]} rx={42} ry={30} fill="url(#eco-pool)" className="transition-opacity duration-700" opacity={story.stage === 2 && !story.flagged ? 0.55 : 0.2} />
      <ellipse rx={13} ry={9} fill="url(#eco-pool)" className="transition-transform duration-700 ease-(--ease-settle)" style={{ transform: `translate(${POOLS[active]![0]}px, ${POOLS[active]![1]}px)` }} />
      {INBOUND_LINES.map((points, index) => <polyline key={index} points={points} className={`${flow} stroke-[1.5] ${index === active ? "stroke-signal" : "stroke-on-deep-2/40"}`} />)}
      {INBOUND_LINES.map((points, index) => <polyline key={index} points={points} pathLength={100} strokeDasharray="7 43" style={{ animationPlayState: moving ? "running" : "paused", animationDelay: `${index * -0.7}s` }} className={`${flow} stroke-[2] [stroke-linecap:round] motion-safe:animate-(--animate-stream) ${index === active ? "stroke-signal" : "stroke-on-deep/60"}`} />)}
      <polyline points={OUT} className={`${flow} stroke-[1.5] stroke-on-deep-2/40`} />
      <polyline points={REVIEW_LINE} className={`${flow} stroke-[1.5] stroke-on-deep-2/25`} />
      {story.stage === 0 && <polyline key={`in-${story.gateway}`} pathLength={100} points={INBOUND_LINES[story.gateway]} className={pulse} />}
      {NODE_BOXES.map((faces, index) => <Box key={index} faces={faces} fill={index === active ? "var(--signal)" : "var(--forest-600)"} />)}
      <Box faces={PLINTH} fill="var(--forest-700)" />
      <Box faces={back} fill="var(--sheet)" />
      <Box faces={SPINE_BOX} fill="var(--signal)" />
      <Box faces={front} fill="var(--sheet)" />
      {story.stage === 3 && <polyline key={`out-${story.gateway}`} pathLength={100} points={OUT} className={pulse} />}
      <Box faces={MERCHANT_BOX} fill={story.stage === 3 ? "var(--on-deep)" : "var(--forest-600)"} />
      <Box faces={REVIEW_BOX} fill={story.flagged && story.stage >= 2 ? "var(--signal)" : "var(--forest-600)"} />
    </svg>
  );
}
