/** Options > Drawings as the drawing's own values, and the kind of a model file. */
import type { Component } from "../assembly/types";
import type { TangentEdges, ViewStyle } from "./types";

/** Options > Drawings > Display Style as a view's style. */
export function styleOption(v: unknown): ViewStyle {
  return ({ wireframe: "wireframe", hlv: "hiddenLinesVisible", hlr: "hiddenLinesRemoved", shadedEdges: "shadedWithEdges", shaded: "shaded" } as Record<string, ViewStyle>)[String(v)] ?? "hiddenLinesRemoved";
}

export function tangentOption(v: unknown): TangentEdges {
  return ({ visible: "visible", fonts: "withFont", removed: "removed" } as Record<string, TangentEdges>)[String(v)] ?? "visible";
}

export const kindOf = (path: string): Component["kind"] => (/\.ocasm$/i.test(path) ? "assembly" : "part");
