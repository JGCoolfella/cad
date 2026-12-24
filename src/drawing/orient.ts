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

export const STANDARD: Record<Orientation, ViewDir> = {
  front: { dir: [0, 0, 1], x: [1, 0, 0] },
  back: { dir: [0, 0, -1], x: [-1, 0, 0] },
  top: { dir: [0, 1, 0], x: [1, 0, 0] },
  bottom: { dir: [0, -1, 0], x: [1, 0, 0] },
  right: { dir: [1, 0, 0], x: [0, 0, -1] },
  left: { dir: [-1, 0, 0], x: [0, 0, 1] },
  isometric: { dir: [s3, s3, s3], x: [s2, 0, -s2] },
};

export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const neg = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];
const clean = (a: Vec3): Vec3 => a.map((v) => (Math.abs(v) < 1e-15 ? 0 : v)) as Vec3;

/** The sheet's y axis of a view. */
export const up = (v: ViewDir): Vec3 => cross(v.dir, v.x);

/** The view projected from `parent` on its `side`. */
export function projected(parent: ViewDir, side: Side, projection: Projection): ViewDir {
  const y = up(parent);
  // Third angle: the view on a side is what is seen from that side.
  const towards: Record<Side, Vec3> = { above: y, below: neg(y), right: parent.x, left: neg(parent.x) };
  const dir = projection === "third" ? towards[side] : neg(towards[side]);
  // A turn about the parent's x keeps x; a turn about its y keeps y (x = y × dir).
  const x = side === "above" || side === "below" ? parent.x : cross(y, dir);
  return { dir: clean(dir), x: clean(x) };
}

/** Which sheet axis a projected view shares with its parent (it moves only along the other). */
export const sharedAxis = (side: Side): 0 | 1 => (side === "above" || side === "below" ? 0 : 1);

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
