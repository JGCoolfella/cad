/**
 * A sheet as a display list (OVERHAUL_PLAN H2a): lines, arcs, polylines and text in sheet
 * millimetres, each with a pen (line type and weight). The sheet view (`SheetView.tsx`)
 * draws it on a canvas; printing and the PDF and DXF writers (H2e) read the same list.
 *
 * A view's pieces come from the engine in model millimetres on the view's plane; they are
 * scaled and moved so the centre of the view's box lands on `view.at`. The view's display
 * style decides what is drawn: hidden lines removed drops hidden pieces, hidden lines
 * visible draws them dashed where nothing else is drawn on them (`overlap.ts`), wireframe
 * draws them as visible ones. Tangent edges follow the view's setting (visible, with their
 * own font, or removed); seams are never drawn.
 */
import { hiddenParts } from "./overlap";
import type { DrawingView, Sheet, TangentEdges, ViewGeometry, ViewStyle } from "./types";
import { pieceClass, pieceVisible } from "./types";

export type Pen = "visible" | "hidden" | "tangent" | "chain" | "border" | "thin" | "text";

export type Prim =
  | { k: "line"; a: [number, number]; b: [number, number]; pen: Pen; view?: string }
  | { k: "arc"; c: [number, number]; r: number; a0: number; a1: number; pen: Pen; view?: string }
  | { k: "poly"; pts: number[]; pen: Pen; view?: string }
  | { k: "text"; at: [number, number]; text: string; size: number; align: "left" | "center" | "right"; pen: Pen; bold?: boolean };

/** Line weights (mm) and dash patterns (mm, scaled with the sheet), ISO 128 style. */
export const PENS: Record<Pen, { width: number; dash: number[] }> = {
  visible: { width: 0.35, dash: [] },
  hidden: { width: 0.25, dash: [3, 1.5] },
  tangent: { width: 0.18, dash: [] },
  // Tangent edges drawn "with font": a thin chain line (long dash, gap, dot, gap).
  chain: { width: 0.18, dash: [6, 1.5, 0.5, 1.5] },
  border: { width: 0.5, dash: [] },
  thin: { width: 0.18, dash: [] },
  text: { width: 0.25, dash: [] },
};

export const ratio = (s: [number, number]) => s[0] / s[1];

/** The scale a view is drawn at: its own, its parent's (a projected view), else the sheet's. */
export function scaleOf(sheet: Sheet, view: DrawingView): [number, number] {
  let v: DrawingView | undefined = view;
  for (let i = 0; i < 64 && v; i++) {
    if (v.scale) return v.scale;
    if (v.type !== "projected" || v.sheetScale) break;
    const parent: string = v.parent;
    v = sheet.views.find((x) => x.id === parent);
  }
  return sheet.scale;
}
export const viewScale = (sheet: Sheet, v: DrawingView) => ratio(scaleOf(sheet, v));

/** The view's box on the sheet: [x0, y0, x1, y1], or null before its geometry is known. */
export function viewBox(sheet: Sheet, v: DrawingView, g: ViewGeometry | undefined): [number, number, number, number] | null {
  const b = g?.bounds;
  if (!b) return null;
  const s = viewScale(sheet, v);
  const hw = ((b[2] - b[0]) * s) / 2;
  const hh = ((b[3] - b[1]) * s) / 2;
  return [v.at[0] - hw, v.at[1] - hh, v.at[0] + hw, v.at[1] + hh];
}

export interface StyleChoice {
  style: ViewStyle;
  tangent: TangentEdges;
}

/** Appends `view`'s pieces to `out` as `style` shows them. */
export function viewPrims(sheet: Sheet, view: DrawingView, g: ViewGeometry, how: StyleChoice, out: Prim[]) {
  const b = g.bounds;
  if (!b || !g.kind || !g.curve || !g.ends || !g.pts) return;
  const s = viewScale(sheet, view);
  const cx = (b[0] + b[2]) / 2;
  const cy = (b[1] + b[3]) / 2;
  const X = (u: number) => view.at[0] + (u - cx) * s;
  const Y = (v: number) => view.at[1] + (v - cy) * s;
  const covered = how.style === "hiddenLinesVisible" ? hiddenParts(g, how.tangent !== "removed") : null;
  let start = 0;
  for (let i = 0; i < g.n; i++) {
    const k = g.kind[i];
    const end = g.ends[i];
    const from = start;
    start = end;
    const cls = pieceClass(k);
    if (cls === 2) continue; // seams are not edges of the drawing
    const visible = pieceVisible(k);
    let pen: Pen;
    // Shaded styles are drawn as hidden lines removed until they have their images (H2b2).
    if (!visible && how.style !== "hiddenLinesVisible" && how.style !== "wireframe") continue;
    if (!visible && how.style !== "wireframe") pen = "hidden";
    else if (cls === 1) {
      if (how.tangent === "removed") continue;
      pen = how.tangent === "withFont" ? "chain" : "tangent";
    } else pen = "visible";
    for (const c of (pen === "hidden" && covered?.get(i)) || [g.curve.subarray(6 * i, 6 * i + 6)]) {
      if (c[0] === 0) out.push({ k: "line", a: [X(c[1]), Y(c[2])], b: [X(c[3]), Y(c[4])], pen, view: view.id });
      else if (c[0] === 1) out.push({ k: "arc", c: [X(c[1]), Y(c[2])], r: c[3] * s, a0: c[4], a1: c[5], pen, view: view.id });
      else {
        const pts: number[] = [];
        for (let p = from; p < end; p++) pts.push(X(g.pts[2 * p]), Y(g.pts[2 * p + 1]));
        out.push({ k: "poly", pts, pen, view: view.id });
      }
    }
  }
}
