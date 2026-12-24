/**
 * Placing new views (OVERHAUL_PLAN H2a): Standard 3 View's arrangement and the automatic
 * scale (Options > Drawings > Automatically scale new drawing views).
 *
 * Standard 3 View is the front view and two views projected from it: in first angle the
 * top view below it and the left view to its right; in third angle the top view above it
 * and the right view to its right. The three are spread evenly over the sheet's drawing
 * area (inside the border, above the title block), aligned with each other.
 */
import { drawingArea, SCALES } from "./sheets";
import type { Projection, Sheet, Side } from "./types";

/** The size (model mm) of the box of a view's pieces. */
export const sizeOf = (b: [number, number, number, number]): [number, number] => [b[2] - b[0], b[3] - b[1]];

/**
 * The scale for the first view on a sheet: as large as leaves room for the views usually
 * projected from it (Standard 3 View's), `depth` being the model's size along the view.
 */
export const autoScale1 = (sheet: Sheet, [w, h]: [number, number], depth: number) => autoScale(sheet, [[w, h], [w, depth], [depth, h]]);

/**
 * The side of a view's box (centre `c`, half sizes `half`) that the pointer `p` is on
 * (Projected View): straight above, below or beside it while the pointer is over its width
 * or height or closer to that direction than to a diagonal; else the diagonal.
 */
export function sideAt(c: [number, number], half: [number, number], p: [number, number]): Side {
  const [dx, dy] = [p[0] - c[0], p[1] - c[1]];
  const [ax, ay] = [Math.abs(dx), Math.abs(dy)];
  const v = dy >= 0 ? "above" : "below";
  const h = dx >= 0 ? "right" : "left";
  const overWidth = ax <= half[0];
  const overHeight = ay <= half[1];
  if (overWidth && overHeight) return ax / half[0] > ay / half[1] ? h : v;
  if (overWidth) return v;
  if (overHeight) return h;
  // Within 22.5° of an axis: straight.
  const t = Math.tan(Math.PI / 8);
  if (ax < ay * t) return v;
  if (ay < ax * t) return h;
  return `${v}${h === "right" ? "Right" : "Left"}` as Side;
}

/** The two projected views of Standard 3 View: below or above the front view, then beside it. */
export const STANDARD3: Record<Projection, [Side, Side]> = { first: ["below", "right"], third: ["above", "right"] };

/** Sizes (model mm) of the three views' boxes: front, the vertical neighbour, the side one. */
export type Sizes3 = [[number, number], [number, number], [number, number]];

/** How much of the drawing area the views may take at most (the rest is space between them). */
const FILL = 0.75;

/** The largest ISO scale at which the three views fit the drawing area. */
export function autoScale(sheet: Sheet, sizes: Sizes3): [number, number] {
  const [x0, y0, x1, y1] = drawingArea(sheet);
  const [f, v, s] = sizes;
  const w = Math.max(f[0], v[0]) + s[0];
  const h = Math.max(f[1], s[1]) + v[1];
  for (const sc of SCALES) {
    const k = sc[0] / sc[1];
    if (w * k <= FILL * (x1 - x0) && h * k <= FILL * (y1 - y0)) return sc;
  }
  return SCALES[SCALES.length - 1];
}

/** Centres of the three views at scale `k`, spread evenly over the drawing area. */
export function place3(sheet: Sheet, sizes: Sizes3, k: number): [[number, number], [number, number], [number, number]] {
  const [x0, y0, x1, y1] = drawingArea(sheet);
  const [f, v, s] = sizes.map(([a, b]) => [a * k, b * k]);
  const col1 = Math.max(f[0], v[0]);
  const col2 = s[0];
  const rowMain = Math.max(f[1], s[1]);
  const rowOther = v[1];
  const gx = Math.max(0, (x1 - x0 - col1 - col2) / 3);
  const gy = Math.max(0, (y1 - y0 - rowMain - rowOther) / 3);
  const cx1 = x0 + gx + col1 / 2;
  const cx2 = x0 + 2 * gx + col1 + col2 / 2;
  // First angle: the main row on top, the top view below; third angle: the other way round.
  const above = sheet.projection === "third";
  const yMain = above ? y0 + gy + rowMain / 2 : y1 - gy - rowMain / 2;
  const yOther = above ? y1 - gy - rowOther / 2 : y0 + gy + rowOther / 2;
  return [
    [cx1, yMain],
    [cx1, yOther],
    [cx2, yMain],
  ];
}
