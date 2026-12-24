/**
 * Sheet sizes, sheet formats and scales (OVERHAUL_PLAN H2a).
 *
 * Sizes are the ISO 216 A series and the ANSI Y14.1 sizes, in millimetres. A sheet format
 * is a border and a title block, drawn as display-list primitives: `iso` (a 20 mm filing
 * margin on the left, 10 mm elsewhere, ISO 5457) and `ansi` (12.7 mm all round). The title
 * block is OpenCAD's own layout (ISO 7200 fields: title, drawing number, drawn, date,
 * scale, projection symbol, sheet). Scales are the ISO 5455 preferred ones.
 */
import type { Prim } from "./display";
import type { Projection, Sheet, SheetSize } from "./types";

export const SHEET_SIZES: SheetSize[] = [
  { name: "A4 (ISO)", width: 297, height: 210 },
  { name: "A4 (ISO) Portrait", width: 210, height: 297 },
  { name: "A3 (ISO)", width: 420, height: 297 },
  { name: "A2 (ISO)", width: 594, height: 420 },
  { name: "A1 (ISO)", width: 841, height: 594 },
  { name: "A0 (ISO)", width: 1189, height: 841 },
  { name: "A (ANSI) Landscape", width: 279.4, height: 215.9 },
  { name: "A (ANSI) Portrait", width: 215.9, height: 279.4 },
  { name: "B (ANSI) Landscape", width: 431.8, height: 279.4 },
  { name: "C (ANSI) Landscape", width: 558.8, height: 431.8 },
  { name: "D (ANSI) Landscape", width: 863.6, height: 558.8 },
  { name: "E (ANSI) Landscape", width: 1117.6, height: 863.6 },
];

/** The sheet a new drawing starts with, by drafting standard (🔍 Options > Drawings: default sheet). */
export function defaultSheet(standard: string): { size: SheetSize; projection: Projection; format: string } {
  const ansi = standard === "ANSI";
  return {
    size: ansi ? SHEET_SIZES.find((s) => s.name.startsWith("B (ANSI)"))! : SHEET_SIZES.find((s) => s.name === "A3 (ISO)")!,
    projection: projectionOf(standard),
    format: ansi ? "ansi" : "iso",
  };
}

/** The type of projection a drafting standard uses: third angle for ANSI, first for the others (🔍). */
export const projectionOf = (standard: string): Projection => (standard === "ANSI" ? "third" : "first");

/** ISO 5455 scales, largest first. */
export const SCALES: [number, number][] = [
  [50, 1],
  [20, 1],
  [10, 1],
  [5, 1],
  [2, 1],
  [1, 1],
  [1, 2],
  [1, 5],
  [1, 10],
  [1, 20],
  [1, 50],
  [1, 100],
  [1, 200],
  [1, 500],
  [1, 1000],
];

export const scaleLabel = (s: [number, number]) => `${fmt(s[0])}:${fmt(s[1])}`;
const fmt = (x: number) => String(Math.round(x * 1000) / 1000);

/** Margins of a format: left, bottom, right, top (mm). */
function margins(format: string | undefined): [number, number, number, number] {
  if (format === "iso") return [20, 10, 10, 10];
  if (format === "ansi") return [12.7, 12.7, 12.7, 12.7];
  return [10, 10, 10, 10];
}

export const TITLE_W = 180;
export const TITLE_H = 36;

/** The title block's box [x0, y0, x1, y1], or null without a format. */
export function titleBlock(sheet: Sheet): [number, number, number, number] | null {
  if (!sheet.format) return null;
  const [, b, r] = margins(sheet.format);
  const x1 = sheet.size.width - r;
  const w = Math.min(TITLE_W, x1 - margins(sheet.format)[0]);
  return [x1 - w, b, x1, b + TITLE_H];
}

/** Where views go: inside the border, above the title block. */
export function drawingArea(sheet: Sheet): [number, number, number, number] {
  const [l, b, r, t] = margins(sheet.format);
  const tb = titleBlock(sheet);
  return [l, tb ? tb[3] : b, sheet.size.width - r, sheet.size.height - t];
}

export interface TitleValues {
  title: string;
  number: string;
  drawn?: string;
  date?: string;
  sheet?: string;
}

/** The sheet format's primitives: the border and the title block with its values. */
export function formatPrims(sheet: Sheet, v: TitleValues): Prim[] {
  if (!sheet.format) return [];
  const out: Prim[] = [];
  const [l, b, r, t] = margins(sheet.format);
  const W = sheet.size.width;
  const H = sheet.size.height;
  const rect = (x0: number, y0: number, x1: number, y1: number, pen: Prim["pen"]) => {
    out.push({ k: "line", a: [x0, y0], b: [x1, y0], pen }, { k: "line", a: [x1, y0], b: [x1, y1], pen }, { k: "line", a: [x1, y1], b: [x0, y1], pen }, { k: "line", a: [x0, y1], b: [x0, y0], pen });
  };
  rect(l, b, W - r, H - t, "border");
  // Centring marks at the middle of each side (ISO 5457).
  out.push({ k: "line", a: [W / 2, 0], b: [W / 2, b], pen: "border" }, { k: "line", a: [W / 2, H], b: [W / 2, H - t], pen: "border" }, { k: "line", a: [0, H / 2], b: [l, H / 2], pen: "border" }, { k: "line", a: [W, H / 2], b: [W - r, H / 2], pen: "border" });
  const tb = titleBlock(sheet)!;
  const [x0, y0, x1, y1] = tb;
  rect(x0, y0, x1, y1, "border");
  const mid = y0 + TITLE_H / 2;
  out.push({ k: "line", a: [x0, mid], b: [x1, mid], pen: "thin" });
  const w = x1 - x0;
  // Upper row: the title, the drawing number. Lower row: drawn, date, scale, projection, sheet.
  const split = x0 + w * 0.68;
  out.push({ k: "line", a: [split, mid], b: [split, y1], pen: "thin" });
  const cells = [0, 0.2, 0.4, 0.58, 0.8, 1].map((f) => x0 + w * f);
  for (const x of cells.slice(1, -1)) out.push({ k: "line", a: [x, y0], b: [x, mid], pen: "thin" });
  const label = (x: number, y: number, text: string) => out.push({ k: "text", at: [x + 1.2, y - 3], text, size: 1.8, align: "left", pen: "text" });
  const value = (x: number, y: number, text: string, size = 3.5) => out.push({ k: "text", at: [x, y], text, size, align: "center", pen: "text" });
  label(x0, y1, "TITLE");
  value((x0 + split) / 2, mid + 4, v.title, 5);
  label(split, y1, "DWG. NO.");
  value((split + x1) / 2, mid + 4, v.number, 3.5);
  const lower: [string, string][] = [
    ["DRAWN", v.drawn ?? ""],
    ["DATE", v.date ?? ""],
    ["SCALE", scaleLabel(sheet.scale)],
    ["PROJECTION", ""],
    ["SHEET", v.sheet ?? "1 OF 1"],
  ];
  lower.forEach(([l, val], i) => {
    label(cells[i], mid, l);
    if (val) value((cells[i] + cells[i + 1]) / 2, y0 + 4, val);
  });
  projectionSymbol(out, [(cells[3] + cells[4]) / 2, y0 + 7], sheet.projection);
  return out;
}

/**
 * The projection symbol (ISO 5456-2): a truncated cone seen from the side and from its end.
 * First angle: the end view to the right of the side view; third angle: to the left.
 */
function projectionSymbol(out: Prim[], at: [number, number], p: Projection) {
  const h = 3.2; // half the large diameter
  const hs = 1.6; // half the small diameter
  const L = 6;
  const gap = 2.5;
  const total = L + gap + 2 * h;
  const left = at[0] - total / 2;
  // The side view: small end left in first angle (looking at the large end from the left).
  const sideX = p === "first" ? left : left + 2 * h + gap;
  const circleX = p === "first" ? left + L + gap + h : left + h;
  const [y] = [at[1]];
  const small = p === "first" ? sideX : sideX + L;
  const large = p === "first" ? sideX + L : sideX;
  out.push(
    { k: "line", a: [small, y - hs], b: [large, y - h], pen: "thin" },
    { k: "line", a: [large, y - h], b: [large, y + h], pen: "thin" },
    { k: "line", a: [large, y + h], b: [small, y + hs], pen: "thin" },
    { k: "line", a: [small, y + hs], b: [small, y - hs], pen: "thin" },
    { k: "arc", c: [circleX, y], r: h, a0: 0, a1: 2 * Math.PI, pen: "thin" },
    { k: "arc", c: [circleX, y], r: hs, a0: 0, a1: 2 * Math.PI, pen: "thin" },
  );
}
