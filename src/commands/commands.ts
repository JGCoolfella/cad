/**
 * Command registry. Every toolbar button, menu item, shortcut and gesture maps to a
 * command id here, so behaviour is defined once.
 */
import type { DocumentState } from "../app/documents";
import { styleOption } from "../drawing/options";
import type { TangentEdges } from "../drawing/types";
import type { App } from "../app/app";
import { isDressupPM } from "../app/dressup";
import type { Viewport } from "../render/viewport";
import type { SketchTool } from "../sketch/editor";
import type { RelationType } from "../core/types";
import type { ArcMode } from "../app/measure";
import { assembliesAvailable, assembliesNote, invoke, isNative, isTauri } from "../native/tauri";

export interface Command {
  id: string;
  label: string;
  icon?: string;
  /** Tooltip text (SOLIDWORKS-style: what it does). */
  tip?: string;
  shortcut?: string;
  /** Other keys that run it. */
  keys?: string[];
  run: (ctx: Ctx) => void;
  enabled?: (ctx: Ctx) => boolean;
  checked?: (ctx: Ctx) => boolean;
  /** Not implemented yet: shown greyed out. */
  todo?: boolean;
}

export interface Ctx {
  app: App;
  vp: Viewport | null;
  ui: UiHooks;
}

export interface UiHooks {
  /** Runs `then` at once, or after "Save changes to <part>?" if the part has unsaved changes. */
  whenSaved: (then: () => void) => void;
  /** Closes tabs, after Save Modified Documents if that would lose changes (M1). */
  closeTabs: (tabs: DocumentState[]) => void;
  /** Runs `close` after Save Modified Documents for every open document. */
  closeWindow: (close: () => void) => void;
  /** Saves every modified document. Resolves false when one was not saved. */
  saveAll: () => Promise<boolean>;
  /** Saves one open document. */
  saveTab: (d: DocumentState) => Promise<boolean>;
  newFile: () => void;
  /** File > New > Assembly (native app). */
  newAssembly: () => void;
  /** File > New > Drawing (the native engine, H2a). */
  newDrawing: () => void;
  /** File > Make Drawing from Part: the open part, saved, in a new drawing (H2a). */
  makeDrawing: () => void;
  openFile: () => void;
  /** Insert Components: pick a part or assembly file and add it (native app). */
  insertComponent: () => void;
  /** Resolves false when the user cancelled the save. */
  saveFile: (as?: boolean) => Promise<boolean>;
  exportFile: (fmt: "step" | "stl") => void;
  showOptions: (page?: string) => void;
  confirmDelete: (featureId: string) => void;
  showOrientation: () => void;
  showMassProps: () => void;
  showMaterial: () => void;
  showEquations: () => void;
  showShortcutBar: () => void;
  toggleTaskPane: () => void;
  toggleTreePane: () => void;
  showAbout: () => void;
  /** Component Properties of an assembly component (G1c). */
  showComponentProps: (instance: string) => void;
}

/** The tab a Window command acts on: the one whose menu is open, else the one shown. */
const tabOf = (c: Ctx) => c.app.menuTab ?? c.app.documents.front;
const tabs = (c: Ctx) => c.app.documents.multiple;
/** A key a browser tab keeps for itself (Ctrl+Tab, Ctrl+W): its menus show the other one. */
const tabKey = (desktop: string, browser: string) => (isTauri() ? desktop : browser);
/** Options > General > Document tabs: which of Alt and Ctrl + number goes to a tab; the other
 * is for the standard views. */
export const numberKey = (app: App, n: number, what: "tab" | "view") => `${(app.opt<string>("tabs.numberKeys") === "ctrl") === (what === "tab") ? "Ctrl" : "Alt"}+${n}`;

const inSketch = (c: Ctx) => !!c.app.sketch;
/** Features (or components and mates) the Edit > Suppress commands act on, with their state. */
const suppressTargets = (c: Ctx): { id: string; suppressed: boolean }[] => {
  if (c.app.sketch || c.app.pm) return [];
  if (c.app.asm) {
    if (!assembliesAvailable() || c.app.asm.inPM) return [];
    return selAsmItems(c).flatMap((id) => {
      const x = c.app.asm!.doc.instances.find((i) => i.id === id) ?? c.app.asm!.doc.mates.find((m) => m.id === id);
      return x ? [{ id, suppressed: !!x.suppressed }] : [];
    });
  }
  return c.app.selection.flatMap((s) => (s.kind === "feature" && c.app.featureById(s.id) ? [{ id: s.id, suppressed: !!c.app.featureById(s.id)!.suppressed }] : []));
};
const setSuppressedScoped = (c: Ctx, suppressed: boolean, scope: "this" | "all") => {
  for (const t of suppressTargets(c)) {
    if (t.suppressed === suppressed) continue;
    if (c.app.asm) c.app.asm.toggleSuppress(t.id, scope);
    else c.app.toggleSuppress(t.id, scope);
  }
};
/** Assemblies need the native engine and its GPU renderer: the desktop app, or the browser on
 * WebGPU. Their commands are greyed out elsewhere (the Electron app; the browser's three.js
 * fallback, W1f). */
const inAsm = (c: Ctx) => assembliesAvailable() && !!c.app.asm && !c.app.asm.inPM && !c.app.asm.placing;
/** Instances and mates selected in the assembly FeatureManager, and the components of
 * faces, edges and vertices selected in the graphics area. */
const selAsmItems = (c: Ctx) =>
  c.app.asm
    ? [...new Set(c.app.selection.flatMap((s) => (s.kind === "feature" ? [s.id] : "body" in s && s.body !== undefined ? [c.app.asm!.instanceOfOccurrence(s.body) ?? ""] : [])))].filter(Boolean)
    : [];
const selInstances = (c: Ctx) => selAsmItems(c).filter((id) => c.app.asm!.doc.instances.some((i) => i.id === id));
const selInstance = (c: Ctx) => (selInstances(c).length === 1 ? selInstances(c)[0] : null);
/** The selected component is a part (Edit Part works on parts). */
const selPart = (c: Ctx) => {
  const id = selInstance(c);
  const inst = id ? c.app.asm!.doc.instances.find((i) => i.id === id) : undefined;
  return inst && c.app.asm!.componentOf(inst)?.kind === "part" ? id : null;
};
/** A part is being edited in an assembly (G1d), with no sketch or PropertyManager open. */
const editingInContext = (c: Ctx) => assembliesAvailable() && !c.app.asm && !!c.app.asmStack[c.app.asmStack.length - 1]?.context;
const instanceHidden = (c: Ctx, id: string) => !!c.app.asm!.doc.instances.find((i) => i.id === id)?.hidden;
const selMate = (c: Ctx) => selAsmItems(c).find((id) => c.app.asm!.doc.mates.some((m) => m.id === id)) ?? null;
const instanceFixed = (c: Ctx, id: string) => !!c.app.asm!.doc.instances.find((i) => i.id === id)?.fixed;
const sketchTool = (t: SketchTool) => (c: Ctx) => {
  if (!c.app.sketch) {
    // Picking a sketch tool outside a sketch starts a sketch first (SOLIDWORKS behaviour).
    if (!c.app.startSketch()) {
      c.app.pendingTool = t;
      return;
    }
  }
  setTool(c, t);
};

function setTool(c: Ctx, t: SketchTool | null) {
  if (c.app.editor) c.app.editor.setTool(t);
  else {
    c.app.tool = t;
    c.app.changed();
  }
}

const todo = (id: string, label: string, icon?: string, tip?: string): Command => ({ id, label, icon, tip: tip ?? label, run: () => {}, todo: true });

const measureArc = (id: string, label: string, mode: ArcMode, icon: string, tip: string): Command => ({ id, label, icon, tip, run: (c) => c.app.setOpt("measure.arc", mode), enabled: (c) => c.app.measure.exact && !c.app.measure.pointToPoint, checked: (c) => c.app.measure.arc === mode });
const measureProject = (id: string, label: string, mode: "none" | "screen" | "face", icon: string, tip: string): Command => ({ id, label, icon, tip, run: (c) => c.app.measure.project(mode), enabled: (c) => c.app.measure.exact, checked: (c) => c.app.measure.projectOn === mode });

/** Drawings need the native engine (hidden-line removal): the desktop app and the browser
 * version, including its three.js fallback (the sheet is drawn on a 2D canvas). The
 * Electron app has none: greyed there. */
export const drawingsAvailable = () => isNative();
export const DRAWINGS_NOTE = "Drawings need the OpenCAD desktop app or the browser version.";
/** A drawing is open and no PropertyManager or dialog is. */
const inDrw = (c: Ctx) => drawingsAvailable() && !!c.app.drw && !c.app.drw.pm && !c.app.sheetDialog;

/** Drawing views are selected (and no command runs). */
const drwSelected = (c: Ctx) => inDrw(c) && c.app.drw!.selected.length > 0;
type Style = "shadedEdges" | "shaded" | "hlr" | "hlv" | "wireframe";
/** View > Display: the graphics area's display style, or in a drawing the selected views'. */
const displayStyle = (c: Ctx, style: Style) => {
  if (c.app.drw) return c.app.drw.setView(c.app.drw.selected, { style: styleOption(style) }, "Display Style");
  c.vp?.setDisplayStyle(style);
  c.app.changed();
};
const displayStyleOn = (c: Ctx, style: Style) => {
  const d = c.app.drw;
  if (!d) return c.vp?.displayStyle === style;
  return d.selected.length > 0 && d.selected.every((id) => d.styleOf(d.view(id)!).style === styleOption(style));
};
const tangentEdge = (id: string, label: string, tangent: TangentEdges): Command => ({
  id,
  label,
  run: (c) => c.app.drw?.setView(c.app.drw.selected, { tangent }, "Tangent Edge"),
  enabled: drwSelected,
  checked: (c) => drwSelected(c) && c.app.drw!.selected.every((v) => c.app.drw!.styleOf(c.app.drw!.view(v)!).tangent === tangent),
});

/** The file of the one selected drawing view's model. */
const viewFile = (c: Ctx): string | undefined => {
  const s = c.app.drw;
  const v = s?.selected.length === 1 ? s.view(s.selected[0]) : undefined;
  const m = v && s!.modelOfView(v);
  return m && s!.fileOf(m);
};

/** The drawing's commands (H2a): View Layout, Annotation and Sheet Format tabs. The views
 * and annotations of later packages are listed greyed, as SOLIDWORKS lays them out. */
const DRAWING_COMMANDS: Command[] = [
  {
    id: "drw.standard3View",
    label: "Standard 3 View",
    icon: "standard3View",
    tip: "Adds three standard, orthogonal views of a part or assembly: the front view and the two views projected from it, placed by the sheet's type of projection.",
    run: (c) => c.app.drw?.openStandard3(c.app.drw.offered()),
    enabled: inDrw,
  },
  { id: "drw.modelView", label: "Model View", icon: "modelView", tip: "Adds an orthographic or named view based on an existing part or assembly.", run: (c) => c.app.drw?.openModelView(), enabled: inDrw },
  { id: "drw.projectedView", label: "Projected View", icon: "projectedView", tip: "Adds a projected view by unfolding a new view from an existing view.", run: (c) => c.app.drw?.openProjected(), enabled: (c) => inDrw(c) && c.app.drw!.sheet().views.length > 0 },
  tangentEdge("drw.tangentVisible", "Tangent Edges Visible", "visible"),
  tangentEdge("drw.tangentFont", "Tangent Edges With Font", "withFont"),
  tangentEdge("drw.tangentRemoved", "Tangent Edges Removed", "removed"),
  todo("drw.breakAlignment", "Break Alignment"),
  todo("drw.defaultAlignment", "Default Alignment"),
  todo("drw.lockPosition", "Lock View Position"),
  {
    id: "drw.openModel",
    label: "Open Part/Assembly",
    icon: "open",
    tip: "Opens the part or assembly of the selected view, in its own tab.",
    run: (c) => void c.app.openPath(viewFile(c)!),
    enabled: (c) => !!viewFile(c),
  },
  {
    id: "drw.addSheet",
    label: "Add Sheet...",
    icon: "sheet",
    tip: "Adds a drawing sheet after the last one, with the active sheet's size and format.",
    run: (c) => {
      if (c.app.opt("drawings.sheetFormatDialog") !== true) return void c.app.drw?.addSheet();
      c.app.sheetDialog = { mode: "add" };
      c.app.changed();
    },
    enabled: inDrw,
  },
  {
    id: "drw.renameSheet",
    label: "Rename",
    run: (c) => {
      c.app.drw!.renaming = c.app.drw!.sheetId;
      c.app.changed();
    },
    enabled: inDrw,
  },
  {
    id: "drw.deleteSheet",
    label: "Delete",
    icon: "delete",
    tip: "Deletes the active sheet and its views.",
    run: (c) => {
      c.app.drw!.deletingSheet = c.app.drw!.sheetId;
      c.app.changed();
    },
    enabled: (c) => inDrw(c) && c.app.drw!.doc.sheets.length > 1,
  },
  todo("drw.copySheet", "Copy"),
  todo("drw.auxiliaryView", "Auxiliary View", "projectedView", "Adds a view by unfolding a new view from a linear entity (edge, sketch entity, and so on)."),
  todo("drw.sectionView", "Section View", "sectionView", "Adds a section view by cutting the parent view with a section line."),
  todo("drw.detailView", "Detail View", "detailView", "Adds a detail view to show a portion of a view, usually at an enlarged scale."),
  todo("drw.brokenView", "Break", "brokenView", "Adds a break line to a selected view."),
  todo("drw.breakoutSection", "Broken-out Section", "sectionView", "Adds a broken-out section to an exposed a part of a view."),
  todo("drw.cropView", "Crop View", "cropView", "Crops a view to a closed sketch profile."),
  todo("drw.alternatePosition", "Alternate Position View", "drawingView", "Adds a view superimposed on an existing view to show a different position of an assembly."),
  todo("drw.editSheetFormat", "Edit Sheet Format", "sheetFormat", "Edits the sheet format: the border, the title block and their text."),
  {
    id: "drw.sheetProperties",
    label: "Sheet Properties...",
    icon: "sheet",
    tip: "Edits the sheet's name, scale, type of projection and sheet format/size.",
    run: (c) => {
      c.app.sheetDialog = { mode: "props" };
      c.app.changed();
    },
    enabled: inDrw,
  },
  todo("ann.smartDimension", "Smart Dimension", "smartDimension", "Creates a dimension for one or more selected entities."),
  todo("ann.modelItems", "Model Items", "annotations", "Imports dimensions, annotations and reference geometry from the model into the selected view."),
  todo("ann.note", "Note", "text", "Inserts a note."),
  todo("ann.balloon", "Balloon", "annotations", "Inserts a balloon."),
  todo("ann.autoBalloon", "Auto Balloon", "annotations", "Adds balloons for all components in the selected views."),
  todo("ann.surfaceFinish", "Surface Finish", "annotations", "Adds a surface finish symbol."),
  todo("ann.weldSymbol", "Weld Symbol", "annotations", "Adds a weld symbol on the selected edge or face."),
  todo("ann.holeCallout", "Hole Callout", "hole", "Adds a hole callout."),
  todo("ann.gtol", "Geometric Tolerance", "annotations", "Adds a geometric tolerance symbol."),
  todo("ann.datumFeature", "Datum Feature", "annotations", "Attaches a datum feature symbol to a selected surface or edge."),
  todo("ann.datumTarget", "Datum Target", "annotations", "Attaches a datum target and symbol to a model face or edge."),
  todo("ann.centerMark", "Center Mark", "annotations", "Adds a center mark to circles or arcs."),
  todo("ann.centerline", "Centerline", "annotations", "Adds centerlines to views or selected entities."),
  todo("ann.areaHatch", "Area Hatch/Fill", "annotations", "Adds an area hatch or fill pattern to a face or closed sketch profile."),
  todo("ann.revisionCloud", "Revision Cloud", "annotations", "Adds a revision cloud to the sheet."),
  todo("ann.tables", "Tables", "annotations", "Inserts a bill of materials, hole table, revision table or general table."),
];

const RELATION_TIPS: [RelationType, string, string][] = [
  ["horizontal", "Make Horizontal", "Adds a horizontal relation to the selection(s)."],
  ["vertical", "Make Vertical", "Adds a vertical relation to the selection(s)."],
  ["collinear", "Make Collinear", "Adds a collinear relation to the selection(s)."],
  ["perpendicular", "Make Perpendicular", "Adds a perpendicular relation to the selection(s)."],
  ["parallel", "Make Parallel", "Adds a parallel relation to the selection(s)."],
  ["equal", "Make Equal", "Adds an equal relation to the selection(s)."],
  ["tangent", "Make Tangent", "Adds a tangent relation to the selection(s)."],
  ["concentric", "Make Concentric", "Adds a concentric relation to the selection(s)."],
  ["coradial", "Make Coradial", "Adds a coradial relation to the selection(s)."],
  ["midpoint", "Make Midpoint", "Adds a midpoint relation to the selection(s)."],
  ["coincident", "Make Coincident", "Adds a coincident relation to the selection(s)."],
  ["symmetric", "Make Symmetric", "Adds a symmetric relation to the selection(s)."],
  ["intersection", "Make Intersection", "Adds an intersection relation to the selection(s)."],
  ["fix", "Make Fixed", "Adds a fixed relation to the selection(s)."],
];
const RELATION_COMMANDS: Command[] = RELATION_TIPS.map(([type, label, tip]) => ({
  id: `rel.${type}`,
  label,
  icon: `rel:${type}`,
  tip,
  run: (c: Ctx) => c.app.editor?.addRelation(type),
  enabled: inSketch,
}));

/**
 * Flyout tool buttons. Like SOLIDWORKS, each flyout shows the tool that was used
 * last and keeps it until another one from the same flyout is chosen.
 */
export const FLYOUTS: Record<string, string[]> = {
  sketch: ["sketch.sketch", "sketch.sketch3d", "sketch.sketch3dPlane"],
  dimension: ["sketch.smartDimension", "sketch.dimHorizontal", "sketch.dimVertical", "sketch.dimBaseline", "sketch.dimChain", "sketch.dimOrdinate", "sketch.dimHOrdinate", "sketch.dimVOrdinate", "sketch.dimPath"],
  line: ["sketch.line", "sketch.centerline", "sketch.midpointLine"],
  circle: ["sketch.circle", "sketch.perimeterCircle"],
  spline: ["sketch.spline", "sketch.styleSpline", "sketch.splineSurface", "sketch.equationCurve"],
  rectangle: ["sketch.rectangle", "sketch.centerRectangle", "sketch.3ptRectangle", "sketch.3ptCenterRectangle", "sketch.parallelogram"],
  arc: ["sketch.arc", "sketch.tangentArc", "sketch.threePointArc"],
  ellipse: ["sketch.ellipse", "sketch.partialEllipse", "sketch.parabola", "sketch.conic"],
  slot: ["sketch.slot", "sketch.centerSlot", "sketch.arcSlot3", "sketch.arcSlotCenter"],
  sketchFillet: ["sketch.fillet", "sketch.chamfer"],
  trim: ["sketch.trim", "sketch.extend"],
  convert: ["sketch.convert", "sketch.silhouette", "sketch.intersectionCurve"],
  sketchPattern: ["sketch.linearPattern", "sketch.circularPattern"],
  move: ["sketch.move", "sketch.copy", "sketch.rotate", "sketch.scale", "sketch.stretch"],
  relations: ["sketch.relations", "sketch.addRelation", "sketch.fullyDefine"],
  fillet: ["feat.fillet", "feat.chamfer"],
  pattern: ["feat.linearPattern", "feat.circularPattern", "feat.mirror", "feat.curvePattern", "feat.sketchPattern", "feat.tablePattern", "feat.fillPattern", "feat.variablePattern"],
};
const FLYOUT_OF: Record<string, string> = {};
for (const [k, ids] of Object.entries(FLYOUTS)) for (const id of ids) FLYOUT_OF[id] = k;

/** The command a flyout button currently shows (last used, else its first). */
export function flyoutCurrent(app: App, key: string): string {
  const ids = FLYOUTS[key] ?? [];
  const last = app.opt<string>(`flyout.${key}`);
  return last && ids.includes(last) ? last : ids[0];
}

export const COMMANDS: Command[] = [
  // ------------------------------------------------------------ file
  { id: "file.new", label: "New", icon: "new", shortcut: "Ctrl+N", run: (c) => c.ui.newFile() },
  {
    id: "file.newAssembly",
    label: "New Assembly",
    icon: "assembly",
    get tip() {
      return `Creates a new assembly: parts and sub-assemblies placed and mated together.${assembliesAvailable() ? "" : ` ${assembliesNote()}`}`;
    },
    run: (c) => c.ui.newAssembly(),
    enabled: () => assembliesAvailable(),
  },
  {
    id: "file.newDrawing",
    label: "New Drawing",
    icon: "drawing",
    get tip() {
      return `Creates a new drawing: views of parts and assemblies on sheets.${drawingsAvailable() ? "" : ` ${DRAWINGS_NOTE}`}`;
    },
    run: (c) => c.ui.newDrawing(),
    enabled: () => drawingsAvailable(),
  },
  {
    id: "file.makeDrawing",
    label: "Make Drawing from Part/Assembly",
    icon: "drawing",
    tip: "Makes a drawing of the open part or assembly (saving it first), its views in the View Palette to drag onto the sheet.",
    run: (c) => c.ui.makeDrawing(),
    enabled: (c) => drawingsAvailable() && !c.app.drw && !c.app.sketch && !c.app.pm && (c.app.asm ? !c.app.asm.inPM && c.app.asm.doc.instances.length > 0 : c.app.doc.features.length > 0),
  },
  { id: "file.open", label: "Open...", icon: "open", shortcut: "Ctrl+O", run: (c) => c.ui.openFile() },
  { id: "file.save", label: "Save", icon: "save", shortcut: "Ctrl+S", run: (c) => c.ui.saveFile(false) },
  { id: "file.saveAs", label: "Save As...", run: (c) => c.ui.saveFile(true) },
  { id: "file.saveAll", label: "Save All", icon: "save", tip: "Saves every open document with unsaved changes.", run: (c) => void c.ui.saveAll(), enabled: (c) => c.app.documents.modified },
  { id: "file.close", label: "Close", run: (c) => c.ui.closeTabs([c.app.documents.front]), enabled: tabs },
  // ------------------------------------------------------------ window (document tabs, M1)
  { id: "window.save", label: "Save", icon: "save", run: (c) => void c.ui.saveTab(tabOf(c)), enabled: (c) => tabOf(c).dirty || !tabOf(c).path },
  { id: "window.close", label: "Close", get shortcut() { return tabKey("Ctrl+W", "Alt+W"); }, keys: ["Ctrl+W", "Ctrl+F4", "Alt+W"], tip: "Closes the document's tab.", run: (c) => c.ui.closeTabs([tabOf(c)]), enabled: tabs },
  { id: "window.closeOthers", label: "Close Others", run: (c) => c.ui.closeTabs(c.app.documents.tabs.filter((t) => t !== tabOf(c))), enabled: (c) => tabs(c) && c.app.documents.tabs.length > 1 },
  { id: "window.closeAll", label: "Close All", tip: "Closes every open document.", run: (c) => c.ui.closeTabs([...c.app.documents.tabs]), enabled: tabs },
  {
    id: "window.copyPath",
    label: "Copy Path",
    run: (c) => {
      const p = tabOf(c).path;
      if (p) void navigator.clipboard.writeText(isTauri() ? p.replace(/\//g, "\\") : p).catch(() => c.app.flash("The clipboard is not available.", "error"));
    },
    enabled: (c) => !!tabOf(c).path,
  },
  {
    id: "window.showInFolder",
    label: "Show in Folder",
    icon: "open",
    get tip() {
      return isTauri() ? "Shows the document's file in its folder." : "Shows the document's file in its folder (the desktop app).";
    },
    run: (c) => void invoke("app_show_in_folder", { path: tabOf(c).path }).catch((e) => c.app.flash(String(e), "error")),
    enabled: (c) => isTauri() && !!tabOf(c).path,
  },
  { id: "window.switcher", label: "Switch Document...", get shortcut() { return tabKey("Ctrl+Tab", "Ctrl+`"); }, keys: ["Ctrl+Tab", "Ctrl+`"], tip: "Goes through the open documents, most recently used first, while Ctrl is held.", run: (c) => c.app.stepSwitcher(1), enabled: (c) => c.app.documents.tabs.length > 1 },
  { id: "window.switcherBack", label: "Switch Document Back", get shortcut() { return tabKey("Ctrl+Shift+Tab", "Ctrl+Shift+`"); }, keys: ["Ctrl+Shift+Tab", "Ctrl+Shift+`"], run: (c) => c.app.stepSwitcher(-1), enabled: (c) => c.app.documents.tabs.length > 1 },
  { id: "window.next", label: "Next Document", shortcut: "Ctrl+F6", run: (c) => c.app.stepTab(1), enabled: (c) => c.app.documents.tabs.length > 1 },
  { id: "window.previous", label: "Previous Document", shortcut: "Ctrl+Shift+F6", run: (c) => c.app.stepTab(-1), enabled: (c) => c.app.documents.tabs.length > 1 },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(
    (n): Command => ({
      id: `window.tab${n}`,
      label: `Document ${n}`,
      run: (c) => c.app.showDocument(c.app.documents.tabs[n - 1]),
      enabled: (c) => c.app.documents.tabs.length >= n,
    }),
  ),
  { id: "file.exportStep", label: "Export STEP (*.step)", run: (c) => c.ui.exportFile("step"), enabled: (c) => !c.app.asm && !c.app.drw },
  { id: "file.exportStl", label: "Export STL (*.stl)", run: (c) => c.ui.exportFile("stl"), enabled: (c) => !c.app.asm && !c.app.drw },
  todo("file.print", "Print...", "print"),
  // ------------------------------------------------------------ edit
  { id: "edit.undo", label: "Undo", icon: "undo", shortcut: "Ctrl+Z", tip: "Reverses the last action.", run: (c) => c.app.undo(), enabled: (c) => c.app.canUndo() },
  { id: "edit.redo", label: "Redo", icon: "redo", shortcut: "Ctrl+Y", tip: "Reverses the last undo action.", run: (c) => c.app.redo(), enabled: (c) => c.app.canRedo() },
  { id: "edit.rebuild", label: "Rebuild", icon: "rebuild", shortcut: "Ctrl+B", tip: "Rebuilds the part. In a sketch, exits the sketch and rebuilds.", run: (c) => c.app.rebuildCommand(false), checked: (c) => c.app.needsRebuild },
  { id: "edit.forceRebuild", label: "Force Rebuild", shortcut: "Ctrl+Q", tip: "Rebuilds every feature of the part from scratch.", run: (c) => c.app.rebuildCommand(true) },
  {
    id: "edit.delete",
    label: "Delete",
    icon: "delete",
    shortcut: "Delete",
    run: (c) => {
      if (c.app.drw) return inDrw(c) ? c.app.drw.deleteViews(c.app.drw.selected) : undefined;
      if (c.app.sketch) return c.app.editor?.deleteSelection();
      if (isDressupPM(c.app.pm)) return c.app.removePmRow();
      const id = c.app.selectedFeatureId();
      if (id) c.ui.confirmDelete(id);
    },
  },
  {
    id: "edit.suppress",
    label: "Suppress",
    run: (c) => {
      const f = c.app.selection.find((s) => s.kind === "feature");
      if (f && f.kind === "feature") c.app.toggleSuppress(f.id);
    },
  },
  // Edit > Suppress / Unsuppress (G1e): in this configuration or all of them.
  ...(["suppress", "unsuppress"] as const).flatMap((what) =>
    (["this", "all"] as const).map(
      (scope): Command => ({
        id: `edit.${what}${scope === "this" ? "This" : "All"}`,
        label: scope === "this" ? "This Configuration" : "All Configurations",
        icon: "suppress",
        tip: `${what === "suppress" ? "Suppresses" : "Unsuppresses"} the selected ${"features or components"} in ${scope === "this" ? "the active configuration" : "every configuration"}.`,
        run: (c) => setSuppressedScoped(c, what === "suppress", scope),
        enabled: (c) => suppressTargets(c).some((x) => x.suppressed !== (what === "suppress")),
      }),
    ),
  ),
  { id: "edit.suppressSpecified", label: "Specified Configurations...", todo: true, run: () => {} },
  { id: "edit.unsuppressSpecified", label: "Specified Configurations...", todo: true, run: () => {} },
  // ------------------------------------------------------------ configurations (G1e)
  {
    id: "config.add",
    label: "Add Configuration...",
    icon: "configuration",
    tip: "Adds a configuration, a copy of the active one, and makes it active.",
    run: (c) => {
      c.app.leftTab = "config";
      c.app.configDialog = { mode: "add" };
      c.app.changed();
    },
    enabled: (c) => c.app.configurationsAvailable(),
  },
  {
    id: "config.addDisplayState",
    label: "Add Display State",
    icon: "displayState",
    tip: "Adds a display state (hide/show, colour, display mode and transparency of the components) linked to the active configuration.",
    run: (c) => {
      c.app.configDialog = { mode: "addDisplay" };
      c.app.changed();
    },
    enabled: (c) => c.app.configurationsAvailable() && !!c.app.asm,
  },
  {
    id: "config.manager",
    label: "ConfigurationManager",
    icon: "configuration",
    tip: "Shows the configurations of the document.",
    run: (c) => {
      c.app.leftTab = c.app.leftTab === "config" ? "tree" : "config";
      c.app.changed();
    },
    enabled: () => isNative(),
    checked: (c) => c.app.leftTab === "config",
  },
  { id: "config.designTable", label: "Design Table...", icon: "configuration", tip: "Creates configurations from a table.", todo: true, run: () => {} },
  // ------------------------------------------------------------ view
  { id: "view.redraw", label: "Redraw", shortcut: "Ctrl+R", run: (c) => c.vp?.invalidate() },
  {
    id: "view.zoomFit",
    label: "Zoom to Fit",
    icon: "zoomFit",
    shortcut: "F",
    run: (c) => {
      if (c.app.drw) {
        // A drawing: the whole sheet (the sheet view fits when it has no camera).
        c.app.drw.camera = null;
        return c.app.changed();
      }
      c.vp?.zoomToFit();
    },
  },
  { id: "view.zoomArea", label: "Zoom to Area", icon: "zoomArea", tip: "Zooms to an area you select with a bounding box.", run: (c) => c.vp?.setViewMode("zoomArea"), checked: (c) => c.vp?.viewMode === "zoomArea" },
  { id: "view.zoomIn", label: "Zoom In", shortcut: "Shift+Z", run: (c) => c.vp?.zoomStep(true) },
  { id: "view.zoomSelection", label: "Zoom to Selection", icon: "zoomSelection", tip: "Zooms to selected entities.", run: (c) => c.vp?.zoomToSelection() },
  { id: "view.zoomInOut", label: "Zoom In/Out", icon: "zoomInOut", tip: "Zooms in or out as you drag the pointer up or down.", run: (c) => c.vp?.setViewMode("zoom"), checked: (c) => c.vp?.viewMode === "zoom" },
  { id: "view.rotateView", label: "Rotate View", icon: "rotateView", tip: "Rotates the model view as you drag.", run: (c) => c.vp?.setViewMode("rotate"), checked: (c) => c.vp?.viewMode === "rotate" },
  { id: "view.pan", label: "Pan", icon: "pan", tip: "Scrolls the view as you drag.", run: (c) => c.vp?.setViewMode("pan"), checked: (c) => c.vp?.viewMode === "pan" },
  { id: "view.rollView", label: "Roll View", icon: "rollView", tip: "Rolls the model view as you drag.", run: (c) => c.vp?.setViewMode("roll"), checked: (c) => c.vp?.viewMode === "roll" },
  todo("view.rotateFloor", "Rotate About Scene Floor"),
  todo("view.editScene", "Edit Scene", "scene"),
  todo("view.openDrawing", "Open Drawing", "drawing"),
  todo("view.generateDrawing", "Generate Drawing", "drawing"),
  todo("select.lasso", "Lasso Selection", "lasso"),
  todo("select.invert", "Invert Selection", "invert"),
  {
    id: "select.other",
    label: "Select Other",
    icon: "selectOther",
    tip: "Selects entities hidden behind others, or nearby, at the cursor.",
    run: (c) => {
      const items = c.vp?.selectOtherCandidates() ?? [];
      const at = c.vp?.lastContext;
      if (!items.length || !at) return c.app.flash("Nothing else to select here.", "info");
      c.app.selectOther = { x: at.cx, y: at.cy, items };
      c.app.changed();
    },
  },
  { id: "select.filters", label: "Selection Filters", icon: "filter", shortcut: "F5", tip: "Shows the Selection Filter toolbar.", run: (c) => ((c.app.filterBar = !c.app.filterBar), c.app.changed()), checked: (c) => c.app.filterBar },
  { id: "select.filterToggle", label: "Toggle Selection Filters", shortcut: "F6", tip: "Turns the selection filters on or off.", run: (c) => ((c.app.filterOn = !c.app.filterOn), c.app.flash(c.app.filterOn ? "Selection filters on" : "Selection filters off", "info")) },
  { id: "select.filterEdges", label: "Filter Edges", icon: "filter", shortcut: "E", tip: "Only edges can be selected.", run: (c) => c.app.toggleFilter("edge"), checked: (c) => c.app.selFilter.has("edge") },
  { id: "select.filterVertices", label: "Filter Vertices", icon: "filter", shortcut: "V", tip: "Only vertices can be selected.", run: (c) => c.app.toggleFilter("vertex"), checked: (c) => c.app.selFilter.has("vertex") },
  { id: "select.filterFaces", label: "Filter Faces", icon: "filter", shortcut: "X", tip: "Only faces can be selected.", run: (c) => c.app.toggleFilter("face"), checked: (c) => c.app.selFilter.has("face") },
  { id: "select.box", label: "Box Selection", icon: "boxSelect", tip: "Selects items with a box.", run: () => {}, checked: () => true },
  { id: "view.origins", label: "Origins", icon: "origin", tip: "Controls the visibility of origins.", run: (c) => c.app.setOpt("view.origins", !c.app.opt("view.origins")), checked: (c) => !!c.app.opt("view.origins") },
  { id: "view.planes", label: "Planes", icon: "plane", tip: "Controls the visibility of planes.", run: (c) => c.app.setOpt("view.planes", c.app.opt("view.planes") === false), checked: (c) => c.app.opt("view.planes") !== false },
  {
    id: "view.showHide",
    label: "Show/Hide",
    icon: "hideShow",
    tip: "Shows or hides the selected item.",
    run: (c) => {
      for (const s of c.app.selection) {
        if (s.kind === "plane") c.app.setPlaneVisible(s.id, !c.app.isPlaneVisible(s.id));
        else if (s.kind === "feature" && c.app.featureById(s.id)?.type === "refplane") c.app.setPlaneVisible(s.id, !c.app.isPlaneVisible(s.id));
        else if (s.kind === "feature" && c.app.featureById(s.id)?.type === "sketch") c.app.setSketchVisible(s.id, !c.app.isSketchVisible(s.id));
      }
    },
  },
  { id: "view.zoomOut", label: "Zoom Out", shortcut: "Z", run: (c) => c.vp?.zoomStep(false) },
  { id: "view.previous", label: "Previous View", icon: "prevView", shortcut: "Ctrl+Shift+Z", run: (c) => { c.vp?.cam.previousView(c.app.options.view.animationSpeed); c.vp?.invalidate(); } },
  { id: "view.section", label: "Section View", icon: "section", tip: "Displays a cutaway of a part using one or more cross section planes.", run: (c) => c.app.toggleSection(), checked: (c) => !!c.app.section },
  { id: "view.orientation", label: "View Orientation", icon: "viewOrient", shortcut: "Space", run: (c) => c.ui.showOrientation() },
  { id: "view.front", label: "Front", shortcut: "Ctrl+1", run: (c) => c.vp?.orient("front") },
  { id: "view.back", label: "Back", shortcut: "Ctrl+2", run: (c) => c.vp?.orient("back") },
  { id: "view.left", label: "Left", shortcut: "Ctrl+3", run: (c) => c.vp?.orient("left") },
  { id: "view.right", label: "Right", shortcut: "Ctrl+4", run: (c) => c.vp?.orient("right") },
  { id: "view.top", label: "Top", shortcut: "Ctrl+5", run: (c) => c.vp?.orient("top") },
  { id: "view.bottom", label: "Bottom", shortcut: "Ctrl+6", run: (c) => c.vp?.orient("bottom") },
  { id: "view.isometric", label: "Isometric", shortcut: "Ctrl+7", run: (c) => c.vp?.orient("isometric") },
  { id: "view.trimetric", label: "Trimetric", run: (c) => c.vp?.orient("trimetric") },
  { id: "view.dimetric", label: "Dimetric", run: (c) => c.vp?.orient("dimetric") },
  { id: "view.normalTo", label: "Normal To", icon: "normalTo", tip: "Rotates and zooms the model to the view orientation normal to the selected plane, planar face, or feature.", shortcut: "Ctrl+8", run: (c) => c.vp?.normalToSelection() },
  { id: "view.shadedEdges", label: "Shaded With Edges", run: (c) => displayStyle(c, "shadedEdges"), checked: (c) => displayStyleOn(c, "shadedEdges"), enabled: (c) => !c.app.drw },
  { id: "view.shaded", label: "Shaded", run: (c) => displayStyle(c, "shaded"), checked: (c) => displayStyleOn(c, "shaded"), enabled: (c) => !c.app.drw },
  { id: "view.hlr", label: "Hidden Lines Removed", run: (c) => displayStyle(c, "hlr"), checked: (c) => displayStyleOn(c, "hlr"), enabled: (c) => !c.app.drw || drwSelected(c) },
  { id: "view.hlv", label: "Hidden Lines Visible", run: (c) => displayStyle(c, "hlv"), checked: (c) => displayStyleOn(c, "hlv"), enabled: (c) => !c.app.drw || drwSelected(c) },
  { id: "view.wireframe", label: "Wireframe", run: (c) => displayStyle(c, "wireframe"), checked: (c) => displayStyleOn(c, "wireframe"), enabled: (c) => !c.app.drw || drwSelected(c) },
  {
    id: "view.sketchRelations",
    label: "Sketch Relations",
    icon: "relations",
    run: (c) => c.app.setOptions((o) => (o.sketch.showRelations = !o.sketch.showRelations)),
    checked: (c) => c.app.options.sketch.showRelations,
  },
  { id: "view.taskPane", label: "Task Pane", shortcut: "Ctrl+F1", run: (c) => c.ui.toggleTaskPane() },
  { id: "view.treePane", label: "FeatureManager Tree Area", shortcut: "F9", run: (c) => c.ui.toggleTreePane() },
  todo("view.hideShow", "Hide/Show Items", "hideShow"),
  {
    id: "view.appearance",
    label: "Edit Appearance",
    icon: "appearance",
    tip: "Edits the colour of the part.",
    run: (c) => {
      const input = document.createElement("input");
      input.type = "color";
      input.value = c.app.doc.display?.color ?? "#c9ccd1";
      input.onchange = () => c.app.setBodyDisplay({ color: input.value });
      input.click();
    },
  },
  todo("view.scene", "Apply Scene", "scene"),
  {
    id: "view.perspective",
    label: "Perspective",
    run: (c) => {
      if (!c.vp) return;
      c.vp.cam.perspective = !c.vp.cam.perspective;
      c.vp.cam.update();
      c.app.changed();
    },
    checked: (c) => !!c.vp?.cam.perspective,
  },
  // ------------------------------------------------------------ sketch
  {
    id: "sketch.sketch",
    label: "Sketch",
    icon: "sketch",
    tip: "Sketch: creates a new sketch, or edits an existing sketch.",
    run: (c) => {
      if (c.app.sketch) c.app.exitSketch(true);
      else {
        const f = c.app.selection.find((s) => s.kind === "feature");
        if (f && f.kind === "feature" && c.app.featureById(f.id)?.type === "sketch") c.app.editSketch(f.id);
        else c.app.startSketch();
      }
    },
    checked: inSketch,
  },
  { id: "sketch.exit", label: "Exit Sketch", icon: "exitSketch", run: (c) => c.app.exitSketch(true), enabled: inSketch },
  { id: "sketch.discard", label: "Discard Changes and Exit", run: (c) => c.app.exitSketch(false), enabled: inSketch },
  { id: "sketch.smartDimension", label: "Smart Dimension", icon: "smartDimension", tip: "Creates a dimension for one or more selected entities.", run: sketchTool("smartDimension"), checked: (c) => c.app.tool === "smartDimension" },
  { id: "sketch.line", label: "Line", icon: "line", shortcut: "L", tip: "Sketches a line.", run: sketchTool("line"), checked: (c) => c.app.tool === "line" },
  { id: "sketch.centerline", label: "Centerline", icon: "centerline", tip: "Sketches a centerline (construction).", run: sketchTool("centerline"), checked: (c) => c.app.tool === "centerline" },
  { id: "sketch.rectangle", label: "Corner Rectangle", icon: "rectangle", tip: "Sketches a corner rectangle.", run: sketchTool("rectangle"), checked: (c) => c.app.tool === "rectangle" },
  { id: "sketch.centerRectangle", label: "Center Rectangle", icon: "centerRectangle", tip: "Sketches a rectangle from its center.", run: sketchTool("centerRectangle"), checked: (c) => c.app.tool === "centerRectangle" },
  { id: "sketch.midpointLine", label: "Midpoint Line", icon: "midpointLine", tip: "Sketches a line that is symmetrical from the midpoint of the line.", run: sketchTool("midpointLine"), checked: (c) => c.app.tool === "midpointLine" },
  { id: "sketch.3ptRectangle", label: "3 Point Corner Rectangle", icon: "rect3", tip: "Sketches a rectangle at an angle.", run: sketchTool("threePointRectangle"), checked: (c) => c.app.tool === "threePointRectangle" },
  { id: "sketch.3ptCenterRectangle", label: "3 Point Center Rectangle", icon: "rectCenter3", tip: "Sketches a rectangle with a center point at an angle.", run: sketchTool("threePointCenterRectangle"), checked: (c) => c.app.tool === "threePointCenterRectangle" },
  { id: "sketch.parallelogram", label: "Parallelogram", icon: "parallelogram", tip: "Sketches a parallelogram.", run: sketchTool("parallelogram"), checked: (c) => c.app.tool === "parallelogram" },
  { id: "sketch.circle", label: "Circle", icon: "circle", tip: "Sketches a circle by center and radius.", run: sketchTool("circle"), checked: (c) => c.app.tool === "circle" },
  { id: "sketch.perimeterCircle", label: "Perimeter Circle", icon: "perimeterCircle", tip: "Sketches a circle through three points on its perimeter.", run: sketchTool("perimeterCircle"), checked: (c) => c.app.tool === "perimeterCircle" },
  { id: "sketch.arc", label: "Centerpoint Arc", icon: "arc", tip: "Sketches an arc from center, start and end points.", run: sketchTool("arc"), checked: (c) => c.app.tool === "arc" },
  { id: "sketch.tangentArc", label: "Tangent Arc", icon: "tangentArc", tip: "Sketches an arc tangent to a sketch entity.", run: sketchTool("tangentArc"), checked: (c) => c.app.tool === "tangentArc" },
  { id: "sketch.threePointArc", label: "3 Point Arc", icon: "threePointArc", tip: "Sketches an arc through start, end and middle points.", run: sketchTool("threePointArc"), checked: (c) => c.app.tool === "threePointArc" },
  { id: "sketch.point", label: "Point", icon: "point", tip: "Sketches a point.", run: sketchTool("point"), checked: (c) => c.app.tool === "point" },
  { id: "sketch.trim", label: "Trim Entities", icon: "trim", tip: "Trims a sketch entity (Power trim: drag across entities).", run: sketchTool("trim"), checked: (c) => c.app.tool === "trim" },
  { id: "sketch.slot", label: "Straight Slot", icon: "slot", tip: "Sketches a straight slot from its two arc centers.", run: sketchTool("straightSlot"), checked: (c) => c.app.tool === "straightSlot" },
  { id: "sketch.centerSlot", label: "Centerpoint Straight Slot", icon: "slotCenter", tip: "Sketches a straight slot from its center.", run: sketchTool("centerSlot"), checked: (c) => c.app.tool === "centerSlot" },
  todo("sketch.arcSlot3", "3 Point Arc Slot", "slotArc3"),
  todo("sketch.arcSlotCenter", "Centerpoint Arc Slot", "slotArcCenter"),
  { id: "sketch.polygon", label: "Polygon", icon: "polygon", tip: "Sketches a polygon. Change the number of sides in the PropertyManager.", run: sketchTool("polygon"), checked: (c) => c.app.tool === "polygon" },
  { id: "sketch.spline", label: "Spline", icon: "spline", tip: "Sketches a spline. Click to add points; double-click to end.", run: sketchTool("spline"), checked: (c) => c.app.tool === "spline" },
  todo("sketch.styleSpline", "Style Spline", "styleSpline"),
  todo("sketch.splineSurface", "Spline on Surface", "splineSurface"),
  todo("sketch.equationCurve", "Equation Driven Curve", "equationCurve"),
  { id: "sketch.ellipse", label: "Ellipse", icon: "ellipse", tip: "Sketches a complete ellipse: centre, then the end of one axis, then the other radius.", run: sketchTool("ellipse"), checked: (c) => c.app.tool === "ellipse" },
  todo("sketch.partialEllipse", "Partial Ellipse", "partialEllipse"),
  todo("sketch.parabola", "Parabola", "parabola"),
  todo("sketch.conic", "Conic", "conic"),
  { id: "sketch.fillet", label: "Sketch Fillet", icon: "sketchFillet", tip: "Rounds the corner where two sketch entities intersect to create a tangent arc.", run: sketchTool("sketchFillet"), checked: (c) => c.app.tool === "sketchFillet" },
  { id: "sketch.chamfer", label: "Sketch Chamfer", icon: "sketchChamfer", tip: "Applies a chamfer to adjacent sketch entities.", run: sketchTool("sketchChamfer"), checked: (c) => c.app.tool === "sketchChamfer" },
  todo("sketch.plane", "Plane", "sketchPlane"),
  { id: "sketch.extend", label: "Extend Entities", icon: "extend", tip: "Extends a sketch entity to meet another sketch entity.", run: sketchTool("extend"), checked: (c) => c.app.tool === "extend" },
  todo("sketch.silhouette", "Silhouette Entities", "silhouette"),
  todo("sketch.intersectionCurve", "Intersection Curve", "intersectionCurve"),
  { id: "sketch.circularPattern", label: "Circular Sketch Pattern", icon: "circularSketchPattern", tip: "Adds a circular pattern of sketch entities.", run: sketchTool("circularPattern"), checked: (c) => c.app.tool === "circularPattern" },
  { id: "sketch.copy", label: "Copy Entities", icon: "copyEntities", tip: "Copies sketch entities.", run: sketchTool("copy"), checked: (c) => c.app.tool === "copy" },
  { id: "sketch.rotate", label: "Rotate Entities", icon: "rotateEntities", tip: "Rotates sketch entities.", run: sketchTool("rotate"), checked: (c) => c.app.tool === "rotate" },
  { id: "sketch.scale", label: "Scale Entities", icon: "scaleEntities", tip: "Scales sketch entities.", run: sketchTool("scale"), checked: (c) => c.app.tool === "scale" },
  todo("sketch.stretch", "Stretch Entities", "stretchEntities"),
  todo("sketch.fullyDefine", "Fully Define Sketch", "fullyDefine"),
  todo("sketch.sketch3d", "3D Sketch", "sketch3d"),
  todo("sketch.sketch3dPlane", "3D Sketch On Plane", "sketch3d"),
  { id: "sketch.dimHorizontal", label: "Horizontal Dimension", icon: "dimH", tip: "Creates a horizontal dimension between two selected entities.", run: sketchTool("dimHorizontal"), checked: (c) => c.app.tool === "dimHorizontal" },
  { id: "sketch.dimVertical", label: "Vertical Dimension", icon: "dimV", tip: "Creates a vertical dimension between two selected entities.", run: sketchTool("dimVertical"), checked: (c) => c.app.tool === "dimVertical" },
  todo("sketch.dimBaseline", "Baseline Dimension", "dimBaseline"),
  todo("sketch.dimChain", "Chain Dimension", "dimChain"),
  todo("sketch.dimOrdinate", "Ordinate Dimension", "dimOrdinate"),
  todo("sketch.dimHOrdinate", "Horizontal Ordinate Dimension", "dimOrdinate"),
  todo("sketch.dimVOrdinate", "Vertical Ordinate Dimension", "dimOrdinate"),
  todo("sketch.dimPath", "Path Length Dimension", "dimPath"),
  todo("sketch.selectOther", "Select Other", "selectOther"),
  todo("sketch.makeBlock", "Make Block", "block"),
  todo("sketch.replaceEntity", "Replace Entity", "replace"),
  todo("sketch.numericInput", "Sketch Numeric Input", "numeric"),
  todo("sketch.dimPreview", "Preview Sketch Dimension", "dimPreview"),
  todo("sketch.selectMidpoint", "Select Midpoint", "midpointLine"),
  todo("sketch.contourSelect", "Contour Select Tool", "select"),
  todo("sketch.makePath", "Make Path", "spline"),
  todo("sketch.detachSegment", "Detach Segment On Drag", "extend"),
  { id: "sketch.addRelation", label: "Add Relation", icon: "addRelation", tip: "Controls the size or position of entities with constraints such as concentric or vertical.", run: (c) => c.app.sketch && c.app.openPM({ kind: "addRelations" }), enabled: inSketch },
  { id: "sketch.autoDimension", label: "Smart Dimension", icon: "smartDimension", tip: "Applies the correct dimension based on selected entities.", run: (c) => c.app.editor?.autoDimension(), enabled: inSketch },
  { id: "sketch.select", label: "Select", icon: "select", tip: "Selects sketch entities, edges, vertices, components and so on.", run: (c) => c.app.editor?.setTool(null), checked: (c) => !c.app.tool },
  { id: "sketch.endChain", label: "End chain  (double-click)", run: (c) => { c.app.editor?.resetTool(); c.app.changed(); }, enabled: inSketch },
  { id: "sketch.switchToArc", label: "Switch to arc  ( A )", run: (c) => c.app.editor?.onKey("a"), enabled: inSketch },
  { id: "sketch.displayGrid", label: "Display Grid", icon: "grid", run: (c) => c.app.setDocProp("grid.display", !c.app.docProp("grid.display")), checked: (c) => !!c.app.docProp("grid.display") },
  { id: "sketch.snapsOptions", label: "Relations/Snaps Options...", run: (c) => c.ui.showOptions("relationsSnaps") },
  ...RELATION_COMMANDS,
  todo("sketch.text", "Text", "text"),
  { id: "sketch.convert", label: "Convert Entities", icon: "convert", tip: "Converts selected model edges or faces (or sketch entities) into sketch segments.", run: sketchTool("convert"), checked: (c) => c.app.tool === "convert" },
  { id: "sketch.offset", label: "Offset Entities", icon: "offset", tip: "Adds sketch entities by offsetting faces, edges, curves or sketch entities a specified distance.", run: sketchTool("offset"), checked: (c) => c.app.tool === "offset" },
  { id: "sketch.mirror", label: "Mirror Entities", icon: "sketchMirror", tip: "Mirrors selected entities about a centerline.", run: sketchTool("mirror"), checked: (c) => c.app.tool === "mirror" },
  { id: "sketch.linearPattern", label: "Linear Sketch Pattern", icon: "sketchPattern", tip: "Adds a linear pattern of sketch entities.", run: sketchTool("linearPattern"), checked: (c) => c.app.tool === "linearPattern" },
  { id: "sketch.move", label: "Move Entities", icon: "move", tip: "Moves sketch entities.", run: sketchTool("move"), checked: (c) => c.app.tool === "move" },
  todo("sketch.offsetSurface", "Offset On Surface", "offset"),
  todo("sketch.repair", "Repair Sketch", "repair"),
  todo("sketch.quickSnaps", "Quick Snaps", "quickSnaps"),
  todo("sketch.rapidSketch", "Rapid Sketch", "rapidSketch"),
  todo("sketch.instant2d", "Instant2D", "instant2d"),
  {
    id: "sketch.shadedContours",
    label: "Shaded Sketch Contours",
    icon: "shadedContours",
    tip: "Shades closed sketch contours. Click inside a shaded area to select the entities around it; drag it to move them.",
    run: (c) => c.app.setOpt("sketch.shadeContours", c.app.opt("sketch.shadeContours") === false),
    checked: (c) => c.app.opt("sketch.shadeContours") !== false,
  },
  {
    id: "sketch.relations",
    label: "Display/Delete Relations",
    icon: "relations",
    run: (c) => {
      if (!c.app.sketch) return;
      c.app.openPM({ kind: "addRelations" });
    },
    enabled: inSketch,
  },
  {
    id: "sketch.toggleConstruction",
    label: "Construction Geometry",
    icon: "construction",
    run: (c) => {
      const sk = c.app.sketch?.data;
      if (!sk) return;
      c.app.sketchCheckpoint();
      for (const s of c.app.selection) {
        if (s.kind !== "skEntity") continue;
        const e = sk.entities[s.id];
        if (e && e.type !== "point") (e as { construction?: boolean }).construction = !(e as { construction?: boolean }).construction;
      }
      c.app.resolveSketch();
    },
    enabled: inSketch,
  },
  {
    id: "sketch.autoRelations",
    label: "Automatic Relations",
    icon: "autoRelations",
    run: (c) => c.app.setOptions((o) => (o.sketch.automaticRelations = !o.sketch.automaticRelations)),
    checked: (c) => c.app.options.sketch.automaticRelations,
  },
  {
    id: "sketch.grid",
    label: "Grid Snap",
    icon: "grid",
    run: (c) => c.app.setOptions((o) => (o.sketch.snaps.grid = !o.sketch.snaps.grid)),
    checked: (c) => c.app.options.sketch.snaps.grid,
  },
  // ------------------------------------------------------------ features
  { id: "feat.extrude", label: "Extruded Boss/Base", icon: "extrude", tip: "Extrudes a sketch or selected sketch contours in one or two directions to create a solid feature.", run: (c) => c.app.startExtrude(false) },
  { id: "feat.revolve", label: "Revolved Boss/Base", icon: "revolve", tip: "Revolves a sketch or selected sketch contours around an axis to create a solid feature.", run: (c) => c.app.startRevolve(false) },
  { id: "feat.cutExtrude", label: "Extruded Cut", icon: "cutExtrude", tip: "Cuts a solid model by extruding a sketched profile in one or two directions.", run: (c) => c.app.startExtrude(true) },
  { id: "feat.cutRevolve", label: "Revolved Cut", icon: "cutRevolve", tip: "Cuts a solid model by revolving a sketched profile around an axis.", run: (c) => c.app.startRevolve(true) },
  { id: "feat.fillet", label: "Fillet", icon: "fillet", tip: "Creates a rounded internal or external face along one or more edges.", run: (c) => c.app.startFillet() },
  { id: "feat.chamfer", label: "Chamfer", icon: "chamfer", tip: "Creates a bevel feature on selected edges.", run: (c) => c.app.startChamfer() },
  { id: "feat.plane", label: "Plane", icon: "refGeom", tip: "Adds a reference plane.", run: (c) => c.app.startRefPlane() },
  { id: "feat.axis", label: "Axis", icon: "refAxis", tip: "Adds a reference axis.", run: (c) => c.app.startRefAxis(), enabled: (c) => !c.app.sketch },
  { id: "feat.coordSys", label: "Coordinate System", icon: "coordSys", tip: "Defines a coordinate system for a part or assembly.", run: (c) => c.app.startCoordSys(), enabled: (c) => !c.app.sketch },
  { id: "feat.refPoint", label: "Point", icon: "refPoint", tip: "Adds a reference point.", run: (c) => c.app.startRefPoint(), enabled: (c) => !c.app.sketch },
  todo("feat.centerOfMass", "Center of Mass", "massProps"),
  todo("feat.boundingBox", "Bounding Box", "shell"),
  todo("feat.mateRef", "Mate Reference", "refGeom"),
  { id: "feat.swept", label: "Swept Boss/Base", icon: "swept", tip: "Sweeps a closed profile along an open or closed path.", run: (c) => c.app.startSweep(false) },
  { id: "feat.lofted", label: "Lofted Boss/Base", icon: "lofted", tip: "Adds a loft between two or more profiles.", run: (c) => c.app.startLoft(false) },
  todo("feat.boundary", "Boundary Boss/Base", "boundary"),
  { id: "feat.hole", label: "Hole Wizard", icon: "hole", tip: "Inserts holes of standard sizes (counterbore, countersink, hole, tapped) at positions on a face.", run: (c) => c.app.startHole(), enabled: (c) => !c.app.sketch && !!c.app.result?.mesh },
  { id: "feat.sweptCut", label: "Swept Cut", icon: "sweptCut", tip: "Cuts a solid model by sweeping a closed profile along an open or closed path.", run: (c) => c.app.startSweep(true), enabled: (c) => !!c.app.result?.mesh },
  { id: "feat.loftedCut", label: "Lofted Cut", icon: "loftedCut", tip: "Cuts a solid model by removing material between two or more profiles.", run: (c) => c.app.startLoft(true), enabled: (c) => !!c.app.result?.mesh },
  todo("feat.boundaryCut", "Boundary Cut", "boundaryCut"),
  { id: "feat.linearPattern", label: "Linear Pattern", icon: "linearPattern", tip: "Patterns features, faces and bodies in one or two linear directions.", run: (c) => c.app.startLinearPattern(), enabled: (c) => !c.app.sketch && !!c.app.result?.mesh },
  { id: "feat.circularPattern", label: "Circular Pattern", icon: "circularPattern", tip: "Patterns features, faces and bodies around an axis.", run: (c) => c.app.startCircularPattern(), enabled: (c) => !c.app.sketch && !!c.app.result?.mesh },
  todo("feat.curvePattern", "Curve Driven Pattern", "linearPattern"),
  todo("feat.sketchPattern", "Sketch Driven Pattern", "linearPattern"),
  todo("feat.tablePattern", "Table Driven Pattern", "linearPattern"),
  todo("feat.fillPattern", "Fill Pattern", "linearPattern"),
  todo("feat.variablePattern", "Variable Pattern", "linearPattern"),
  { id: "feat.rib", label: "Rib", icon: "rib", tip: "Adds a thin-walled support from an open sketch to the part.", run: (c) => c.app.startRib(), enabled: (c) => !!c.app.result?.mesh },
  { id: "feat.draft", label: "Draft", icon: "draft", tip: "Tapers selected faces of a model by a specified angle, using a neutral plane.", run: (c) => c.app.startDraft(), enabled: (c) => !c.app.sketch && !!c.app.result?.mesh },
  { id: "feat.shell", label: "Shell", icon: "shell", tip: "Hollows out a part, leaves selected faces open and creates thin-walled features on the remaining faces.", run: (c) => c.app.startShell(), enabled: (c) => !c.app.sketch && !!c.app.result?.mesh },
  todo("feat.wrap", "Wrap", "wrap"),
  todo("feat.intersect", "Intersect", "intersect"),
  { id: "feat.mirror", label: "Mirror", icon: "mirror", tip: "Mirrors features, faces and bodies about a face or a plane.", run: (c) => c.app.startMirror(), enabled: (c) => !c.app.sketch && !!c.app.result?.mesh },
  todo("feat.curves", "Curves", "curves"),
  todo("feat.instant3d", "Instant3D", "instant3d"),
  { id: "feat.edit", label: "Edit Feature", icon: "editFeature", tip: "Edits the definition of the selected feature.", run: (c) => { if (c.app.asm) { const m = selMate(c); if (m) c.app.asm.openMate(m); return; } const id = c.app.selectedFeatureId(); if (id) c.app.editFeature(id); }, enabled: (c) => !!c.app.selectedFeatureId() && !c.app.sketch },
  { id: "feat.editSketch", label: "Edit Sketch", icon: "editSketch", tip: "Edits the sketch of the selected feature.", run: (c) => { const id = c.app.selectedSketchId(); if (id) c.app.editSketch(id); }, enabled: (c) => !!c.app.selectedSketchId() && !c.app.sketch },
  { id: "feat.suppress", label: "Suppress", icon: "suppress", tip: "Removes one or more features or components from the model. Suppress does not delete the feature.", run: (c) => { if (c.app.asm) return selAsmItems(c).forEach((id) => c.app.asm!.toggleSuppress(id)); const id = c.app.selectedFeatureId(); if (id) c.app.toggleSuppress(id); }, enabled: (c) => !!c.app.selectedFeatureId() },
  { id: "feat.rollback", label: "Rollback", icon: "rollback", tip: "Reverts the model to the state it was in before the selected feature was built.", run: (c) => { const id = c.app.selectedFeatureId(); if (id) c.app.setRollback(c.app.doc.features.findIndex((f) => f.id === id)); }, enabled: (c) => !!c.app.selectedFeatureId() },
  { id: "feat.rollToEnd", label: "Roll to End", icon: "rollback", run: (c) => c.app.setRollback(null), enabled: (c) => c.app.doc.rollback !== null },
  { id: "feat.delete", label: "Delete...", icon: "delete", shortcut: undefined, run: (c) => { if (c.app.asm) return c.app.asm.delete(selAsmItems(c)); const id = c.app.selectedFeatureId(); if (id) c.ui.confirmDelete(id); }, enabled: (c) => !!c.app.selectedFeatureId() },
  { id: "feat.rename", label: "Rename tree item", run: (c) => { const id = c.app.selectedFeatureId(); if (id) c.app.renaming = id, c.app.changed(); }, enabled: (c) => !!c.app.selectedFeatureId() },
  { id: "tree.hideShowItems", label: "Hide/Show Tree Items...", run: (c) => c.ui.showOptions("featureManager") },
  { id: "tree.collapse", label: "Collapse Items", shortcut: "Shift+C", run: (c) => { c.app.treeCollapse++; c.app.changed(); } },
  { id: "feat.hideBody", label: "Hide/Show Body", icon: "hide", tip: "Hides or shows the solid body.", run: (c) => c.app.setBodyDisplay({ bodyHidden: !c.app.doc.display?.bodyHidden }), checked: (c) => !!c.app.doc.display?.bodyHidden },
  todo("feat.appearance", "Appearances", "appearance"),
  todo("feat.copyAppearance", "Copy Appearance", "appearance"),
  todo("feat.openDrawing", "Open Drawing", "drawing"),
  todo("feat.comment", "Comment", "comment"),
  todo("feat.parentChild", "Parent/Child...", "parentChild"),
  todo("feat.configure", "Configure Feature", "configure"),
  todo("feat.favorites", "Add to Favorites", "favorites"),
  todo("feat.saveSelection", "Save Selection"),
  todo("feat.newFolder", "Add to New Folder", "folder"),
  todo("feat.properties", "Feature Properties...", "properties"),
  { id: "feat.transparency", label: "Change Transparency", icon: "transparency", tip: "Toggles transparency of the body.", run: (c) => c.app.setBodyDisplay({ transparent: !c.app.doc.display?.transparent }), checked: (c) => !!c.app.doc.display?.transparent },
  todo("feat.featureWorks", "FeatureWorks..."),
  todo("feat.goTo", "Go To..."),
  todo("feat.createFolder", "Create New Folder"),
  todo("feat.sectionView", "Section View", "section"),
  todo("feat.planeParallel", "Create Plane Parallel to Screen", "plane"),
  todo("feat.isolate", "Isolate"),
  todo("feat.exportDxf", "Export to DXF / DWG"),
  todo("feat.partSupply", "Find Similar in PartSupply"),
  todo("tools.customizeMenu", "Customize Menu"),
  // ------------------------------------------------------------ assembly (G1a; native app only)
  { id: "asm.insertComponent", label: "Insert Components", icon: "insertComponent", tip: "Adds an existing part or sub-assembly to the assembly.", run: (c) => c.ui.insertComponent(), enabled: inAsm },
  { id: "asm.mate", label: "Mate", icon: "mate", tip: "Positions two components relative to one another.", run: (c) => c.app.asm?.openMate(), enabled: (c) => inAsm(c) && (c.app.asm?.doc.instances.length ?? 0) > 1 },
  { id: "asm.editMate", label: "Edit Feature", icon: "editFeature", tip: "Edits the selected mate.", run: (c) => { const m = selMate(c); if (m) c.app.asm?.openMate(m); }, enabled: (c) => inAsm(c) && !!selMate(c) },
  { id: "asm.fix", label: "Fix", icon: "pin", tip: "Fixes the selected components in place.", run: (c) => c.app.asm?.setFixed(selInstances(c), true), enabled: (c) => inAsm(c) && selInstances(c).some((id) => !instanceFixed(c, id)) },
  { id: "asm.float", label: "Float", icon: "move", tip: "Lets the selected components move (placed by mates and dragging).", run: (c) => c.app.asm?.setFixed(selInstances(c), false), enabled: (c) => inAsm(c) && selInstances(c).some((id) => instanceFixed(c, id)) },
  { id: "asm.suppress", label: "Suppress", icon: "suppress", tip: "Suppresses or unsuppresses the selected component or mate.", run: (c) => selAsmItems(c).forEach((id) => c.app.asm?.toggleSuppress(id)), enabled: (c) => inAsm(c) && selAsmItems(c).length > 0 },
  { id: "asm.delete", label: "Delete", icon: "delete", tip: "Deletes the selected components (with their mates) and mates.", run: (c) => c.app.asm?.delete(selAsmItems(c)), enabled: (c) => inAsm(c) && selAsmItems(c).length > 0 },
  todo("asm.componentPattern", "Linear Component Pattern", "linearPattern"),
  todo("asm.smartFasteners", "Smart Fasteners", "hole"),
  { id: "asm.moveComponent", label: "Move Component", icon: "move", tip: "Moves a component within the degrees of freedom defined by its mates.", run: (c) => c.app.asm?.openMove(false), enabled: inAsm },
  { id: "asm.rotateComponent", label: "Rotate Component", icon: "rotateEntities", tip: "Rotates a component within the degrees of freedom defined by its mates.", run: (c) => c.app.asm?.openMove(true), enabled: inAsm },
  { id: "asm.hide", label: "Hide Components", icon: "hide", tip: "Hides the selected components (they stay mated).", run: (c) => c.app.asm?.setHidden(selInstances(c), true), enabled: (c) => inAsm(c) && selInstances(c).some((id) => !instanceHidden(c, id)) },
  { id: "asm.show", label: "Show Components", icon: "showHide", tip: "Shows the selected hidden components.", run: (c) => c.app.asm?.setHidden(selInstances(c), false), enabled: (c) => inAsm(c) && selInstances(c).some((id) => instanceHidden(c, id)) },
  {
    id: "asm.appearance",
    label: "Appearance",
    icon: "appearance",
    tip: "Edits the colour of the selected components.",
    run: (c) => {
      const ids = selInstances(c);
      const input = document.createElement("input");
      input.type = "color";
      input.value = c.app.asm?.doc.instances.find((i) => i.id === ids[0])?.color ?? "#c9ccd1";
      input.onchange = () => c.app.asm?.setColor(ids, input.value);
      input.click();
    },
    enabled: (c) => inAsm(c) && selInstances(c).length > 0,
  },
  { id: "asm.removeAppearance", label: "Remove Appearance", icon: "appearance", tip: "Returns the selected components to their default colour.", run: (c) => c.app.asm?.setColor(selInstances(c), undefined), enabled: (c) => inAsm(c) && selInstances(c).some((id) => !!c.app.asm!.doc.instances.find((i) => i.id === id)?.color) },
  { id: "asm.rename", label: "Rename tree item", run: (c) => { const id = selAsmItems(c)[0]; if (id) (c.app.renaming = id), c.app.changed(); }, enabled: (c) => inAsm(c) && selAsmItems(c).length === 1 },
  { id: "asm.isolate", label: "Isolate", icon: "hide", tip: "Shows only the selected components.", run: (c) => c.app.asm?.isolate(selInstances(c)), enabled: (c) => inAsm(c) && selInstances(c).length > 0 },
  { id: "asm.exitIsolate", label: "Exit Isolate", icon: "showHide", tip: "Shows the components Isolate removed.", run: (c) => c.app.asm?.exitIsolate(), enabled: (c) => assembliesAvailable() && !!c.app.asm?.isolated },
  { id: "asm.properties", label: "Component Properties...", icon: "properties", tip: "Edits the component's name and suppression state.", run: (c) => { const id = selInstance(c); if (id) c.ui.showComponentProps(id); }, enabled: (c) => inAsm(c) && !!selInstance(c) },
  todo("asm.showHidden", "Show Hidden Components", "hide"),
  todo("asm.features", "Assembly Features", "cutExtrude"),
  todo("asm.newMotionStudy", "New Motion Study", "sensor"),
  todo("asm.bom", "Bill of Materials", "annotations"),
  todo("asm.explodedView", "Exploded View", "move"),
  { id: "asm.interference", label: "Interference Detection", icon: "intersect", tip: "Detects interferences between components.", run: (c) => c.app.asm?.openInterference(selInstances(c)), enabled: inAsm },
  { id: "asm.editPart", label: "Edit Part", icon: "editSketch", tip: "Edits the selected part in the context of the assembly; the other components can be referenced.", run: (c) => { const id = selPart(c); if (id) void c.app.editInContext(id); }, enabled: (c) => inAsm(c) && !!selPart(c) },
  { id: "asm.editComponent", label: "Edit Component", icon: "editSketch", tip: "Toggles between editing the selected part in the assembly and editing the assembly.", run: (c) => { if (editingInContext(c)) c.app.returnToAssembly(); else { const id = selPart(c); if (id) void c.app.editInContext(id); } }, enabled: (c) => (editingInContext(c) && !c.app.sketch && !c.app.pm) || (inAsm(c) && !!selPart(c)), checked: (c) => editingInContext(c) },
  { id: "asm.transparency", label: "Change Transparency", icon: "appearance", tip: "Makes the selected components transparent, or opaque again.", run: (c) => c.app.asm?.toggleTransparency(selInstances(c)), enabled: (c) => inAsm(c) && selInstances(c).length > 0 },
  { id: "asm.openPart", label: "Open Part", icon: "open", tip: "Opens the selected component's part or sub-assembly in a tab; Return to Assembly comes back.", run: (c) => { const id = selInstance(c); if (id) void c.app.openComponent(id); }, enabled: (c) => inAsm(c) && !!selInstance(c) },
  { id: "asm.returnToAssembly", label: "Return to Assembly", icon: "assembly", tip: "Goes back to the assembly the open component was opened from, with its edits.", run: (c) => c.app.returnToAssembly(), enabled: (c) => assembliesAvailable() && c.app.asmStack.length > 0 && (!editingInContext(c) || (!c.app.sketch && !c.app.pm)) },
  todo("asm.newPart", "New Part", "part"),
  { id: "asm.smartMates", label: "SmartMates", icon: "mate", tip: "Mates components by dragging one onto another (Alt-drag), or from Move Component: double-click an entity, then click the one to mate it with.", run: (c) => { const s = c.app.asm; if (!s) return; if (!s.movePM) s.openMove(false); s.movePM!.smartMates = !s.movePM!.smartMates; if (!s.movePM!.smartMates) s.smart?.cancel(); c.app.changed(); }, enabled: inAsm, checked: (c) => !!c.app.asm?.movePM?.smartMates },
  // ------------------------------------------------------------ evaluate / tools
  { id: "eval.measure", label: "Measure", icon: "measure", tip: "Calculates distance, length, surface area, angle, circles and XYZ location of selected entities.", run: (c) => { c.app.measureOpen = !c.app.measureOpen; c.app.changed(); }, checked: (c) => c.app.measureOpen },
  // The Measure dialog's toolbar and context menu (H1b); arc conditions, projection and
  // points need the native engine (greyed in the Electron app).
  measureArc("measure.centerToCenter", "Center to Center", "center", "measCenter", "Measures arcs and circles from their centres."),
  measureArc("measure.minimum", "Minimum Distance", "minimum", "measMin", "Measures arcs and circles from their nearest points."),
  measureArc("measure.maximum", "Maximum Distance", "maximum", "measMax", "Measures arcs and circles from their farthest points."),
  measureArc("measure.custom", "Custom Distance", "custom", "measCustom", "Sets the condition of each arc or circle."),
  { id: "measure.units", label: "Units/Precision", icon: "measUnits", tip: "Shows the measurements in the document's units, or in units and with decimals of your own.", run: (c) => { c.app.measure.dialog = "units"; c.app.changed(); } },
  { id: "measure.xyz", label: "Show XYZ Measurements", icon: "measXyz", tip: "Shows dX, dY and dZ between the measured items in the graphics area.", run: (c) => c.app.setOpt("measure.xyz", !c.app.measure.showXYZ), checked: (c) => c.app.measure.showXYZ },
  { id: "measure.pointToPoint", label: "Point-to-Point", icon: "measPoint", tip: "Measures between two points clicked on the model. They snap to ends, midpoints, centres and quadrant points.", run: (c) => c.app.measure.setPointToPoint(!c.app.measure.pointToPoint), enabled: (c) => c.app.measure.exact, checked: (c) => c.app.measure.pointToPoint },
  measureProject("measure.projNone", "None", "none", "measProject", "Measures in space."),
  measureProject("measure.projScreen", "Screen", "screen", "measScreen", "Projects the measurement on the screen."),
  measureProject("measure.projFace", "Select Face/Plane", "face", "measFace", "Projects the measurement on a planar face or plane that you select."),
  { id: "measure.history", label: "Measurement History", icon: "measHistory", tip: "Lists the measurements made in this session.", run: (c) => { c.app.measure.dialog = "history"; c.app.changed(); } },
  todo("measure.sensor", "Create Sensor", "measSensor", "Creates a sensor that warns when the measurement changes."),
  { id: "measure.callouts", label: "Show Callouts", icon: "measCallout", tip: "Shows or hides the measurements in the graphics area.", run: (c) => c.app.setOpt("measure.callouts", !c.app.measure.showCallouts), checked: (c) => c.app.measure.showCallouts },
  todo("measure.quickCopy", "Quick Copy Setting", "measCopy", "Chooses what a click on a value copies."),
  { id: "measure.fontUp", label: "Increase Font Size", icon: "fontUp", run: (c) => c.app.setOpt("measure.fontSize", Math.min(28, c.app.measure.fontSize + 1)), enabled: (c) => c.app.measure.fontSize < 28 },
  { id: "measure.fontDown", label: "Decrease Font Size", icon: "fontDown", run: (c) => c.app.setOpt("measure.fontSize", Math.max(9, c.app.measure.fontSize - 1)), enabled: (c) => c.app.measure.fontSize > 9 },
  { id: "measure.pin", label: "Keep Visible", icon: "pin", tip: "Keeps Measure open when Esc is pressed.", run: (c) => c.app.setOpt("measure.pin", !c.app.measure.pinned), checked: (c) => c.app.measure.pinned },
  { id: "measure.select", label: "Select", icon: "select", tip: "Selects without measuring, until the Measure dialog is clicked.", run: (c) => c.app.measure.suspend(), checked: (c) => !c.app.measure.active },
  { id: "measure.clear", label: "Clear Selections", run: (c) => c.app.measure.clear() },
  { id: "eval.massProps", label: "Mass Properties", icon: "massProps", tip: "Displays the mass properties of the part or assembly: mass, centre of mass, moments and principal axes of inertia.", run: (c) => c.ui.showMassProps(), checked: (c) => c.app.massPropsOpen },
  // H1a audit: the plan's H1d and H1c.
  todo("eval.sectionProps", "Section Properties", "section", "Evaluates section properties for faces and sketches that lie in parallel planes."),
  todo("asm.clearance", "Clearance Verification", "intersect", "Checks the clearance between selected components."),
  { id: "tools.equations", label: "Equations...", icon: "equations", tip: "Manages global variables and equations that drive dimensions.", run: (c) => c.ui.showEquations() },
  { id: "feat.editMaterial", label: "Edit Material", icon: "material", tip: "Applies a material to the part (used by Mass Properties).", run: (c) => c.ui.showMaterial() },
  { id: "tools.options", label: "Options...", icon: "options", run: (c) => c.ui.showOptions() },
  { id: "tools.shortcutBar", label: "Shortcut Bar", shortcut: "S", run: (c) => c.ui.showShortcutBar() },
  { id: "help.about", label: "About OpenCAD", run: (c) => c.ui.showAbout() },
  ...DRAWING_COMMANDS,
];

export const CMD: Record<string, Command> = Object.fromEntries(COMMANDS.map((c) => [c.id, c]));

const NO_REPEAT = new Set(["sketch.exit", "sketch.select", "sketch.autoDimension", "feat.edit", "feat.editSketch", "feat.suppress", "feat.rollback", "feat.rollToEnd", "feat.delete", "sketch.displayGrid"]);

export function runCommand(id: string, ctx: Ctx) {
  const c = CMD[id];
  if (!c || c.todo) return;
  if (c.enabled && !c.enabled(ctx)) return;
  const app = ctx.app;
  if ((id.startsWith("feat.") || id.startsWith("sketch.")) && c.icon && !NO_REPEAT.has(id)) {
    app.lastCommand = id;
    app.recentCommands = [id, ...app.recentCommands.filter((x) => x !== id)].slice(0, 8);
  }
  const fly = FLYOUT_OF[id];
  if (fly && app.opt(`flyout.${fly}`) !== id) app.setOpt(`flyout.${fly}`, id);
  c.run(ctx);
}
