/**
 * Drawings (OVERHAUL_PLAN H2a) without the engine: view directions, Standard 3 View's
 * layout and scale, the display list, the sheet format, and the session's editing (moving
 * aligned views, deleting, the type of projection, undo), with `drw_views` answered here.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { App } from "../app/app";
import type { Vec3 } from "../core/types";
import { STANDARD, modelOf, orientationOf, projected, up, viewDir } from "./orient";
import { autoScale, place3, STANDARD3 } from "./layout";
import { defaultSheet, drawingArea, formatPrims, scaleLabel, titleBlock } from "./sheets";
import { viewBox, viewPrims, type Prim } from "./display";
import type { DrawingDocument, Sheet, ViewGeometry } from "./types";

// `drw_views` answered from `answers`: per view id, a box and its pieces.
const answers: Record<string, { bounds: [number, number, number, number] }> = {};
const calls: { views: { id: string; dir: Vec3; x: Vec3 }[] }[] = [];
vi.mock("../native/tauri", () => ({
  invoke: vi.fn(async (cmd: string, args: { views: { id: string; dir: Vec3; x: Vec3 }[] }) => {
    if (cmd !== "drw_views") throw new Error(`unexpected ${cmd}`);
    calls.push(args);
    return packViews(args.views.map((v) => ({ id: v.id, bounds: answers[v.id]?.bounds ?? [0, 0, 20, 10] })));
  }),
}));

const { DrawingSession, newDrawing } = await import("./session");

/** A `drw_views` reply (`OCR1`) whose views are each one visible line along the box's bottom. */
function packViews(views: { id: string; bounds: [number, number, number, number] }[]): ArrayBuffer {
  const arrays: number[][] = [];
  const out = views.map((v) => {
    const at = (vals: number[], t: "u32" | "f64") => {
      arrays.push(vals);
      return { $t: t, k: arrays.length - 1 };
    };
    const [x0, y0, x1] = v.bounds;
    return { id: v.id, n: 1, bounds: v.bounds, length: x1 - x0, kind: at([4 | (1 << 3)], "u32"), src: at([0], "u32"), item: at([0], "u32"), ends: at([2], "u32"), curve: at([0, x0, y0, x1, y0, 0], "f64"), pts: at([x0, y0, x1, y0], "f64") };
  });
  // Lay the arrays out (f64 aligned to 8) and write the header.
  const parts: { bytes: Uint8Array; t: string }[] = [];
  let off = 0;
  const refs = new Map<number, number>();
  arrays.forEach((vals, k) => {
    const t = out.some((v) => Object.values(v).some((x) => typeof x === "object" && x && "k" in x && x.k === k && x.$t === "f64")) ? "f64" : "u32";
    if (t === "f64" && off % 8) {
      parts.push({ bytes: new Uint8Array(8 - (off % 8)), t: "pad" });
      off += 8 - (off % 8);
    }
    refs.set(k, off);
    const b = t === "f64" ? new Uint8Array(new Float64Array(vals).buffer) : new Uint8Array(new Uint32Array(vals).buffer);
    parts.push({ bytes: b, t });
    off += b.length;
  });
  const header = JSON.stringify(
    { views: out, models: {}, timeMs: 1 },
    (_k, x) => (x && typeof x === "object" && "$t" in x ? { $b: refs.get(x.k), n: arrays[x.k].length, t: x.$t } : x),
  );
  let text = new TextEncoder().encode(header);
  const padded = new Uint8Array(Math.ceil(text.length / 8) * 8).fill(32);
  padded.set(text);
  text = padded;
  const buf = new Uint8Array(8 + text.length + off);
  buf.set(new TextEncoder().encode("OCR1"), 0);
  new DataView(buf.buffer).setUint32(4, text.length, true);
  buf.set(text, 8);
  let at = 8 + text.length;
  for (const p of parts) (buf.set(p.bytes, at), (at += p.bytes.length));
  return buf.buffer;
}

function fakeApp(opts: Record<string, unknown> = {}) {
  const app = { dirty: false, kernel: {}, messages: [] as string[], changed() {}, flash(t: string) { app.messages.push(t); }, opt: (k: string) => opts[k] };
  return app as unknown as App & { messages: string[] };
}

const fixture = (): DrawingDocument => JSON.parse(readFileSync(new URL("../../crates/oc-doc/tests/fixtures/drawing-v1.ocdrw.json", import.meta.url), "utf8"));
const near = (a: number[], b: number[]) => a.every((x, i) => Math.abs(x - b[i]) < 1e-9);

describe("view directions", () => {
  it("standard views look along the model axes with y up", () => {
    expect(up(STANDARD.front)).toEqual([0, 1, 0]);
    expect(near(up(STANDARD.top), [0, 0, -1])).toBe(true);
    expect(near(up(STANDARD.right), [0, 1, 0])).toBe(true);
    expect(near(up(STANDARD.left), [0, 1, 0])).toBe(true);
    expect(up(STANDARD.isometric)[1]).toBeGreaterThan(0.8);
    for (const v of Object.values(STANDARD)) expect(Math.abs(v.dir[0] * v.x[0] + v.dir[1] * v.x[1] + v.dir[2] * v.x[2])).toBeLessThan(1e-15);
  });

  it("third angle shows each side's own view; first angle the opposite one", () => {
    expect(orientationOf(projected(STANDARD.front, "above", "third"))).toBe("top");
    expect(orientationOf(projected(STANDARD.front, "right", "third"))).toBe("right");
    expect(orientationOf(projected(STANDARD.front, "below", "first"))).toBe("top");
    expect(orientationOf(projected(STANDARD.front, "right", "first"))).toBe("left");
    expect(orientationOf(projected(STANDARD.front, "above", "first"))).toBe("bottom");
    expect(orientationOf(projected(STANDARD.front, "left", "third"))).toBe("left");
    // Projected from a projected view: the back view, two quarter turns from the front.
    expect(orientationOf(projected(projected(STANDARD.front, "right", "third"), "right", "third"))).toBe("back");
  });

  it("the fixture's views are the front, top and left views of its part (first angle)", () => {
    const d = fixture();
    const [v1, v2, v3] = d.sheets[0].views;
    expect(orientationOf(viewDir(d, v1, "first")!)).toBe("front");
    expect(orientationOf(viewDir(d, v2, "first")!)).toBe("top");
    expect(orientationOf(viewDir(d, v3, "first")!)).toBe("left");
    expect([v1, v2, v3].map((v) => modelOf(d, v))).toEqual(["m1", "m1", "m1"]);
  });
});

describe("sheets and layout", () => {
  const sheet = (standard = "ISO"): Sheet => ({ id: "s1", name: "Sheet1", scale: [1, 1], views: [], ...defaultSheet(standard) });

  it("a drafting standard gives the sheet, projection and format", () => {
    expect(defaultSheet("ISO")).toMatchObject({ size: { name: "A3 (ISO)", width: 420, height: 297 }, projection: "first", format: "iso" });
    expect(defaultSheet("ANSI")).toMatchObject({ size: { width: 431.8 }, projection: "third", format: "ansi" });
    expect(scaleLabel([1, 2])).toBe("1:2");
  });

  it("the title block sits in the lower right corner inside the border, under the drawing area", () => {
    const s = sheet();
    const tb = titleBlock(s)!;
    expect(tb[2]).toBe(410);
    expect(tb[1]).toBe(10);
    expect(drawingArea(s)).toEqual([20, tb[3], 410, 287]);
    const prims = formatPrims(s, { title: "block-hole", number: "Draw1" });
    expect(prims.some((p) => p.k === "text" && p.text === "block-hole")).toBe(true);
    expect(prims.some((p) => p.k === "text" && p.text === "1:1")).toBe(true);
    // Everything on the paper.
    for (const p of prims) if (p.k === "line") for (const q of [p.a, p.b]) expect(q[0] >= 0 && q[0] <= 420 && q[1] >= 0 && q[1] <= 297).toBe(true);
    // The projection symbol: the end view right of the side view in first angle, left in third.
    const circleX = (pr: Prim[]) => (pr.find((p) => p.k === "arc") as Extract<Prim, { k: "arc" }>).c[0];
    expect(circleX(formatPrims(s, { title: "", number: "" }))).toBeGreaterThan(circleX(formatPrims({ ...s, projection: "third" }, { title: "", number: "" })));
    expect(formatPrims({ ...s, format: undefined }, { title: "", number: "" })).toEqual([]);
  });

  it("Standard 3 View is scaled to fit and spread over the sheet, aligned", () => {
    const s = sheet();
    // block-hole: 20 x 10 x 5.
    const small: [[number, number], [number, number], [number, number]] = [
      [20, 10],
      [20, 5],
      [5, 10],
    ];
    expect(autoScale(s, small)).toEqual([10, 1]);
    expect(autoScale(s, [[400, 300], [400, 200], [200, 300]])).toEqual([1, 5]);
    const [f, t, side] = place3(s, small, 1);
    expect(f[0]).toBeCloseTo(t[0], 12);
    expect(f[1]).toBeCloseTo(side[1], 12);
    expect(t[1]).toBeLessThan(f[1]); // first angle: the top view below
    expect(side[0]).toBeGreaterThan(f[0]);
    const [f3, t3] = place3({ ...s, projection: "third" }, small, 1);
    expect(t3[1]).toBeGreaterThan(f3[1]); // third angle: above
    expect(STANDARD3.third).toEqual(["above", "right"]);
  });
});

describe("display list", () => {
  const sheet: Sheet = { id: "s1", name: "Sheet1", size: { name: "A3", width: 420, height: 297 }, scale: [2, 1], projection: "first", views: [] };
  const view = { id: "v1", name: "Drawing View1", type: "model" as const, model: "m1", orientation: "front" as const, at: [100, 100] as [number, number] };
  // Pieces: a visible sharp line, a hidden line, a tangent arc, a seam, a silhouette polyline.
  const g: ViewGeometry = {
    id: "v1",
    n: 5,
    bounds: [0, 0, 20, 10],
    kind: new Uint32Array([4 | 8, 8, 1 | 4 | 8, 2 | 8, 3 | 4 | 16]),
    src: new Uint32Array(5),
    item: new Uint32Array(5),
    ends: new Uint32Array([2, 4, 6, 8, 11]),
    curve: new Float64Array([0, 0, 0, 20, 0, 0, 0, 0, 10, 20, 10, 0, 1, 10, 5, 2, 0, Math.PI, 0, 5, 0, 5, 10, 0, 2, 0, 0, 0, 0, 0]),
    pts: new Float64Array([0, 0, 20, 0, 0, 10, 20, 10, 12, 5, 8, 5, 5, 0, 5, 10, 1, 1, 2, 2, 3, 1]),
  };

  it("places a view's pieces by the centre of its box at its scale", () => {
    expect(viewBox(sheet, view, g)).toEqual([80, 90, 120, 110]);
    const out: Prim[] = [];
    viewPrims(sheet, view, g, { style: "hiddenLinesRemoved", tangent: "visible" }, out);
    // Hidden removed, seam never drawn: the line, the tangent arc, the silhouette.
    expect(out.map((p) => [p.k, p.pen])).toEqual([
      ["line", "visible"],
      ["arc", "tangent"],
      ["poly", "visible"],
    ]);
    expect(out[0]).toMatchObject({ a: [80, 90], b: [120, 90] });
    expect(out[1]).toMatchObject({ c: [100, 100], r: 4 });
    expect((out[2] as Extract<Prim, { k: "poly" }>).pts).toEqual([82, 92, 84, 94, 86, 92]);
  });

  it("follows the view's display style and tangent edges", () => {
    const pens = (style: "hiddenLinesVisible" | "wireframe", tangent: "withFont" | "removed") => {
      const out: Prim[] = [];
      viewPrims(sheet, view, g, { style, tangent }, out);
      return out.map((p) => p.pen);
    };
    expect(pens("hiddenLinesVisible", "withFont")).toEqual(["visible", "hidden", "chain", "visible"]);
    expect(pens("wireframe", "removed")).toEqual(["visible", "visible", "visible"]);
  });
});

describe("the drawing session", () => {
  async function standard3(projection: "first" | "third" = "first") {
    const app = fakeApp({ "drawings.autoScale": true });
    const doc = newDrawing(1, projection === "first" ? "ISO" : "ANSI");
    const s = new DrawingSession(app, doc, null);
    answers.v1 = { bounds: [0, 0, 20, 10] };
    answers.v2 = { bounds: [0, -5, 20, 0] };
    answers.v3 = { bounds: [0, 0, 5, 10] };
    calls.length = 0;
    expect(await s.standard3View("C:/work/block-hole.ocpart")).toBe(true);
    return { app, s };
  }

  it("Standard 3 View asks for the three directions once and places the views", async () => {
    const { app, s } = await standard3();
    expect(calls).toHaveLength(1);
    expect(calls[0].views.map((v) => orientationOf(v))).toEqual(["front", "top", "left"]);
    const sh = s.sheet();
    expect(sh.scale).toEqual([10, 1]);
    expect(sh.views.map((v) => v.name)).toEqual(["Drawing View1", "Drawing View2", "Drawing View3"]);
    const [f, t, side] = sh.views;
    expect(f.at[0]).toBeCloseTo(t.at[0], 9);
    expect(f.at[1]).toBeCloseTo(side.at[1], 9);
    expect(s.doc.models).toEqual([{ id: "m1", kind: "part", path: "C:/work/block-hole.ocpart", absPath: "C:/work/block-hole.ocpart", config: "Default" }]);
    expect(app.dirty).toBe(true);
    // The display list: the format and one line per view.
    expect(s.prims().filter((p) => p.k === "line" && p.pen === "visible")).toHaveLength(3);
    // One undo step removes all three.
    s.undo();
    expect(s.sheet().views).toHaveLength(0);
    s.redo();
    expect(s.sheet().views).toHaveLength(3);
  });

  it("projected views stay aligned when dragged; their parent takes them along", async () => {
    const { s } = await standard3();
    const [f, t, side] = s.sheet().views.map((v) => v.id);
    const at = (id: string) => [...s.view(id)!.at];
    const [f0, t0, s0] = [at(f), at(t), at(side)];
    s.moveView(t, [t0[0] + 30, t0[1] - 10]);
    expect(at(t)).toEqual([t0[0], t0[1] - 10]); // only vertically
    s.moveView(f, [f0[0] + 5, f0[1] + 7]);
    expect(at(t)).toEqual([t0[0] + 5, t0[1] - 3]);
    expect(at(side)).toEqual([s0[0] + 5, s0[1] + 7]);
    expect(s.viewAt(s.view(side)!.at)).toBe(side);
  });

  it("deleting a view deletes the views projected from it, and an unused model", async () => {
    const { s } = await standard3();
    const [f, t] = s.sheet().views.map((v) => v.id);
    s.deleteViews([t]);
    expect(s.sheet().views).toHaveLength(2);
    s.deleteViews([f]);
    expect(s.sheet().views).toHaveLength(0);
    expect(s.doc.models).toHaveLength(0);
    calls.length = 0;
    s.undo();
    expect(s.sheet().views).toHaveLength(2);
    // The views' results come back at once, without asking the engine again.
    expect(s.sheet().views.every((v) => s.geometry.has(v.id))).toBe(true);
    s.undo();
    expect(s.sheet().views.every((v) => s.geometry.has(v.id))).toBe(true);
    await Promise.resolve();
    expect(calls).toHaveLength(0);
  });

  it("a new type of projection moves projected views to the other side, keeping what they show", async () => {
    const { s } = await standard3("first");
    const [f, t, side] = s.sheet().views;
    const off = (v: typeof t) => [v.at[0] - f.at[0], v.at[1] - f.at[1]];
    const [ot, os] = [off(t), off(side)];
    const before = [t, side].map((v) => orientationOf(s.dirOf(v)!));
    s.setSheet({ projection: "third" });
    const sh = s.sheet();
    const [t2, s2] = [sh.views[1], sh.views[2]];
    expect([t2.type === "projected" && t2.side, s2.type === "projected" && s2.side]).toEqual(["above", "left"]);
    expect(near(off(t2), [ot[0], -ot[1]])).toBe(true);
    expect(near(off(s2), [-os[0], os[1]])).toBe(true);
    expect([t2, s2].map((v) => orientationOf(s.dirOf(v)!))).toEqual(before);
  });
});
