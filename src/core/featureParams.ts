/**
 * Feature dimensions shown when a feature is double-clicked (SOLIDWORKS shows the
 * sketch dimensions and the feature's own, e.g. the extrude depth "D1@Boss-Extrude1")
 * and edited through the Modify box.
 */
import type { Feature } from "./types";

export interface FeatureParam {
  key: string;
  label: string;
  value: number;
  angle?: boolean;
}

export function featureParams(f: Feature): FeatureParam[] {
  switch (f.type) {
    case "extrude": {
      const out: FeatureParam[] = [];
      if (f.end1.type === "blind" || f.end1.type === "midPlane" || f.end1.type === "offsetFromSurface") out.push({ key: "end1.depth", label: "D1", value: f.end1.depth });
      if (f.dir2 && (f.dir2.type === "blind" || f.dir2.type === "offsetFromSurface")) out.push({ key: "dir2.depth", label: "D2", value: f.dir2.depth });
      if (f.end1.draft) out.push({ key: "end1.draft", label: "D3", value: f.end1.draft, angle: true });
      return out;
    }
    case "revolve":
      return [{ key: "angle", label: "D1", value: f.angle, angle: true }];
    case "fillet": {
      if (f.filletType === "fullRound") return [];
      const items = (list: { key: string; value: number }[]) => list.map((p, i) => ({ ...p, label: `D${i + 1}` }));
      if (f.filletType === "face") return items([{ key: "radius", value: f.radius }]);
      const own = [
        ...(f.radii ?? []).flatMap((r, i) => (r === null ? [] : [{ key: `radii.${i}`, value: r }])),
        ...(f.variable ?? []).flatMap((r, i) =>
          r ? [{ key: `variable.${i}.start`, value: r.start }, { key: `variable.${i}.end`, value: r.end }, ...(r.points ?? []).map((p, k) => ({ key: `variable.${i}.points.${k}.1`, value: p[1] }))] : [],
        ),
      ];
      return items([{ key: "radius", value: f.radius }, ...(f.radius2 !== undefined ? [{ key: "radius2", value: f.radius2 }] : []), ...own]);
    }
    case "chamfer": {
      const d1 = { key: "distance", label: "D1", value: f.distance };
      const d2 = { key: "distance2", label: "D2", value: f.distance2 ?? f.distance };
      if (f.chamferType === "angleDistance") return [d1, { key: "angle", label: "D2", value: f.angle ?? Math.PI / 4, angle: true }];
      if (f.chamferType === "distanceDistance") return [d1, d2];
      if ((f.chamferType === "faceFace" || f.chamferType === "vertex") && f.distance2 !== undefined) return [d1, d2, ...(f.distance3 !== undefined ? [{ key: "distance3", label: "D3", value: f.distance3 }] : [])];
      return [d1];
    }
    case "shell":
      return [{ key: "thickness", label: "D1", value: f.thickness }, ...(f.thicknesses ?? []).map((t, i) => ({ key: `thicknesses.${i}.thickness`, label: `D${i + 2}`, value: t.thickness }))];
    case "refplane":
      return !f.refs?.length || (f.refs.length === 1 && f.refs[0].kind !== "vertex" && f.refs[0].kind !== "origin") ? [{ key: "offset", label: "D1", value: f.offset }] : f.angle !== undefined ? [{ key: "angle", label: "D1", value: f.angle, angle: true }] : [];
    case "linearPattern":
      return [{ key: "dir1.spacing", label: "D1", value: f.dir1.spacing }, ...(f.dir2 ? [{ key: "dir2.spacing", label: "D2", value: f.dir2.spacing }] : [])];
    case "circularPattern":
      return [{ key: "angle", label: "D1", value: f.angle, angle: true }];
    case "draft":
      return [{ key: "angle", label: "D1", value: f.angle, angle: true }];
    case "sweep":
      return f.profileType === "circular" ? [{ key: "diameter", label: "D1", value: f.diameter }] : [];
    default:
      return [];
  }
}

/** Set a feature parameter by key path ("end1.depth", "radius"...). */
export function setFeatureParam(f: Feature, key: string, value: number) {
  const parts = key.split(".");
  let o = f as unknown as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i++) {
    o = o[parts[i]] as Record<string, unknown>;
    if (!o) return;
  }
  o[parts[parts.length - 1]] = value;
}
