/**
 * Which way a drawing view looks at its model (OVERHAUL_PLAN H2a): the direction towards
 * the viewer and the sheet's x axis, in model coordinates (the sheet's y axis is
 * `dir × x`). The engine's hidden-line removal takes them as they are
 * (`HlrView` in `crates/oc-kernel/src/hlr.rs`).
 *
 * Standard views follow the model's standard planes (front: looking at the Front Plane
 * from +Z, y up). A projected view turns its parent's direction a quarter turn about the
 * parent's x axis (above or below) or y axis (left or right): third angle shows on each
 * side what is seen from that side (the top view above the front view), first angle what
 * is seen from the opposite side (the top view below).
 */
import type { Vec3 } from "../core/types";
import type { DrawingDocument, DrawingView, Orientation, Projection, Side } from "./types";

export interface ViewDir {
  dir: Vec3;
  x: Vec3;
}

const s3 = 1 / Math.sqrt(3);
const s2 = 1 / Math.sqrt(2);

/** The view along `-d` with the model's y axis up (the pictorial views, as the model window's
 * standard views, `src/render/camera.ts`). */
function pictorial(d: Vec3): ViewDir {
  const l = Math.hypot(...d);
  const h = Math.hypot(d[0], d[2]);
  return { dir: [d[0] / l, d[1] / l, d[2] / l], x: [d[2] / h, 0, -d[0] / h] };
}

export const STANDARD: Record<Orientation, ViewDir> = {
  front: { dir: [0, 0, 1], x: [1, 0, 0] },
  back: { dir: [0, 0, -1], x: [-1, 0, 0] },
  top: { dir: [0, 1, 0], x: [1, 0, 0] },
  bottom: { dir: [0, -1, 0], x: [1, 0, 0] },
  right: { dir: [1, 0, 0], x: [0, 0, -1] },
  left: { dir: [-1, 0, 0], x: [0, 0, 1] },
  isometric: { dir: [s3, s3, s3], x: [s2, 0, -s2] },
  dimetric: pictorial([1, 0.8165, 1]),
  trimetric: pictorial([Math.SQRT1_2, 0.5, Math.SQRT1_2]),
};

export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const clean = (a: Vec3): Vec3 => a.map((v) => (Math.abs(v) < 1e-15 ? 0 : v)) as Vec3;

/** The sheet's y axis of a view. */
export const up = (v: ViewDir): Vec3 => cross(v.dir, v.x);

/** Steps to the right and up from a parent to each side. */
export const SIDE_STEP: Record<Side, [number, number]> = { above: [0, 1], below: [0, -1], right: [1, 0], left: [-1, 0], aboveLeft: [-1, 1], aboveRight: [1, 1], belowLeft: [-1, -1], belowRight: [1, -1] };
export const isDiagonal = (side: Side) => SIDE_STEP[side][0] !== 0 && SIDE_STEP[side][1] !== 0;
/** The side across the parent (a new type of projection swaps them). */
export const OPPOSITE: Record<Side, Side> = { above: "below", below: "above", left: "right", right: "left", aboveLeft: "belowRight", aboveRight: "belowLeft", belowLeft: "aboveRight", belowRight: "aboveLeft" };

/** The view projected from `parent` on its `side`. A diagonal one is an isometric view: seen
 * from over that corner of the parent (third angle) or the opposite one (first angle). */
export function projected(parent: ViewDir, side: Side, projection: Projection): ViewDir {
  const y = up(parent);
  // Third angle: the view on a side is what is seen from that side.
  const [r, u] = SIDE_STEP[side].map((v) => (projection === "third" ? v : -v));
  const towards = [0, 1, 2].map((i) => parent.x[i] * r + y[i] * u) as Vec3;
  if (isDiagonal(side)) {
    const d = towards.map((v, i) => (v + parent.dir[i]) * s3) as Vec3;
    const x = cross(y, d);
    const l = Math.hypot(...x);
    return { dir: clean(d), x: clean(x.map((v) => v / l) as Vec3) };
  }
  const dir = towards;
  // A turn about the parent's x keeps x; a turn about its y keeps y (x = y × dir).
  const x = side === "above" || side === "below" ? parent.x : cross(y, dir);
  return { dir: clean(dir), x: clean(x) };
}

/** Which sheet axis a projected view shares with its parent (it moves only along the other);
 * none for a diagonal one, which moves freely. */
export const sharedAxis = (side: Side): 0 | 1 | null => (isDiagonal(side) ? null : side === "above" || side === "below" ? 0 : 1);

/** The direction of `view` in `doc` (a model view's orientation, or projected from its parents). */
export function viewDir(doc: DrawingDocument, view: DrawingView, projection: Projection, depth = 0): ViewDir | null {
  if (view.type === "model") return STANDARD[view.orientation];
  if (depth > 64) return null;
  const parent = doc.sheets.flatMap((s) => s.views).find((v) => v.id === view.parent);
  const p = parent ? viewDir(doc, parent, projection, depth + 1) : null;
  return p ? projected(p, view.side, projection) : null;
}

/** The model a view shows (its own, or its first model view parent's). */
export function modelOf(doc: DrawingDocument, view: DrawingView, depth = 0): string | null {
  if (view.type === "model") return view.model;
  if (depth > 64) return null;
  const parent = doc.sheets.flatMap((s) => s.views).find((v) => v.id === view.parent);
  return parent ? modelOf(doc, parent, depth + 1) : null;
}

/** The standard orientation a direction is, if any (the Drawing View PropertyManager's label). */
export function orientationOf(v: ViewDir): Orientation | null {
  const same = (a: Vec3, b: Vec3) => a.every((x, i) => Math.abs(x - b[i]) < 1e-9);
  return (Object.keys(STANDARD) as Orientation[]).find((k) => same(STANDARD[k].dir, v.dir) && same(STANDARD[k].x, v.x)) ?? null;
}
