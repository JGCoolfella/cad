/**
 * Evaluate > Mass Properties (H1a): the dialog's text in the chosen units and tensor
 * notation, and Override Mass Properties' entries turned into the document's override.
 * Pure functions; the values come from the engine (`oc_engine::mass`: kilograms,
 * millimetres, kg·mm², inertia tensors with `I_xy = −∫xy dm`).
 */
import type { Frame, MassOverride, MassOverrideEntry, UnitSystem, Vec3 } from "../core/types";

export type { MassOverride, MassOverrideEntry };

export type M3 = [Vec3, Vec3, Vec3];

/** What the engine reports for a part, or for the included components of an assembly. */
export interface MassValues {
  mass: number;
  volume: number;
  area: number;
  /** kg/m³ (the mass over the volume once a mass is overridden). */
  density: number;
  center: Vec3;
  /** About the centre of mass, model axes. */
  inertia: M3;
  principal: { moments: Vec3; axes: M3 };
  /** In the output coordinate system: the centre, the tensor at the centre (frame axes), at
   * its origin, and the principal axes' components along its axes. */
  frame: { center: Vec3; atCenter: M3; atOrigin: M3; axes: M3 };
  overridden: { mass: boolean; center: boolean; inertia: boolean };
  accuracy: number | null;
}

/** `engine_mass_props`: the volume's centroid at unit density, as before H1a, and the values
 * above (absent from the frozen TypeScript engine's reply, which has the first three only). */
export type PartMassReply = { volume: number; area: number; centerOfMass: Vec3; timeMs?: number } & Partial<MassValues>;

/** The dialog's settings as the engine takes them (`oc_engine::mass::MassOptions`). */
export interface MassOptions {
  /** A part's density, kg/m³. */
  density?: number;
  /** Material densities by name (assemblies). */
  densities?: Record<string, number>;
  /** Relative error bound of the adaptive integration (none: standard). */
  accuracy?: number;
  /** Report coordinate values relative to this coordinate system. */
  frame?: { origin: Vec3; x: Vec3; y: Vec3 };
  /** The document's own override. */
  override?: MassOverride;
  scaleInertia?: boolean;
  includeHidden?: boolean;
  /** Selected items: instance paths (assemblies). */
  selected?: string[][];
}

export type LengthUnit = "A" | "nm" | "um" | "mm" | "cm" | "m" | "in" | "ft";
export type MassUnit = "mg" | "g" | "kg" | "lb";

export const LENGTH_UNITS: Record<LengthUnit, { perMm: number; one: string; many: string }> = {
  A: { perMm: 1e7, one: "angstrom", many: "angstroms" },
  nm: { perMm: 1e6, one: "nanometer", many: "nanometers" },
  um: { perMm: 1e3, one: "micron", many: "microns" },
  mm: { perMm: 1, one: "millimeter", many: "millimeters" },
  cm: { perMm: 0.1, one: "centimeter", many: "centimeters" },
  m: { perMm: 0.001, one: "meter", many: "meters" },
  in: { perMm: 1 / 25.4, one: "inch", many: "inches" },
  ft: { perMm: 1 / 304.8, one: "foot", many: "feet" },
};

export const MASS_UNITS: Record<MassUnit, { perKg: number; one: string; many: string }> = {
  mg: { perKg: 1e6, one: "milligram", many: "milligrams" },
  g: { perKg: 1e3, one: "gram", many: "grams" },
  kg: { perKg: 1, one: "kilogram", many: "kilograms" },
  lb: { perKg: 1 / 0.45359237, one: "pound", many: "pounds" },
};

/** The units the text is in. */
export interface MassUnits {
  length: LengthUnit;
  mass: MassUnit;
  /** Per Unit Volume: density is mass per this length cubed. */
  volume: LengthUnit;
  decimals: number;
  scientific: boolean;
}

/** Mass/Section Property Options (system options `massProps.*`). */
export interface MassSettings {
  /** Use document settings, or custom settings. */
  custom: boolean;
  units: MassUnits;
  /** Material Properties: a density in kg/m³ instead of the material's (null: the material's). */
  density: number | null;
  /** Inertia Tensor (Crossproduct Convention). */
  notation: "positive" | "negative";
}

/** The document's Mass/Section Properties units (Document Properties > Units). */
export function documentMassUnits(units: UnitSystem, decimals: number): MassUnits {
  const length = ({ MMGS: "mm", CGS: "cm", MKS: "m", IPS: "in" } as const)[units];
  const mass = ({ MMGS: "g", CGS: "g", MKS: "kg", IPS: "lb" } as const)[units];
  return { length, mass, volume: length, decimals, scientific: false };
}

/** The settings from the system options (`get`), the document's unit system and decimals. */
export function massSettings(get: (key: string) => unknown, units: UnitSystem, docDecimals: number): MassSettings {
  const custom = get("massProps.custom") === true;
  const doc = documentMassUnits(units, docDecimals);
  const pick = <T extends string>(k: string, table: Record<T, unknown>, def: T): T => {
    const v = get(k);
    return typeof v === "string" && v in table ? (v as T) : def;
  };
  const dec = Number(get("massProps.decimals"));
  const density = Number(get("massProps.density"));
  return {
    custom,
    units: custom
      ? {
          length: pick("massProps.length", LENGTH_UNITS, doc.length),
          mass: pick("massProps.mass", MASS_UNITS, doc.mass),
          volume: pick("massProps.volume", LENGTH_UNITS, doc.volume),
          decimals: Number.isInteger(dec) && dec >= 0 && dec <= 12 ? dec : doc.decimals,
          scientific: get("massProps.scientific") === true,
        }
      : { ...doc, scientific: get("massProps.scientific") === true },
    density: get("massProps.customDensity") === true && density > 0 ? density : null,
    notation: get("massProps.notation") === "negative" ? "negative" : "positive",
  };
}

/** A value as the text shows it: fixed decimals, or scientific notation; never "-0.00". */
export function num(v: number, decimals: number, scientific = false): string {
  if (!Number.isFinite(v)) return String(v);
  const s = scientific ? v.toExponential(decimals) : v.toFixed(decimals);
  return /^-[0.]+(e[+-]\d+)?$/.test(s) ? s.slice(1) : s;
}

/** Products of inertia in the notation shown: positive (`Lxy = +∫xy dm`) negates the tensor's. */
export function inNotation(t: M3, notation: "positive" | "negative"): M3 {
  if (notation === "negative") return t;
  return t.map((r, i) => r.map((x, j) => (i === j ? x : -x))) as M3;
}

export interface ReportHead {
  /** Part or assembly name. */
  name: string;
  config: string;
  /** The output coordinate system's name; null: -- default --. */
  csys: string | null;
  /** Assemblies: the selected components, when not the whole assembly. */
  selected?: string[];
  /** Assemblies: components whose part overrides its mass properties. */
  overriddenParts?: string[];
}

/** The dialog's text (as SOLIDWORKS lays it out). */
export function massReport(v: MassValues, head: ReportHead, s: MassSettings): string {
  const u = s.units;
  const L = LENGTH_UNITS[u.length];
  const M = MASS_UNITS[u.mass];
  const V = LENGTH_UNITS[u.volume];
  const n = (x: number) => num(x, u.decimals, u.scientific);
  const l = L.perMm;
  const inertia = M.perKg * l * l;
  const over = (b: boolean) => (b ? " (user-overridden)" : "");
  const unitsIn = `( ${M.many} * square ${L.many} )`;
  const tensor = (t: M3, names: string) => {
    const k = ["x", "y", "z"];
    const shown = inNotation(t, s.notation);
    return shown.map((r, i) => r.map((x, j) => `${names}${k[i]}${k[j]} = ${n(x * inertia)}`).join("\t")).join("\n\t");
  };
  const notation = s.notation === "positive" ? "(Using positive tensor notation.)" : "(Using negative tensor notation.)";
  const lines = [
    `Mass properties of ${head.selected?.length ? "selected components" : head.name}`,
    `     Configuration: ${head.config}`,
    `     Coordinate system: ${head.csys ?? "-- default --"}`,
  ];
  if (head.selected?.length) lines.push(`     Selected: ${head.selected.join(", ")}`);
  const density = v.density * 1e-9 * M.perKg / (V.perMm * V.perMm * V.perMm);
  lines.push(
    "",
    `Density = ${n(density)} ${M.many} per cubic ${V.one}`,
    "",
    `Mass = ${n(v.mass * M.perKg)} ${M.many}${over(v.overridden.mass)}`,
    "",
    `Volume = ${n(v.volume * l * l * l)} cubic ${L.many}`,
    "",
    `Surface area = ${n(v.area * l * l)} square ${L.many}`,
    "",
    `Center of mass: ( ${L.many} )${over(v.overridden.center)}`,
    ...v.frame.center.map((c, i) => `\t${"XYZ"[i]} = ${n(c * l)}`),
    "",
    `Principal axes of inertia and principal moments of inertia: ${unitsIn}${over(v.overridden.inertia)}`,
    "Taken at the center of mass.",
    ...[0, 1, 2].map((i) => `\t I${"xyz"[i]} = (${v.frame.axes[i].map(n).join(", ")})   \tP${"xyz"[i]} = ${n(v.principal.moments[i] * inertia)}`),
    "",
    `Moments of inertia: ${unitsIn}`,
    `Taken at the center of mass and aligned with the output coordinate system. ${notation}`,
    `\t${tensor(v.frame.atCenter, "L")}`,
    "",
    `Moments of inertia: ${unitsIn}`,
    `Taken at the output coordinate system. ${notation}`,
    `\t${tensor(v.frame.atOrigin, "I")}`,
  );
  if (head.overriddenParts?.length) {
    lines.push("", "One or more components have overridden mass properties:", ...head.overriddenParts.map((p) => `\t${p}`));
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- Override Mass Properties

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.sqrt(dot(a, a));
const unit = (a: Vec3): Vec3 => {
  const n = len(a);
  return [a[0] / n, a[1] / n, a[2] / n];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A coordinate system's rows (its axes) and origin; the model's for null. */
export interface Axes {
  origin: Vec3;
  rows: M3;
}

export const MODEL_AXES: Axes = { origin: [0, 0, 0], rows: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] };

/** A rebuilt coordinate system (`RebuildResult.csys`) as axes. */
export function frameAxes(f: Frame): Axes {
  const x = unit(f.x);
  const z = unit(cross(f.x, f.y));
  return { origin: f.origin, rows: [x, cross(z, x), z] };
}

/** A point given in `a` in model coordinates. */
export function toModel(a: Axes, p: Vec3): Vec3 {
  const [x, y, z] = a.rows;
  return [0, 1, 2].map((k) => a.origin[k] + p[0] * x[k] + p[1] * y[k] + p[2] * z[k]) as Vec3;
}

/** A model point in `a`'s coordinates. */
export function fromModel(a: Axes, p: Vec3): Vec3 {
  const d: Vec3 = [p[0] - a.origin[0], p[1] - a.origin[1], p[2] - a.origin[2]];
  return a.rows.map((r) => dot(r, d)) as Vec3;
}

const mul = (a: M3, b: M3): M3 => [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j])) as M3;
const tr = (a: M3): M3 => [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[j][i])) as M3;

/** A tensor in `a`'s axes turned to model axes (`Rᵀ T R`, R's rows the axes), and back. */
export const tensorToModel = (a: Axes, t: M3) => mul(mul(tr(a.rows), t), a.rows);
export const tensorFromModel = (a: Axes, t: M3) => mul(mul(a.rows, t), tr(a.rows));

/** `m (|d|² E − d dᵀ)`: what the parallel axis theorem adds for an offset `d`. */
function shift(m: number, d: Vec3): M3 {
  const dd = dot(d, d);
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => m * ((i === j ? dd : 0) - d[i] * d[j]))) as M3;
}

/** Three moments about perpendicular axes: each at most the sum of the other two. */
export function triangleOk(m: Vec3): boolean {
  const tol = 1e-9 * Math.max(Math.abs(m[0]), Math.abs(m[1]), Math.abs(m[2]), 1e-300);
  return m.every((x) => x >= -tol) && m[0] <= m[1] + m[2] + tol && m[1] <= m[0] + m[2] + tol && m[2] <= m[0] + m[1] + tol;
}

export const TRIANGLE_MESSAGE = "The sum of the moments of inertia about two perpendicular axes must be greater than or equal to the moment of inertia about the third axis.";

/** Override Mass Properties as the dialog shows it (display units and notation). */
export interface OverrideForm {
  massOn: boolean;
  mass: number;
  centerOn: boolean;
  center: Vec3;
  /** "As defined in": null for the model's coordinate system, else a coordinate system's id. */
  centerCs: string | null;
  inertiaOn: boolean;
  mode: "principal" | "frame";
  axes: M3;
  moments: Vec3;
  /** "com", "model" or a coordinate system's id. */
  ref: string;
  /** Lxx Lxy Lxz / Lyx Lyy Lyz / Lzx Lzy Lzz in the notation shown. */
  tensor: M3;
}

/** The context an override is entered in: units, notation, coordinate systems, and the
 * values computed without the document's own override. */
export interface OverrideContext {
  units: MassUnits;
  notation: "positive" | "negative";
  axesOf: (id: string) => Axes | null;
  computed: MassValues;
}

/** The form for a document's override (or for none: the computed values). */
export function overrideForm(o: MassOverride | undefined, c: OverrideContext): OverrideForm {
  const l = LENGTH_UNITS[c.units.length].perMm;
  const mk = MASS_UNITS[c.units.mass].perKg;
  const inertia = mk * l * l;
  const e = o?.entered ?? {};
  const centerCs = e.centerCs && c.axesOf(e.centerCs) ? e.centerCs : null;
  const center = o?.center ?? c.computed.center;
  const ref = e.ref && (e.ref === "com" || e.ref === "model" || c.axesOf(e.ref)) ? e.ref : "com";
  const scaleT = (t: M3) => t.map((r) => r.map((x) => x * inertia)) as M3;
  return {
    massOn: o?.mass !== undefined,
    mass: (o?.mass ?? c.computed.mass) * mk,
    centerOn: o?.center !== undefined,
    center: fromModel(centerCs ? c.axesOf(centerCs)! : MODEL_AXES, center).map((x) => x * l) as Vec3,
    centerCs,
    inertiaOn: o?.inertia !== undefined,
    mode: e.mode ?? "principal",
    axes: e.axes ?? c.computed.principal.axes,
    moments: (e.moments ?? c.computed.principal.moments).map((x) => x * inertia) as Vec3,
    ref,
    tensor: inNotation(scaleT(e.tensor ?? c.computed.inertia), c.notation),
  };
}

/**
 * The document's override from the form, or the message SOLIDWORKS shows for values it
 * refuses. A tensor entered at a reference frame away from the centre of mass is moved to
 * the centre (parallel axis theorem) with the mass and centre in effect.
 */
export function overrideFromForm(f: OverrideForm, c: OverrideContext): MassOverride | string {
  const l = LENGTH_UNITS[c.units.length].perMm;
  const mk = MASS_UNITS[c.units.mass].perKg;
  const inertia = mk * l * l;
  const out: MassOverride = {};
  const entered: MassOverrideEntry = {};
  if (f.massOn) {
    if (!(f.mass > 0)) return "The mass must be greater than zero.";
    out.mass = f.mass / mk;
  }
  if (f.centerOn) {
    const a = f.centerCs ? c.axesOf(f.centerCs) : MODEL_AXES;
    if (!a) return "The coordinate system the center of mass is defined in is missing.";
    out.center = toModel(a, f.center.map((x) => x / l) as Vec3);
    if (f.centerCs) entered.centerCs = f.centerCs;
  }
  if (f.inertiaOn) {
    entered.mode = f.mode;
    if (f.mode === "principal") {
      if (f.axes.some((a) => !(len(a) > 0))) return "Each principal axis needs a direction.";
      const ax = f.axes.map(unit) as M3;
      if (Math.abs(dot(ax[0], ax[1])) > 1e-6 || Math.abs(dot(ax[0], ax[2])) > 1e-6 || Math.abs(dot(ax[1], ax[2])) > 1e-6) return "The principal axes must be perpendicular to each other.";
      const p = f.moments.map((x) => x / inertia) as Vec3;
      if (!triangleOk(p)) return TRIANGLE_MESSAGE;
      out.inertia = [0, 1, 2].map((i) => [0, 1, 2].map((j) => p[0] * ax[0][i] * ax[0][j] + p[1] * ax[1][i] * ax[1][j] + p[2] * ax[2][i] * ax[2][j])) as M3;
      entered.axes = ax;
      entered.moments = p;
    } else {
      const t = inNotation(f.tensor.map((r) => r.map((x) => x / inertia)) as M3, c.notation);
      const sym = [0, 1, 2].map((i) => [0, 1, 2].map((j) => (t[i][j] + t[j][i]) / 2)) as M3;
      if (!triangleOk([sym[0][0], sym[1][1], sym[2][2]])) return TRIANGLE_MESSAGE;
      const a = f.ref === "com" || f.ref === "model" ? MODEL_AXES : c.axesOf(f.ref);
      if (!a) return "The reference frame's coordinate system is missing.";
      const atRef = tensorToModel(a, sym);
      const mass = out.mass ?? c.computed.mass;
      const center = out.center ?? c.computed.center;
      const point = f.ref === "com" ? center : a.origin;
      const s = shift(mass, [center[0] - point[0], center[1] - point[1], center[2] - point[2]]);
      const atCom = atRef.map((r, i) => r.map((x, j) => x - s[i][j])) as M3;
      if (!triangleOk([atCom[0][0], atCom[1][1], atCom[2][2]])) return "These moments of inertia at the reference frame are smaller than the mass and center of mass allow.";
      out.inertia = atCom;
      entered.ref = f.ref;
      entered.tensor = sym;
    }
  }
  if (Object.keys(entered).length) out.entered = entered;
  return out;
}

/** An override with nothing overridden is no override. */
export function isEmptyOverride(o: MassOverride | undefined): boolean {
  return !o || (o.mass === undefined && o.center === undefined && o.inertia === undefined);
}
