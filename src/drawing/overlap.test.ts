import { describe, expect, it } from "vitest";
import { hiddenParts, type Curve } from "./overlap";
import type { ViewGeometry } from "./types";

type Shape = { line: [number, number, number, number] } | { arc: [number, number, number, number, number] } | { poly: number[] };
type Piece = Shape & { seen?: boolean; tangent?: boolean };

/** `n + 1` points along an arc, as the engine samples every curve. */
const along = ([x, y, r, a, b]: [number, number, number, number, number], n: number) =>
  Array.from({ length: n + 1 }, (_, k) => a + (k * (b - a)) / n).flatMap((t) => [x + r * Math.cos(t), y + r * Math.sin(t)]);

/** A view's geometry of these pieces, hidden unless `seen`. */
function view(pieces: Piece[]): ViewGeometry {
  const curve: number[] = [];
  const pts: number[] = [];
  const ends: number[] = [];
  for (const p of pieces) {
    if ("line" in p) (curve.push(0, ...p.line, 0), pts.push(...p.line));
    else if ("arc" in p) (curve.push(1, ...p.arc), pts.push(...along(p.arc, 64)));
    else (curve.push(2, 0, 0, 0, 0, 0), pts.push(...p.poly));
    ends.push(pts.length / 2);
  }
  return {
    id: "v",
    n: pieces.length,
    bounds: [0, 0, 100, 60],
    kind: new Uint32Array(pieces.map((p) => (p.tangent ? 1 : 0) | (p.seen ? 4 : 0) | 8)),
    ends: new Uint32Array(ends),
    curve: new Float64Array(curve),
    pts: new Float64Array(pts),
  };
}
/** The pieces not drawn as they are, in order, with what is drawn of them. */
const left = (pieces: Piece[], tangent = true) => [...hiddenParts(view(pieces), tangent)].sort((a, b) => a[0] - b[0]);
/** Of the last piece: the lines (x0, y0, x1, y1) or arcs (start, end) left of it. */
function last(...pieces: Piece[]) {
  const parts = hiddenParts(view(pieces), true).get(pieces.length - 1);
  return parts?.map((c: Curve) => (c[0] === 1 ? c.slice(4) : c.slice(1, 5)).map((x) => +x.toFixed(9) + 0));
}
const [Q, TURN] = [Math.PI / 2, 2 * Math.PI];
const round = (xs: number[]) => xs.map((x) => +x.toFixed(9));

describe("hidden lines under lines already drawn", () => {
  const front: Piece[] = [
    { line: [0, 0, 100, 0], seen: true },
    { line: [100, 0, 100, 60], seen: true },
    { line: [100, 60, 0, 60], seen: true },
    { line: [0, 60, 0, 0], seen: true },
  ];

  it("leaves the back edges of a block out, whichever way they run", () => {
    const back: Piece[] = [{ line: [100, 0, 0, 0] }, { line: [100, 0, 100, 60] }, { line: [0, 60, 100, 60] }, { line: [0, 0, 0, 60] }];
    expect(left([...front, ...back])).toEqual([4, 5, 6, 7].map((i) => [i, []]));
    expect(left([...back, ...front])).toEqual([0, 1, 2, 3].map((i) => [i, []]));
  });

  it("keeps the parts of a hidden edge that stick out", () => {
    const seen: Piece = { line: [20, 10, 50, 10], seen: true };
    const [a, b] = [[0, 10, 20, 10], [50, 10, 100, 10]];
    expect(last(seen, { line: [0, 10, 100, 10] })).toEqual([a, b]);
    // Backwards: the same parts, drawn the way the edge runs.
    expect(last(seen, { line: [100, 10, 0, 10] })).toEqual([[100, 10, 50, 10], [20, 10, 0, 10]]);
    expect(last(seen, { line: [70, 10, 30, 10] })).toEqual([[70, 10, 50, 10]]);
    expect(last(seen, { line: [0, 10.01, 100, 10.01] })).toBeUndefined();
    expect(last(seen, { line: [60, 10, 90, 10] })).toBeUndefined();
  });

  it("compares slanted lines on their own line, and leaves neighbours alone", () => {
    const at = (t: number, d = 0): [number, number] => [10 + 80 * t - 0.6 * d, 5 + 45 * t + 0.8 * d];
    const line = (s: number, e: number, d = 0): [number, number, number, number] => [...at(s, d), ...at(e, d)];
    const seen: Piece = { line: line(0, 0.5), seen: true };
    expect(last(seen, { line: line(0.25, 1) })).toEqual([round(line(0.5, 1))]);
    expect(last(seen, { line: line(0, 1, 0.01) })).toBeUndefined();
  });

  it("draws hidden edges that lie on each other once", () => {
    const [a, b]: Piece[] = [{ line: [0, 5, 60, 5] }, { line: [40, 5, 90, 5] }];
    expect(last(a, b)).toEqual([[60, 5, 90, 5]]);
    expect(left([a, b, { line: [10, 5, 50, 5] }]).map(([i, p]) => [i, p.length])).toEqual([[1, 1], [2, 0]]);
  });

  it("cuts arcs on their circle, across its start too", () => {
    // The visible right half, from -90° to 90°, given from 270°.
    const half: Piece = { arc: [50, 30, 10, 3 * Q, 5 * Q], seen: true };
    expect(last(half, { arc: [50, 30, 10, 0, TURN] })).toEqual([round([Q, 3 * Q])]);
    expect(last(half, { arc: [50, 30, 10, 2 * Q, 2 * Q + TURN] })).toEqual([round([2 * Q, 3 * Q]), round([5 * Q, 6 * Q])]);
    expect(left([half, { arc: [50, 30, 10.01, 0, TURN] }, { arc: [50, 30.01, 10, 0, TURN] }])).toEqual([]);
    expect(left([{ arc: [50, 30, 10, 0, TURN], seen: true }, { arc: [50, 30, 10, 1, 1 + TURN] }])).toEqual([[1, []]]);
    // Nothing covers it: as it is, although it passes the circle's start.
    expect(left([{ arc: [50, 30, 10, 3, 4], seen: true }, { arc: [50, 30, 10, 6, 7] }])).toEqual([]);
  });

  it("takes a circle seen edge-on for a line", () => {
    const edgeOn = [50, 20, 60, 20, 50, 20, 40, 20, 50, 20];
    // There and back once, also where it lies on nothing.
    expect(last({ poly: edgeOn })).toEqual([[60, 20, 40, 20]]);
    expect(last({ line: [0, 20, 50, 20], seen: true }, { poly: edgeOn })).toEqual([[60, 20, 50, 20]]);
    expect(last({ poly: edgeOn, seen: true }, { line: [30, 20, 70, 20] })).toEqual([[30, 20, 40, 20], [60, 20, 70, 20]]);
  });

  it("leaves other curves out that lie on a drawn one, however they are sampled", () => {
    const poly = [10, 10, 20, 18, 30, 20, 40, 12];
    const turned = [40, 12, 30, 20, 20, 18, 10, 10];
    const bulge = [10, 10, 20, 18, 30, 21, 40, 12];
    expect(left([{ poly, seen: true }, { poly }, { poly: turned }, { poly: bulge }, { poly: bulge }])).toEqual([[1, []], [2, []], [4, []]]);
    // A circle kept as a spline, on an arc; one beside it.
    const ring = (x: number): Piece => ({ poly: along([x, 30, 3, 1, 1 + TURN], 71) });
    expect(left([{ arc: [50, 30, 3, 0, TURN] }, ring(50), ring(50.02)])).toEqual([[1, []]]);
    // Part of it sticks out: whole.
    expect(left([{ arc: [50, 30, 3, 0, 3], seen: true }, ring(50)])).toEqual([]);
  });

  it("leaves points out", () => {
    expect(left([{ line: [5, 5, 5, 5] }, { poly: [7, 7, 7, 7, 7, 7] }, { line: [5, 5, 5, 5], seen: true }])).toEqual([[0, []], [1, []]]);
  });

  it("counts visible tangent edges only when they are drawn", () => {
    const pieces: Piece[] = [{ line: [0, 0, 100, 0], seen: true, tangent: true }, { line: [0, 0, 100, 0] }];
    expect(left(pieces)).toEqual([[1, []]]);
    expect(left(pieces, false)).toEqual([]);
  });

  it("is worked out once, in little time for a large assembly", () => {
    const pieces: Piece[] = [];
    for (let x = 0; x < 100; x++)
      for (let y = 0; y < 100; y++)
        for (const seen of [true, false]) {
          const [a, b] = [x * 0.9, y * 0.6];
          pieces.push({ line: [a, b, a + 0.8, b], seen }, { line: [a, b, a, b + 0.5], seen }, { arc: [a + 0.4, b + 0.2, 0.1, 0, TURN], seen });
        }
    const g = view(pieces);
    const t = performance.now();
    expect(hiddenParts(g, true).size).toBe(30000);
    expect(performance.now() - t).toBeLessThan(2000);
    expect(hiddenParts(g, true)).toBe(hiddenParts(g, true));
  });
});
