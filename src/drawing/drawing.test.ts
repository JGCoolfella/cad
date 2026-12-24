/**
 * Drawings (OVERHAUL_PLAN H2a) without the engine: view directions, Standard 3 View's
 * layout and scale, the display list, the sheet format, and the session's editing (moving
 * aligned views, deleting, the type of projection, undo), with `drw_views` answered here.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { App } from "../app/app";
import type { Vec3 } from "../core/types";
import { isDiagonal, STANDARD, modelOf, orientationOf, projected, up, viewDir } from "./orient";
import { autoScale, place3, sideAt, STANDARD3 } from "./layout";
import { defaultSheet, drawingArea, formatPrims, scaleLabel, titleBlock } from "./sheets";
import { scaleOf, viewBox, viewPrims, type Prim } from "./display";
import type { DrawingDocument, Sheet, Side, ViewGeometry } from "./types";

// `drw_views` answered from `answers`: per view id, a box and its pieces.
const answers: Record<string, { bounds: [number, number, number, number] }> = {};
type Args = { views: { id: string; dir: Vec3; x: Vec3; have?: string }[]; doc: DrawingDocument; update?: boolean };
const calls: Args[] = [];
/** The model's content: views whose `have` names it are confirmed. */
let revision = "r1";
let outdated = false;
vi.mock("../native/tauri", () => ({
  invoke: vi.fn(async (cmd: string, args: Args) => {
    if (cmd !== "drw_views") throw new Error(`unexpected ${cmd}`);
    calls.push(args);
    const key = (v: { dir: Vec3; x: Vec3 }) => `${revision}:${JSON.stringify([v.dir, v.x])}`;
    const models = Object.fromEntries(args.doc.models.map((m) => [m.id, { path: m.path, warning: null, errors: [], configs: ["Default", "Long"], box: [[0, 0, 0], [20, 10, 5]], outdated }]));
    return packViews(
      args.views.map((v) => ({ id: v.id, key: key(v), same: v.have === key(v), bounds: answers[v.id]?.bounds ?? [0, 0, 20, 10] })),
      models,
    );
  }),
}));

const { DrawingSession, newDrawing } = await import("./session");
const { ghostOf, place } = await import("./insert");

/** A `drw_views` reply (`OCR1`) whose views are each one visible line along the box's bottom. */
function packViews(views: { id: string; key: string; same: boolean; bounds: [number, number, number, number] }[], models: object): ArrayBuffer {
  const arrays: number[][] = [];
  const out = views.map((v) => {
    if (v.same) return { id: v.id, key: v.key, same: true };
    const at = (vals: number[], t: "u32" | "f64") => {
      arrays.push(vals);
      return { $t: t, k: arrays.length - 1 };
    };
    const [x0, y0, x1] = v.bounds;
    return { id: v.id, key: v.key, n: 1, bounds: v.bounds, length: x1 - x0, kind: at([4 | (1 << 3)], "u32"), src: at([0], "u32"), item: at([0], "u32"), ends: at([2], "u32"), curve: at([0, x0, y0, x1, y0, 0], "f64"), pts: at([x0, y0, x1, y0], "f64") };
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
    { views: out, models, timeMs: 1 },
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

/** `open`: the files of the other open parts and assemblies (M1). */
function fakeApp(opts: Record<string, unknown> = {}, open: string[] = []) {
  const app = { documents: { openModels: () => open }, dirty: false, kernel: {}, messages: [] as string[], changed() {}, flash(t: string) { app.messages.push(t); }, opt: (k: string) => opts[k], setOpt: (k: string, v: unknown) => void (opts[k] = v) };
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

describe("diagonal projections (H2b)", () => {
  it("are isometric views over the corner in third angle, the opposite one in first", () => {
    const d = projected(STANDARD.front, "aboveRight", "third");
    expect(orientationOf(d)).toBe("isometric");
    expect(near(projected(STANDARD.front, "belowLeft", "first").dir, d.dir)).toBe(true);
    for (const side of ["aboveLeft", "aboveRight", "belowLeft", "belowRight"] as Side[]) {
      expect(isDiagonal(side)).toBe(true);
      const v = projected(STANDARD.top, side, "first");
      expect(v.dir[0] * v.x[0] + v.dir[1] * v.x[1] + v.dir[2] * v.x[2]).toBeCloseTo(0, 12);
      // The parent's up stays up on the sheet.
      const u = up(v);
      const py = up(STANDARD.top);
      expect(u[0] * py[0] + u[1] * py[1] + u[2] * py[2]).toBeGreaterThan(0.8);
    }
  });

  it("the pointer's place around a view picks the side", () => {
    const at = (x: number, y: number) => sideAt([100, 100], [40, 20], [x, y]);
    expect([at(110, 160), at(130, 40), at(200, 105), at(10, 95)]).toEqual(["above", "below", "right", "left"]);
    expect([at(180, 180), at(20, 180), at(20, 20), at(180, 20)]).toEqual(["aboveRight", "aboveLeft", "belowLeft", "belowRight"]);
    // Just outside the box's width but nearly straight above.
    expect(at(145, 300)).toBe("above");
  });

  it("the version 2 fixture reads the same here", () => {
    const d: DrawingDocument = JSON.parse(readFileSync(new URL("../../crates/oc-doc/tests/fixtures/drawing-v2.ocdrw.json", import.meta.url), "utf8"));
    const [v1, v2] = d.sheets[0].views;
    expect(orientationOf(viewDir(d, v2, "third")!)).toBe("isometric");
    expect([scaleOf(d.sheets[0], v1), scaleOf(d.sheets[0], v2), scaleOf(d.sheets[1], d.sheets[1].views[0])]).toEqual([[1, 2], [1, 2], [1, 5]]);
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
    const pens = (style: "hiddenLinesVisible" | "wireframe" | "shadedWithEdges", tangent: "visible" | "withFont" | "removed") => {
      const out: Prim[] = [];
      viewPrims(sheet, view, g, { style, tangent }, out);
      return out.map((p) => p.pen);
    };
    expect(pens("hiddenLinesVisible", "withFont")).toEqual(["visible", "hidden", "chain", "visible"]);
    expect(pens("shadedWithEdges", "visible")).toEqual(["visible", "tangent", "visible"]);
    expect(pens("wireframe", "removed")).toEqual(["visible", "visible", "visible"]);
  });

  it("draws hidden lines only where no other line is", () => {
    // A visible line and half circle; hidden: the same line, a longer one, the whole circle.
    const over: ViewGeometry = {
      ...g,
      kind: new Uint32Array([4 | 8, 4 | 8, 8, 8, 8]),
      ends: new Uint32Array([2, 4, 6, 8, 10]),
      curve: new Float64Array([0, 5, 0, 15, 0, 0, 1, 10, 5, 2, 0, Math.PI, 0, 15, 0, 5, 0, 0, 0, 0, 0, 20, 0, 0, 1, 10, 5, 2, 0, 2 * Math.PI]),
      pts: new Float64Array(20),
    };
    const drawn = (style: "hiddenLinesVisible" | "wireframe") => {
      const out: Prim[] = [];
      viewPrims(sheet, view, over, { style, tangent: "visible" }, out);
      return out;
    };
    expect(drawn("hiddenLinesVisible")).toEqual([
      { k: "line", a: [90, 90], b: [110, 90], pen: "visible", view: "v1" },
      { k: "arc", c: [100, 100], r: 4, a0: 0, a1: Math.PI, pen: "visible", view: "v1" },
      { k: "line", a: [80, 90], b: [90, 90], pen: "hidden", view: "v1" },
      { k: "line", a: [110, 90], b: [120, 90], pen: "hidden", view: "v1" },
      { k: "arc", c: [100, 100], r: 4, a0: Math.PI, a1: 2 * Math.PI, pen: "hidden", view: "v1" },
    ]);
    expect(drawn("wireframe")).toHaveLength(5);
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

  /** A new drawing with Model View's second page on a part. */
  async function modelView(file = "C:/work/block-hole.ocpart") {
    for (const k of Object.keys(answers)) delete answers[k];
    revision = "r1";
    outdated = false;
    const app = fakeApp({ "drawings.autoScale": true });
    const s = new DrawingSession(app, newDrawing(1), null);
    s.openModelView([file]);
    if (s.pm?.kind !== "modelView") throw new Error("no Model View");
    s.pm.step = "view";
    s.pointer = [150, 200];
    calls.length = 0;
    expect(ghostOf(s)!.g).toBeUndefined();
    await vi.waitFor(() => expect(ghostOf(s)!.g?.bounds).toBeTruthy());
    return { app, s };
  }

  it("a new view is offered the drawing's files, then the other open documents, each once", async () => {
    const app = fakeApp({ "drawings.autoScale": true }, ["C:/work/hinge.ocasm", "C:/work/block-hole.ocpart", "C:/work/pin.ocpart"]);
    const s = new DrawingSession(app, newDrawing(1), null);
    // New Drawing puts the document it was started from first.
    expect(s.offered(["C:\\work\\pin.ocpart"])).toEqual(["C:/work/pin.ocpart", "C:/work/hinge.ocasm", "C:/work/block-hole.ocpart"]);
    s.doc.models.push({ id: "m1", kind: "part", path: "block-hole.ocpart", absPath: "C:\\work\\block-hole.ocpart", config: "Default" });
    s.openModelView();
    expect(s.pm).toMatchObject({ files: ["C:/work/block-hole.ocpart", "C:/work/hinge.ocasm", "C:/work/pin.ocpart"], chosen: "C:/work/block-hole.ocpart" });
    // The View Palette fills itself with what the drawing shows only.
    expect(s.modelFiles()).toEqual(["C:/work/block-hole.ocpart"]);
  });

  it("Model View: the view follows the pointer, a click places it and goes on with Projected View", async () => {
    const { s } = await modelView();
    expect(ghostOf(s)).toMatchObject({ orientation: "front", at: [150, 200], scale: [10, 1] });
    const id = place(s)!;
    await s.compute();
    // The preview served: one request in all.
    expect(calls).toHaveLength(1);
    expect(s.sheet().scale).toEqual([10, 1]);
    expect(s.view(id)).toMatchObject({ type: "model", orientation: "front", at: [150, 200], name: "Drawing View1", style: "hiddenLinesRemoved" });
    expect(s.pm).toMatchObject({ kind: "projected", parent: id });
    // Below the front view: aligned with it, the top view in first angle.
    s.pointer = [170, 60];
    await vi.waitFor(() => expect(ghostOf(s)!.g?.bounds).toBeTruthy());
    expect(ghostOf(s)).toMatchObject({ side: "below", at: [150, 60] });
    const top = place(s)!;
    expect(orientationOf(s.dirOf(s.view(top)!)!)).toBe("top");
    // Over a corner: an isometric view, free of alignment; it moves with its parent only.
    s.pointer = [320, 90];
    await vi.waitFor(() => expect(ghostOf(s)!.g?.bounds).toBeTruthy());
    const iso = place(s)!;
    expect(s.view(iso)).toMatchObject({ side: "belowRight", at: [320, 90] });
    s.moveView(iso, [330, 120]);
    expect(s.view(iso)!.at).toEqual([330, 120]);
    expect(s.pm).toMatchObject({ placed: [top, iso] });
    s.closePM();
    // Each view is an undo step.
    s.undo();
    s.undo();
    expect(s.sheet().views.map((v) => v.id)).toEqual([id]);
  });

  it("Drawing View settings: projected views follow their parent until they have their own", async () => {
    const { s } = await standard3();
    const [f, t, side] = s.sheet().views.map((v) => v.id);
    const sheet = () => s.sheet();
    s.select([f]);
    expect(s.viewPM?.id).toBe(f);
    s.setView([f], { style: "hiddenLinesVisible", scale: [2, 1], tangent: "removed" });
    expect(s.styleOf(s.view(t)!)).toEqual({ style: "hiddenLinesVisible", tangent: "removed" });
    expect(scaleOf(sheet(), s.view(t)!)).toEqual([2, 1]);
    s.setView([side], { sheetScale: true, style: "wireframe" });
    expect(scaleOf(sheet(), s.view(side)!)).toEqual([10, 1]);
    expect(s.styleOf(s.view(side)!).style).toBe("wireframe");
    s.setView([side], { sheetScale: undefined, style: undefined });
    expect(s.view(side)).not.toHaveProperty("sheetScale");
    expect(s.styleOf(s.view(side)!).style).toBe("hiddenLinesVisible");
    // Another orientation turns the projected views with it; another configuration is another model.
    s.setView([f], { orientation: "top" });
    expect(s.dirOf(s.view(t)!)).toEqual({ dir: [0, 0, -1], x: [1, 0, 0] }); // the back, upside down
    s.setView([f], { config: "Long" });
    expect(s.doc.models).toEqual([{ id: "m2", kind: "part", path: "C:/work/block-hole.ocpart", absPath: "C:/work/block-hole.ocpart", config: "Long" }]);
    await s.compute();
    expect(calls[calls.length - 1].views).toHaveLength(3);
  });

  it("views follow a changed model; without auto-update they are marked until Rebuild", async () => {
    const { s } = await standard3();
    revision = "r1";
    await s.refresh();
    calls.length = 0;
    const before = s.sheet().views.map((v) => s.geometry.get(v.id));
    await s.refresh();
    expect(calls[0].views.every((v) => v.have)).toBe(true);
    expect(s.sheet().views.map((v) => s.geometry.get(v.id))).toEqual(before);
    revision = "r2";
    answers.v1 = { bounds: [0, 0, 30, 10] };
    await s.refresh();
    expect(s.geometry.get("v1")!.bounds).toEqual([0, 0, 30, 10]);
    outdated = true;
    await s.refresh();
    expect(s.outdated(s.view("v1")!)).toBe(true);
    outdated = false;
    await s.refresh(true);
    expect(calls[calls.length - 1].update).toBe(true);
    expect(s.outdated(s.view("v1")!)).toBe(false);
  });

  it("without auto-update a view stays though the View Palette has the changed model", async () => {
    const { app, s } = await standard3();
    revision = "r1";
    outdated = false;
    await s.refresh();
    app.setOpt("drawings.perf.autoUpdate", false);
    revision = "r2"; // the engine answers from the changed model
    await s.refresh();
    expect(calls[calls.length - 1].update).toBe(false);
    expect(s.geometry.get("v1")!.key).toMatch(/^r1/);
    expect(s.outdated(s.view("v1")!)).toBe(true);
    await s.refresh(true);
    expect(s.geometry.get("v1")!.key).toMatch(/^r2/);
    expect(s.outdated(s.view("v1")!)).toBe(false);
  });

  it("undoing a Delete after the model changed asks for the view again", async () => {
    const { s } = await standard3();
    revision = "r1";
    await s.refresh();
    s.select(["v3"]);
    s.deleteViews(["v3"]);
    await s.compute();
    revision = "r2";
    await s.refresh();
    calls.length = 0;
    s.undo();
    await s.compute();
    expect(calls.map((c) => c.views.map((v) => v.id))).toEqual([["v3"]]);
    expect(s.geometry.get("v3")!.key).toMatch(/^r2/);
  });

  it("sheets: add, rename, reorder, delete, each undone; the sheet on screen is computed first", async () => {
    const { app, s } = await standard3();
    s.camera = { cx: 1, cy: 2, zoom: 3 };
    const s2 = s.addSheet();
    expect(s.sheetId).toBe(s2);
    expect(s.sheet()).toMatchObject({ name: "Sheet2", size: { width: 420 }, projection: "first", format: "iso", scale: [10, 1], views: [] });
    expect(s.camera).toBeNull();
    s.activateSheet("s1");
    expect(s.camera).toEqual({ cx: 1, cy: 2, zoom: 3 });
    s.activateSheet(s2);
    expect(await s.standard3View("C:/work/other.ocasm")).toBe(true);
    expect(s.doc.models.map((m) => m.kind)).toEqual(["part", "assembly"]);
    calls.length = 0;
    await s.refresh();
    expect(calls.map((c) => c.views.map((v) => v.id))).toEqual([["v4", "v5", "v6"], ["v1", "v2", "v3"]]);
    expect(s.renameSheet(s2, "sheet1")).toBe(false);
    expect(app.messages.some((m) => m.includes("already"))).toBe(true);
    expect(s.renameSheet(s2, "Details")).toBe(true);
    s.moveSheet(s2, 0);
    expect(s.doc.sheets.map((x) => x.name)).toEqual(["Details", "Sheet1"]);
    s.deleteSheet("s1");
    expect(s.doc.models.map((m) => m.path)).toEqual(["C:/work/other.ocasm"]);
    s.deleteSheet(s2); // the last one stays
    expect(s.doc.sheets).toHaveLength(1);
    s.undo();
    expect(s.doc.sheets).toHaveLength(2);
    expect(s.geometry.has("v1")).toBe(true);
    s.undo();
    s.undo();
    expect(s.doc.sheets.map((x) => x.name)).toEqual(["Sheet1", "Sheet2"]);
  });
});
