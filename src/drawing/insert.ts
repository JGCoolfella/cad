/**
 * Inserting views (OVERHAUL_PLAN H2b): Model View, the View Palette and Projected View.
 *
 * All three show the new view at the pointer (`ghostOf`) before a click or a drop places it
 * (`place`). The ghost's pieces are computed as any view's (`DrawingSession.preview`: the
 * engine keeps them), so placing it needs no further work. A projected view takes the side
 * of its parent the pointer is on: aligned with it straight above, below or beside, an
 * isometric view over a corner.
 */
import type { Component } from "../assembly/types";
import type { Id, Vec3 } from "../core/types";
import { scaleOf } from "./display";
import { autoScale1, sideAt, sizeOf } from "./layout";
import { projected, sharedAxis, STANDARD, type ViewDir } from "./orient";
import type { DrawingSession } from "./session";
import { kindOf, styleOption, tangentOption } from "./options";
import type { DrawingView, ModelInfo, Orientation, Side, TangentEdges, ViewGeometry, ViewStyle } from "./types";

/** Insert > Drawing View > Model View: page one picks the document, page two the view. */
export interface ModelViewPM {
  kind: "modelView";
  step: "model" | "view";
  /** Files offered (the documents open or shown already), and the one chosen. */
  files: string[];
  chosen: string | null;
  config: string;
  orientation: Orientation;
  style: ViewStyle;
  tangent: TangentEdges;
  /** Use custom scale; null: the sheet's. */
  scale: [number, number] | null;
  /** Auto-start projected view after placing. */
  autoProject: boolean;
}

/** Insert > Drawing View > Projected View. */
export interface ProjectedPM {
  kind: "projected";
  /** The view to project from; null: the next click picks it. */
  parent: Id | null;
  /** Views placed since the command started. */
  placed: Id[];
}

/** The View Palette (Task Pane): the views of one document to drag onto the sheet. */
export interface Palette {
  file: string;
  config: string;
  autoProject: boolean;
}

/** The new view at the pointer. */
export interface Ghost {
  model: Component;
  dir: ViewDir;
  at: [number, number];
  scale: [number, number];
  style: ViewStyle;
  tangent: TangentEdges;
  /** Its pieces, once computed (an `error` when there are none). */
  g?: ViewGeometry;
  orientation?: Orientation;
  /** A projected view's parent and side. */
  parent?: Id;
  side?: Side;
}

export const PALETTE_VIEWS: Orientation[] = ["front", "right", "top", "back", "left", "bottom", "isometric", "dimetric", "trimetric"];
export const ORIENTATION_LABEL: Record<Orientation, string> = { front: "Front", back: "Back", top: "Top", bottom: "Bottom", left: "Left", right: "Right", isometric: "Isometric", dimetric: "Dimetric", trimetric: "Trimetric" };

/** A file as a model component, not yet in the drawing. */
export const candidate = (file: string, config: string): Component => {
  const path = file.replace(/\\/g, "/");
  return { id: "$new", kind: kindOf(path), path, absPath: path, config };
};

/** The configuration to show of a document: `want` when it has it, else its first. */
export const configFor = (info: ModelInfo | undefined, want: string) => (info?.configs?.length && !info.configs.includes(want) ? info.configs[0] : want);

/** The model's size along a view's direction. */
export function depthAlong(info: ModelInfo | undefined, dir: Vec3): number {
  const b = info?.box;
  return b ? [0, 1, 2].reduce((sum, i) => sum + Math.abs(dir[i]) * (b[1][i] - b[0][i]), 0) : 0;
}

/** The scale a new model view gets: the sheet's, which the first view on a sheet sets to fit
 * (Options > Drawings > Automatically scale new drawing views). */
function sheetScaleFor(s: DrawingSession, g: ViewGeometry | undefined, info: ModelInfo | undefined, dir: Vec3): [number, number] {
  const sheet = s.sheet();
  if (sheet.views.length || !g?.bounds || s.app.opt("drawings.autoScale") === false) return sheet.scale;
  return autoScale1(sheet, sizeOf(g.bounds), depthAlong(info, dir));
}

function modelGhost(s: DrawingSession, at: [number, number], file: string, config: string, orientation: Orientation, how: { style: ViewStyle; tangent: TangentEdges; scale: [number, number] | null }): Ghost {
  const model = candidate(file, config);
  const dir = STANDARD[orientation];
  const g = s.preview(model, dir, true);
  return { model, dir, at, orientation, g, style: how.style, tangent: how.tangent, scale: how.scale ?? sheetScaleFor(s, g, s.previewInfo(model), dir.dir) };
}

function projectedGhost(s: DrawingSession, pm: ProjectedPM, p: [number, number]): Ghost | null {
  const parent = pm.parent ? s.view(pm.parent) : undefined;
  const box = parent && s.box(parent.id);
  const pd = parent && s.dirOf(parent);
  const model = parent && s.modelOfView(parent);
  if (!parent || !box || !pd || !model) return null;
  const side = sideAt(parent.at, [(box[2] - box[0]) / 2, (box[3] - box[1]) / 2], p);
  const dir = projected(pd, side, s.sheet().projection);
  const at: [number, number] = [...p];
  const shared = sharedAxis(side);
  if (shared !== null) at[shared] = parent.at[shared];
  return { model, dir, at, side, parent: parent.id, scale: scaleOf(s.sheet(), parent), ...s.styleOf(parent), g: s.preview(model, dir, true) };
}

/** The view that a click or a drop at the pointer would place, or null. */
export function ghostOf(s: DrawingSession): Ghost | null {
  const p = s.pointer;
  if (!p) return null;
  if (s.dragging) return modelGhost(s, p, s.dragging.file, s.dragging.config, s.dragging.orientation, { ...defaults(s), scale: null });
  if (s.pm?.kind === "modelView" && s.pm.step === "view" && s.pm.chosen) return modelGhost(s, p, s.pm.chosen, s.pm.config, s.pm.orientation, s.pm);
  if (s.pm?.kind === "projected") return projectedGhost(s, s.pm, p);
  return null;
}

/** Display style and tangent edges of new views (Options > Drawings > Display Style). */
export const defaults = (s: DrawingSession) => ({ style: styleOption(s.app.opt("drawings.style")), tangent: tangentOption(s.app.opt("drawings.tangentEdges")) });

/**
 * Places the ghost as a view (one undo step) and returns its id; null when it is not
 * computed yet or shows nothing. Auto-start projected view goes on from a model view.
 */
export function place(s: DrawingSession): Id | null {
  const gh = ghostOf(s);
  if (!gh) return null;
  if (!gh.g?.bounds) {
    s.app.flash(gh.g?.error ?? "The view is still being computed.", gh.g?.error ? "error" : "info");
    return null;
  }
  const pm = s.pm;
  const auto = s.dragging ? !!s.palette?.autoProject : pm?.kind === "modelView" && pm.autoProject;
  s.checkpoint(gh.parent ? "Projected View" : "Model View");
  const sheet = s.sheet();
  const base = { id: s.nextViewId(), name: s.nextViewName(), at: gh.at };
  let view: DrawingView;
  if (gh.parent) view = { ...base, type: "projected", parent: gh.parent, side: gh.side! };
  else {
    const custom = pm?.kind === "modelView" && !s.dragging ? pm.scale : null;
    if (!custom) sheet.scale = [...gh.scale];
    view = { ...base, type: "model", model: s.modelFor(gh.model.path, gh.model.config), orientation: gh.orientation!, style: gh.style, tangent: gh.tangent, ...(custom ? { scale: [...custom] as [number, number] } : {}) };
  }
  sheet.views.push(view);
  s.adopt(view, gh.g);
  s.dragging = null;
  if (pm?.kind === "projected") pm.placed.push(view.id);
  else if (auto) s.pm = { kind: "projected", parent: view.id, placed: [] };
  else s.pm = null;
  s.selected = s.pm ? [] : [view.id];
  s.app.changed();
  void s.compute();
  return view.id;
}
