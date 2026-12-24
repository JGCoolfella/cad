/**
 * Hidden lines that lie on lines already drawn (ISO 128: where lines coincide, the visible
 * edge is the one drawn). Seen from the front, a block's back edges lie exactly on its front
 * edges; drawn as well, their dashes would show on the outline. Hidden lines on hidden lines
 * are drawn once too: dashes out of step fill each other's gaps.
 *
 * Lines and arcs are compared as intervals on their common line or circle, so a hidden edge
 * keeps the part that sticks out. A circle seen edge-on is a line there and back, and counts
 * as one. Any other curve goes when all of it lies on one drawn curve, and stays whole
 * otherwise.
 */
import type { ViewGeometry } from "./types";
import { pieceClass, pieceVisible } from "./types";

/** A line or an arc, as six numbers of `ViewGeometry.curve`. */
export type Curve = number[];
type Interval = [number, number];

const TURN = 2 * Math.PI;
const known = new WeakMap<ViewGeometry, [Map<number, Curve[]>?, Map<number, Curve[]>?]>();

/**
 * What to draw of each hidden piece that is not drawn as it is, by piece: the parts left of
 * it, or none. `tangent`: visible tangent edges are drawn, and so cover. Kept for as long as
 * the geometry, since the sheet is painted from it on every frame.
 */
export function hiddenParts(g: ViewGeometry, tangent: boolean): Map<number, Curve[]> {
  let both = known.get(g);
  if (!both) known.set(g, (both = []));
  return (both[tangent ? 1 : 0] ??= compute(g, tangent));
}

/** The groups of `items` whose neighbours by `value` are at most `gap` apart. */
function alike(items: number[], value: (i: number) => number, gap: number): number[][] {
  const v = items.map(value);
  const order = v.map((_, k) => k).sort((a, b) => v[a] - v[b]);
  const out: number[][] = [];
  for (let k = 0; k < order.length; k++) {
    if (k && v[order[k]] - v[order[k - 1]] <= gap) out[out.length - 1].push(items[order[k]]);
    else out.push([items[order[k]]]);
  }
  return out;
}

/** What `covered` (sorted, apart) leaves of [a, b], longer than `sliver`; [a, b] joins it. */
function take(covered: Interval[], a: number, b: number, sliver: number): Interval[] {
  let lo = 0;
  for (let hi = covered.length; lo < hi; ) {
    const m = (lo + hi) >> 1;
    if (covered[m][1] < a) lo = m + 1;
    else hi = m;
  }
  const left: Interval[] = [];
  let at = a;
  let k = lo;
  for (; k < covered.length && covered[k][0] <= b; k++) {
    if (covered[k][0] - at > sliver) left.push([at, covered[k][0]]);
    at = Math.max(at, covered[k][1]);
  }
  if (b - at > sliver) left.push([at, b]);
  covered.splice(lo, k - lo, k > lo ? [Math.min(a, covered[lo][0]), Math.max(b, covered[k - 1][1])] : [a, b]);
  return left;
}

function compute(g: ViewGeometry, tangent: boolean): Map<number, Curve[]> {
  const out = new Map<number, Curve[]>();
  const { kind, curve, ends, pts, bounds: b } = g;
  if (!kind || !curve || !ends || !pts || !b) return out;
  const size = Math.max(1, b[2] - b[0], b[3] - b[1]);
  /** Closer than this is the same line; shorter than `sliver` is not worth a dash. */
  const tol = 1e-6 * size;
  const sliver = 1e-5 * size;
  const isHidden = (i: number) => !pieceVisible(kind[i]);
  /** Visible pieces first, then in the engine's order: what comes first is drawn. */
  const ranked = (items: number[]) => items.sort((x, y) => Number(isHidden(x)) - Number(isHidden(y)) || x - y);

  // The pieces that count: lines (as their ends), arcs, other curves.
  const lines: number[] = [];
  const arcs: number[] = [];
  const others: number[] = [];
  const line = new Map<number, [number, number, number, number]>();
  let hidden = 0;
  for (let i = 0; i < g.n; i++) if (isHidden(i) && pieceClass(kind[i]) !== 2) hidden++;
  if (!hidden) return out;
  for (let i = 0; i < g.n; i++) {
    const cls = pieceClass(kind[i]);
    if (cls === 2 || (cls === 1 && !tangent && !isHidden(i))) continue;
    const c = 6 * i;
    if (curve[c] === 1) arcs.push(i);
    else {
      const l = curve[c] === 0 ? ([curve[c + 1], curve[c + 2], curve[c + 3], curve[c + 4]] as [number, number, number, number]) : straight(i);
      if (!l) others.push(i);
      else if (Math.hypot(l[2] - l[0], l[3] - l[1]) > tol) (lines.push(i), line.set(i, l));
      else if (isHidden(i)) out.set(i, []); // a point: nothing to dash
    }
  }

  // Lines, by direction, then by distance from the middle of the view.
  const [cx, cy] = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  const angle = (i: number) => {
    const [x0, y0, x1, y1] = line.get(i)!;
    const t = Math.atan2(y1 - y0, x1 - x0);
    const half = t < -1e-6 ? t + Math.PI : t;
    return half > Math.PI - 1e-6 ? half - Math.PI : half;
  };
  const length = (i: number) => {
    const [x0, y0, x1, y1] = line.get(i)!;
    return Math.hypot(x1 - x0, y1 - y0);
  };
  for (const parallel of alike(lines, angle, 1e-6)) {
    if (!parallel.some(isHidden)) continue;
    const long = parallel.reduce((m, i) => (length(i) > length(m) ? i : m));
    const l = line.get(long)!;
    const [ux, uy] = [(l[2] - l[0]) / length(long), (l[3] - l[1]) / length(long)];
    const off = (x: number, y: number) => ux * (y - cy) - uy * (x - cx);
    const along = (x: number, y: number) => ux * (x - cx) + uy * (y - cy);
    const middle = (i: number) => {
      const [x0, y0, x1, y1] = line.get(i)!;
      return (off(x0, y0) + off(x1, y1)) / 2;
    };
    for (const same of alike(parallel, middle, tol)) {
      if (!same.some(isHidden)) continue;
      const covered: Interval[] = [];
      const at = middle(same[0]);
      for (const i of ranked(same)) {
        const [x0, y0, x1, y1] = line.get(i)!;
        // Not quite on it (directions that only nearly agree): drawn whole, covers nothing.
        if (Math.abs(off(x0, y0) - at) > 4 * tol || Math.abs(off(x1, y1) - at) > 4 * tol) continue;
        const [s, e] = [along(x0, y0), along(x1, y1)];
        const left = take(covered, Math.min(s, e), Math.max(s, e), sliver);
        if (!isHidden(i)) continue;
        const f = (x: number) => (x - s) / (e - s);
        const parts = left.map(([p, q]): Interval => (e > s ? [f(p), f(q)] : [f(q), f(p)]));
        put(i, parts, sliver / Math.abs(e - s), (p, q) => [0, mix(x0, x1, p), mix(y0, y1, p), mix(x0, x1, q), mix(y0, y1, q), 0]);
      }
    }
  }

  // Arcs, by radius and centre; counter-clockwise, `end > start`.
  const A = (i: number, k: number) => curve[6 * i + k];
  for (const r of alike(arcs, (i) => A(i, 3), tol))
    for (const x of alike(r, (i) => A(i, 1), tol))
      for (const same of alike(x, (i) => A(i, 2), tol)) {
        if (!same.some(isHidden)) continue;
        const covered: Interval[] = [];
        for (const i of ranked(same)) {
          const [a0, a1] = [A(i, 4), A(i, 5)];
          const span = Math.min(TURN, a1 - a0);
          if (!(span > 0)) continue;
          const s = ((a0 % TURN) + TURN) % TURN;
          const small = sliver / A(i, 3);
          // Cut where the circle starts again.
          const left = take(covered, s, Math.min(s + span, TURN), small).map(([p, q]): Interval => [(p - s) / span, (q - s) / span]);
          if (s + span > TURN) left.push(...take(covered, 0, s + span - TURN, small).map(([p, q]): Interval => [(p + TURN - s) / span, (q + TURN - s) / span]));
          if (isHidden(i)) put(i, left, small / span, (p, q) => [1, A(i, 1), A(i, 2), A(i, 3), mix(a0, a1, p), mix(a0, a1, q)]);
        }
      }

  // Other curves, by the corner of their box; what they may lie on includes arcs. Curves are
  // sampled, each in its own way, so near enough is a little more than the sampling's error.
  const near = 5e-5 * size;
  const grid = new Map<string, number[]>();
  const corner = (i: number) => {
    let [x, y] = [Infinity, Infinity];
    for (let p = from(i); p < ends[i]; p++) [x, y] = [Math.min(x, pts[2 * p]), Math.min(y, pts[2 * p + 1])];
    return [Math.floor(x / (4 * near)), Math.floor(y / (4 * near))];
  };
  const liesOn = (i: number, j: number) => {
    const [first, n] = [from(i), ends[i] - from(i)];
    const steps = Math.min(16, n - 1);
    for (let k = 0; k <= steps; k++) {
      const p = first + Math.round((k * (n - 1)) / steps);
      let on = false;
      for (let q = from(j); !on && q + 1 < ends[j]; q++) on = distance(p, q) <= near;
      if (!on) return false;
    }
    return true;
  };
  if (others.some(isHidden))
    for (const i of ranked([...others, ...arcs])) {
      if (out.has(i)) continue; // an arc that is drawn in part, or not at all
      const [x, y] = corner(i);
      const beside = (dx: number) => [-1, 0, 1].some((dy) => grid.get(`${x + dx},${y + dy}`)?.some((j) => liesOn(i, j)));
      if (isHidden(i) && curve[6 * i] !== 1 && [-1, 0, 1].some(beside)) {
        out.set(i, []);
        continue;
      }
      const here = grid.get(`${x},${y}`);
      if (here) here.push(i);
      else grid.set(`${x},${y}`, [i]);
    }
  return out;

  function from(i: number) {
    return i ? ends![i - 1] : 0;
  }

  /** From point `p` to the chord between points `q` and `q + 1`. */
  function distance(p: number, q: number) {
    const [x, y, x0, y0] = [pts![2 * p], pts![2 * p + 1], pts![2 * q], pts![2 * q + 1]];
    const [dx, dy] = [pts![2 * q + 2] - x0, pts![2 * q + 3] - y0];
    const l = dx * dx + dy * dy;
    const f = l ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / l)) : 0;
    return Math.hypot(x - x0 - f * dx, y - y0 - f * dy);
  }

  /** The two ends farthest apart of a curve whose points all lie on the line between them. */
  function straight(i: number): [number, number, number, number] | null {
    const far = (x: number, y: number) => {
      let [best, d] = [from(i), -1];
      for (let p = from(i); p < ends![i]; p++) {
        const l = Math.hypot(pts![2 * p] - x, pts![2 * p + 1] - y);
        if (l > d) [best, d] = [p, l];
      }
      return [pts![2 * best], pts![2 * best + 1]];
    };
    const [x0, y0] = far(pts![2 * from(i)], pts![2 * from(i) + 1]);
    const [x1, y1] = far(x0, y0);
    const l = Math.hypot(x1 - x0, y1 - y0);
    if (l <= tol) return [x0, y0, x1, y1];
    for (let p = from(i); p < ends![i]; p++) if (Math.abs((x1 - x0) * (pts![2 * p + 1] - y0) - (y1 - y0) * (pts![2 * p] - x0)) > tol * l) return null;
    return [x0, y0, x1, y1];
  }

  /** Keeps `left` (fractions of piece `i`), joined where parts touch, unless it is all of a line or arc. */
  function put(i: number, left: Interval[], small: number, part: (from: number, to: number) => Curve) {
    const parts: Interval[] = [];
    for (const [p, q] of left.sort((x, y) => x[0] - y[0])) {
      const last = parts[parts.length - 1];
      if (last && p - last[1] <= small) last[1] = q;
      else parts.push([p, q]);
    }
    const whole = parts.length === 1 && parts[0][0] <= small && parts[0][1] >= 1 - small;
    if (whole && curve![6 * i] !== 2) return;
    out.set(i, whole ? [part(0, 1)] : parts.map(([p, q]) => part(p, q)));
  }
}

/** `f` of the way from `a` to `b`, exact at both ends. */
const mix = (a: number, b: number, f: number) => (f <= 0 ? a : f >= 1 ? b : a + f * (b - a));
