import { describe, expect, it } from "vitest";
import { alongEdge, boxes, callouts, cornerEdges, filletMode, incomplete, moveControlPoint, ownRadii, pick, removeItem, selectionOf, setChamferMode, setControlPoints, setFilletMode, type DressupPM } from "./dressup";
import type { BodyMesh, ChamferFeature, EdgeSig, FaceName, FilletFeature, ShellFeature, Vec3 } from "../core/types";
import { featureParams, setFeatureParam } from "../core/featureParams";

const N: Record<string, FaceName> = { front: ["E/cap/start#1"], left: ["E/side/l"], top: ["E/side/t"], right: ["E/side/r"], own: ["F/blend/x"] };
const face = (n: string, center: Vec3, owner = "E") => ({ id: 0, owner, planar: true, sig: { surface: "PLANE", center, normal: [0, 0, 1] as Vec3, area: 1, name: N[n] } });
const edge = (a: string, b: string, p: Vec3, q: Vec3) => ({
  id: 0, seam: false, linear: true,
  sig: { curve: "LINE", a: p, b: q, mid: p.map((x, i) => (x + q[i]) / 2) as Vec3, length: 1, name: [N[a], N[b]] } as EdgeSig,
});
/** A corner at the origin: three faces, their three edges along +X, +Y and +Z. */
const mesh = (over: Partial<BodyMesh> = {}): BodyMesh =>
  ({
    faces: [face("front", [5, 5, 0]), face("left", [0, 5, 5]), face("top", [5, 0, 5]), face("right", [10, 5, 5])],
    edges: [edge("front", "top", [0, 0, 0], [10, 0, 0]), edge("front", "left", [0, 10, 0], [0, 0, 0]), edge("left", "top", [0, 0, 0], [0, 0, 10])],
    vertices: [[0, 0, 0], [10, 0, 0]],
    vertexNames: [[N.front, N.left, N.top], [N.front, N.top, N.right]],
    ...over,
  }) as unknown as BodyMesh;

const fillet = (over: Partial<FilletFeature> = {}): DressupPM & { kind: "fillet" } => ({ kind: "fillet", editing: false, feature: { id: "F", type: "fillet", name: "Fillet1", radius: 2, edges: [], faces: [], ...over } });
const chamfer = (over: Partial<ChamferFeature> = {}): DressupPM & { kind: "chamfer" } => ({ kind: "chamfer", editing: false, feature: { id: "F", type: "chamfer", name: "Chamfer1", distance: 2, edges: [], ...over } });
const shell = (): DressupPM & { kind: "shell" } => ({ kind: "shell", editing: false, feature: { id: "F", type: "shell", name: "Shell1", thickness: 1, faces: [], outward: false } as ShellFeature });

describe("picks", () => {
  it("adds an edge, takes it out again, and keeps the radii of the others beside them", () => {
    const pm = fillet({ radii: [] }), f = pm.feature, m = mesh();
    expect(pick(pm, "items", { kind: "face", id: 3 }, m, m)).toBe(0);
    f.radii![0] = 7;
    expect(pick(pm, "items", { kind: "edge", id: 1 }, m, m)).toBe(0);
    expect(pick(pm, "items", { kind: "edge", id: 2 }, m, m)).toBe(1);
    expect(f.radii).toEqual([2, 2, 7]);
    expect(pick(pm, "items", { kind: "edge", id: 1 }, m, m)).toBe(-1);
    expect(f.radii).toEqual([2, 7]);
    removeItem(pm, "items", 1);
    expect([f.edges.length, f.faces.length, f.radii]).toEqual([1, 0, [2]]);
  });

  it("stores the whole edge when the preview has shortened it, and knows it by name whatever the cap count", () => {
    const base = mesh();
    const shown = mesh({ edges: [edge("front", "top", [2, 0, 0], [10, 0, 0])] } as never);
    shown.edges[0].sig.name = [["E/cap/start#2"], N.top];
    const pm = fillet();
    pick(pm, "items", { kind: "edge", id: 0 }, shown, base);
    expect(pm.feature.edges[0].a).toEqual([0, 0, 0]);
    expect(selectionOf(pm, shown)).toEqual([{ kind: "edge", id: 0 }]);
    expect(selectionOf(pm, base)).toEqual([{ kind: "edge", id: 0 }]);
  });

  it("refuses what the feature itself makes and what the box does not take", () => {
    const m = mesh();
    m.faces.push(face("own", [1, 1, 1], "F") as never);
    m.edges.push(edge("own", "front", [1, 0, 0], [1, 1, 0]) as never);
    const pm = fillet();
    expect(pick(pm, "items", { kind: "face", id: 4 }, m, null)).toBeNull();
    expect(pick(pm, "items", { kind: "edge", id: 3 }, m, null)).toBeNull();
    expect(pick(pm, "items", { kind: "vertex", id: 0 }, m, null)).toBeNull();
    setFilletMode(pm.feature, "face");
    expect(pick(pm, "set1", { kind: "edge", id: 0 }, m, null)).toBeNull();
  });

  it("puts a face in one box only", () => {
    const pm = fillet(), m = mesh();
    setFilletMode(pm.feature, "fullRound");
    pick(pm, "set1", { kind: "face", id: 1 }, m, m);
    pick(pm, "center", { kind: "face", id: 2 }, m, m);
    pick(pm, "set2", { kind: "face", id: 1 }, m, m);
    expect([pm.feature.set1!.length, pm.feature.center!.length, pm.feature.set2!.length]).toEqual([0, 1, 1]);
    expect(incomplete(pm)).toBe("Select faces for Side Face Set 1.");
    const s = shell();
    expect(incomplete(s)).toBeNull(); // no face removed: hollow and closed
    pick(s, "faces", { kind: "face", id: 1 }, m, m);
    pick(s, "thicknesses", { kind: "face", id: 1 }, m, m);
    expect(s.feature.faces).toEqual([]);
    expect(s.feature.thicknesses).toMatchObject([{ thickness: 1 }]);
    removeItem(s, "thicknesses", 0);
    expect("thicknesses" in s.feature).toBe(false);
  });
});

describe("types", () => {
  it("leaves only the fields the type uses", () => {
    const pm = fillet({ radii: [3] }), m = mesh();
    pick(pm, "items", { kind: "edge", id: 0 }, m, m);
    setFilletMode(pm.feature, "variable");
    expect(pm.feature).toMatchObject({ radius: 2, radius2: 4 });
    expect("radii" in pm.feature).toBe(false);
    setFilletMode(pm.feature, "face");
    expect(pm.feature).toEqual({ id: "F", type: "fillet", name: "Fillet1", filletType: "face", radius: 2, edges: [], faces: [], set1: [], set2: [] });
    expect(boxes(pm).map((b) => b.field)).toEqual(["set1", "set2"]);
    setFilletMode(pm.feature, "constant");
    expect(pm.feature).toEqual({ id: "F", type: "fillet", name: "Fillet1", radius: 2, edges: [], faces: [] });
    expect(filletMode(pm.feature)).toBe("constant");
    const c = chamfer({ chamferType: "angleDistance", angle: 1, flip: true, edges: [m.edges[0].sig] }).feature;
    setChamferMode(c, "offsetFace");
    expect(c).toMatchObject({ chamferType: "offsetFace", edges: [{}] });
    expect("angle" in c || "flip" in c || "distance2" in c).toBe(false);
    setChamferMode(c, "faceFace");
    expect(c).toMatchObject({ edges: [], set1: [], set2: [] });
    setChamferMode(c, "equal");
    expect(c).toEqual({ id: "F", type: "chamfer", name: "Chamfer1", chamferType: "equal", distance: 2, edges: [] });
  });

  it("has a dimension for every size, settable by its key", () => {
    const f = fillet({ radii: [null, 3], edges: [mesh().edges[0].sig, mesh().edges[1].sig] }).feature;
    expect(featureParams(f).map((p) => [p.label, p.key, p.value])).toEqual([["D1", "radius", 2], ["D2", "radii.1", 3]]);
    setFeatureParam(f, "radii.1", 4);
    expect(f.radii).toEqual([null, 4]);
    const s = shell().feature;
    s.thicknesses = [{ face: mesh().faces[0].sig, thickness: 4 }];
    setFeatureParam(s, "thicknesses.0.thickness", 5);
    expect(featureParams(s).map((p) => p.value)).toEqual([1, 5]);
    expect(featureParams(fillet({ filletType: "fullRound" }).feature)).toEqual([]);
  });
});

describe("variable radii", () => {
  it("places control points on the radii the edge has, and keeps them in order", () => {
    const f = fillet({ radius: 2, radius2: 6, edges: [mesh().edges[0].sig] }).feature;
    const r = ownRadii(f, 0);
    setControlPoints(r, 3);
    expect(r.points).toEqual([[0.25, 3], [0.5, 4], [0.75, 5]]);
    moveControlPoint(r, 1, 0.9);
    expect(r.points![1][0]).toBeCloseTo(0.749, 9);
    setControlPoints(r, 0);
    expect(f.variable).toEqual([{ start: 2, end: 6 }]);
  });

  it("labels them along the edge", () => {
    const pm = fillet({ radius: 2, radius2: 6, edges: [mesh().edges[0].sig] });
    ownRadii(pm.feature, 0).points = [[0.4, 3]];
    expect(callouts(pm, null, "0.p0", String).map((c) => [c.p[0], c.text, c.current])).toEqual([[0, "V1: R 2", false], [4, "P1: R 3", true], [10, "V2: R 6", false]]);
    const arc = { curve: "CIRCLE", a: [10, 0, 0], mid: [0, 10, 0], b: [-10, 0, 0], length: 1 } as EdgeSig;
    alongEdge(arc, 0.25).forEach((x, i) => expect(x).toBeCloseTo([Math.SQRT1_2 * 10, Math.SQRT1_2 * 10, 0][i], 9));
    // More than half a circle goes the long way round.
    const long = { curve: "CIRCLE", a: [0, -10, 0], mid: [Math.SQRT1_2 * 10, Math.SQRT1_2 * 10, 0], b: [-10, 0, 0], length: 1 } as EdgeSig;
    alongEdge(long, 1 / 3).forEach((x, i) => expect(x).toBeCloseTo([10, 0, 0][i], 9));
  });
});

describe("vertex chamfer", () => {
  it("shows each distance on the edge the engine measures it on, also once the corner is cut off", () => {
    const m = mesh();
    const v = { p: [0, 0, 0] as Vec3, name: m.vertexNames![0] };
    // Edge names in order: cap|l, cap|t, l|t, which run along +Y, +X and +Z.
    const dirs = [[0, 1, 0], [1, 0, 0], [0, 0, 1]];
    expect(cornerEdges(m, v)).toEqual(dirs);
    const cut = mesh({ edges: [edge("front", "top", [2, 0, 0], [10, 0, 0]), edge("front", "left", [0, 10, 0], [0, 3, 0]), edge("left", "top", [0, 0, 4], [0, 0, 10])] } as never);
    expect(cornerEdges(cut, v)).toEqual(dirs);
    const pm = chamfer({ chamferType: "vertex", distance: 3, distance2: 2, distance3: 4 });
    expect(pick(pm, "vertex", { kind: "vertex", id: 0 }, m, m)).toBe(0);
    expect(callouts(pm, cut, "", String).map((c) => c.p)).toEqual([[0, 3, 0], [2, 0, 0], [0, 0, 4]]);
    expect(pick(pm, "vertex", { kind: "vertex", id: 0 }, m, m)).toBe(-1);
    expect(incomplete(pm)).toBe("Select a vertex to chamfer.");
  });
});
