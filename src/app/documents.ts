/**
 * The open documents (OVERHAUL_PLAN M1). {@link DocumentState} is everything that belongs to
 * one part, assembly or drawing and not to the application; `App` reads and writes its
 * {@link DocumentFields} under the same names (`app.doc`, `app.selection`, `app.pm`, ...) as
 * accessors onto the active document, or onto a given one with `App.at`. {@link Documents}
 * holds the open ones: the tabs in order, the parts and assemblies edited without a tab of
 * their own, and the one version of every modified file that all of them read.
 */
import type { AssemblySession } from "../assembly/session";
import type { ContextEntry } from "../assembly/context";
import type { AsmMeasureReply } from "../assembly/types";
import type { DrawingSession } from "../drawing/session";
import type { SheetDialogState } from "../drawing/DrawingPM";
import type { GeomRef, Id, PartDocument, RebuildResult } from "../core/types";
import { DOC_VERSION } from "../core/types";
import { capturePart, pruneConfigurations } from "../core/configurations";
import { migrateDocument } from "../core/migrate";
import type { CameraState } from "../render/camera";
import type { SketchEditor } from "../sketch/editor";
import type { ModifyTarget, PMState, SelItem, SketchSession } from "./app";
import { History } from "./history";

export function newPartDocument(n: number): PartDocument {
  return { format: "opencad-part", version: DOC_VERSION, name: `Part${n}`, units: "MMGS", features: [], rollback: null };
}

/** The fields `App` has as accessors: see each one's note. */
export class DocumentFields {
  /** The part (unused, and empty, while an assembly or drawing is the document). */
  doc: PartDocument;
  result: RebuildResult | null = null;
  previewResult: RebuildResult | null = null;
  /** A rebuild is on its way (any of several started one after another). */
  rebuilding = false;
  rebuildsInFlight = 0;
  /** This document has unsaved changes of its own (`dirty` also counts an assembly's components). */
  modified = false;
  fileHandle: FileSystemFileHandle | null = null;
  /** A part opened through the native file dialog: its path (Save writes there). */
  filePath: string | null = null;
  /** The open assembly (native app only, OVERHAUL_PLAN G1a). */
  asm: AssemblySession | null = null;
  /** The open drawing (OVERHAUL_PLAN H2a; the native engine). */
  drw: DrawingSession | null = null;
  /** The Sheet Format/Size dialog (a new drawing) or Sheet Properties. */
  sheetDialog: SheetDialogState | null = null;

  selection: SelItem[] = [];
  hover: SelItem | null = null;
  sketch: SketchSession | null = null;
  /** Active sketch tool id (line, circle, ...) or null for the select tool. */
  tool: string | null = null;
  pm: PMState | null = null;
  /** Active selection box of a field PropertyManager (patterns, mirror, shell). */
  pmField = "seeds";
  /** Inline "Modify" dimension editor. */
  modify: { dimId: Id; x: number; y: number; isNew: boolean; target?: ModifyTarget } | null = null;
  /** Left pane tab: the FeatureManager or the ConfigurationManager (G1e). */
  leftTab: "tree" | "config" = "tree";
  /** Add Configuration / Configuration Properties / Add Display State dialog (G1e). */
  configDialog: { mode: "add" | "props" | "addDisplay" | "displayProps"; id?: Id } | null = null;
  /** Features whose dimensions are shown in the graphics area (double-click a feature). */
  shownDims: Id[] = [];
  /** A part dimension changed and the model has not been rebuilt yet (traffic light). */
  needsRebuild = false;
  dirtyFeatures = new Set<Id>();
  cursorSketch: [number, number] | null = null;
  /** Interactive sketch editor (made by the viewport while a sketch is open). */
  editor: SketchEditor | null = null;
  /** Sketch tool picked before a sketch plane was chosen. */
  pendingTool: string | null = null;
  /** "Select a plane" state after clicking Sketch with nothing selected. */
  pendingSketch = false;
  /** Part-level undo history (sketch edits have their own while a sketch is open). */
  history = new History();
  /**
   * Section View (view-only, not a feature): the plane, offset and side kept. `on` keeps
   * the section displayed after the PropertyManager closes.
   */
  section: { on: boolean; ref: GeomRef; offset: number; flip: boolean } | null = null;
  /** Results of the last equation evaluation (Equations dialog "Evaluates to"). */
  equationResults: { values: Record<string, number>; errors: Record<string, string> } = { values: {}, errors: {} };
  /** Entities under the cursor offered by Select Other (right-click > Select Other). */
  selectOther: { x: number; y: number; items: SelItem[] } | null = null;
  /** Measure dialog (Evaluate > Measure) is open: selections are measured. */
  measureOpen = false;
  measureResult: { distance: number; p1: [number, number, number]; p2: [number, number, number] } | null = null;
  /** Measure in an assembly (G1c): the selected entities at their occurrences' placements. */
  asmMeasure: AsmMeasureReply | null = null;
  measureSeq = 0;
  /** Tree item being renamed in place, and a counter that collapses all tree items. */
  renaming: Id | null = null;
  treeCollapse = 0;
  previewTimer = 0;

  constructor(doc: PartDocument) {
    this.doc = doc;
  }
}

/** The view of a document's tab: the camera (`ViewCamera.save`) and the display style. */
export interface ViewState {
  camera: CameraState;
  style: string;
}

/** FeatureManager state (M3 adds order and folders here). */
export interface TreeState {
  /** Rows opened or closed by the user, by id. */
  expanded: Record<string, boolean>;
  filter: string;
  /** Scrolled by so many pixels. */
  top: number;
  matesOpen: boolean;
  /** The selected row last brought into view. */
  shown: string | null;
  /** The `treeCollapse` these rows were last collapsed for. */
  collapseSeen: number;
}

export const newTree = (): TreeState => ({ expanded: {}, filter: "", top: 0, matesOpen: true, shown: null, collapseSeen: 0 });

export type DocumentKind = "part" | "assembly" | "drawing";

/** Numbers for documents and engine sessions: every one of them its own. */
let numbers = 0;
export const nextNumber = () => ++numbers;

/** One open document. */
export class DocumentState extends DocumentFields {
  /** Its number: the engine's session (a part's results are kept under it). */
  readonly id = nextNumber();
  /** The view of its tab; null: not shown yet (the view is fitted when it is). */
  view: ViewState | null = null;
  tree: TreeState = newTree();
  /** The assembly this document was opened from, and the component (Return to Assembly). */
  parent: { doc: DocumentState; instance: Id } | null = null;
  /** Edit Part in context (G1d): this assembly's tab shows and edits this part. */
  editing: { part: DocumentState; file: string; context: ContextEntry } | null = null;
  /** Its picture in the document switcher (a data URL), taken when its tab was left. */
  picture: string | null = null;
  /** `Documents.clock` when its last build or views were asked for. */
  builtAt = 0;
  /** Changed from elsewhere while it was not shown: rebuilt when it is. */
  outdated = false;
  /** Zoom to fit asked for while it was not shown. */
  fitWhenShown = false;
  closed = false;

  get kind(): DocumentKind {
    return this.drw ? "drawing" : this.asm ? "assembly" : "part";
  }

  get name(): string {
    return this.drw?.name ?? this.asm?.name ?? this.doc.name;
  }

  /** Its file (`/` between folders), or null while it has none. */
  get path(): string | null {
    const p = this.drw ? this.drw.path : this.asm ? this.asm.path : this.filePath;
    return p ? p.replace(/\\/g, "/") : null;
  }

  /** The name on its tab and in lists: the file's, or the document's with its extension. */
  get title(): string {
    return this.path?.split("/").pop() ?? `${this.name}.${{ part: "ocpart", assembly: "ocasm", drawing: "ocdrw" }[this.kind]}`;
  }

  /** Its name without the extension (tabs, the Window menu). */
  get label(): string {
    return this.title.replace(/\.[^.]+$/, "");
  }

  /** The files a drawing is of. */
  get models(): string[] {
    return this.drw ? modelFiles(this.drw) : [];
  }

  /** Unsaved changes: its own, or in components it shows from memory. */
  get dirty(): boolean {
    return this.modified || (this.asm?.unsaved?.().length ?? 0) > 0;
  }
  set dirty(v: boolean) {
    this.modified = v;
  }

  /** The new part an app or window starts with, not touched yet: replaced, not kept beside. */
  get untouched(): boolean {
    return this.kind === "part" && !this.path && !this.fileHandle && !this.modified && !this.doc.features.length && !this.history.canUndo && !this.history.canRedo && !this.sketch && !this.pm && !this.sheetDialog;
  }

  /** Its text as saved or as other documents read it (an assembly's document only). */
  text(): string {
    return this.drw ? JSON.stringify(this.drw.doc) : this.asm ? JSON.stringify(this.asm.doc) : partText(this.doc);
  }

  /** Its file changed in another document (an in-context reference updated): the new text,
   * as an undoable step. */
  take(text: string) {
    if (this.asm) {
      this.asm.checkpoint("Edit");
      this.asm.doc = JSON.parse(text);
    } else if (!this.drw) {
      this.history.push(this.doc, "Update In-Context References");
      this.doc = migrateDocument(JSON.parse(text));
    }
    this.modified = true;
    this.outdated = true;
  }

  /** What restoring the document needs (M2 journals it): plain JSON. */
  record(): DocumentRecord {
    return {
      id: this.id,
      kind: this.kind,
      name: this.name,
      path: this.path,
      modified: this.modified,
      text: this.modified || !this.path ? this.text() : null,
      view: this.view,
      sheet: this.drw ? { id: this.drw.sheetId, camera: this.drw.camera } : null,
      tree: this.tree,
      leftTab: this.leftTab,
      parent: this.parent ? { id: this.parent.doc.id, instance: this.parent.instance } : null,
    };
  }
}

export interface DocumentRecord {
  id: number;
  kind: DocumentKind;
  name: string;
  path: string | null;
  modified: boolean;
  /** The document, unless its file has it as it is. */
  text: string | null;
  view: ViewState | null;
  sheet: { id: Id; camera: DrawingSession["camera"] } | null;
  tree: TreeState;
  leftTab: "tree" | "config";
  parent: { id: number; instance: Id } | null;
}

/** A part as saved: the active configuration's entries current (G1e). */
export function partText(doc: PartDocument): string {
  if (doc.configurations) {
    capturePart(doc);
    pruneConfigurations(doc, (id) => doc.features.some((f) => f.id === id));
  }
  return JSON.stringify(doc, null, 1);
}

/** The names `App` forwards to its document. */
export const DOCUMENT_FIELDS = [...Object.keys(new DocumentFields(newPartDocument(1))), "dirty"] as (keyof DocumentFields | "dirty")[];

/** One file, however it is written: Windows (a drive or a share) ignores case, the browser's
 * workspace does not. */
export const fileKey = (path: string) => {
  const f = path.replace(/\\/g, "/");
  return /^([a-z]:|\/\/)/i.test(f) ? f.toLowerCase() : f;
};

/** What {@link Documents} needs of the app. */
export interface DocumentsHost {
  /** Several documents at once (the native engine); the Electron app has one. */
  multiple: boolean;
  /** The active tab changes: the view kept in `from` and shown for `to` (null: closed). */
  show(from: DocumentState | null, to: DocumentState): void;
  /** Rebuilds what is shown (out of date, or never built). */
  refresh(d: DocumentState): void;
  /** Its tab and its last use are gone. */
  closed(d: DocumentState): void;
}

/**
 * The document to go on with after a save. The engine answers with what it wrote (`saved`: the
 * references' paths as from its file); a document edited since it was `sent` keeps the edits
 * and takes only those paths.
 */
export function afterSave<D>(now: D, sent: string, saved: D, refs: (d: D) => { id: Id; path: string; absPath?: string }[]): D {
  if (JSON.stringify(now) === sent) return saved;
  const before = new Map(refs(JSON.parse(sent)).map((r) => [r.id, r.path]));
  const after = new Map(refs(saved).map((r) => [r.id, r]));
  for (const r of refs(now)) {
    const s = after.get(r.id);
    if (!s || before.get(r.id) !== r.path) continue;
    r.path = s.path;
    if (s.absPath) r.absPath = s.absPath;
  }
  return now;
}

/** A modified document to ask about. `doc`: open, with a tab or without; `file`: its file. */
export interface Unsaved {
  doc: DocumentState | null;
  file: string | null;
  title: string;
  kind: DocumentKind;
}

export class Documents {
  /** The documents with a tab, in tab order. */
  tabs: DocumentState[];
  /** The tab shown. */
  front: DocumentState;
  /** Documents edited without a tab (Edit Part in context, in-context updates): their undo. */
  untabbed: DocumentState[] = [];
  /** The tabs, most recently shown first. */
  recent: DocumentState[];
  /**
   * Every modified file as it is now, whichever tab changed it: what assemblies and drawings
   * read instead of the disk (their `overrides` are this object).
   */
  readonly memory: Record<string, string> = {};
  /** Goes up with every change of a file's content. */
  clock = 0;
  private readonly changes = new Map<string, { hash: number; at: number }>();

  constructor(
    private readonly host: DocumentsHost,
    first: DocumentState,
  ) {
    this.tabs = [first];
    this.recent = [first];
    this.front = first;
  }

  /** The document edited: the front tab's, or the part it edits in context. */
  get active(): DocumentState {
    return this.front.editing?.part ?? this.front;
  }

  get multiple() {
    return this.host.multiple;
  }

  // ------------------------------------------------------------------ files

  /** The name `file` has in `memory` (as first written there), or its own. */
  private nameOf(file: string): string {
    const f = file.replace(/\\/g, "/");
    if (f in this.memory) return f;
    const k = fileKey(f);
    return Object.keys(this.memory).find((x) => fileKey(x) === k) ?? f;
  }

  /** A modified file's text, or undefined when its file on the disk is current. */
  textOf(file: string): string | undefined {
    return this.memory[this.nameOf(file)];
  }

  /** `file` now reads `text` (null: as it is on the disk, whatever that was). */
  private touch(file: string, text: string | null) {
    const k = fileKey(file);
    const h = text === null ? NaN : hash(text);
    if (this.changes.get(k)?.hash === h) return;
    this.changes.set(k, { hash: h, at: ++this.clock });
  }

  /** `file` changed in memory (an edit in some document). An open document of it, unless it
   * is the active one's own edit, takes the text as an undoable step. */
  write(file: string, text: string, by: DocumentState | null = null) {
    const f = this.nameOf(file);
    this.memory[f] = text;
    this.touch(f, text);
    const d = this.find(f);
    if (d && d !== by) d.take(text);
  }

  /** `file` was saved as `text`: the disk is current, unless it was changed while it was
   * written. Then the change stays: an open document of it modified, the others reading it
   * from memory. */
  saved(file: string, text: string) {
    const d = this.find(file);
    const f = this.nameOf(file);
    const now = d ? d.text() : (this.memory[f] ?? text);
    if (d) d.modified = now !== text;
    if (now === text || d?.kind === "drawing") {
      delete this.memory[f];
      this.touch(file, text);
    } else {
      this.memory[f] = now;
      this.touch(f, now);
    }
  }

  /** The unsaved changes of `file` are given up: everyone reads the disk again. */
  discard(file: string) {
    const f = this.nameOf(file);
    if (!(f in this.memory)) return;
    delete this.memory[f];
    this.touch(f, null);
  }

  /** The unsaved changes of `d` go where the other documents read them. */
  publish(d: DocumentState) {
    const path = d.path;
    if (!path || d.closed || d.kind === "drawing") return;
    if (d.modified) this.write(path, d.text(), d);
    else if (this.nameOf(path) in this.memory) this.discard(path);
  }

  /** Whether a file `d` shows changed since it was built. */
  stale(d: DocumentState): boolean {
    const at = (f: string) => this.changes.get(fileKey(f))?.at ?? 0;
    if (d.asm) return d.asm.files.some((f) => at(f) > d.builtAt);
    if (d.drw) {
      const models = modelFiles(d.drw);
      // An assembly's own parts are not listed: any change since may show in its views.
      if (models.some((f) => /\.ocasm$/i.test(f)) && this.clock > d.builtAt) return true;
      return models.some((f) => at(f) > d.builtAt);
    }
    return false;
  }

  /** The files `d` shows (its own not included). */
  uses(d: DocumentState): string[] {
    return d.asm ? d.asm.files : d.drw ? modelFiles(d.drw) : [];
  }

  /** The open parts and assemblies that have a file, in tab order: what a command that asks
   * for a model offers without browsing (a drawing's Model View, the View Palette). */
  openModels(): string[] {
    return this.tabs.filter((d) => d.kind !== "drawing" && d.path).map((d) => d.path!.replace(/\\/g, "/"));
  }

  // ------------------------------------------------------------------ tabs

  /** The open document of `file`, with a tab or without. */
  find(file: string): DocumentState | undefined {
    const k = fileKey(file);
    return [...this.tabs, ...this.untabbed].find((d) => d.path && fileKey(d.path) === k);
  }

  /** The tab that shows `d`: its own, or the assembly's it is edited in. */
  tabOf(d: DocumentState): DocumentState | undefined {
    if (this.front === d || this.front.editing?.part === d) return this.front;
    return this.tabs.find((t) => t === d) ?? this.tabs.find((t) => t.editing?.part === d);
  }

  /** Shows tab `d`. */
  activate(d: DocumentState) {
    if (d === this.front || !this.tabs.includes(d)) return;
    const from = this.front;
    this.leave();
    this.front = d;
    this.recent = [d, ...this.recent.filter((x) => x !== d)];
    this.host.show(from, d);
    this.bringUp();
  }

  /** The active document is left (for another tab, or for the assembly it is edited in):
   * what the others read of it is current. */
  leave() {
    const d = this.active;
    d.hover = null;
    d.selectOther = null;
    if (d.asm) d.asm.placing = null;
    this.publish(d);
  }

  /** The active document is out of date, or changed elsewhere: it is rebuilt. */
  bringUp() {
    const d = this.active;
    if (d.outdated || this.stale(d)) {
      d.outdated = false;
      this.host.refresh(d);
    }
  }

  /**
   * Opens `d` in a tab and shows it: after `parent`'s tabs when it was opened from there,
   * else last. An untouched new part gives its tab up. With one document at a time (the
   * Electron app) it replaces the open one.
   */
  add(d: DocumentState, parent?: { doc: DocumentState; instance: Id }) {
    if (parent) this.adopt(d, parent);
    if (!this.multiple || (this.front.untouched && !parent)) return this.replace(d);
    this.untabbed = this.untabbed.filter((x) => x !== d);
    if (!this.tabs.includes(d)) {
      let at = this.tabs.length;
      if (parent) {
        at = this.tabs.indexOf(parent.doc) + 1;
        while (at < this.tabs.length && this.descends(this.tabs[at], parent.doc)) at++;
      }
      this.tabs.splice(at, 0, d);
    }
    this.activate(d);
  }

  /** `d` takes the front tab's place: what was there is closed without asking. */
  replace(d: DocumentState) {
    const old = this.front;
    if (old === d) return;
    this.front.hover = null;
    this.tabs[this.tabs.indexOf(old)] = d;
    this.recent = [d, ...this.recent.filter((x) => x !== old && x !== d)];
    this.front = d;
    this.forget([old]);
  }

  private descends(d: DocumentState, of: DocumentState): boolean {
    const seen = new Set<DocumentState>();
    for (let p = d.parent; p && !seen.has(p.doc); p = p.doc.parent) {
      if (p.doc === of) return true;
      seen.add(p.doc);
    }
    return false;
  }

  /** An open document opened again from an assembly: Return to Assembly goes there now. */
  adopt(d: DocumentState, parent: { doc: DocumentState; instance: Id }) {
    if (parent.doc !== d && !this.descends(parent.doc, d)) d.parent = parent;
  }

  /** Drag to reorder: tab `d` to position `at` (of the tabs as they are). */
  move(d: DocumentState, at: number) {
    const from = this.tabs.indexOf(d);
    if (from < 0) return;
    this.tabs.splice(from, 1);
    this.tabs.splice(Math.max(0, Math.min(at > from ? at - 1 : at, this.tabs.length)), 0, d);
  }

  /** The assembly `d`'s tab was opened from, while that is still open. */
  parentOf(d: DocumentState): { doc: DocumentState; instance: Id } | null {
    return d.parent && this.tabs.includes(d.parent.doc) && d.parent.doc.asm ? d.parent : null;
  }

  // ------------------------------------------------------------------ closing

  /**
   * The modified documents that closing `closing` would lose: those tabs, and the files
   * changed in memory that no tab left open is of or shows. Tabs first, in tab order.
   */
  unsavedIn(closing: DocumentState[], keep = false): Unsaved[] {
    this.publish(this.active);
    const left = this.tabs.filter((t) => !closing.includes(t));
    const out: Unsaved[] = closing.filter((d) => d.modified && !this.editedIn(d, left) && !(keep && this.usedBy(d, left))).map((d) => ({ doc: d, file: d.path, title: d.title, kind: d.kind }));
    const listed = new Set([...closing, ...left].flatMap((d) => (d.path ? [fileKey(d.path)] : [])));
    for (const t of left) {
      for (const f of this.uses(t)) listed.add(fileKey(f));
      if (t.editing) listed.add(fileKey(t.editing.file));
    }
    for (const f of Object.keys(this.memory)) {
      if (listed.has(fileKey(f))) continue;
      out.push({ doc: this.find(f) ?? null, file: f, title: f.split("/").pop()!, kind: /\.ocasm$/i.test(f) ? "assembly" : "part" });
    }
    return out;
  }

  /** `d` is being edited in context in one of `tabs`: it stays open there. */
  private editedIn(d: DocumentState, tabs: DocumentState[]) {
    return tabs.some((t) => t.editing?.part === d);
  }

  /** One of `tabs` shows `d`'s file. */
  private usedBy(d: DocumentState, tabs: DocumentState[]) {
    const k = d.path && fileKey(d.path);
    return !!k && tabs.some((t) => this.uses(t).some((f) => fileKey(f) === k));
  }

  /** Something would be lost if all of it closed now. */
  get modified(): boolean {
    return this.tabs.some((d) => d.modified) || this.untabbed.some((d) => d.modified) || Object.keys(this.memory).length > 0;
  }

  /** Every modified document (Save All): tabs first, then files changed without a tab. */
  unsaved(): Unsaved[] {
    return this.unsavedIn(this.tabs);
  }

  /** Closes tabs without asking; what was unsaved in them is given up, or, with `keep`, stays
   * in memory for the documents left open that show it. `next`: the new part shown when no
   * tab is left. */
  close(closing: DocumentState[], next: () => DocumentState, keep = false) {
    const gone = closing.filter((d) => this.tabs.includes(d));
    if (!gone.length) return;
    const front = gone.includes(this.front);
    if (front) this.leave();
    const from = this.front;
    // The tab shown next: the assembly it was opened from, else the one used last.
    const parent = front ? this.parentOf(from)?.doc : undefined;
    this.tabs = this.tabs.filter((t) => !gone.includes(t));
    this.recent = this.recent.filter((t) => !gone.includes(t));
    if (!this.tabs.length) {
      const d = next();
      this.tabs = [d];
      this.recent = [d];
    }
    if (front) {
      this.front = parent && this.tabs.includes(parent) ? parent : this.recent[0];
      this.recent = [this.front, ...this.recent.filter((x) => x !== this.front)];
      this.host.show(null, this.front);
    }
    this.forget(gone, keep);
    this.bringUp();
  }

  /** Lets go of documents no longer open, and of files changed in memory that no document
   * left open is of or shows. */
  private forget(gone: DocumentState[], keep = false) {
    for (const d of gone) {
      if (this.editedIn(d, this.tabs) || (keep && d.modified && this.usedBy(d, this.tabs))) {
        // Still open without a tab, with its undo history.
        d.parent = null;
        this.untabbed.push(d);
        continue;
      }
      if (d.path && d.modified) this.discard(d.path);
      d.closed = true;
      d.editing = null;
      this.host.closed(d);
    }
    const used = new Set<string>();
    for (const t of this.tabs) {
      if (t.path) used.add(fileKey(t.path));
      if (t.editing) used.add(fileKey(t.editing.file));
      for (const f of this.uses(t)) used.add(fileKey(f));
    }
    for (const f of Object.keys(this.memory)) if (!used.has(fileKey(f))) this.discard(f);
    this.untabbed = this.untabbed.filter((d) => {
      if (this.tabs.some((t) => t.editing?.part === d) || (d.path && used.has(fileKey(d.path)))) return true;
      d.closed = true;
      this.host.closed(d);
      return false;
    });
  }

  /** The open documents as plain JSON (M2). */
  record() {
    return { front: this.front.id, tabs: this.tabs.map((d) => d.record()), memory: { ...this.memory } };
  }
}

/** The files of a drawing's models as last found. */
function modelFiles(s: DrawingSession): string[] {
  return s.doc.models.map((m) => s.models[m.id]?.path ?? m.absPath ?? m.path).filter((p): p is string => !!p);
}

/** 53-bit string hash (cyrb53): whether a file's text changed. */
function hash(s: string): number {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}
