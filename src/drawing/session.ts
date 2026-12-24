/**
 * An open drawing (OVERHAUL_PLAN H2a). The document is plain JSON (`types.ts`); the engine
 * (`crates/oc-engine/src/drawing.rs`) finds the models, regenerates them (sharing the
 * regeneration cache with parts and assemblies) and answers each view with its exact
 * hidden-line removal. Undo is a stack of document snapshots, as for assemblies.
 *
 * A view's geometry depends only on its model and direction, so moving a view or changing
 * the sheet's scale redraws without asking the engine. The engine keeps results by the
 * contents of the files under a model (and saves them with the drawing): `refresh` asks it
 * which of the views still hold, and gets new ones for those whose model changed (H2b;
 * Rebuild, and whenever the window or the drawing comes to the front).
 */
import type { App } from "../app/app";
import type { Id } from "../core/types";
import { afterSave, fileKey } from "../app/documents";
import { unpack } from "../native/engine";
import { invoke } from "../native/tauri";
import type { Component } from "../assembly/types";
import { formatPrims, defaultSheet } from "./sheets";
import { autoScale, place3, STANDARD3, type Sizes3 } from "./layout";
import { modelOf, OPPOSITE, sharedAxis, viewDir, type ViewDir } from "./orient";
import { viewBox, viewPrims, type Prim, type StyleChoice } from "./display";
import { defaults, type ModelViewPM, type Palette, type ProjectedPM } from "./insert";
import { kindOf, styleOption, tangentOption } from "./options";
import type { DrawingDocument, DrawingView, ModelInfo, Orientation, Sheet, ViewGeometry, ViewsReply } from "./types";

export { styleOption, tangentOption };

const fileName = (p: string) => p.replace(/\\/g, "/").split("/").pop()!;
const stem = (p: string) => fileName(p).replace(/\.[^.]+$/, "");

/** A new drawing with one empty sheet (File > New > Drawing). */
export function newDrawing(n: number, standard = "ISO", size?: Sheet["size"], format?: string | null): DrawingDocument {
  const d = defaultSheet(standard);
  return {
    format: "opencad-drawing",
    version: 2,
    name: `Draw${n}`,
    units: "MMGS",
    models: [],
    sheets: [{ id: "s1", name: "Sheet1", size: size ?? d.size, scale: [1, 1], projection: d.projection, ...(format === null ? {} : { format: format ?? d.format }), views: [] }],
  };
}

/** The Standard 3 View PropertyManager: the model to insert (a part or assembly file). */
export interface Standard3PM {
  kind: "standard3";
  /** Files offered (the part the drawing was made from), and the one chosen. */
  files: string[];
  chosen: string | null;
  busy: boolean;
}

/** The PropertyManager of a running command (Drawing View's shows without one: `viewPM`). */
export type DrawingPM = Standard3PM | ModelViewPM | ProjectedPM;

/** `stale`: its model may have changed; shown until computed again. */
type Preview = { g?: ViewGeometry; info?: ModelInfo; stale?: boolean };
type Camera = { cx: number; cy: number; zoom: number };
type Request = { id: Id; model: Id; dir: number[]; x: number[]; have?: string };

export class DrawingSession {
  doc: DrawingDocument;
  /** The drawing file (none until saved). */
  path: string | null;
  /** Each view's geometry and the request it answered (model, direction). */
  geometry = new Map<Id, ViewGeometry>();
  private computedFor = new Map<Id, string>();
  /** Deleted views' results, by id with their key: undo brings them back without the engine. */
  private retired = new Map<Id, { key: string; g: ViewGeometry }>();
  /** Views kept as they are though their model changed (automatic update is off). */
  private late = new Set<Id>();
  /** The models as the last views request found them (path, regeneration errors). */
  models: ViewsReply["models"] = {};
  /** The active sheet. */
  sheetId: Id;
  /** Selected views (the sheet and its tree). */
  selected: Id[] = [];
  hover: Id | null = null;
  pm: DrawingPM | null = null;
  /** The Drawing View PropertyManager was closed for the selected view. */
  viewPMClosed = false;
  /** The View Palette's document (Task Pane). */
  palette: Palette | null = null;
  /** A view dragged from the View Palette. */
  dragging: { file: string; config: string; orientation: Orientation } | null = null;
  /** The sheet point under a window position, when the pointer is over the sheet view. */
  sheetPoint: ((x: number, y: number) => [number, number] | null) | null = null;
  /** The sheet whose tab is being renamed; the one Confirm Delete asks about. */
  renaming: Id | null = null;
  deletingSheet: Id | null = null;
  /** The pointer on the sheet (mm) while a view is being placed. */
  pointer: [number, number] | null = null;
  computing = false;
  /** Documents open with unsaved edits, by file (as an assembly's overrides). */
  overrides: Record<string, string> = {};
  private cameras = new Map<Id, Camera>();
  /** Pieces of views not on a sheet (the pointer's, the palette's), by model and direction. */
  private previews = new Map<string, Preview>();
  private wanted: { key: string; model: Component; dir: ViewDir }[] = [];
  private previewing = false;
  private undoStack: { doc: string; label: string }[] = [];
  private redoStack: { doc: string; label: string }[] = [];
  private pending: Promise<void> | null = null;
  private again = false;
  /** The next request covers every view, whose files may have changed (`refresh`). */
  private recheck = false;
  /** The next request updates views of changed models though automatic update is off. */
  private forced = false;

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

  /** The active sheet's pan and zoom: sheet point at the canvas centre, pixels per mm. Null: fit. */
  get camera(): Camera | null {
    return this.cameras.get(this.sheetId) ?? null;
  }

  set camera(c: Camera | null) {
    if (c) this.cameras.set(this.sheetId, c);
    else this.cameras.delete(this.sheetId);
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

  /** The view whose Drawing View PropertyManager shows: the one selected, with no command. */
  get viewPM(): DrawingView | null {
    return !this.pm && !this.viewPMClosed && this.selected.length === 1 ? (this.view(this.selected[0]) ?? null) : null;
  }

  modelOfView(v: DrawingView): Component | undefined {
    const id = modelOf(this.doc, v);
    return this.doc.models.find((m) => m.id === id);
  }

  /** A model's file: where the engine found it, else where the document says. */
  fileOf(m: Component): string {
    return this.models[m.id]?.path ?? m.absPath ?? m.path;
  }

  // ------------------------------------------------------------------ views

  /**
   * Asks the engine whether every view's model is as it was, and for new views where it is
   * not. `update` (Rebuild) computes them though Options > Drawings > Performance > Allow
   * auto-update is off; without it they stay, marked out of date.
   */
  refresh(update = false): Promise<void> {
    this.recheck = true;
    this.forced ||= update;
    for (const p of this.previews.values()) p.stale = true;
    // Deleted views' results may be out of date too: undo asks for them again.
    this.retired.clear();
    return this.compute();
  }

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
  private stale(all = false) {
    const reqs: (Request & { key: string })[] = [];
    let revived = false;
    for (const s of this.doc.sheets)
      for (const v of s.views) {
        const d = viewDir(this.doc, v, s.projection);
        const model = modelOf(this.doc, v);
        if (!d || !model) continue;
        const m = this.doc.models.find((c) => c.id === model);
        const key = JSON.stringify([model, m?.path, m?.config, d.dir, d.x]);
        const known = this.computedFor.get(v.id) === key ? this.geometry.get(v.id) : undefined;
        if (known && !all) continue;
        const old = this.retired.get(v.id);
        if (old?.key === key) {
          this.geometry.set(v.id, old.g);
          this.computedFor.set(v.id, key);
          this.retired.delete(v.id);
          revived = true;
          continue;
        }
        reqs.push({ id: v.id, model, dir: d.dir, x: d.x, key, ...(known?.key ? { have: known.key } : {}) });
      }
    return { reqs, revived };
  }

  private async computeOnce() {
    const [recheck, forced] = [this.recheck, this.forced];
    this.recheck = this.forced = false;
    const { reqs: all, revived } = this.stale(recheck);
    const reqs: Request[] = all.map(({ key, ...q }) => (this.computedFor.set(q.id, key), q));
    // Views deleted since: their geometry is kept aside.
    this.retire(new Set(this.doc.sheets.flatMap((s) => s.views.map((v) => v.id))));
    if (revived) this.app.changed();
    if (!reqs.length) return;
    // Checking views that are there is quick and silent; new ones are announced.
    this.computing = reqs.some((q) => !q.have);
    if (this.computing) this.app.changed();
    // The sheet on screen first.
    const shown = new Set(this.sheet()?.views.map((v) => v.id));
    const update = forced || this.app.opt("drawings.perf.autoUpdate") !== false;
    try {
      for (const views of [reqs.filter((q) => shown.has(q.id)), reqs.filter((q) => !shown.has(q.id))]) if (views.length) await this.request(views, update);
    } catch (e) {
      // Not answered: asked for again by the next change (a view kept from before stays).
      for (const q of reqs) if (!q.have) this.computedFor.delete(q.id);
      this.app.flash(`Drawing views failed: ${(e as Error).message ?? e}`, "error");
    } finally {
      this.computing = false;
      this.app.changed();
    }
  }

  private async request(views: Request[], update: boolean) {
    const buf = await invoke<ArrayBuffer>("drw_views", { doc: this.doc, path: this.path, views, quality: this.quality, overrides: this.overrides, update });
    const r = unpack(buf) as ViewsReply;
    let failed: ViewGeometry | undefined;
    const had = new Set(views.filter((q) => q.have).map((q) => q.id));
    for (const g of r.views) {
      // The engine may know the changed model already (from the View Palette, or a view
      // placed since): without automatic update a view that is there stays all the same.
      if (!g.same && !update && had.has(g.id)) {
        this.late.add(g.id);
        continue;
      }
      this.late.delete(g.id);
      if (g.same) continue;
      if (g.error && this.geometry.get(g.id)?.error !== g.error) failed ??= g;
      this.geometry.set(g.id, g);
    }
    Object.assign(this.models, r.models);
    if (failed) this.app.flash(`${this.view(failed.id)?.name ?? "A view"}: ${failed.error}`, "error");
    this.app.changed();
  }

  /** Every view as the engine is asked for it (saving its result with the drawing). */
  private allRequests(): Request[] {
    return this.stale(true).reqs.map(({ id, model, dir, x }) => ({ id, model, dir, x }));
  }

  // --------------------------------------------------------------- previews

  private previewKey = (m: Component, d: ViewDir) => JSON.stringify([m.path, m.absPath, m.config, d.dir, d.x]);

  /** The pieces of a view of `model` that is not on a sheet; undefined until computed (the
   * app is told when it is). `first` puts it before those still waiting. */
  preview(model: Component, dir: ViewDir, first = false): ViewGeometry | undefined {
    const key = this.previewKey(model, dir);
    const known = this.previews.get(key);
    if (known && !known.stale) return known.g;
    const at = this.wanted.findIndex((w) => w.key === key);
    if (at < 0) this.wanted.push({ key, model, dir });
    // The pointer has moved on from other views asked for this way.
    if (first) {
      const i = this.wanted.findIndex((w) => w.key === key);
      if (i > 0) this.wanted.unshift(...this.wanted.splice(i, 1));
    }
    void this.runPreviews();
    return known?.g;
  }

  /** What is known of `model` from its previews: configurations, box. */
  previewInfo(model: Component): ModelInfo | undefined {
    const head = JSON.stringify([model.path, model.absPath, model.config]).slice(0, -1);
    for (const [k, v] of this.previews) if (v.info && k.startsWith(head)) return v.info;
    return undefined;
  }

  private async runPreviews() {
    if (this.previewing) return;
    this.previewing = true;
    try {
      while (this.wanted.length) {
        const w = this.wanted.shift()!;
        // Asked for: not queued again, and what is known of it is shown meanwhile.
        const slot: Preview = { ...this.previews.get(w.key), stale: false };
        this.previews.set(w.key, slot);
        try {
          const doc = { ...this.doc, models: [{ ...w.model, id: "$new" }], sheets: [] };
          const views = [{ id: "$new", model: "$new", dir: w.dir.dir, x: w.dir.x }];
          const r = unpack(await invoke<ArrayBuffer>("drw_views", { doc, path: this.path, views, quality: this.quality, overrides: this.overrides })) as ViewsReply;
          slot.g = r.views[0];
          slot.info = r.models["$new"];
        } catch (e) {
          slot.g = { id: "$new", n: 0, error: String((e as Error).message ?? e) };
        }
        this.app.changed();
      }
    } finally {
      this.previewing = false;
    }
  }

  /** Gives a view just placed the pieces of its preview. */
  adopt(v: DrawingView, g: ViewGeometry) {
    const d = this.dirOf(v);
    const m = this.modelOfView(v);
    if (!d || !m) return;
    this.geometry.set(v.id, { ...g, id: v.id });
    this.computedFor.set(v.id, JSON.stringify([m.id, m.path, m.config, d.dir, d.x]));
    const info = this.previewInfo(m) ?? this.previewInfo({ ...m, id: "$new" });
    if (info) this.models[m.id] = info;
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

  /** Whether a view's model changed since the view was computed (automatic update is off). */
  outdated(v: DrawingView): boolean {
    const m = this.modelOfView(v);
    return this.late.has(v.id) || (!!m && !!this.models[m.id]?.outdated);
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
  nextViewName() {
    const names = this.doc.sheets.flatMap((s) => s.views.map((v) => v.name));
    let n = 1;
    while (names.includes(`Drawing View${n}`)) n++;
    return `Drawing View${n}`;
  }

  nextViewId() {
    return this.nextId("v", this.doc.sheets.flatMap((s) => s.views.map((v) => v.id)));
  }

  /** The model for a file in a configuration: an existing one, or a new one (its path
   * absolute until the drawing is saved). */
  modelFor(path: string, config = "Default"): Id {
    const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
    const found = this.doc.models.find((m) => m.config === config && [m.absPath, m.path, this.models[m.id]?.path].some((p) => p && norm(p) === norm(path)));
    if (found) return found.id;
    // Another configuration of a file shown already: the same (relative) path.
    const same = this.doc.models.find((m) => [m.absPath, m.path, this.models[m.id]?.path].some((p) => p && norm(p) === norm(path)));
    const id = this.nextId("m", this.doc.models.map((m) => m.id));
    const file = path.replace(/\\/g, "/");
    this.doc.models.push(same ? { ...same, id, config } : { id, kind: kindOf(file), path: file, absPath: file, config });
    return id;
  }

  /** Models no view shows any more leave the document. */
  private pruneModels() {
    const shown = new Set(this.doc.sheets.flatMap((s) => s.views.map((v) => modelOf(this.doc, v))));
    this.doc.models = this.doc.models.filter((m) => shown.has(m.id));
  }

  /**
   * Standard 3 View of a part or assembly: its front view and two views projected from it, scaled to fit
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
      ...defaults(this),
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
      const k = sharedAxis(v.side);
      if (p && k !== null) to[k] = p.at[k];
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
    this.pruneModels();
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
  setSheet(patch: Partial<Pick<Sheet, "name" | "size" | "scale" | "projection" | "format">>, id = this.sheetId) {
    const s = this.doc.sheets.find((x) => x.id === id)!;
    this.checkpoint("Sheet Properties");
    const flip = !!patch.projection && patch.projection !== s.projection;
    const old = new Map(s.views.map((v) => [v.id, [...v.at] as [number, number]]));
    Object.assign(s, patch);
    if ("format" in patch && !patch.format) delete s.format;
    if (flip) {
      const done = new Set<Id>(s.views.filter((v) => v.type === "model").map((v) => v.id));
      for (let pass = 0; pass < s.views.length && done.size < s.views.length; pass++)
        for (const v of s.views) {
          if (v.type !== "projected" || done.has(v.id) || !done.has(v.parent)) continue;
          const p = s.views.find((x) => x.id === v.parent)!;
          const o = old.get(v.id)!;
          const po = old.get(v.parent)!;
          const shared = sharedAxis(v.side);
          v.side = OPPOSITE[v.side];
          v.at = [0, 1].map((k) => (k === shared ? p.at[k] : p.at[k] - (o[k] - po[k]))) as [number, number];
          done.add(v.id);
        }
    }
    this.app.changed();
    void this.compute();
  }

  /**
   * The Drawing View PropertyManager: changes a view's own settings (undefined: back to its
   * parent's or the sheet's). One undo step.
   */
  setView(ids: Id[], patch: Partial<Pick<DrawingView, "scale" | "sheetScale" | "style" | "tangent">> & { orientation?: Orientation; config?: string }, label = "Drawing View") {
    const views = ids.map((id) => this.view(id)).filter((v) => !!v);
    if (!views.length) return;
    this.checkpoint(label);
    const { orientation, config, ...own } = patch;
    for (const v of views) {
      Object.assign(v, own);
      for (const k of ["scale", "sheetScale", "style", "tangent"] as const) if (v[k] === undefined) delete v[k];
      if (v.type !== "model") continue;
      if (orientation) v.orientation = orientation;
      const m = this.modelOfView(v);
      if (config && m && m.config !== config) v.model = this.modelFor(this.fileOf(m), config);
    }
    this.pruneModels();
    this.app.changed();
    void this.compute();
  }

  // ------------------------------------------------------------------ sheets

  activateSheet(id: Id) {
    if (this.sheetId === id || !this.doc.sheets.some((s) => s.id === id)) return;
    this.sheetId = id;
    this.selected = [];
    this.hover = null;
    if (this.pm?.kind === "projected") this.pm = null;
    this.app.changed();
  }

  /** The next free `Sheet<n>`. */
  nextSheetName() {
    let n = this.doc.sheets.length + 1;
    while (this.doc.sheets.some((s) => s.name === `Sheet${n}`)) n++;
    return `Sheet${n}`;
  }

  /** Add Sheet: a new last sheet as the active one (its size, format, projection and scale
   * unless given), which becomes active. */
  addSheet(given: Partial<Pick<Sheet, "name" | "size" | "scale" | "projection" | "format">> = {}) {
    const { size, scale, projection, format } = this.sheet();
    this.checkpoint("Add Sheet");
    const s: Sheet = { id: this.nextId("s", this.doc.sheets.map((x) => x.id)), name: this.nextSheetName(), size: { ...size }, scale: [...scale], projection, ...(format ? { format } : {}), views: [], ...given };
    if (!s.format) delete s.format;
    this.doc.sheets.push(s);
    this.activateSheet(s.id);
    return s.id;
  }

  /** Renames a sheet; false when another sheet has that name. */
  renameSheet(id: Id, name: string): boolean {
    const s = this.doc.sheets.find((x) => x.id === id);
    const to = name.trim();
    if (!s || !to || s.name === to) return true;
    if (this.doc.sheets.some((x) => x.id !== id && x.name.toLowerCase() === to.toLowerCase())) {
      this.app.flash(`The drawing has a sheet named ${to} already.`, "error");
      return false;
    }
    this.checkpoint("Rename Sheet");
    s.name = to;
    this.app.changed();
    return true;
  }

  /** Moves a sheet to position `to` among the others. */
  moveSheet(id: Id, to: number) {
    const from = this.doc.sheets.findIndex((s) => s.id === id);
    const at = Math.max(0, Math.min(this.doc.sheets.length - 1, to));
    if (from < 0 || from === at) return;
    this.checkpoint("Reorder Sheets");
    this.doc.sheets.splice(at, 0, ...this.doc.sheets.splice(from, 1));
    this.app.changed();
  }

  /** Deletes a sheet and its views (never the last one). */
  deleteSheet(id: Id) {
    const at = this.doc.sheets.findIndex((s) => s.id === id);
    if (at < 0 || this.doc.sheets.length < 2) return;
    this.checkpoint("Delete Sheet");
    this.doc.sheets.splice(at, 1);
    this.pruneModels();
    this.retire(new Set(this.doc.sheets.flatMap((s) => s.views.map((v) => v.id))));
    if (this.sheetId === id) this.activateSheet(this.doc.sheets[Math.min(at, this.doc.sheets.length - 1)].id);
    this.selected = this.selected.filter((v) => this.view(v));
    this.app.changed();
  }

  // ------------------------------------------------------------------ PropertyManagers

  /** The files the drawing shows, each once. */
  modelFiles(): string[] {
    return [...new Set(this.doc.models.map((m) => this.fileOf(m).replace(/\\/g, "/")))];
  }

  /** The files a new view is offered without browsing, each once: `first`, those the drawing
   * shows, then the other open parts and assemblies. */
  offered(first: string[] = []): string[] {
    const files = [...first, ...this.modelFiles(), ...this.app.documents.openModels()].map((f) => f.replace(/\\/g, "/"));
    return files.filter((f, i) => files.findIndex((g) => fileKey(g) === fileKey(f)) === i);
  }

  private startPM(pm: DrawingPM) {
    this.pm = pm;
    this.pointer = null;
    this.selected = [];
    this.app.changed();
  }

  /** Standard 3 View's PropertyManager, offering these files. */
  openStandard3(files: string[]) {
    this.startPM({ kind: "standard3", files: [...files], chosen: files[0] ?? null, busy: false });
  }

  /** Model View's PropertyManager, offering these files. */
  openModelView(files: string[] = this.offered()) {
    this.startPM({ kind: "modelView", step: "model", files: [...files], chosen: files[0] ?? null, config: "Default", orientation: "front", ...defaults(this), scale: null, autoProject: this.app.opt("drawings.autoProject") !== false });
  }

  /** Projected View from the selected view, the sheet's only one, or one to be clicked. */
  openProjected(parent: Id | null = this.selected.length === 1 ? this.selected[0] : this.sheet().views.length === 1 ? this.sheet().views[0].id : null) {
    this.startPM({ kind: "projected", parent, placed: [] });
  }

  /** Closes the PropertyManager (OK and Esc after placing; Cancel before). */
  closePM() {
    this.pm = null;
    this.pointer = null;
    this.dragging = null;
    this.app.changed();
  }

  select(ids: Id[]) {
    if (ids.length !== 1 || ids[0] !== this.selected[0]) this.viewPMClosed = false;
    this.selected = ids;
    this.app.changed();
  }

  // ------------------------------------------------------------------ files

  /** Saves to `path` (Save As) or the drawing's file; the engine makes the model paths relative. */
  async save(path: string): Promise<boolean> {
    try {
      const sent = JSON.stringify(this.doc);
      const r = await invoke<{ doc: DrawingDocument }>("drw_save", { doc: JSON.parse(sent), path, from: this.path, views: this.allRequests(), overrides: this.overrides });
      r.doc.name = stem(path);
      const text = JSON.stringify(r.doc);
      // The views up to date now: the save changes their models' paths, not the models.
      const held = new Set(this.stale(true).reqs.filter((q) => this.geometry.has(q.id) && this.computedFor.get(q.id) === q.key).map((q) => q.id));
      // Edited while the engine was saving: the edits stay, unsaved.
      this.doc = afterSave(this.doc, sent, r.doc, (d) => d.models);
      this.doc.name = r.doc.name;
      for (const { id, key } of this.stale(true).reqs) if (held.has(id)) this.computedFor.set(id, key);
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

