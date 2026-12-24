/**
 * Selections of the Fillet, Chamfer and Shell PropertyManagers: which box a pick goes to,
 * what each box takes, and the callouts in the graphics area. The feature holds the
 * references; what is highlighted follows from them, because the model shown while a
 * feature previews has other face and edge numbers than the model before it.
 */
import type { BodyMesh, ChamferFeature, EdgeRadii, EdgeSig, FaceName, FaceSig, FilletFeature, ShellFeature, Vec3 } from "../core/types";
import { v3 } from "../core/math";
import type { PMState, SelItem } from "./app";

export type DressupPM = Extract<PMState, { kind: "fillet" | "chamfer" | "shell" }>;
export const isDressupPM = (pm: PMState | null | undefined): pm is DressupPM => pm?.kind === "fillet" || pm?.kind === "chamfer" || pm?.kind === "shell";

/** What a selection box takes. */
type Takes = "edge" | "face" | "vertex";
type FaceSet = "set1" | "center" | "set2";

export type FilletMode = "constant" | "variable" | "face" | "fullRound";
export const filletMode = (f: FilletFeature): FilletMode => f.filletType ?? (f.radius2 !== undefined || f.variable ? "variable" : "constant");
export type ChamferMode = NonNullable<ChamferFeature["chamferType"]>;

/** The selection boxes of the PropertyManager, in order, with what they take and SOLIDWORKS' names. */
export function boxes(pm: DressupPM): { field: string; label: string; takes: Takes[] }[] {
  if (pm.kind === "shell")
    return [
      { field: "faces", label: "Faces to Remove", takes: ["face"] },
      { field: "thicknesses", label: "Multi-thickness Faces", takes: ["face"] },
    ];
  if (pm.kind === "fillet") {
    if (pm.feature.filletType === "face")
      return [
        { field: "set1", label: "Face Set 1", takes: ["face"] },
        { field: "set2", label: "Face Set 2", takes: ["face"] },
      ];
    if (pm.feature.filletType === "fullRound")
      return [
        { field: "set1", label: "Side Face Set 1", takes: ["face"] },
        { field: "center", label: "Center Face Set", takes: ["face"] },
        { field: "set2", label: "Side Face Set 2", takes: ["face"] },
      ];
    return [{ field: "items", label: "Edges and faces to fillet", takes: ["edge", "face"] }];
  }
  if (pm.feature.chamferType === "vertex") return [{ field: "vertex", label: "Vertex to chamfer", takes: ["vertex"] }];
  if (pm.feature.chamferType === "faceFace")
    return [
      { field: "set1", label: "Face Set 1", takes: ["face"] },
      { field: "set2", label: "Face Set 2", takes: ["face"] },
    ];
  return [{ field: "items", label: "Edges to chamfer", takes: ["edge"] }];
}

/** The active box: `field` when the PropertyManager has it, else its first one. */
export function activeBox(pm: DressupPM, field: string) {
  const list = boxes(pm);
  return list.find((b) => b.field === field) ?? list[0];
}

/** What is still to be selected, or null when the feature can be built. */
export function incomplete(pm: DressupPM): string | null {
  const f = pm.feature;
  if (pm.kind === "shell") return pm.feature.faces.length ? null : "Select the faces to remove.";
  for (const b of boxes(pm)) {
    const n = b.field === "items" ? (f as FilletFeature).edges.length + ((f as FilletFeature).faces?.length ?? 0) : b.field === "vertex" ? ((f as ChamferFeature).vertex ? 1 : 0) : (setOf(f as FilletFeature, b.field as FaceSet)?.length ?? 0);
    if (!n) return b.field === "items" ? (pm.kind === "fillet" ? "Select edges or faces to fillet." : "Select edges to chamfer.") : b.field === "vertex" ? "Select a vertex to chamfer." : `Select faces for ${b.label}.`;
  }
  return null;
}

const setOf = (f: FilletFeature | ChamferFeature, field: FaceSet) => (f as FilletFeature)[field];

/** Fillet Type: keeps what the type uses and drops the rest, so the document holds nothing unused. */
export function setFilletMode(f: FilletFeature, mode: FilletMode) {
  if (mode === "face" || mode === "fullRound") {
    f.filletType = mode;
    f.edges = [];
    f.faces = [];
    delete f.radius2;
    delete f.radii;
    delete f.variable;
    f.set1 ??= [];
    f.set2 ??= [];
    if (mode === "fullRound") f.center ??= [];
    else delete f.center;
    return;
  }
  delete f.filletType;
  delete f.set1;
  delete f.center;
  delete f.set2;
  if (mode === "variable") {
    delete f.radii;
    f.radius2 ??= f.radius * 2;
  } else {
    delete f.radius2;
    delete f.variable;
  }
}

/** Chamfer Type, likewise. */
export function setChamferMode(f: ChamferFeature, mode: ChamferMode) {
  f.chamferType = mode;
  if (mode === "vertex" || mode === "faceFace") f.edges = [];
  if (mode === "vertex") f.vertex ??= null;
  else {
    delete f.vertex;
    delete f.distance3;
  }
  if (mode === "faceFace") {
    f.set1 ??= [];
    f.set2 ??= [];
  } else {
    delete f.set1;
    delete f.set2;
  }
  if (mode === "equal" || mode === "offsetFace" || mode === "angleDistance") delete f.distance2;
  if (mode === "distanceDistance") f.distance2 ??= f.distance;
  if (mode === "angleDistance") f.angle ??= Math.PI / 4;
  else delete f.angle;
  if (mode !== "distanceDistance" && mode !== "angleDistance") delete f.flip;
}

// ------------------------------------------------------------ references and the shown model

/** A stored name without the region counts of its caps (`Tag::to_stored`), which are not part of its identity. */
const tags = (n: FaceName) => n.map((t) => t.replace(/#\d+$/, "")).join("|");
const nameKey = (sig: FaceSig | EdgeSig): string | null => {
  if (!sig.name) return null;
  return "curve" in sig ? sig.name.map((n) => tags(n as FaceName)).join(" ") : tags(sig.name as FaceName);
};
const at = (sig: FaceSig | EdgeSig): Vec3 => ("curve" in sig ? sig.mid : sig.center);
const dist = (a: Vec3, b: Vec3) => v3.len(v3.sub(a, b));

/** The face or edge of `list` that `sig` refers to: by name (the nearest of several), else by position. */
export function find(list: { sig: FaceSig | EdgeSig }[], sig: FaceSig | EdgeSig): number | null {
  const key = nameKey(sig);
  let best: number | null = null, bd = Infinity;
  list.forEach((x, i) => {
    if (key !== null ? nameKey(x.sig) !== key : dist(at(x.sig), at(sig)) > 1e-3) return;
    const d = dist(at(x.sig), at(sig));
    if (d < bd) (best = i), (bd = d);
  });
  return best;
}

const findVertex = (mesh: BodyMesh, p: Vec3) => {
  const i = mesh.vertices.findIndex((q) => dist(q, p) < 1e-3);
  return i < 0 ? null : i;
};

/** Everything the feature refers to, as items of the shown model (what is highlighted). */
export function selectionOf(pm: DressupPM, mesh: BodyMesh): SelItem[] {
  const out: SelItem[] = [];
  const add = (kind: "face" | "edge" | "vertex", id: number | null) => id !== null && out.push({ kind, id });
  const faces = (list?: FaceSig[]) => list?.forEach((s) => add("face", find(mesh.faces, s)));
  if (pm.kind === "shell") {
    faces(pm.feature.faces);
    faces(pm.feature.thicknesses?.map((t) => t.face));
    return out;
  }
  pm.feature.edges.forEach((s) => add("edge", find(mesh.edges, s)));
  faces(pm.feature.set1);
  faces(pm.feature.set2);
  if (pm.kind === "fillet") faces(pm.feature.faces), faces(pm.feature.center);
  else if (pm.feature.vertex) add("vertex", findVertex(mesh, pm.feature.vertex.p));
  return out;
}

/** Does the feature being previewed make this face or edge? Such a pick cannot be one of its references. */
export function madeBy(id: string, mesh: BodyMesh, item: SelItem): boolean {
  if (item.kind === "face") return mesh.faces[item.id]?.owner === id;
  const names = item.kind === "edge" ? mesh.edges[item.id]?.sig.name : item.kind === "vertex" ? mesh.vertexNames?.[item.id] : null;
  return !!names?.some((n) => n.some((t) => t.startsWith(`${id}/`)));
}

// ------------------------------------------------------------ picking

/** Index of the item in `list` that is `id` on the shown model. */
const indexOf = (list: (FaceSig | EdgeSig)[], on: { sig: FaceSig | EdgeSig }[], id: number) => list.findIndex((s) => find(on, s) === id);

/** Removes item `i` of a box, with the radius it has of its own. */
export function removeItem(pm: DressupPM, field: string, i: number) {
  const f = pm.feature;
  if (pm.kind === "shell") {
    if (field === "faces") pm.feature.faces.splice(i, 1);
    else {
      pm.feature.thicknesses?.splice(i, 1);
      if (!pm.feature.thicknesses?.length) delete pm.feature.thicknesses;
    }
  } else if (field === "vertex") (f as ChamferFeature).vertex = null;
  else if (field !== "items") setOf(f as FilletFeature, field as FaceSet)?.splice(i, 1);
  else {
    const d = f as FilletFeature;
    d.radii?.splice(i, 1);
    if (i < d.edges.length) {
      d.edges.splice(i, 1);
      d.variable?.splice(i, 1);
    } else d.faces?.splice(i - d.edges.length, 1);
  }
}

/** The radii a new edge or face of a fillet starts with: those of the others, unless each has its own. */
function addItem(f: FilletFeature | ChamferFeature, sig: FaceSig | EdgeSig) {
  if ("curve" in sig) {
    const n = f.edges.push(sig);
    if (f.type !== "fillet") return n - 1;
    f.radii?.splice(n - 1, 0, f.radius);
    f.variable?.push(null);
    return n - 1;
  }
  const d = f as FilletFeature;
  d.faces.push(sig);
  d.radii?.push(d.radius);
  return d.edges.length + d.faces.length - 1;
}

/**
 * A pick in the graphics area: added to the active box, or taken out of it when it is in
 * it already. `shown` is the model picked on, `base` the one before the feature where it is
 * known (its references are of whole edges, not of what the preview leaves of them).
 * Returns the row of the box that is current now (-1: none), or null when the pick is
 * nothing the box takes.
 */
export function pick(pm: DressupPM, field: string, item: SelItem, shown: BodyMesh, base: BodyMesh | null): number | null {
  const box = activeBox(pm, field);
  if (!box.takes.includes(item.kind as Takes) || madeBy(pm.feature.id, shown, item)) return null;
  if (item.kind === "vertex") {
    const f = pm.feature as ChamferFeature;
    const p = shown.vertices[item.id];
    const name = shown.vertexNames?.[item.id];
    f.vertex = f.vertex && dist(f.vertex.p, p) < 1e-6 ? null : { p, ...(name ? { name } : {}) };
    return f.vertex ? 0 : -1;
  }
  if (item.kind !== "face" && item.kind !== "edge") return null;
  const on: { sig: FaceSig | EdgeSig }[] = item.kind === "face" ? shown.faces : shown.edges;
  const own = on[item.id]?.sig;
  if (!own) return null;
  const whole: { sig: FaceSig | EdgeSig }[] = item.kind === "face" ? (base?.faces ?? []) : (base?.edges ?? []);
  const sig = structuredClone(own.name ? (whole[find(whole, own) ?? -1]?.sig ?? own) : own);
  // A face belongs to one box.
  if (item.kind === "face")
    for (const b of boxes(pm)) {
      if (b.field === box.field || b.field === "items") continue;
      const other = facesIn(pm, b.field);
      const i = indexOf(other, shown.faces, item.id);
      if (i >= 0) removeItem(pm, b.field, i);
    }
  if (box.field === "items") {
    const f = pm.feature as FilletFeature | ChamferFeature;
    const before = item.kind === "face" ? f.edges.length : 0;
    const i = indexOf(item.kind === "face" ? (f as FilletFeature).faces : f.edges, on, item.id);
    if (i < 0) return addItem(f, sig);
    removeItem(pm, "items", before + i);
    return -1;
  }
  const list = facesIn(pm, box.field);
  const i = indexOf(list, on, item.id);
  if (i >= 0) {
    removeItem(pm, box.field, i);
    return -1;
  }
  const face = sig as FaceSig;
  if (pm.kind === "shell") {
    const s = pm.feature as ShellFeature;
    if (box.field === "faces") return s.faces.push(face) - 1;
    return (s.thicknesses ??= []).push({ face, thickness: s.thickness }) - 1;
  }
  const f = pm.feature as FilletFeature;
  return (f[box.field as FaceSet] ??= []).push(face) - 1;
}

/** The faces in one box. */
export function facesIn(pm: DressupPM, field: string): FaceSig[] {
  if (pm.kind === "shell") return field === "faces" ? pm.feature.faces : (pm.feature.thicknesses ?? []).map((t) => t.face);
  if (field === "items") return pm.kind === "fillet" ? pm.feature.faces : [];
  return setOf(pm.feature, field as FaceSet) ?? [];
}

// ------------------------------------------------------------ variable size radii

/** The radii of edge `i`: its own, or the ones of the feature. */
export const radiiOf = (f: FilletFeature, i: number): EdgeRadii => f.variable?.[i] ?? { start: f.radius, end: f.radius2 ?? f.radius };

/** Edge `i` with radii of its own. */
export function ownRadii(f: FilletFeature, i: number): EdgeRadii {
  f.variable ??= f.edges.map(() => null);
  while (f.variable.length < f.edges.length) f.variable.push(null);
  return (f.variable[i] ??= radiiOf(f, i));
}

/** Number of Instances: `n` control points spaced evenly, with the radii the edge has there now. */
export function setControlPoints(r: EdgeRadii, n: number) {
  const known: [number, number][] = [[0, r.start], ...(r.points ?? []), [1, r.end]];
  const radiusAt = (t: number) => {
    const k = Math.max(1, known.findIndex((p) => p[0] >= t));
    const [a, b] = [known[k - 1], known[k]];
    return a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0] || 1);
  };
  r.points = Array.from({ length: n }, (_, i) => (i + 1) / (n + 1)).map((t) => [t, +radiusAt(t).toFixed(6)]);
  if (!n) delete r.points;
}

/** Moves control point `k`, between its neighbours. */
export function moveControlPoint(r: EdgeRadii, k: number, t: number) {
  const list = r.points!;
  const lo = k > 0 ? list[k - 1][0] : 0, hi = k + 1 < list.length ? list[k + 1][0] : 1;
  list[k][0] = Math.max(lo + 0.001, Math.min(hi - 0.001, t));
}

// ------------------------------------------------------------ callouts

/** The point a fraction `t` along an edge: on the line, or on the circle through its ends and middle. */
export function alongEdge(sig: EdgeSig, t: number): Vec3 {
  const { a, b, mid: m } = sig;
  const chord = v3.sub(b, a);
  const u = v3.sub(m, a);
  const n = v3.cross(u, chord);
  const line = () => v3.add(a, v3.scale(chord, t));
  // Straight (or closed, where the ends say nothing about the way round).
  if (v3.len(n) < 1e-9 * Math.max(1, v3.dot(chord, chord))) return line();
  // Circumcentre of a, m, b.
  const c = v3.add(a, v3.scale(v3.add(v3.scale(v3.cross(n, u), v3.dot(chord, chord)), v3.scale(v3.cross(chord, n), v3.dot(u, u))), 1 / (2 * v3.dot(n, n))));
  const r = v3.sub(a, c);
  const axis = v3.norm(n);
  const side = v3.cross(axis, r);
  const angle = (p: Vec3) => {
    const d = v3.sub(p, c);
    const x = Math.atan2(v3.dot(d, side), v3.dot(d, r));
    return x < 0 ? x + 2 * Math.PI : x;
  };
  const w = angle(b) * t;
  return v3.add(c, v3.add(v3.scale(r, Math.cos(w)), v3.scale(side, Math.sin(w))));
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cmpName = (a: FaceName, b: FaceName) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return cmp(a[i], b[i]);
  return a.length - b.length;
};

/**
 * Directions of the three edges of a vertex chamfer's corner, in the order the engine takes
 * the distances (`corner` in `crates/oc-graph`: by the names of the edges). They are found
 * on the shown model even when the preview has cut the corner off.
 */
export function cornerEdges(mesh: BodyMesh, vertex: NonNullable<ChamferFeature["vertex"]>): Vec3[] {
  if (!vertex.name) return [];
  const around = new Set(vertex.name.map(tags));
  const found = new Map<string, { sig: EdgeSig; near: Vec3; far: Vec3; d: number }>();
  for (const { sig } of mesh.edges) {
    if (!sig.name || !sig.name.every((n) => around.has(tags(n)))) continue;
    const [da, db] = [dist(sig.a, vertex.p), dist(sig.b, vertex.p)];
    const x = da <= db ? { sig, near: sig.a, far: sig.b, d: da } : { sig, near: sig.b, far: sig.a, d: db };
    const key = nameKey(sig)!;
    if (!found.has(key) || found.get(key)!.d > x.d) found.set(key, x);
  }
  return [...found.values()]
    .sort((x, y) => cmpName(x.sig.name![0], y.sig.name![0]) || cmpName(x.sig.name![1], y.sig.name![1]))
    .map((x) => v3.norm(v3.sub(x.far, vertex.p)));
}

export interface Callout {
  p: Vec3;
  text: string;
  /** The row being edited. */
  current: boolean;
}

/** Labels in the graphics area: the radii along a variable size fillet, the distances of a vertex chamfer. */
export function callouts(pm: DressupPM, mesh: BodyMesh | null, row: string, format: (mm: number) => string): Callout[] {
  if (pm.kind === "fillet" && filletMode(pm.feature) === "variable") {
    const f = pm.feature;
    return f.edges.flatMap((sig, i) => {
      const r = radiiOf(f, i);
      const at = (key: string, t: number, value: number, label: string) => ({ p: alongEdge(sig, t), text: `${label}: R ${format(value)}`, current: row === `${i}.${key}` });
      return [at("start", 0, r.start, "V1"), ...(r.points ?? []).map(([t, v], k) => at(`p${k}`, t, v, `P${k + 1}`)), at("end", 1, r.end, "V2")];
    });
  }
  if (pm.kind === "chamfer" && pm.feature.chamferType === "vertex" && pm.feature.vertex && mesh) {
    const f = pm.feature, v = pm.feature.vertex;
    const size = [f.distance, f.distance2 ?? f.distance, f.distance3 ?? f.distance];
    return cornerEdges(mesh, v).slice(0, 3).map((d, i) => ({ p: v3.add(v.p, v3.scale(d, size[i])), text: `D${i + 1}: ${format(size[i])}`, current: false }));
  }
  return [];
}
