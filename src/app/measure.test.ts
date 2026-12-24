import { describe, expect, it } from "vitest";
import type { Vec3 } from "../core/types";
import { angleText, areaText, fraction, legacyReply, lengthText, lineText, measureLines, measureUnits, type MeasurePair, type MeasureReply } from "./measure";

const units = (o: Record<string, unknown> = {}, sys: "MMGS" | "IPS" = "MMGS") => measureUnits((k) => o[k], sys, 2, 2);
const reply = (r: Partial<MeasureReply>): MeasureReply => ({ items: [], pair: null, distance: null, totals: {}, ...r });
const lines = (r: Partial<MeasureReply>, o: Record<string, unknown> = {}) => measureLines(reply(r), units(o)).map(lineText);
const pair = (p: Partial<MeasurePair>): MeasurePair => ({ distance: 30, p1: [0, 0, 0], p2: [30, 0, 0], delta: [30, 0, -4], arcs: false, used: [null, null], fallback: false, ...p });
const O: Vec3 = [0, 0, 0];

describe("Units/Precision", () => {
  it("follows the document", () => {
    expect(lengthText(12.3456, units())).toBe("12.35mm");
    expect(lengthText(25.4, units({}, "IPS"))).toBe("1.00in");
    expect(areaText(645.16, units({}, "IPS"))).toBe("1.00in^2");
    expect(angleText(Math.PI / 6, units())).toBe("30.00°");
    // Custom values are kept but not used.
    expect(lengthText(12.3456, units({ "measure.length": "um", "measure.scientific": true }))).toBe("12.35mm");
  });
  it("custom units, decimals, scientific notation, dual units and radians", () => {
    const c = { "measure.custom": true };
    expect(lengthText(1, units({ ...c, "measure.length": "um", "measure.decimals": 0 }))).toBe("1000µm");
    expect(lengthText(25.4, units({ ...c, "measure.length": "mil", "measure.decimals": 1 }))).toBe("1000.0mil");
    expect(lengthText(1234.5, units({ ...c, "measure.scientific": true, "measure.decimals": 3 }))).toBe("1.235e+3mm");
    expect(lengthText(25.4, units({ ...c, "measure.dual": true, "measure.dualLength": "in", "measure.dualDecimals": 3 }))).toBe("25.40mm [1.000in]");
    expect(areaText(100, units({ ...c, "measure.length": "cm", "measure.dual": true, "measure.dualLength": "mm", "measure.dualDecimals": 0 }))).toBe("1.00cm^2 [100mm^2]");
    expect(angleText(Math.PI, units({ ...c, "measure.angle": "rad", "measure.angleDecimals": 4 }))).toBe("3.1416rad");
    expect(lengthText(12, units({ "measure.trailingZeros": false }))).toBe("12mm");
    expect(lengthText(-1e-9, units())).toBe("0.00mm");
  });
  it("fractions of an inch", () => {
    expect([fraction(1.1875, 16), fraction(0.5, 16), fraction(2, 16), fraction(0, 16), fraction(-0.75, 8), fraction(0.999, 16)]).toEqual(["1 3/16", "1/2", "2", "0", "-3/4", "1"]);
    const o = { "measure.custom": true, "measure.length": "in", "measure.fractions": true, "measure.denominator": 32 };
    expect(lengthText(25.4 * 1.03125, units(o))).toBe("1 1/32in");
    // Only inches have fractions.
    expect(lengthText(25.4, units({ ...o, "measure.length": "mm" }))).toBe("25.40mm");
  });
});

describe("the dialog's lines", () => {
  it("one item", () => {
    expect(lines({ items: [{ kind: "face", area: 100, perimeter: 40, dir: [0, 0, 1], anchor: O }], projectedArea: 50 })).toEqual(["Area: 100.00mm^2", "Perimeter: 40.00mm", "Projected Area: 50.00mm^2"]);
    const circle = { center: [1, 2, 3] as Vec3, rel: [0, 2, 3] as Vec3, diameter: 6, radius: 3, full: true };
    expect(lines({ items: [{ kind: "edge", length: 18.85, circle, anchor: O }] })).toEqual(["Diameter: 6.00mm", "Center: 0.00, 2.00, 3.00", "Length: 18.85mm"]);
    expect(lines({ items: [{ kind: "edge", length: 9, circle: { ...circle, full: false }, anchor: O }] })[0]).toBe("Radius: 3.00mm");
    expect(lines({ items: [{ kind: "point", point: O, rel: [1, -2, 0], anchor: O }] })).toEqual(["X: 1.00mm", "Y: -2.00mm", "Z: 0.00mm"]);
    expect(lines({ items: [null] })).toEqual([]);
  });
  it("two items: the distance's name follows the arc conditions", () => {
    const label = (used: MeasurePair["used"]) => lines({ items: [], pair: pair({ used }) })[0];
    expect(label([null, null])).toBe("Distance: 30.00mm");
    expect(label(["center", "center"])).toBe("Center Distance: 30.00mm");
    expect(label([null, "minimum"])).toBe("Minimum Distance: 30.00mm");
    expect(label(["maximum", "maximum"])).toBe("Maximum Distance: 30.00mm");
    expect(label(["maximum", "center"])).toBe("Custom Distance: 30.00mm");
  });
  it("two items: parallel, projected, deltas, angle", () => {
    const p = pair({ normalDistance: 8, angle: 0, parallel: true, projected: { distance: 3, normal: 4 } });
    expect(lines({ pair: p, totals: { area: 200 } })).toEqual(["Distance: 30.00mm", "Normal Distance: 8.00mm", "Delta X: 30.00mm", "Delta Y: 0.00mm", "Delta Z: 4.00mm", "Angle: 0.00°", "Projection: 3.00mm", "Normal: 4.00mm", "Total Area: 200.00mm^2"]);
    expect(lines({ pair: pair({ angle: Math.PI / 6 }) }, { "measure.signedDeltas": true, "measure.obtuseAngle": true }).slice(3)).toEqual(["Delta Z: -4.00mm", "Angle: 150.00°"]);
    expect(lines({ pair: pair({ rotation: [0, 0, Math.PI / 2] }) }).slice(4)).toEqual(["Roll: 0.00°", "Pitch: 0.00°", "Yaw: 90.00°"]);
  });
});

describe("the frozen engine's reply", () => {
  const face = (z: number, n: Vec3) => ({ kind: "face" as const, sig: { surface: "PLANE", center: [0, 0, z] as Vec3, normal: n, area: 10 } });
  const line = (b: Vec3) => ({ kind: "edge" as const, sig: { curve: "LINE", a: O, b, mid: O, length: 5 } });
  const d = { distance: 8, p1: O, p2: [0, 0, 8] as Vec3 };
  it("as before H1b, from the signatures and the minimum distance", () => {
    expect(measureLines(legacyReply([face(0, [0, 0, -1]), face(8, [0, 0, 1])], d), units()).map(lineText)).toEqual(["Distance: 8.00mm", "Normal Distance: 8.00mm", "Delta X: 0.00mm", "Delta Y: 0.00mm", "Delta Z: 8.00mm", "Angle: 0.00°", "Total Area: 20.00mm^2"]);
    // A face and an edge lying in it are parallel.
    expect(legacyReply([face(0, [0, 0, 1]), line([5, 0, 0])], d).pair).toMatchObject({ angle: 0, parallel: true });
    expect(legacyReply([face(0, [0, 0, 1]), line([0, 0, 5])], d).pair).toMatchObject({ perpendicular: true });
    const rim = { kind: "edge" as const, sig: { curve: "CIRCLE", a: [3, 0, 0] as Vec3, b: [3, 0, 0] as Vec3, mid: [-3, 0, 0] as Vec3, length: 6 * Math.PI } };
    expect(measureLines(legacyReply([rim], null), units()).map(lineText)).toEqual(["Diameter: 6.00mm", "Center: 0.00, 0.00, 0.00", "Length: 18.85mm"]);
    expect(legacyReply([line([5, 0, 0]), rim, line([0, 5, 0])], null).totals.length).toBeCloseTo(10 + 6 * Math.PI);
  });
});
