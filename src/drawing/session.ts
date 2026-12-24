/**
 * An open drawing (OVERHAUL_PLAN H2a). The document is plain JSON (`types.ts`); the engine
 * (`crates/oc-engine/src/drawing.rs`) finds the models, regenerates them (sharing the
 * regeneration cache with parts and assemblies) and answers each view with its exact
 * hidden-line removal. Undo is a stack of document snapshots, as for assemblies.
 *
 * A view's geometry depends only on its model and direction, so moving a view or changing
 * the sheet's scale redraws without asking the engine; a view is recomputed when its model
 * or direction changes (or on Rebuild).
 */
import type { App } from "../app/app";
import type { Id } from "../core/types";
import { afterSave } from "../app/documents";
import { unpack } from "../native/engine";
import { invoke } from "../native/tauri";
import type { Component } from "../assembly/types";
import { formatPrims, defaultSheet } from "./sheets";
import { autoScale, place3, STANDARD3, type Sizes3 } from "./layout";
import { modelOf, sharedAxis, viewDir, type ViewDir } from "./orient";
import { viewBox, viewPrims, type Prim, type StyleChoice } from "./display";
import type { DrawingDocument, DrawingView, Sheet, TangentEdges, ViewGeometry, ViewsReply, ViewStyle } from "./types";

const fileName = (p: string) => p.replace(/\\/g, "/").split("/").pop()!;
const stem = (p: string) => fileName(p).replace(/\.[^.]+$/, "");

/** A new drawing with one empty sheet (File > New > Drawing). */
export function newDrawing(n: number, standard = "ISO", size?: Sheet["size"], format?: string | null): DrawingDocument {
  const d = defaultSheet(standard);
  return {
    format: "opencad-drawing",
    version: 1,
    name: `Draw${n}`,
    units: "MMGS",
    models: [],
    sheets: [{ id: "s1", name: "Sheet1", size: size ?? d.size, scale: [1, 1], projection: d.projection, ...(format === null ? {} : { format: format ?? d.format }), views: [] }],
  };
}

/** Options > Drawings > Display Style as a view's style. */
export function styleOption(v: unknown): ViewStyle {
  return ({ wireframe: "wireframe", hlv: "hiddenLinesVisible", hlr: "hiddenLinesRemoved", shadedEdges: "shadedWithEdges", shaded: "shaded" } as Record<string, ViewStyle>)[String(v)] ?? "hiddenLinesRemoved";
}

export function tangentOption(v: unknown): TangentEdges {
  return ({ visible: "visible", fonts: "withFont", removed: "removed" } as Record<string, TangentEdges>)[String(v)] ?? "visible";
}

/** The Standard 3 View PropertyManager: the model to insert (a part file). */
export interface Standard3PM {
  kind: "standard3";
  /** Files offered (the part the drawing was made from), and the one chosen. */
  files: string[];
  chosen: string | null;
  busy: boolean;
}

/** The Sheet Format/Size dialog (a new drawing, or Sheet Properties' size). */
export interface SheetDialog {
  size: string;
  width: number;
  height: number;
  showFormat: boolean;
  /** What to do after OK: insert Standard 3 View of this part (Make Drawing from Part). */
  then?: { standard3: string };
}

export class DrawingSession {
  doc: DrawingDocument;
  /** The drawing file (none until saved). */
  path: string | null;
  /** Each view's geometry and the request it answered (model, direction). */
  geometry = new Map<Id, ViewGeometry>();
  private computedFor = new Map<Id, string>();
  /** Deleted views' results, by id with their key: undo brings them back without the engine. */
  private retired = new Map<Id, { key: string; g: ViewGeometry }>();
  /** The models as the last views request found them (path, regeneration errors). */
  models: ViewsReply["models"] = {};
  /** The active sheet. */
  sheetId: Id;
  /** Selected views (the sheet and its tree). */
  selected: Id[] = [];
  hover: Id | null = null;
  pm: Standard3PM | null = null;
  sheetDialog: SheetDialog | null = null;
  computing = false;
  /** Documents open with unsaved edits, by file (as an assembly's overrides). */
  overrides: Record<string, string> = {};
  /** The sheet view's pan and zoom: sheet point at the canvas centre, pixels per mm. Null: fit. */
  camera: { cx: number; cy: number; zoom: number } | null = null;
  private undoStack: { doc: string; label: string }[] = [];
  private redoStack: { doc: string; label: string }[] = [];
  private pending: Promise<void> | null = null;
  private again = false;

  constructor(
    /** The app, fixed to this document once it is opened (`App.at`, M1). */
    public app: App,
    doc: DrawingDocument,
    path: string | null,
  ) {
    this.doc = doc;
    this.path = path;
    this.sheetId = doc.sheets[0]?.id ?? "s1";
  }

  get name() {
    return this.doc.name;
  }

  get quality() {
    return (this.app.kernel as { quality?: number }).quality ?? 3;
  }

  sheet(): Sheet {
    return this.doc.sheets.find((s) => s.id === this.sheetId) ?? this.doc.sheets[0];
  }

  view(id: Id): DrawingView | undefined {
    return this.doc.sheets.flatMap((s) => s.views).find((v) => v.id === id);
  }

  sheetOf(id: Id): Sheet | undefined {
    return this.doc.sheets.find((s) => s.views.some((v) => v.id === id));
  }

  /** A view's style and tangent edges: its own, its parent's (projected), else the Options default. */
  styleOf(v: DrawingView): StyleChoice {
    let style = v.style;
    let tangent = v.tangent;
    let p: DrawingView | undefined = v;
    for (let i = 0; i < 64 && p && (!style || !tangent); i++) {
      p = p.type === "projected" ? this.view(p.parent) : undefined;
      style ??= p?.style;
      tangent ??= p?.tangent;
    }
    return { style: style ?? styleOption(this.app.opt("drawings.style")), tangent: tangent ?? tangentOption(this.app.opt("drawings.tangentEdges")) };
  }

  dirOf(v: DrawingView): ViewDir | null {
    const s = this.sheetOf(v.id) ?? this.sheet();
    return viewDir(this.doc, v, s.projection);
  }

  // ------------------------------------------------------------------ views

  /** Computes the views whose model or direction changed (all of them with `force`). The
   * newest request wins while one runs. */
  compute(force = false): Promise<void> {
    if (this.pending) {
      this.again ||= true;
      if (force) this.computedFor.clear();
      return this.pending;
    }
    if (force) this.computedFor.clear();
    this.pending = (async () => {
      try {
        do {
          this.again = false;
          await this.computeOnce();
        } while (this.again);
      } finally {
        this.pending = null;
      }
    })();
    return this.pending;
  }

  /** The views whose results are missing or out of date, after taking back the results of
   * deleted views that come back unchanged (undo). */
  private stale() {
    const reqs: { id: Id; model: Id; dir: number[]; x: number[]; key: string }[] = [];
    let revived = false;
    for (const s of this.doc.sheets)
      for (const v of s.views) {
        const d = viewDir(this.doc, v, s.projection);
        const model = modelOf(this.doc, v);
        if (!d || !model) continue;
        const m = this.doc.models.find((c) => c.id === model);
        const key = JSON.stringify([model, m?.path, m?.config, d.dir, d.x]);
        if (this.computedFor.get(v.id) === key && this.geometry.has(v.id)) continue;
        const old = this.retired.get(v.id);
        if (old?.key === key) {
          this.geometry.set(v.id, old.g);
          this.computedFor.set(v.id, key);
          this.retired.delete(v.id);
          revived = true;
          continue;
        }
        reqs.push({ id: v.id, model, dir: d.dir, x: d.x, key });
      }
    return { reqs, revived };
  }

  private async computeOnce() {
    const { reqs: all, revived } = this.stale();
    const reqs = all.map(({ key, ...q }) => (this.computedFor.set(q.id, key), q));
    // Views deleted since: their geometry is kept aside.
    this.retire(new Set(this.doc.sheets.flatMap((s) => s.views.map((v) => v.id))));
    if (revived) this.app.changed();
    if (!reqs.length) return;
    this.computing = true;
    this.app.changed();
    try {
      const buf = await invoke<ArrayBuffer>("drw_views", { doc: this.doc, path: this.path, views: reqs, quality: this.quality, overrides: this.overrides });
      const r = unpack(buf) as ViewsReply;
      for (const g of r.views) this.geometry.set(g.id, g);
      Object.assign(this.models, r.models);
      const failed = r.views.find((g) => g.error);
      if (failed) this.app.flash(`${this.view(failed.id)?.name ?? "A view"}: ${failed.error}`, "error");
    } catch (e) {
      for (const q of reqs) this.computedFor.delete(q.id);
      this.app.flash(`Drawing views failed: ${(e as Error).message ?? e}`, "error");
    } finally {
      this.computing = false;
      this.app.changed();
    }
  }

  /** The sheet's display list: its format, then its views as their styles show them. */
  prims(sheet: Sheet = this.sheet()): Prim[] {
    const model = this.doc.models[0];
    const title = model ? stem(model.path) : this.doc.name;
    const out = formatPrims(sheet, { title, number: this.doc.name, sheet: `${this.doc.sheets.indexOf(sheet) + 1} OF ${this.doc.sheets.length}` });
    for (const v of sheet.views) {
      const g = this.geometry.get(v.id);
      if (g) viewPrims(sheet, v, g, this.styleOf(v), out);
    }
    return out;
  }

  /** A view's box on the sheet, or null before its geometry is known. */
  box(id: Id): [number, number, number, number] | null {
    const v = this.view(id);
    const s = this.sheetOf(id);
    return v && s ? viewBox(s, v, this.geometry.get(id)) : null;
  }

  /** The view under a sheet point (the smallest box containing it). */
  viewAt(p: [number, number], margin = 2): Id | null {
    let best: Id | null = null;
    let area = Infinity;
    for (const v of this.sheet().views) {
      const b = this.box(v.id);
      if (!b) continue;
      if (p[0] < b[0] - margin || p[0] > b[2] + margin || p[1] < b[1] - margin || p[1] > b[3] + margin) continue;
      const a = (b[2] - b[0] + 2 * margin) * (b[3] - b[1] + 2 * margin);
      if (a < area) (area = a), (best = v.id);
    }
    return best;
  }

  // ------------------------------------------------------------------ undo

  checkpoint(label: string) {
    this.undoStack.push({ doc: JSON.stringify(this.doc), label });
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.app.dirty = true;
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  undo() {
    const s = this.undoStack.pop();
    if (!s) return;
    this.redoStack.push({ doc: JSON.stringify(this.doc), label: s.label });
    this.restore(s.doc);
  }

  redo() {
    const s = this.redoStack.pop();
    if (!s) return;
    this.undoStack.push({ doc: JSON.stringify(this.doc), label: s.label });
    this.restore(s.doc);
  }

  private restore(text: string) {
    this.doc = JSON.parse(text);
    if (!this.doc.sheets.some((s) => s.id === this.sheetId)) this.sheetId = this.doc.sheets[0]?.id ?? "s1";
    this.selected = this.selected.filter((id) => this.view(id));
    this.app.dirty = true;
    // Views that come back as they were are drawn at once.
    this.stale();
    this.app.changed();
    void this.compute();
  }

  // ------------------------------------------------------------------ editing

  private nextId(prefix: string, used: string[]) {
    let n = 1;
    while (used.includes(`${prefix}${n}`)) n++;
    return `${prefix}${n}`;
  }

  /** `Drawing View<n>`, numbered after the views of every sheet. */
  private nextViewName() {
    const names = this.doc.sheets.flatMap((s) => s.views.map((v) => v.name));
    let n = 1;
    while (names.includes(`Drawing View${n}`)) n++;
    return `Drawing View${n}`;
  }

  /** The model for a file: an existing one, or a new one (its path absolute until the drawing is saved). */
  private modelFor(path: string, kind: Component["kind"] = "part"): Id {
    const norm = path.replace(/\\/g, "/");
    const found = this.doc.models.find((m) => (m.absPath ?? m.path).replace(/\\/g, "/").toLowerCase() === norm.toLowerCase() || this.models[m.id]?.path?.replace(/\\/g, "/").toLowerCase() === norm.toLowerCase());
    if (found) return found.id;
    const id = this.nextId("m", this.doc.models.map((m) => m.id));
    this.doc.models.push({ id, kind, path: norm, absPath: norm, config: "Default" });
    return id;
  }

  /**
   * Standard 3 View of a part: its front view and two views projected from it, scaled to fit
   * the sheet (when Options > Drawings > Automatically scale new drawing views is on) and
   * spread over it. One undo step.
   */
  async standard3View(path: string): Promise<boolean> {
    const sheet = this.sheet();
    const before = JSON.stringify(this.doc);
    const model = this.modelFor(path);
    const used = this.doc.sheets.flatMap((s) => s.views.map((v) => v.id));
    // Options > Drawings > Display style and Tangent edges are for new views: the front view
    // keeps them, its projected views follow it.
    const front: DrawingView = {
      id: this.nextId("v", used),
      name: this.nextViewName(),
      type: "model",
      model,
      orientation: "front",
      at: [0, 0],
      style: styleOption(this.app.opt("drawings.style")),
      tangent: tangentOption(this.app.opt("drawings.tangentEdges")),
    };
    sheet.views.push(front);
    const [vSide, hSide] = STANDARD3[sheet.projection];
    const vert: DrawingView = { id: this.nextId("v", [...used, front.id]), name: this.nextViewName(), type: "projected", parent: front.id, side: vSide, at: [0, 0] };
    sheet.views.push(vert);
    const side: DrawingView = { id: this.nextId("v", [...used, front.id, vert.id]), name: this.nextViewName(), type: "projected", parent: front.id, side: hSide, at: [0, 0] };
    sheet.views.push(side);
    await this.compute();
    const gs = [front, vert, side].map((v) => this.geometry.get(v.id));
    if (gs.some((g) => !g?.bounds)) {
      // Nothing to show (the model is missing or has no body): undo the insertion.
      this.doc = JSON.parse(before);
      for (const v of [front, vert, side]) this.geometry.delete(v.id);
      this.app.changed();
      return false;
    }
    const sizes = gs.map((g) => [g!.bounds![2] - g!.bounds![0], g!.bounds![3] - g!.bounds![1]]) as Sizes3;
    const after = JSON.stringify(this.doc);
    this.doc = JSON.parse(before);
    this.checkpoint("Standard 3 View");
    this.doc = JSON.parse(after);
    const s = this.sheet();
    if (this.app.opt("drawings.autoScale") !== false && !s.views.some((v) => ![front.id, vert.id, side.id].includes(v.id))) s.scale = autoScale(s, sizes);
    const k = s.scale[0] / s.scale[1];
    const at = place3(s, sizes, k);
    s.views.find((v) => v.id === front.id)!.at = at[0];
    s.views.find((v) => v.id === vert.id)!.at = at[1];
    s.views.find((v) => v.id === side.id)!.at = at[2];
    this.selected = [];
    this.app.changed();
    return true;
  }

  /** The views that follow `id` when it moves: the views projected from it, and theirs. */
  dependents(id: Id): Id[] {
    const out: Id[] = [];
    const walk = (p: Id) => {
      for (const v of this.doc.sheets.flatMap((s) => s.views)) if (v.type === "projected" && v.parent === p && !out.includes(v.id)) (out.push(v.id), walk(v.id));
    };
    walk(id);
    return out;
  }

  /**
   * Moves view `id` to `at` (sheet mm). A projected view stays aligned with its parent: it
   * moves only along the axis it does not share. The views projected from it move with it.
   * No undo step: the caller checkpoints once per drag.
   */
  moveView(id: Id, at: [number, number]) {
    const v = this.view(id);
    if (!v) return;
    const to: [number, number] = [at[0], at[1]];
    if (v.type === "projected") {
      const p = this.view(v.parent);
      if (p) to[sharedAxis(v.side)] = p.at[sharedAxis(v.side)];
    }
    const d = [to[0] - v.at[0], to[1] - v.at[1]];
    if (!d[0] && !d[1]) return;
    for (const x of [id, ...this.dependents(id)]) {
      const w = this.view(x)!;
      w.at = [w.at[0] + d[0], w.at[1] + d[1]];
    }
    this.app.dirty = true;
    this.app.changed();
  }

  /** Moves the geometry of views not in `keep` aside (at most 64 kept, the newest). */
  private retire(keep: Set<Id>) {
    for (const [id, g] of [...this.geometry]) {
      if (keep.has(id)) continue;
      const key = this.computedFor.get(id);
      if (key && !g.error) this.retired.set(id, { key, g });
      this.geometry.delete(id);
      this.computedFor.delete(id);
    }
    while (this.retired.size > 64) this.retired.delete(this.retired.keys().next().value!);
  }

  /** Deletes views and the views projected from them. */
  deleteViews(ids: Id[]) {
    const all = new Set(ids.flatMap((id) => [id, ...this.dependents(id)]));
    if (!all.size) return;
    this.checkpoint("Delete");
    for (const s of this.doc.sheets) s.views = s.views.filter((v) => !all.has(v.id));
    // Models no view shows any more go too.
    const shown = new Set(this.doc.sheets.flatMap((s) => s.views.map((v) => modelOf(this.doc, v))));
    this.doc.models = this.doc.models.filter((m) => shown.has(m.id));
    this.retire(new Set(this.doc.sheets.flatMap((s) => s.views.map((v) => v.id))));
    this.selected = [];
    this.app.changed();
  }

  /**
   * Sheet Properties: name, size, scale, type of projection, format. One undo step. A new
   * type of projection moves the projected views to the other side of their parents, so
   * each keeps showing the model from the same side (the top view goes from below the
   * front view to above it).
   */
  setSheet(patch: Partial<Pick<Sheet, "name" | "size" | "scale" | "projection" | "format">>) {
    const s = this.sheet();
    this.checkpoint("Sheet Properties");
    const flip = !!patch.projection && patch.projection !== s.projection;
    const old = new Map(s.views.map((v) => [v.id, [...v.at] as [number, number]]));
    Object.assign(s, patch);
    if ("format" in patch && !patch.format) delete s.format;
    if (flip) {
      const opposite = { above: "below", below: "above", left: "right", right: "left" } as const;
      const done = new Set<Id>(s.views.filter((v) => v.type === "model").map((v) => v.id));
      for (let pass = 0; pass < s.views.length && done.size < s.views.length; pass++)
        for (const v of s.views) {
          if (v.type !== "projected" || done.has(v.id) || !done.has(v.parent)) continue;
          const p = s.views.find((x) => x.id === v.parent)!;
          const o = old.get(v.id)!;
          const po = old.get(v.parent)!;
          const k = sharedAxis(v.side) === 0 ? 1 : 0;
          v.side = opposite[v.side];
          v.at = [...p.at] as [number, number];
          v.at[k] = p.at[k] - (o[k] - po[k]);
          done.add(v.id);
        }
    }
    this.app.changed();
    void this.compute();
  }

  /** Standard 3 View's PropertyManager, offering these files. */
  openStandard3(files: string[]) {
    this.pm = { kind: "standard3", files: [...files], chosen: files[0] ?? null, busy: false };
    this.app.changed();
  }

  select(ids: Id[]) {
    this.selected = ids;
    this.app.changed();
  }

  // ------------------------------------------------------------------ files

  /** Saves to `path` (Save As) or the drawing's file; the engine makes the model paths relative. */
  async save(path: string): Promise<boolean> {
    try {
      const sent = JSON.stringify(this.doc);
      const r = await invoke<{ doc: DrawingDocument }>("drw_save", { doc: JSON.parse(sent), path, from: this.path, overrides: this.overrides });
      r.doc.name = stem(path);
      const text = JSON.stringify(r.doc);
      // Edited while the engine was saving: the edits stay, unsaved.
      this.doc = afterSave(this.doc, sent, r.doc, (d) => d.models);
      this.doc.name = r.doc.name;
      this.path = path;
      this.app.dirty = false;
      this.app.documents.saved(path, text);
      this.app.flash(`Saved ${this.doc.name}`);
      this.app.changed();
      return true;
    } catch (e) {
      this.app.flash(`Save failed: ${(e as Error).message ?? e}`, "error");
      return false;
    }
  }
}

/** Opens an `.ocdrw` file through the engine. */
export async function openDrawing(app: App, path: string): Promise<DrawingSession> {
  const r = await invoke<{ doc: DrawingDocument; sourceVersion: number }>("drw_open", { path });
  const s = new DrawingSession(app, r.doc, path);
  s.doc.name = stem(path);
  return s;
}

