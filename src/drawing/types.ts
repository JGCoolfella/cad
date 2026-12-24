/**
 * The drawing document (OVERHAUL_PLAN H2a), mirrored by `crates/oc-doc/src/drawing.rs`
 * (`DrawingDocument`): plain JSON, saved as `document.json` in an `.ocdrw` container.
 *
 * Sheet coordinates are millimetres from the sheet's lower left corner, y up. A view is
 * placed by the centre of its box (`at`); its geometry is computed by the engine
 * (`drw_views`, hidden-line removal) and never stored in the document.
 */
import type { Id, UnitSystem, Vec3 } from "../core/types";
import type { Component } from "../assembly/types";

export type Projection = "first" | "third";

export interface SheetSize {
  /** `A3`, `B (ANSI)`, … or `Custom`. */
  name: string;
  width: number;
  height: number;
}

export type Orientation = "front" | "back" | "top" | "bottom" | "left" | "right" | "isometric" | "dimetric" | "trimetric";
/** Where a projected view lies from its parent; a diagonal one is an isometric view (H2b). */
export type Side = "above" | "below" | "left" | "right" | "aboveLeft" | "aboveRight" | "belowLeft" | "belowRight";
export type ViewStyle = "wireframe" | "hiddenLinesVisible" | "hiddenLinesRemoved" | "shadedWithEdges" | "shaded";
export type TangentEdges = "visible" | "withFont" | "removed";

interface ViewBase {
  id: Id;
  /** `Drawing View1`, … */
  name: string;
  /** The centre of the view's box on the sheet (mm). */
  at: [number, number];
  /** Its own scale (`[1, 2]` is 1:2); absent: the parent's (a projected view), else the sheet's. */
  scale?: [number, number];
  /** A projected view that uses the sheet's scale though its parent has its own. */
  sheetScale?: true;
  /** Absent: the parent's (a projected view), else Options > Drawings > Display Style. */
  style?: ViewStyle;
  tangent?: TangentEdges;
}

export type ModelView = ViewBase & { type: "model"; model: Id; orientation: Orientation };
export type ProjectedView = ViewBase & { type: "projected"; parent: Id; side: Side };
export type DrawingView = ModelView | ProjectedView;

export interface Sheet {
  id: Id;
  /** `Sheet1`, … */
  name: string;
  size: SheetSize;
  scale: [number, number];
  projection: Projection;
  /** The sheet format drawn (border and title block, `sheets.ts`); absent: none. */
  format?: string;
  views: DrawingView[];
}

export interface DrawingDocument {
  format: "opencad-drawing";
  version: 2;
  name: string;
  units: UnitSystem;
  /** The documents shown, as an assembly's components (found by the assembly's path search). */
  models: Component[];
  sheets: Sheet[];
  /** Document Properties (drafting standard, …). */
  props?: Record<string, unknown>;
}

/** One view's pieces from `drw_views` (`crates/oc-engine/src/drawing.rs`), in model
 * millimetres on the view's plane. */
export interface ViewGeometry {
  id: Id;
  /** Names the result: the model as built and the direction (sent back as `have`). */
  key?: string;
  /** The result sent as `have` still holds; nothing else is given. */
  same?: true;
  /** The model is missing or has no body. */
  error?: string;
  n: number;
  /** [x0, y0, x1, y1] of every piece, hidden ones included. */
  bounds?: [number, number, number, number] | null;
  length?: number;
  /** Per piece: `class | visible << 2 | source << 3` (class 0 sharp, 1 tangent, 2 seam, 3 silhouette). */
  kind?: Uint32Array;
  /** The model edge or face (by the source in `kind`). */
  src?: Uint32Array;
  item?: Uint32Array;
  /** Where piece i's points end (in points). */
  ends?: Uint32Array;
  /** Six numbers per piece: 0 and a line's ends, 1 and an arc's centre, radius, start, end, or 2. */
  curve?: Float64Array;
  pts?: Float64Array;
}

/** What a views request tells of a model. */
export interface ModelInfo {
  path: string | null;
  warning: string | null;
  errors: { id: string | null; message: string }[];
  /** Names the model as built. */
  key?: string;
  /** A file under it changed since its views were computed (automatic update is off). */
  outdated?: boolean;
  /** The configurations of its document. */
  configs?: string[];
  /** Its box: [min, max] (mm). */
  box?: [Vec3, Vec3];
  /** An assembly: the instance path of each component a piece's `item` counts. */
  items?: string[] | null;
}

export interface ViewsReply {
  views: ViewGeometry[];
  models: Record<string, ModelInfo>;
  /** Views the engine computed (the others were known). */
  computed?: number;
  timeMs: number;
}

export const CLASS = { sharp: 0, tangent: 1, seam: 2, silhouette: 3 } as const;
export const pieceClass = (k: number) => k & 3;
export const pieceVisible = (k: number) => (k & 4) !== 0;
export const pieceSource = (k: number): "none" | "edge" | "face" => (["none", "edge", "face"] as const)[(k >> 3) & 3] ?? "none";
