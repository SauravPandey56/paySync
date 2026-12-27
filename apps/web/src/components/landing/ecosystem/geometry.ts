/**
 * Where everything stands, shared by the WebGL scene and the flat drawing that stands in for it.
 * x runs right, y up, z towards the viewer: gateways at the back, the merchant in front.
 */
export type Vec = readonly [x: number, y: number, z: number];
export type Curve = readonly [Vec, Vec, Vec, Vec];

export const ASPECT = 1.25;
export const FOV = 33;
const TAN_HALF_FOV = 0.29621349496208;
export const CAMERA: Vec = [-2.6, 7.5, 11.7];
export const TARGET: Vec = [0.05, 0, 0.05];

/** Gateways, merchant and review tray all stand on this circle around the hub, or close to it. */
export const ORBIT = 3.95;
/** One position per entry in GATEWAYS. */
export const NODES: readonly Vec[] = [[-4.05, 0, -0.45], [-3.1, 0, -2.5], [-1.7, 0, -3.5], [0, 0, -3.85], [1.7, 0, -3.5], [3.1, 0, -2.5], [4.05, 0, -0.45]];
export const MERCHANT: Vec = [0, 0, 3.7];
export const REVIEW: Vec = [3.6, 0, 2.2];
const LINE = 0.3;

export const INBOUND: readonly Curve[] = NODES.map(([x, , z]) => [[x, LINE, z], [x * 0.85, LINE, z + 1.1], [x * 0.3, LINE, -2.6], [x * 0.3, LINE, -1.2]]);
export const TO_MERCHANT: Curve = [[0, LINE, 1.2], [0, LINE, 2], [0, LINE, 2.6], [0, LINE, MERCHANT[2] - 0.4]];
export const TO_REVIEW: Curve = [[1.7, LINE, 0.95], [2.6, LINE, 0.95], [3.4, LINE, 1], [REVIEW[0], LINE, REVIEW[2] - 0.35]];

/** The hub is the PaySync mark: two ledgers, offset until they agree, and the line that joins them. */
export const LEDGER = { width: 3, height: 0.46, depth: 0.8, z: 1, y: 0.72, apart: 0.5 };
export const SPINE = { width: 4, height: 0.34, depth: 0.42, y: 0.72 };

export function pointOn([a, b, c, d]: Curve, t: number): Vec {
  const s = 1 - t;
  const at = (i: 0 | 1 | 2) => s * s * s * a[i] + 3 * s * s * t * b[i] + 3 * s * t * t * c[i] + t * t * t * d[i];
  return [at(0), at(1), at(2)];
}

const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec): Vec => { const length = Math.sqrt(dot(a, a)); return [a[0] / length, a[1] / length, a[2] / length]; };

const forward = unit(minus(TARGET, CAMERA));
const right = unit(cross(forward, [0, 1, 0]));
const up = cross(right, forward);

/** Percent across and down the stage, as the resting camera sees it. Rounded so the server and browser print the same text. */
export function project(point: Vec): [number, number] {
  const view = minus(point, CAMERA);
  const scale = dot(view, forward) * TAN_HALF_FOV;
  const round = (value: number) => Math.round(value * 100) / 100;
  return [round(50 + (50 * dot(view, right)) / (scale * ASPECT)), round(50 - (50 * dot(view, up)) / scale)];
}

/** Where labels sit: just above a node, or just below one in front. */
export const LABEL_ANCHORS: readonly Vec[] = [...NODES.map(([x, , z]): Vec => [x, 0.62, z - 0.3]), [MERCHANT[0], 0, MERCHANT[2] + 0.75], [REVIEW[0], 0, REVIEW[2] + 0.7]];
/** Percent of the stage, where the resting camera sees each label. The browser lays these out together with the stage. */
export const LABELS_AT = LABEL_ANCHORS.map(project);
/**
 * Only how far the moving camera shifts a label from there, so the scene causes no layout work. Not the whole distance:
 * container units can lag a frame behind a resize, which threw the last label over the edge of the page.
 */
export const nudgeLabel = (index: number, [x, y]: readonly [number, number] = LABELS_AT[index]!) => {
  const [restX, restY] = LABELS_AT[index]!;
  return `translate(-50%, ${index < NODES.length ? "-100%" : "0"}) translate(${(x - restX).toFixed(2)}cqw, ${(y - restY).toFixed(2)}cqh)`;
};
