import { describe, expect, it } from "vitest";
import type { Vec3 } from "../core/types";
import {
  TRIANGLE_MESSAGE,
  documentMassUnits,
  frameAxes,
  fromModel,
  inNotation,
  massReport,
  massSettings,
  num,
  overrideForm,
  overrideFromForm,
  tensorFromModel,
  toModel,
  type M3,
  type MassOverride,
  type MassValues,
  type OverrideContext,
} from "./massProps";

/** A 10 × 20 × 30 mm block at 1000 kg/m³, centre (5, 10, 15): 6 g. */
function block(): MassValues {
  const m = 0.006;
  const d = (a: number, b: number) => (m * (a * a + b * b)) / 12;
  const i: M3 = [
    [d(20, 30), 0, 0],
    [0, d(10, 30), 0],
    [0, 0, d(10, 20)],
  ];
  const c: Vec3 = [5, 10, 15];
  const atOrigin: M3 = [
    [i[0][0] + m * (c[1] ** 2 + c[2] ** 2), -m * c[0] * c[1], -m * c[0] * c[2]],
    [-m * c[0] * c[1], i[1][1] + m * (c[0] ** 2 + c[2] ** 2), -m * c[1] * c[2]],
    [-m * c[0] * c[2], -m * c[1] * c[2], i[2][2] + m * (c[0] ** 2 + c[1] ** 2)],
  ];
  return {
    mass: m,
    volume: 6000,
    area: 2200,
    density: 1000,
    center: c,
    inertia: i,
    principal: { moments: [i[2][2], i[1][1], i[0][0]], axes: [[0, 0, 1], [0, 1, 0], [1, 0, 0]] },
    frame: { center: c, atCenter: i, atOrigin, axes: [[0, 0, 1], [0, 1, 0], [1, 0, 0]] },
    overridden: { mass: false, center: false, inertia: false },
    accuracy: null,
  };
}

const get = (o: Record<string, unknown>) => (k: string) => o[k];

describe("units and numbers", () => {
  it("formats like the dialog", () => {
    expect(num(1.005, 2)).toBe("1.00");
    expect(num(-0.001, 2)).toBe("0.00");
    expect(num(-0.5, 2)).toBe("-0.50");
    expect(num(12345.678, 3, true)).toBe("1.235e+4");
    expect(num(-0.0000001, 2, true)).toBe("-1.00e-7");
  });
  it("takes the document's units unless custom", () => {
    expect(documentMassUnits("MMGS", 2)).toEqual({ length: "mm", mass: "g", volume: "mm", decimals: 2, scientific: false });
    expect(documentMassUnits("IPS", 3).mass).toBe("lb");
    const s = massSettings(get({}), "MKS", 4);
    expect(s).toEqual({ custom: false, units: { length: "m", mass: "kg", volume: "m", decimals: 4, scientific: false }, density: null, notation: "positive" });
    const c = massSettings(get({ "massProps.custom": true, "massProps.length": "in", "massProps.mass": "lb", "massProps.volume": "ft", "massProps.decimals": 5, "massProps.notation": "negative", "massProps.customDensity": true, "massProps.density": 7800 }), "MMGS", 2);
    expect(c.units).toEqual({ length: "in", mass: "lb", volume: "ft", decimals: 5, scientific: false });
    expect(c.notation).toBe("negative");
    expect(c.density).toBe(7800);
    // Unknown values fall back to the document's.
    expect(massSettings(get({ "massProps.custom": true, "massProps.length": "furlong", "massProps.decimals": 99 }), "MMGS", 2).units).toMatchObject({ length: "mm", decimals: 2 });
  });
  it("shows products of inertia in either notation", () => {
    const t: M3 = [
      [1, -2, -3],
      [-2, 4, -5],
      [-3, -5, 6],
    ];
    expect(inNotation(t, "negative")).toEqual(t);
    expect(inNotation(t, "positive")).toEqual([
      [1, 2, 3],
      [2, 4, 5],
      [3, 5, 6],
    ]);
  });
});

describe("the report", () => {
  it("lays out a part's values", () => {
    const s = massSettings(get({}), "MMGS", 2);
    const text = massReport(block(), { name: "Part1", config: "Default", csys: null }, s);
    const lines = text.split("\n");
    expect(lines.slice(0, 3)).toEqual(["Mass properties of Part1", "     Configuration: Default", "     Coordinate system: -- default --"]);
    expect(text).toContain("Density = 0.00 grams per cubic millimeter");
    expect(text).toContain("Mass = 6.00 grams\n");
    expect(text).toContain("Volume = 6000.00 cubic millimeters");
    expect(text).toContain("Surface area = 2200.00 square millimeters");
    expect(text).toContain("Center of mass: ( millimeters )\n\tX = 5.00\n\tY = 10.00\n\tZ = 15.00");
    expect(text).toContain("Principal axes of inertia and principal moments of inertia: ( grams * square millimeters )\nTaken at the center of mass.");
    expect(text).toContain("\t Ix = (0.00, 0.00, 1.00)   \tPx = 250.00");
    expect(text).toContain("\t Iz = (1.00, 0.00, 0.00)   \tPz = 650.00");
    expect(text).toContain("Taken at the center of mass and aligned with the output coordinate system. (Using positive tensor notation.)\n\tLxx = 650.00\tLxy = 0.00\tLxz = 0.00");
    // At the origin, positive notation: Ixy = +m x y = 0.006 · 5 · 10 kg·mm² = 300 g·mm².
    expect(text).toContain("Taken at the output coordinate system. (Using positive tensor notation.)\n\tIxx = 2600.00\tIxy = 300.00\tIxz = 450.00");
    expect(text).not.toContain("overridden");
  });
  it("follows the units, decimals, notation and overrides", () => {
    const s = massSettings(get({ "massProps.custom": true, "massProps.length": "cm", "massProps.mass": "kg", "massProps.volume": "cm", "massProps.decimals": 4, "massProps.notation": "negative" }), "MMGS", 2);
    const v = { ...block(), overridden: { mass: true, center: false, inertia: false } };
    const text = massReport(v, { name: "Part1", config: "Default", csys: "Coordinate System1", overriddenParts: [] }, s);
    expect(text).toContain("Coordinate system: Coordinate System1");
    expect(text).toContain("Density = 0.0010 kilograms per cubic centimeter");
    expect(text).toContain("Mass = 0.0060 kilograms (user-overridden)");
    expect(text).toContain("Volume = 6.0000 cubic centimeters");
    expect(text).toContain("Center of mass: ( centimeters )\n\tX = 0.5000");
    // 2600 g·mm² = 0.026 kg·cm²; negative notation keeps the tensor's sign.
    expect(text).toContain("(Using negative tensor notation.)\n\tIxx = 0.0260\tIxy = -0.0030");
    const sci = massReport(block(), { name: "A", config: "Default", csys: null, selected: ["pin<1>"], overriddenParts: ["heavy"] }, { ...s, units: { ...s.units, scientific: true } });
    expect(sci).toContain("Mass properties of selected components");
    expect(sci).toContain("Selected: pin<1>");
    expect(sci).toContain("Ixx = 2.6000e-2\tIxy = -3.0000e-3");
    expect(sci).toContain("One or more components have overridden mass properties:\n\theavy");
  });
});

describe("Override Mass Properties", () => {
  const units = documentMassUnits("MMGS", 2);
  const cs = frameAxes({ origin: [1, 2, 3], x: [0, 1, 0], y: [-1, 0, 0], normal: [0, 0, 1] });
  const ctx: OverrideContext = { units, notation: "positive", axesOf: (id) => (id === "cs1" ? cs : null), computed: block() };
  const close = (a: number[][], b: number[][]) => a.forEach((r, i) => r.forEach((x, j) => expect(x).toBeCloseTo(b[i][j], 9)));

  it("converts coordinate systems", () => {
    expect(toModel(cs, [1, 0, 0])).toEqual([1, 3, 3]);
    expect(fromModel(cs, [1, 3, 3])).toEqual([1, 0, 0]);
    const t: M3 = [
      [1, 0.5, 0],
      [0.5, 2, 0],
      [0, 0, 3],
    ];
    close(tensorFromModel(cs, t), [
      [2, -0.5, 0],
      [-0.5, 1, 0],
      [0, 0, 3],
    ]);
  });

  it("shows the computed values when nothing is overridden", () => {
    const f = overrideForm(undefined, ctx);
    expect(f).toMatchObject({ massOn: false, mass: 6, centerOn: false, center: [5, 10, 15], centerCs: null, inertiaOn: false, mode: "principal", ref: "com" });
    expect(f.moments.map((x) => +x.toFixed(9))).toEqual([250, 500, 650]);
    expect(overrideFromForm(f, ctx)).toEqual({});
  });

  it("takes a mass and a centre given in a coordinate system", () => {
    const f = { ...overrideForm(undefined, ctx), massOn: true, mass: 12, centerOn: true, centerCs: "cs1", center: [1, 0, 0] as Vec3 };
    const o = overrideFromForm(f, ctx) as MassOverride;
    expect(o.mass).toBeCloseTo(0.012, 15);
    expect(o.center).toEqual([1, 3, 3]);
    expect(o.entered).toEqual({ centerCs: "cs1" });
    // Shown again as entered.
    expect(overrideForm(o, ctx)).toMatchObject({ massOn: true, mass: 12, centerOn: true, centerCs: "cs1", center: [1, 0, 0] });
    expect(overrideFromForm({ ...f, mass: 0 }, ctx)).toBe("The mass must be greater than zero.");
  });

  it("builds the tensor from principal axes and moments", () => {
    const h = Math.SQRT1_2;
    const f = { ...overrideForm(undefined, ctx), inertiaOn: true, axes: [[h, h, 0], [-1, 1, 0], [0, 0, 2]] as M3, moments: [100, 200, 300] as Vec3 };
    const o = overrideFromForm(f, ctx) as MassOverride;
    // g·mm² → kg·mm²; about the axes (1,1,0)/√2 and (−1,1,0)/√2: Ixx = Iyy = 150, Ixy = −50.
    close(o.inertia!, [
      [0.15, -0.05, 0],
      [-0.05, 0.15, 0],
      [0, 0, 0.3],
    ]);
    expect(o.entered?.mode).toBe("principal");
    expect(overrideFromForm({ ...f, moments: [100, 200, 400] }, ctx)).toBe(TRIANGLE_MESSAGE);
    expect(overrideFromForm({ ...f, axes: [[1, 0, 0], [1, 1, 0], [0, 0, 1]] }, ctx)).toBe("The principal axes must be perpendicular to each other.");
    expect(overrideForm(o, ctx).moments.map((x) => +x.toFixed(9))).toEqual([100, 200, 300]);
  });

  it("moves a tensor entered at a reference frame to the centre of mass", () => {
    const b = block();
    const shown = (t: M3) => inNotation(t.map((r) => r.map((x) => x * 1000)) as M3, "positive");
    // At the centre of mass, model axes: as entered.
    const atCom = { ...overrideForm(undefined, ctx), inertiaOn: true, mode: "frame" as const, ref: "com", tensor: shown(b.inertia) };
    close((overrideFromForm(atCom, ctx) as MassOverride).inertia!, b.inertia);
    // At the model's origin: the parallel axis theorem takes it back to the centre.
    const atOrigin = { ...atCom, ref: "model", tensor: shown(b.frame.atOrigin) };
    const o = overrideFromForm(atOrigin, ctx) as MassOverride;
    close(o.inertia!, b.inertia);
    expect(o.entered).toMatchObject({ mode: "frame", ref: "model" });
    // At a coordinate system: turned to its axes and moved to its origin.
    const d: Vec3 = [b.center[0] - 1, b.center[1] - 2, b.center[2] - 3];
    const dd = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
    const atCs = b.inertia.map((r, i) => r.map((x, j) => x + b.mass * ((i === j ? dd : 0) - d[i] * d[j]))) as M3;
    const inCs = overrideFromForm({ ...atCom, ref: "cs1", tensor: shown(tensorFromModel(cs, atCs)) }, ctx) as MassOverride;
    close(inCs.inertia!, b.inertia);
    // Moments the mass and centre cannot have about that point.
    expect(overrideFromForm({ ...atCom, ref: "model", tensor: shown(b.inertia) }, ctx)).toMatch(/smaller than the mass/);
    expect(overrideFromForm({ ...atCom, tensor: [[1, 0, 0], [0, 1, 0], [0, 0, 5]] }, ctx)).toBe(TRIANGLE_MESSAGE);
  });
});
