/**
 * The state of one open document (OVERHAUL_PLAN M1): everything that belongs to a part,
 * assembly or drawing and not to the application. `App` reads and writes these fields under
 * the same names (`app.doc`, `app.selection`, `app.pm`, ...) as accessors onto the active
 * document, or onto one given document with `App.at`.
 */
import type { AssemblySession } from "../assembly/session";
import type { ContextEntry } from "../assembly/context";
import type { AsmMeasureReply } from "../assembly/types";
import type { DrawingSession } from "../drawing/session";
import type { SheetDialogState } from "../drawing/DrawingPM";
import type { GeomRef, Id, PartDocument, RebuildResult } from "../core/types";
import { DOC_VERSION } from "../core/types";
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
  dirty = false;
  fileHandle: FileSystemFileHandle | null = null;
  /** A part opened through the native file dialog: its path (Save writes there). */
  filePath: string | null = null;
  /** The open assembly (native app only, OVERHAUL_PLAN G1a). */
  asm: AssemblySession | null = null;
  /** Assemblies a component was opened from (Open Part / Open Assembly, G1b), innermost
   * last: Return to Assembly goes back to the last one. `file` is the component opened. */
  asmStack: { session: AssemblySession; dirty: boolean; file: string; context?: ContextEntry }[] = [];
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

/** One open document. */
export class DocumentState extends DocumentFields {}

/** The names `App` forwards to its document. */
export const DOCUMENT_FIELDS = Object.keys(new DocumentFields(newPartDocument(1))) as (keyof DocumentFields)[];
