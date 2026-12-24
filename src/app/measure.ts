/**
 * Evaluate > Measure (H1b): what the engine is asked and answers (`oc_engine::measure`), and
 * the dialog's text in the chosen units. Pure functions; the tool's state is in
 * `measureTool.ts`. The engine's lengths are millimetres, its angles radians.
 */
import { v3 } from "../core/math";
import type { EdgeSig, FaceSig, Frame, Id, SketchData, UnitSystem, Vec3 } from "../core/types";
import { num } from "./massProps";

/** One item to measure (`oc_engine::measure::MeasureRef`). */
export type MeasureRef =
  | { kind: "face"; sig: FaceSig }
  | { kind: "edge"; sig: EdgeSig }
  | { kind: "vertex"; p: Vec3 }
  /** A face, edge or vertex of an assembly's occurrence. */
  | { kind: "occurrence"; occ: number; entity: "face" | "edge" | "vertex"; index: number }
  | { kind: "plane"; origin: Vec3; normal: Vec3 }
  | { kind: "axis"; p: Vec3; d: Vec3 }
  | { kind: "csys"; origin: Vec3; x: Vec3; y: Vec3 }
  /** A sketch entity or point, with the part of its sketch that defines it. */
  | { kind: "sketch"; frame: Frame; sketch: SketchData; entity: Id }
  /** Point-to-Point: a point of `of`; `p` on it, or with `dir` the click's line of sight. */
  | { kind: "snap"; of: MeasureRef; p: Vec3; dir?: Vec3; tol: number };

export type ArcCondition = "center" | "minimum" | "maximum";
export type ArcMode = ArcCondition | "custom";

export interface MeasureOptions {
  arc: ArcMode;
  /** Custom Distance: First and Second Arc Condition. */
  first: ArcCondition;
  second: ArcCondition;
  /** Projected On: a plane or planar face (the screen is a plane too). */
  project?: MeasureRef;
  /** XYZ Relative To: a coordinate system; none: the model's origin. */
  frame?: { origin: Vec3; x: Vec3; y: Vec3 };
}

/** What Measure says of one item. `anchor`: a point on it, for its callout; `rel`:
 * coordinates in the XYZ Relative To system. */
export type MeasureItem = { anchor: Vec3 } & (
  | { kind: "face"; surface?: string; area: number; perimeter?: number; dir?: Vec3; radius?: number; diameter?: number; point?: Vec3; rel?: Vec3; axis?: { p: Vec3; d: Vec3 } }
  | { kind: "edge"; curve?: string; length: number; dir?: Vec3; circle?: { center: Vec3; rel: Vec3; diameter: number; radius: number; full: boolean } }
  | { kind: "point"; point: Vec3; rel: Vec3; snap?: "end" | "midpoint" | "quadrant" | "center" | "nearest" | "point" }
  | { kind: "plane"; dir: Vec3 }
  | { kind: "axis"; dir: Vec3 }
  | { kind: "csys"; point: Vec3; rel: Vec3 }
);

export interface MeasurePair {
  distance: number;
  p1: Vec3;
  p2: Vec3;
  /** `p2 − p1` along the axes of the XYZ Relative To system. */
  delta: Vec3;
  /** One of the items has a centre (Arc/Circle Measurements applies). */
  arcs: boolean;
  /** The condition used on each side; null: the side has no centre. */
  used: [ArcCondition | null, ArcCondition | null];
  /** The chosen condition has no meaning for these two: this is the minimum distance. */
  fallback: boolean;
  angle?: number;
  parallel?: boolean;
  perpendicular?: boolean;
  normalDistance?: number;
  /** Two coordinate systems: roll (X), pitch (Y), yaw (Z). */
  rotation?: Vec3;
  /** Projected On: the distance along the plane and normal to it. */
  projected?: { distance: number; normal: number };
}

export interface MeasureReply {
  /** Null: the entity no longer exists. */
  items: (MeasureItem | null)[];
  pair: MeasurePair | null;
  /** The distance and its two points (`pair`'s). */
  distance: { distance: number; p1: Vec3; p2: Vec3 } | null;
  totals: { length?: number; area?: number };
  projectedArea?: number;
}

// ---------------------------------------------------------------- units

export type MeasureUnit = "A" | "nm" | "um" | "mm" | "cm" | "m" | "uin" | "mil" | "in" | "ft";

export const MEASURE_UNITS: Record<MeasureUnit, { perMm: number; label: string; suffix: string }> = {
  A: { perMm: 1e7, label: "Angstroms", suffix: "Å" },
  nm: { perMm: 1e6, label: "Nanometers", suffix: "nm" },
  um: { perMm: 1e3, label: "Microns", suffix: "µm" },
  mm: { perMm: 1, label: "Millimeters", suffix: "mm" },
  cm: { perMm: 0.1, label: "Centimeters", suffix: "cm" },
  m: { perMm: 0.001, label: "Meters", suffix: "m" },
  uin: { perMm: 1e6 / 25.4, label: "Microinches", suffix: "µin" },
  mil: { perMm: 1e3 / 25.4, label: "Mils", suffix: "mil" },
  in: { perMm: 1 / 25.4, label: "Inches", suffix: "in" },
  ft: { perMm: 1 / 304.8, label: "Feet", suffix: "ft" },
};

export interface MeasureUnits {
  length: MeasureUnit;
  decimals: number;
  scientific: boolean;
  /** Inches as fractions with this denominator; null: decimals. */
  denominator: number | null;
  /** Use Dual Units: a second length in brackets. */
  dual: { length: MeasureUnit; decimals: number } | null;
  angle: "deg" | "rad";
  angleDecimals: number;
  /** Trailing zeros (🔍 SOLIDWORKS). */
  zeros: boolean;
  /** Deltas with their sign (🔍 SOLIDWORKS). */
  signed: boolean;
  /** The larger of the two angles between planes or lines (🔍 SOLIDWORKS). */
  obtuse: boolean;
}

/** The document's units (Document Properties > Units). */
export function documentMeasureUnits(units: UnitSystem, decimals: number, angleDecimals: number) {
  const length = ({ MMGS: "mm", CGS: "cm", MKS: "m", IPS: "in" } as const)[units];
  return { length: length as MeasureUnit, decimals, angle: "deg" as const, angleDecimals };
}

const places = (v: unknown, def: number) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 12 ? v : def);

/** The tool's units from the system options (`measure.*`), the document's when not custom. */
export function measureUnits(get: (key: string) => unknown, units: UnitSystem, docDecimals: number, docAngleDecimals: number): MeasureUnits {
  const doc = documentMeasureUnits(units, docDecimals, docAngleDecimals);
  const shown = { zeros: get("measure.trailingZeros") !== false, signed: get("measure.signedDeltas") === true, obtuse: get("measure.obtuseAngle") === true };
  if (get("measure.custom") !== true) return { ...doc, scientific: false, denominator: null, dual: null, ...shown };
  const unit = (k: string, def: MeasureUnit) => {
    const v = get(k);
    return typeof v === "string" && v in MEASURE_UNITS ? (v as MeasureUnit) : def;
  };
  const length = unit("measure.length", doc.length);
  const den = Number(get("measure.denominator"));
  return {
    length,
    decimals: places(get("measure.decimals"), doc.decimals),
    scientific: get("measure.scientific") === true,
    denominator: length === "in" && get("measure.fractions") === true ? (den >= 2 && den <= 1024 ? Math.round(den) : 16) : null,
    dual: get("measure.dual") === true ? { length: unit("measure.dualLength", length === "in" ? "mm" : "in"), decimals: places(get("measure.dualDecimals"), 3) } : null,
    angle: get("measure.angle") === "rad" ? "rad" : "deg",
    angleDecimals: places(get("measure.angleDecimals"), doc.angleDecimals),
    ...shown,
  };
}

const trim = (s: string) => (s.includes(".") ? s.replace(/\.?0+(?=$|e)/, "") : s);

function decimal(v: number, decimals: number, u: MeasureUnits) {
  const s = num(v, decimals, u.scientific);
  return u.zeros ? s : trim(s);
}

/** Inches to the nearest fraction: `1 3/16`. */
export function fraction(v: number, denominator: number): string {
  const n = Math.round(Math.abs(v) * denominator);
  let [a, b] = [n % denominator, denominator];
  while (b) [a, b] = [b, a % b];
  const whole = Math.floor(n / denominator);
  const top = (n % denominator) / (a || 1);
  const text = top ? `${whole ? `${whole} ` : ""}${top}/${denominator / a}` : String(whole);
  return v < 0 && n > 0 ? `-${text}` : text;
}

const second = (u: MeasureUnits, f: (l: MeasureUnit, d: number) => string) => (u.dual ? ` [${f(u.dual.length, u.dual.decimals)}]` : "");

export function lengthText(mm: number, u: MeasureUnits, suffix = true): string {
  const of = (l: MeasureUnit, d: number, den: number | null) => {
    const v = mm * MEASURE_UNITS[l].perMm;
    return `${den ? fraction(v, den) : decimal(v, d, u)}${suffix ? MEASURE_UNITS[l].suffix : ""}`;
  };
  return of(u.length, u.decimals, u.denominator) + second(u, (l, d) => of(l, d, null));
}

export function areaText(mm2: number, u: MeasureUnits): string {
  const of = (l: MeasureUnit, d: number) => `${decimal(mm2 * MEASURE_UNITS[l].perMm ** 2, d, u)}${MEASURE_UNITS[l].suffix}^2`;
  return of(u.length, u.decimals) + second(u, of);
}

export function angleText(rad: number, u: MeasureUnits): string {
  return u.angle === "rad" ? `${decimal(rad, u.angleDecimals, u)}rad` : `${decimal((rad * 180) / Math.PI, u.angleDecimals, u)}°`;
}

// ---------------------------------------------------------------- text

/** One line of the dialog. `short`: its label on the callouts. */
export interface MeasureLine {
  label: string;
  value: string;
  short?: string;
}

const pointLines = (p: Vec3, u: MeasureUnits): MeasureLine[] => p.map((x, i) => ({ label: "XYZ"[i], value: lengthText(x, u) }));

/** What one item measures by itself. */
export function itemLines(it: MeasureItem, u: MeasureUnits): MeasureLine[] {
  const L = (label: string, v: number): MeasureLine => ({ label, value: lengthText(v, u) });
  switch (it.kind) {
    case "face": {
      const out: MeasureLine[] = [{ label: "Area", value: areaText(it.area, u) }];
      if (it.perimeter) out.push(L("Perimeter", it.perimeter));
      if (it.diameter) out.push(L("Diameter", it.diameter));
      if (it.rel) out.push({ label: "Center", value: it.rel.map((x) => lengthText(x, u, false)).join(", ") });
      return out;
    }
    case "edge": {
      const c = it.circle;
      const out: MeasureLine[] = [];
      if (c) {
        if (!c.full) out.push(L("Radius", c.radius));
        out.push(L("Diameter", c.diameter), { label: "Center", value: c.rel.map((x) => lengthText(x, u, false)).join(", ") });
      }
      out.push(L("Length", it.length));
      return out;
    }
    case "point":
    case "csys":
      return pointLines(it.rel, u);
    default:
      return [];
  }
}

/** The label of the main distance: what Arc/Circle Measurements was applied to. */
export function distanceLabel(p: MeasurePair): string {
  const used = p.used.filter((x) => x !== null);
  if (!used.length) return "Distance";
  if (used.some((x) => x !== used[0])) return "Custom Distance";
  return { center: "Center Distance", minimum: "Minimum Distance", maximum: "Maximum Distance" }[used[0]!];
}

/** What two items measure between them. */
export function pairLines(p: MeasurePair, u: MeasureUnits): MeasureLine[] {
  const L = (label: string, v: number): MeasureLine => ({ label, value: lengthText(v, u) });
  const out = [L(distanceLabel(p), p.distance)];
  if (p.normalDistance !== undefined) out.push(L("Normal Distance", p.normalDistance));
  p.delta.forEach((d, i) => out.push({ ...L(`Delta ${"XYZ"[i]}`, u.signed ? d : Math.abs(d)), short: `d${"XYZ"[i]}` }));
  if (p.angle !== undefined) out.push({ label: "Angle", value: angleText(u.obtuse && !p.parallel ? Math.PI - p.angle : p.angle, u) });
  if (p.projected) out.push(L("Projection", p.projected.distance), L("Normal", p.projected.normal));
  if (p.rotation) ["Roll", "Pitch", "Yaw"].forEach((n, i) => out.push({ label: n, value: angleText(p.rotation![i], u) }));
  return out;
}

/** The dialog's results. */
export function measureLines(r: MeasureReply, u: MeasureUnits): MeasureLine[] {
  const items = r.items.filter((x): x is MeasureItem => !!x);
  const out: MeasureLine[] = [];
  if (r.items.length === 1 && items.length === 1) out.push(...itemLines(items[0], u));
  if (r.pair) out.push(...pairLines(r.pair, u));
  if (r.projectedArea !== undefined) out.push({ label: "Projected Area", value: areaText(r.projectedArea, u) });
  if (r.totals.length !== undefined) out.push({ label: "Total Length", value: lengthText(r.totals.length, u) });
  if (r.totals.area !== undefined) out.push({ label: "Total Area", value: areaText(r.totals.area, u) });
  return out;
}

export const lineText = (l: MeasureLine) => `${l.label}: ${l.value}`;

// ---------------------------------------------------------------- the frozen engine

/** Circle through a (partial or full) circular edge: centre and radius. */
export function edgeCircle(sig: EdgeSig): { c: Vec3; r: number; full: boolean } | null {
  if (sig.curve !== "CIRCLE") return null;
  if (v3.dist(sig.a, sig.b) < 1e-9) return { c: v3.scale(v3.add(sig.a, sig.mid), 0.5), r: v3.dist(sig.a, sig.mid) / 2, full: true };
  const a = sig.a;
  const ab = v3.sub(sig.mid, a), ac = v3.sub(sig.b, a);
  const n = v3.cross(ab, ac);
  const nn = v3.dot(n, n);
  if (nn < 1e-18) return null;
  const t1 = v3.scale(v3.cross(n, ab), v3.dot(ac, ac));
  const t2 = v3.scale(v3.cross(ac, n), v3.dot(ab, ab));
  const c = v3.add(a, v3.scale(v3.add(t1, t2), 1 / (2 * nn)));
  return { c, r: v3.dist(c, a), full: false };
}

/**
 * The reply for the Electron app, whose frozen engine gives only the minimum distance of two
 * entities (`distance`): the rest from the references' signatures, as Measure had it before
 * H1b. No arc conditions, projection or perimeter: the dialog greys them there.
 */
export function legacyReply(refs: MeasureRef[], distance: { distance: number; p1: Vec3; p2: Vec3 } | null): MeasureReply {
  const items = refs.map((r): MeasureItem | null => {
    switch (r.kind) {
      case "face":
        return { kind: "face", area: r.sig.area, anchor: r.sig.center, ...(r.sig.surface === "PLANE" ? { dir: r.sig.normal } : {}) };
      case "edge": {
        const c = edgeCircle(r.sig);
        return {
          kind: "edge",
          length: r.sig.length,
          anchor: r.sig.mid,
          ...(c ? { circle: { center: c.c, rel: c.c, diameter: 2 * c.r, radius: c.r, full: c.full } } : {}),
          ...(r.sig.curve === "LINE" ? { dir: v3.norm(v3.sub(r.sig.b, r.sig.a)) } : {}),
        };
      }
      case "vertex":
        return { kind: "point", point: r.p, rel: r.p, anchor: r.p };
      default:
        return null;
    }
  });
  let pair: MeasurePair | null = null;
  if (distance && items.length === 2) {
    pair = { ...distance, delta: v3.sub(distance.p2, distance.p1), arcs: false, used: [null, null], fallback: false };
    const [a, b] = items.map((i) => (i && "dir" in i && i.dir ? { p: i.anchor, d: v3.norm(i.dir), face: i.kind === "face" } : null));
    if (a && b) {
      const c = Math.min(1, Math.abs(v3.dot(a.d, b.d)));
      const alike = a.face === b.face;
      pair.angle = alike ? Math.acos(c) : Math.asin(c);
      pair.parallel = pair.angle < 1e-7;
      pair.perpendicular = Math.PI / 2 - pair.angle < 1e-7;
      if (pair.parallel && a.face && b.face) pair.normalDistance = Math.abs(v3.dot(v3.sub(b.p, a.p), a.d));
    }
  }
  const total = (kind: "edge" | "face") => (items.length > 1 && items.every((i) => i?.kind === kind) ? items.reduce((t, i) => t + (i!.kind === "edge" ? i!.length : i!.kind === "face" ? i!.area : 0), 0) : undefined);
  const [length, area] = [total("edge"), total("face")];
  return { items, pair, distance, totals: { ...(length !== undefined ? { length } : {}), ...(area !== undefined ? { area } : {}) } };
}
