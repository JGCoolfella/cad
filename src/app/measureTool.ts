/**
 * The state of Evaluate > Measure (H1b), parts and assemblies: what is selected as references
 * for the engine (`MeasureRef`), its options (system options `measure.*`, kept from last
 * use), the reply, and the measurements of the session. `MeasureDialog.tsx` shows it and
 * calls `update` whenever the app changes; `render/measureOverlay.ts` draws its callouts.
 *
 * The window has one, whichever tab is in front (M1), as SOLIDWORKS leaves Measure open
 * between documents: the document in front is measured, with what is selected there.
 */
import { qrot, type Transform } from "../assembly/types";
import { STD_FRAMES } from "../core/math";
import type { Id, SketchData, Vec3 } from "../core/types";
import { isNative } from "../native/tauri";
import { entityPoints } from "../sketch/solver";
import type { App, SelItem } from "./app";
import { selKey } from "./app";
import { itemLines, lineText, measureLines, measureUnits, pairLines, type ArcCondition, type ArcMode, type MeasureLine, type MeasureOptions, type MeasureRef, type MeasureReply, type MeasureUnits } from "./measure";

/** Where a click looks: a point on the model, or (`dir`) its line of sight. */
export interface Sight {
  p: Vec3;
  dir?: Vec3;
  /** The snapping distance, mm. */
  tol: number;
}

/** One measured item: `occ` is the path of the occurrence it belongs to (its index can change). */
export interface MeasureEntry {
  key: string;
  label: string;
  item: SelItem;
  ref: MeasureRef;
  occ?: string;
}

export interface MeasureRecord {
  document: string;
  items: string[];
  lines: string[];
}

/** A text box in the graphics area at a model point. */
export interface MeasureCallout {
  at: Vec3;
  lines: string[];
}

const HISTORY_MAX = 500;
const STD_NAME: Record<string, string> = { front: "Front Plane", top: "Top Plane", right: "Right Plane" };
const KIND_NAME: Partial<Record<SelItem["kind"], string>> = { face: "Face", edge: "Edge", vertex: "Vertex", skPoint: "Point", skEntity: "Sketch entity" };
const NOTHING = { place: "", reply: null, error: null, measured: [] };
const IDENTITY: Transform = { position: [0, 0, 0], rotation: [1, 0, 0, 0] };

/** The part of a sketch that defines one entity or point: what the engine needs of it. */
export function sketchPart(sk: SketchData, id: Id): SketchData | null {
  const out: SketchData = { points: {}, entities: {}, relations: {}, dimensions: {}, nextDim: 1 };
  const e = sk.entities[id];
  if (e) out.entities[id] = e;
  for (const p of e ? entityPoints(e) : [id]) {
    if (!sk.points[p]) return null;
    out.points[p] = sk.points[p];
  }
  return out;
}

export class MeasureTool {
  open = false;
  /** False after right-click > Select: picks select again until the dialog is clicked. */
  active = true;
  private answer: { place: string; reply: MeasureReply | null; error: string | null; measured: MeasureEntry[] } = NOTHING;
  /** Point-to-Point: the points picked (at most two). */
  points: MeasureEntry[] = [];
  /** Projected On > Select Face/Plane. */
  projection: MeasureEntry | null = null;
  pickingProjection = false;
  projectOn: "none" | "screen" | "face" = "none";
  /** XYZ Relative To: a coordinate system feature; null: the origin. */
  relativeTo: Id | null = null;
  history: MeasureRecord[] = [];
  dialog: null | "units" | "history" = null;

  private key = "";
  private busy = false;
  private again = false;
  private lastRecord = "";
  private place = "";
  private results = new WeakMap<object, number>();
  private resultCount = 0;

  constructor(private app: App) {}

  /** The document in front: what is picked and answered belongs to it. */
  private get where(): string {
    return String(this.app.tab.id);
  }

  /** The engine's answer about the document in front (another tab's is not shown). */
  get reply(): MeasureReply | null {
    return this.answer.place === this.where ? this.answer.reply : null;
  }
  get error(): string | null {
    return this.answer.place === this.where ? this.answer.error : null;
  }
  /** The items of `reply`. */
  get measured(): MeasureEntry[] {
    return this.answer.place === this.where ? this.answer.measured : [];
  }

  // -------------------------------------------------------------- options

  get arc(): ArcMode {
    const v = this.app.opt("measure.arc");
    return v === "minimum" || v === "maximum" || v === "custom" ? v : "center";
  }

  condition(side: "first" | "second"): ArcCondition {
    const v = this.app.opt(`measure.${side}`);
    return v === "minimum" || v === "maximum" ? v : "center";
  }

  get pointToPoint(): boolean {
    return this.exact && this.app.opt("measure.pointToPoint") === true;
  }

  get showXYZ(): boolean {
    return this.app.opt("measure.xyz") !== false;
  }

  get showCallouts(): boolean {
    return this.app.opt("measure.callouts") !== false;
  }

  get pinned(): boolean {
    return this.app.opt("measure.pin") === true;
  }

  /** Text size of the dialog's results and the callouts, px. */
  get fontSize(): number {
    const v = Number(this.app.opt("measure.fontSize"));
    return v >= 9 && v <= 28 ? v : 12;
  }

  /** The native engine measures (not the Electron app's frozen one). */
  get exact(): boolean {
    return isNative();
  }

  /** Picks are measured (not suspended by Select). */
  get measuring(): boolean {
    return this.open && this.active;
  }

  /** Picks come here: no PropertyManager with selection boxes of its own is open. */
  get picking(): boolean {
    return this.measuring && !this.app.pm && !this.app.asm?.inPM;
  }

  units(): MeasureUnits {
    const app = this.app;
    const doc = (k: string) => Number((app.asm ? undefined : app.docProp(k)) ?? 2);
    return measureUnits((k) => app.opt(k), app.asm ? app.asm.doc.units : app.doc.units, doc("units.lengthDecimals"), doc("units.angleDecimals"));
  }

  /** XYZ Relative To: the part's coordinate systems. */
  systems(): { id: Id; name: string }[] {
    if (this.app.asm || !this.exact) return [];
    return this.app.doc.features.filter((f) => f.type === "coordsys" && this.app.result?.csys?.[f.id]).map((f) => ({ id: f.id, name: f.name }));
  }

  // -------------------------------------------------------------- open, close

  start() {
    this.open = true;
    this.active = true;
    this.key = "";
    this.points = [];
    this.update();
  }

  stop() {
    this.open = false;
    this.dialog = null;
    this.answer = NOTHING;
    this.points = [];
    this.pickingProjection = false;
    this.key = "";
    // One entity of a sketch is an item of Measure only, in any tab.
    const { documents, tab } = this.app;
    for (const d of new Set([tab, ...documents.tabs, ...documents.untabbed])) {
      const seen = new Set<string>();
      d.selection = d.selection.flatMap((s) => {
        const t: SelItem = s.kind === "feature" && s.sub ? { kind: "feature", id: s.id } : s;
        const k = selKey(t);
        return seen.has(k) ? [] : (seen.add(k), [t]);
      });
    }
  }

  /** Right-click > Select: measuring stops until the dialog is clicked again. */
  suspend() {
    this.active = false;
    this.pickingProjection = false;
    this.app.changed();
  }

  resume() {
    if (this.active) return;
    this.active = true;
    this.app.changed();
  }

  clear() {
    this.points = [];
    this.app.clearSelection();
  }

  remove(e: MeasureEntry) {
    this.points = this.points.filter((x) => x !== e);
    const used = new Set(this.points.map((x) => selKey(x.item)));
    this.app.selection = this.app.selection.filter((s) => selKey(s) !== selKey(e.item) || used.has(selKey(s)));
    this.app.changed();
  }

  setPointToPoint(on: boolean) {
    this.points = [];
    this.app.selection = [];
    this.app.setOpt("measure.pointToPoint", on);
  }

  project(mode: "none" | "screen" | "face") {
    this.pickingProjection = mode === "face";
    if (mode !== "face") {
      this.projectOn = mode;
      this.projection = null;
    }
    this.app.changed();
  }

  // -------------------------------------------------------------- picks

  /**
   * A pick while measuring, before the app selects it; true: taken here. That is the face or
   * plane to project on, and in Point-to-Point the point clicked (`at`: the click, in the
   * graphics area; points themselves can also be picked in the FeatureManager).
   */
  pick(item: SelItem, at?: Sight): boolean {
    if (!this.picking) return false;
    if (this.pickingProjection) {
      const e = this.entry(item, 1);
      const flat = e && (e.ref.kind === "plane" || (e.ref.kind === "face" && e.ref.sig.surface === "PLANE") || (e.ref.kind === "occurrence" && e.ref.entity === "face"));
      if (!e || !flat) this.app.flash("Select a planar face or a plane to project on.", "warning");
      else {
        this.projection = e;
        this.projectOn = "face";
        this.pickingProjection = false;
        this.app.changed();
      }
      return true;
    }
    if (!this.pointToPoint) return false;
    const e = this.entry(item, this.points.length + 1);
    if (!e) return true;
    const point = item.kind === "vertex" || item.kind === "skPoint" || e.ref.kind === "vertex" || e.ref.kind === "csys";
    if (!point && !at) {
      this.app.flash("Click the point in the graphics area.", "warning");
      return true;
    }
    if (!point && at) {
      e.ref = { kind: "snap", of: e.ref, ...at };
      e.label = `Point on ${e.label}`;
    }
    // A third point begins the next measurement (🔍 SOLIDWORKS).
    if (this.points.length >= 2) {
      this.points = [];
      this.app.selection = [];
    }
    this.points.push(e);
    if (!this.app.isSelected(item)) this.app.selection.push(item);
    this.app.changed();
    return true;
  }

  /** `item` as the engine takes it; null: Measure has nothing to say of it. */
  private entry(item: SelItem, n: number): MeasureEntry | null {
    const app = this.app;
    const make = (label: string, ref: MeasureRef, occ?: string): MeasureEntry => ({ key: selKey(item), label, item, ref, ...(occ !== undefined ? { occ } : {}) });
    const label = `${KIND_NAME[item.kind] ?? ""}<${n}>`;
    const asm = app.asm;
    if (asm) {
      if (item.kind === "face" || item.kind === "edge" || item.kind === "vertex") {
        const o = item.body === undefined ? undefined : asm.occurrences()[item.body];
        if (!o) return null;
        const name = asm.doc.instances.find((i) => i.id === o.path[0])?.name ?? o.part;
        return make(`${label}@${name}`, { kind: "occurrence", occ: item.body!, entity: item.kind, index: item.id }, o.path.join("/"));
      }
      // The assembly's or a component's Front, Top or Right Plane or Origin (`treeRef`).
      const m = item.kind === "feature" ? /^(?:([^/$]+)\/)?\$(?:plane:(front|top|right)|origin)$/.exec(item.id) : item.kind === "origin" ? ["", undefined, undefined] : null;
      if (!m) return null;
      const inst = m[1] ? asm.built?.instances.find((i) => i.id === m[1]) : null;
      if (m[1] && !inst) return null;
      const t = inst?.transform ?? IDENTITY;
      const name = `${m[2] ? STD_NAME[m[2]] : "Origin"}@${m[1] ? (asm.doc.instances.find((i) => i.id === m[1])?.name ?? m[1]) : asm.name}`;
      if (!m[2]) return make(name, { kind: "vertex", p: [...t.position] });
      return make(name, { kind: "plane", origin: [...t.position], normal: qrot(t.rotation, STD_FRAMES[m[2] as "front" | "top" | "right"].normal) });
    }
    const r = app.result;
    switch (item.kind) {
      case "face":
      case "edge":
      case "vertex": {
        // Another component's, while a part is edited in its assembly.
        if (item.body !== undefined) return null;
        if (item.kind === "vertex") {
          const p = r?.mesh?.vertices[item.id];
          return p ? make(label, { kind: "vertex", p: [p[0], p[1], p[2]] }) : null;
        }
        if (item.kind === "face") {
          const f = r?.mesh?.faces[item.id];
          return f ? make(label, { kind: "face", sig: f.sig }) : null;
        }
        const e = r?.mesh?.edges[item.id];
        return e ? make(label, { kind: "edge", sig: e.sig }) : null;
      }
      case "origin":
        return make("Origin", { kind: "vertex", p: [0, 0, 0] });
      case "skEntity":
      case "skPoint": {
        const s = app.sketch;
        const sketch = s && sketchPart(s.data, item.id);
        return s && sketch ? make(label, { kind: "sketch", frame: s.frame, sketch, entity: item.id }) : null;
      }
      case "plane":
      case "feature": {
        const f = app.featureById(item.id);
        const frame = app.frameOfPlane(item.id);
        if (frame) return make(STD_NAME[item.id] ?? f?.name ?? "Plane", { kind: "plane", origin: frame.origin, normal: frame.normal });
        const [axis, point, csys] = [r?.axes?.[item.id], r?.points?.[item.id], r?.csys?.[item.id]];
        const name = f?.name ?? "";
        if (axis) return make(name, { kind: "axis", p: axis.p, d: axis.d });
        if (point) return make(name, { kind: "vertex", p: point });
        if (csys) return make(name, { kind: "csys", origin: csys.origin, x: csys.x, y: csys.y });
        const sub = item.kind === "feature" ? item.sub : undefined;
        const at = r?.frames[item.id];
        const sketch = sub && at && f?.type === "sketch" ? sketchPart(f.sketch, sub) : null;
        return sub && at && sketch ? make(`${sketch.entities[sub] ? "Sketch entity" : "Point"}<${n}>@${name}`, { kind: "sketch", frame: at, sketch, entity: sub }) : null;
      }
      default:
        return null;
    }
  }

  /** The items being measured, in the order picked. */
  entries(): MeasureEntry[] {
    if (this.pointToPoint) return this.points;
    const out: MeasureEntry[] = [];
    for (const s of this.app.selection) {
      const e = this.entry(s, out.length + 1);
      if (e) out.push(e);
    }
    return out;
  }

  // -------------------------------------------------------------- measuring

  /** Occurrence indices as they are now (an edit of the assembly can renumber them); null: gone. */
  private rebind(e: MeasureEntry): MeasureEntry | null {
    if (e.occ === undefined || !this.app.asm) return e;
    const list = this.app.asm.occurrences();
    const fix = (r: MeasureRef): MeasureRef | null => {
      if (r.kind === "snap") {
        const of = fix(r.of);
        return of && { ...r, of };
      }
      if (r.kind !== "occurrence" || list[r.occ]?.path.join("/") === e.occ) return r;
      const occ = list.findIndex((o) => o.path.join("/") === e.occ);
      return occ < 0 ? null : { ...r, occ };
    };
    const ref = fix(e.ref);
    return ref && { ...e, ref };
  }

  /** What the engine is to be asked now. */
  private request() {
    const app = this.app;
    const place = this.where;
    if (place !== this.place) {
      // Another document: its points and projection mean nothing here.
      if (this.place) {
        this.points = [];
        this.projection = null;
        this.relativeTo = null;
        if (this.projectOn === "face") this.projectOn = "none";
      }
      this.place = place;
    }
    if (this.points.length && !app.selection.length) this.points = [];
    const live = (e: MeasureEntry | null) => (e ? this.rebind(e) : null);
    this.points = this.points.flatMap((e) => live(e) ?? []);
    this.projection = live(this.projection);
    if (this.projectOn === "face" && !this.projection) this.projectOn = "none";
    const entries = this.entries();
    const options: MeasureOptions = { arc: this.pointToPoint ? "center" : this.arc, first: this.condition("first"), second: this.condition("second") };
    if (this.projectOn === "face" && this.projection) options.project = this.projection.ref;
    const dir = this.projectOn === "screen" ? app.viewHooks.viewDir?.() : undefined;
    if (dir) options.project = { kind: "plane", origin: [0, 0, 0], normal: dir };
    const f = this.relativeTo ? app.result?.csys?.[this.relativeTo] : null;
    if (f) options.frame = { origin: f.origin, x: f.x, y: f.y };
    return { place, document: app.docName(), entries, options };
  }

  /** Changes when the model does: the part's rebuild, or the measured components' places. */
  private model(entries: MeasureEntry[]): string {
    const app = this.app;
    if (app.asm) {
      const occ = (r: MeasureRef): unknown[] => (r.kind === "snap" ? occ(r.of) : r.kind === "occurrence" ? [app.asm!.occurrences()[r.occ]?.mesh, app.asm!.occurrences()[r.occ]?.world] : []);
      return JSON.stringify([...entries, ...(this.projection ? [this.projection] : [])].map((e) => occ(e.ref)));
    }
    if (!app.result) return "";
    if (!this.results.has(app.result)) this.results.set(app.result, ++this.resultCount);
    return String(this.results.get(app.result));
  }

  /** Measures again if the selection, an option or the model has changed. One request at a
   * time: what changes meanwhile (a component being dragged) is measured after it. */
  update(force = false) {
    if (!this.measuring || this.app.drw) return;
    const q = this.request();
    const key = JSON.stringify([q.place, q.entries.map((e) => [e.key, e.ref]), q.options]) + this.model(q.entries);
    if (key === this.key && !force) return;
    this.key = key;
    if (this.busy) this.again = true;
    else void this.run(q);
  }

  private async run(q: { place: string; document: string; entries: MeasureEntry[]; options: MeasureOptions }) {
    const app = this.app;
    this.busy = true;
    this.again = false;
    let reply: MeasureReply | null = null;
    let error: string | null = null;
    try {
      if (q.entries.length) {
        const refs = q.entries.map((e) => e.ref);
        reply = app.asm ? await app.asm.measure(refs, q.options) : await app.kernel.measure(app.activeFeatures(), refs, q.options);
      }
    } catch (e) {
      error = String((e as Error)?.message ?? e);
    }
    this.busy = false;
    if (!this.open) return;
    if (this.again) {
      this.key = "";
      this.update();
      return;
    }
    this.answer = { place: q.place, reply, error, measured: q.entries };
    if (reply) this.record(q, reply);
    app.changed();
  }

  /** Measurement History: every measurement of the session; the same one repeated as the
   * model moves is one entry. */
  private record(q: { place: string; document: string; entries: MeasureEntry[]; options: MeasureOptions }, reply: MeasureReply) {
    const lines = measureLines(reply, this.units()).map(lineText);
    if (!lines.length) return;
    const id = JSON.stringify([q.place, q.entries.map((e) => (e.ref.kind === "snap" ? [e.key, e.ref.p] : e.key)), { ...q.options, project: this.projectOn }]);
    const rec: MeasureRecord = { document: q.document, items: q.entries.map((e) => e.label), lines };
    if (id === this.lastRecord && this.history.length) this.history[this.history.length - 1] = rec;
    else this.history.push(rec);
    this.lastRecord = id;
    if (this.history.length > HISTORY_MAX) this.history.shift();
  }

  // -------------------------------------------------------------- results

  lines(): MeasureLine[] {
    return this.reply ? measureLines(this.reply, this.units()) : [];
  }

  /** What the dialog says beside the values. */
  note(): string | null {
    if (this.pickingProjection) return "Select a planar face or a plane to project on.";
    if (!this.active) return "Measuring is off. Click here to measure again.";
    if (this.error) return this.error;
    const r = this.reply;
    if (!r?.items.length) return this.pointToPoint ? "Click two points." : "Select the items to measure.";
    if (r.items.some((i) => !i)) return "An item could not be measured.";
    if (r.pair?.fallback) return "The chosen arc condition does not apply here: this is the minimum distance.";
    if (!this.lines().length) return r.items.length > 1 ? "These items have no common measurement." : "Select a second item.";
    return null;
  }

  /** The texts at the measured entities. */
  callouts(): MeasureCallout[] {
    const r = this.reply;
    if (!r || !this.showCallouts) return [];
    const u = this.units();
    if (r.pair) {
      const mid = r.pair.p1.map((x, i) => (x + r.pair!.p2[i]) / 2) as Vec3;
      return [{ at: mid, lines: pairLines(r.pair, u).filter((l) => !l.short).map(lineText) }];
    }
    const items = r.items.filter((x) => !!x);
    if (items.length === 1) {
      const lines = r.items.length === 1 ? measureLines(r, u) : itemLines(items[0]!, u);
      return lines.length ? [{ at: items[0]!.anchor, lines: lines.map(lineText) }] : [];
    }
    const total = measureLines(r, u);
    return items.length && total.length ? [{ at: items[items.length - 1]!.anchor, lines: total.map(lineText) }] : [];
  }

  /** The way from the first point to the second along X, Y and Z (Show XYZ Measurements). */
  deltas(): { from: Vec3; to: Vec3; axis: 0 | 1 | 2; text: string }[] {
    const p = this.reply?.pair;
    if (!p || !this.showXYZ) return [];
    const f = this.relativeTo ? this.app.result?.csys?.[this.relativeTo] : null;
    const axes: Vec3[] = f ? [f.x, f.y, f.normal] : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const short = pairLines(p, this.units()).filter((l) => l.short);
    let at = p.p1;
    return ([0, 1, 2] as const).flatMap((i) => {
      const d = p.delta[i];
      const to = at.map((x, k) => x + axes[i][k] * d) as Vec3;
      const from = at;
      at = to;
      // One axis only: the distance's own line says it.
      return Math.abs(d) > 1e-6 && Math.abs(Math.abs(d) - p.distance) > 1e-6 ? [{ from, to, axis: i, text: `${short[i].short}: ${short[i].value}` }] : [];
    });
  }
}

