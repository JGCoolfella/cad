//! Evaluate > Mass Properties through the engine (H1a): parts and assemblies against values
//! worked out here by hand (cylinders, blocks, the parallel axis theorem, rotations), so a
//! mistake in `oc_kernel::mass` or `oc_engine::mass` cannot hide in both sides.
mod common;

use std::f64::consts::PI;
use std::path::PathBuf;

use common::{bytes, corpus, engine, json};
use oc_engine::engine::Engine;
use serde_json::{json, Value};

type M3 = [[f64; 3]; 3];
const ZERO: M3 = [[0.0; 3]; 3];

/// A rigid body: mass (kg), centre (mm), inertia tensor about the centre (kg·mm²,
/// `I_xy = −∫xy dm`). A negative mass is a hole.
#[derive(Clone, Copy, Debug)]
struct Body {
    m: f64,
    c: [f64; 3],
    i: M3,
}

/// A solid cylinder along Z, radius `r`, axis through (x, y), from z0 to z1; `rho` in kg/mm³.
fn cylinder(r: f64, x: f64, y: f64, z0: f64, z1: f64, rho: f64) -> Body {
    let h = z1 - z0;
    let m = PI * r * r * h * rho;
    let a = m * (3.0 * r * r + h * h) / 12.0;
    Body { m, c: [x, y, (z0 + z1) / 2.0], i: [[a, 0.0, 0.0], [0.0, a, 0.0], [0.0, 0.0, m * r * r / 2.0]] }
}

/// A solid block between two corners.
fn block(lo: [f64; 3], hi: [f64; 3], rho: f64) -> Body {
    let [a, b, c] = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    let m = a * b * c * rho;
    let k = m / 12.0;
    Body { m, c: [(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0, (lo[2] + hi[2]) / 2.0], i: [[k * (b * b + c * c), 0.0, 0.0], [0.0, k * (a * a + c * c), 0.0], [0.0, 0.0, k * (a * a + b * b)]] }
}

fn neg(b: Body) -> Body {
    Body { m: -b.m, c: b.c, i: b.i.map(|r| r.map(|x| -x)) }
}

/// The tensor about point `p`: `I + m (|d|² E − d dᵀ)`, `d = c − p`.
fn about(b: &Body, p: [f64; 3]) -> M3 {
    let d = [b.c[0] - p[0], b.c[1] - p[1], b.c[2] - p[2]];
    let dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    let mut out = b.i;
    for r in 0..3 {
        for c in 0..3 {
            out[r][c] += b.m * (if r == c { dd } else { 0.0 } - d[r] * d[c]);
        }
    }
    out
}

/// Several bodies as one (holes subtract).
fn sum(bodies: &[Body]) -> Body {
    let m: f64 = bodies.iter().map(|b| b.m).sum();
    let mut c = [0.0; 3];
    for b in bodies {
        for (ck, bk) in c.iter_mut().zip(b.c) {
            *ck += b.m * bk / m;
        }
    }
    let mut i = ZERO;
    for b in bodies {
        let t = about(b, c);
        for r in 0..3 {
            for k in 0..3 {
                i[r][k] += t[r][k];
            }
        }
    }
    Body { m, c, i }
}

/// The rotation of a unit quaternion `[w, x, y, z]` (as `oc_doc::Transform` stores it).
fn rotation(q: [f64; 4]) -> M3 {
    let [w, x, y, z] = q;
    [
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - w * z), 2.0 * (x * z + w * y)],
        [2.0 * (x * y + w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - w * x)],
        [2.0 * (x * z - w * y), 2.0 * (y * z + w * x), 1.0 - 2.0 * (x * x + y * y)],
    ]
}

/// Moved by rotation `r` then translation `t`: `c' = r c + t`, `I' = r I rᵀ`.
fn moved(b: &Body, r: &M3, t: [f64; 3]) -> Body {
    let mut c = t;
    let mut i = ZERO;
    for a in 0..3 {
        for k in 0..3 {
            c[a] += r[a][k] * b.c[k];
            for p in 0..3 {
                for q in 0..3 {
                    i[a][k] += r[a][p] * b.i[p][q] * r[k][q];
                }
            }
        }
    }
    Body { m: b.m, c, i }
}

fn scaled(b: &Body, f: f64) -> Body {
    Body { m: b.m * f, c: b.c, i: b.i.map(|r| r.map(|x| x * f)) }
}

/// The corpus pin (`corpus/assemblies/pin.ocpart`): a head r5 from z 0 to 3, a shank r3
/// from z −20 to 0.
fn pin(rho: f64) -> Body {
    sum(&[cylinder(5.0, 0.0, 0.0, 0.0, 3.0, rho), cylinder(3.0, 0.0, 0.0, -20.0, 0.0, rho)])
}

/// The corpus plate: 60 × 30 × 8 with two through holes r3 at (15, 15) and (45, 15).
fn plate(rho: f64) -> Body {
    sum(&[block([0.0; 3], [60.0, 30.0, 8.0], rho), neg(cylinder(3.0, 15.0, 15.0, 0.0, 8.0, rho)), neg(cylinder(3.0, 45.0, 15.0, 0.0, 8.0, rho))])
}

const PIN_VOLUME: f64 = 255.0 * PI;
const PIN_AREA: f64 = 200.0 * PI;
const PLATE_VOLUME: f64 = 60.0 * 30.0 * 8.0 - 2.0 * 9.0 * PI * 8.0;
const PLATE_AREA: f64 = 2.0 * (60.0 * 30.0 - 2.0 * 9.0 * PI) + 2.0 * (60.0 + 30.0) * 8.0 + 2.0 * 2.0 * PI * 3.0 * 8.0;

fn v3(v: &Value) -> [f64; 3] {
    serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("{v}: {e}"))
}

fn m3(v: &Value) -> M3 {
    serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("{v}: {e}"))
}

#[track_caller]
fn close(got: f64, want: f64, scale: f64, what: &str) {
    assert!((got - want).abs() <= 1e-9 * scale.abs().max(1e-30), "{what}: {got} != {want}");
}

#[track_caller]
fn close3(got: [f64; 3], want: [f64; 3], scale: f64, what: &str) {
    for k in 0..3 {
        close(got[k], want[k], scale, &format!("{what}[{k}]"));
    }
}

#[track_caller]
fn close33(got: M3, want: M3, what: &str) {
    let scale = want.iter().flatten().fold(0.0f64, |a, x| a.max(x.abs()));
    for r in 0..3 {
        close3(got[r], want[r], scale, &format!("{what}[{r}]"));
    }
}

/// A reply's body (mass, centre, tensor about the centre) against `want`.
#[track_caller]
fn same_body(r: &Value, want: &Body, what: &str) {
    close(r["mass"].as_f64().unwrap(), want.m, want.m, &format!("{what} mass"));
    close3(v3(&r["center"]), want.c, 100.0, &format!("{what} center"));
    close33(m3(&r["inertia"]), want.i, &format!("{what} inertia"));
}

fn part_doc(name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(corpus().join(format!("assemblies/{name}.ocpart"))).unwrap()).unwrap()
}

fn mass_props(e: &mut Engine, doc: &Value, options: Value) -> Value {
    json(e, "engine_mass_props", json!({ "features": doc["features"], "options": options }))
}

/// A part: the earlier reply's fields without options; with a density and an output
/// coordinate system, the mass, centre, tensors, principal axes and the frame's values.
#[test]
fn part_against_analytic() {
    let doc = part_doc("pin");
    let mut e = engine();
    let plain = json(&mut e, "engine_mass_props", json!({ "features": doc["features"] }));
    let unit = pin(1.0);
    close(plain["volume"].as_f64().unwrap(), PIN_VOLUME, PIN_VOLUME, "volume");
    close(plain["area"].as_f64().unwrap(), PIN_AREA, PIN_AREA, "area");
    close3(v3(&plain["centerOfMass"]), unit.c, 10.0, "centerOfMass");
    // Without a material: 1000 kg/m³.
    same_body(&plain, &pin(1e-6), "default density");
    close(plain["density"].as_f64().unwrap(), 1000.0, 1000.0, "density");
    assert!(plain["accuracy"].is_null());

    let opts = json!({ "density": 7800, "frame": { "origin": [0, 0, 10], "x": [0, 1, 0], "y": [-1, 0, 0] } });
    let r = mass_props(&mut e, &doc, opts);
    let want = pin(7800e-9);
    same_body(&r, &want, "steel");
    close(r["density"].as_f64().unwrap(), 7800.0, 7800.0, "density");
    assert_eq!(r["overridden"], json!({ "mass": false, "center": false, "inertia": false }));
    // Principal moments ascending: about the axis first, then the two equal ones.
    let [ixx, izz] = [want.i[0][0], want.i[2][2]];
    assert!(izz < ixx);
    close3(v3(&r["principal"]["moments"]), [izz, ixx, ixx], ixx, "principal moments");
    let axes: [[f64; 3]; 3] = serde_json::from_value(r["principal"]["axes"].clone()).unwrap();
    close3(axes[0], [0.0, 0.0, 1.0], 1.0, "axis 1");
    for (a, b) in [(1, 2), (0, 1), (0, 2)] {
        close((0..3).map(|k| axes[a][k] * axes[b][k]).sum(), 0.0, 1.0, "orthogonal axes");
    }
    // The frame: x along world Y, y along −X, z along Z, origin at z = 10.
    let d = want.c[2] - 10.0;
    close3(v3(&r["frame"]["center"]), [0.0, 0.0, d], 10.0, "frame center");
    close3(v3(&r["frame"]["axes"][0]), [0.0, 0.0, 1.0], 1.0, "axis 1 in the frame");
    close33(m3(&r["frame"]["atCenter"]), [[want.i[1][1], 0.0, 0.0], [0.0, want.i[0][0], 0.0], [0.0, 0.0, izz]], "at center");
    let s = want.m * d * d;
    close33(m3(&r["frame"]["atOrigin"]), [[want.i[1][1] + s, 0.0, 0.0], [0.0, want.i[0][0] + s, 0.0], [0.0, 0.0, izz]], "at origin");

    // A coordinate system with parallel axes is refused.
    let bad = oc_engine::request::request(&mut e, "engine_mass_props", json!({ "features": doc["features"], "options": { "frame": { "origin": [0, 0, 0], "x": [1, 0, 0], "y": [2, 0, 0] } } }));
    assert!(bad.is_err());
}

/// Products of inertia: the plate in a coordinate system turned 30° about Z and moved.
#[test]
fn products_of_inertia_in_a_turned_frame() {
    let doc = part_doc("plate");
    let mut e = engine();
    let (c, s) = (30f64.to_radians().cos(), 30f64.to_radians().sin());
    let r = mass_props(&mut e, &doc, json!({ "density": 2700, "frame": { "origin": [1, 2, 3], "x": [c, s, 0], "y": [-s, c, 0] } }));
    let want = plate(2700e-9);
    same_body(&r, &want, "plate");
    // In the frame: R I Rᵀ with R's rows the frame's axes.
    let rot = [[c, s, 0.0], [-s, c, 0.0], [0.0, 0.0, 1.0]];
    let at = moved(&want, &rot, [0.0; 3]);
    close33(m3(&r["frame"]["atCenter"]), at.i, "turned tensor");
    assert!(at.i[0][1].abs() > 1e-3 * at.i[0][0], "the turn gives products of inertia");
    let o = moved(&Body { m: want.m, c: [want.c[0] - 1.0, want.c[1] - 2.0, want.c[2] - 3.0], i: want.i }, &rot, [0.0; 3]);
    close3(v3(&r["frame"]["center"]), o.c, 100.0, "frame center");
    close33(m3(&r["frame"]["atOrigin"]), about(&o, [0.0; 3]), "turned tensor at the origin");
    // The principal axes along the frame's axes.
    let axes = m3(&r["principal"]["axes"]);
    let want_axes: M3 = axes.map(|a| rot.map(|row| row[0] * a[0] + row[1] * a[1] + row[2] * a[2]));
    close33(m3(&r["frame"]["axes"]), want_axes, "principal axes in the frame");
}

/// Override Mass Properties: each overridden value replaces the computed one; an overridden
/// mass scales the tensor unless told not to.
#[test]
fn overrides() {
    let doc = part_doc("pin");
    let mut e = engine();
    let want = pin(1e-6);
    let r = mass_props(&mut e, &doc, json!({ "override": { "mass": 2.0 } }));
    same_body(&r, &scaled(&want, 2.0 / want.m), "mass overridden");
    assert_eq!(r["overridden"], json!({ "mass": true, "center": false, "inertia": false }));
    close(r["volume"].as_f64().unwrap(), PIN_VOLUME, PIN_VOLUME, "volume kept");
    close(r["density"].as_f64().unwrap(), 2.0 / (PIN_VOLUME * 1e-9), 1e6, "density follows the mass");

    let r = mass_props(&mut e, &doc, json!({ "override": { "mass": 2.0 }, "scaleInertia": false }));
    same_body(&r, &Body { m: 2.0, ..want }, "tensor kept");

    let r = mass_props(&mut e, &doc, json!({ "override": { "center": [1, 2, 3] } }));
    same_body(&r, &Body { c: [1.0, 2.0, 3.0], ..want }, "center overridden");
    assert_eq!(r["overridden"], json!({ "mass": false, "center": true, "inertia": false }));

    let i = [[3.0, -0.5, 0.0], [-0.5, 2.0, 0.0], [0.0, 0.0, 4.0]];
    let r = mass_props(&mut e, &doc, json!({ "override": { "inertia": i, "entered": { "mode": "frame" } } }));
    same_body(&r, &Body { i, ..want }, "tensor overridden");
    // Its principal moments: 4 and 2.5 ± √0.5.
    let h = 0.5f64.sqrt();
    close3(v3(&r["principal"]["moments"]), [2.5 - h, 2.5 + h, 4.0], 4.0, "principal moments");
    // An empty override is no override.
    let r = mass_props(&mut e, &doc, json!({ "override": {} }));
    assert_eq!(r["overridden"], json!({ "mass": false, "center": false, "inertia": false }));
}

/// A scratch folder for the assembly below, removed when dropped.
struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn write_part(dir: &std::path::Path, file: &str, from: &str, edit: impl FnOnce(&mut Value)) {
    let mut d = part_doc(from);
    d["name"] = json!(file);
    edit(&mut d);
    std::fs::write(dir.join(format!("{file}.ocpart")), serde_json::to_string_pretty(&d).unwrap()).unwrap();
}

fn instance(id: &str, component: &str, position: [f64; 3], rotation: [f64; 4], hidden: bool) -> Value {
    let mut i = json!({ "id": id, "component": component, "name": format!("{id}<1>"), "fixed": id == "i1", "transform": { "position": position, "rotation": rotation } });
    if hidden {
        i["hidden"] = json!(true);
    }
    i
}

/// An assembly of parts with a material density, a Density property, the default density
/// and an overridden mass, placed and turned, one hidden: the totals, Include hidden
/// bodies/components, Selected items and the assembly's own override.
#[test]
fn assembly_against_analytic() {
    let dir = std::env::temp_dir().join(format!("oc-engine-mass-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let _scratch = Scratch(dir.clone());
    write_part(&dir, "plate", "plate", |d| d["material"] = json!("Test Alloy"));
    write_part(&dir, "pin", "pin", |d| d["props"] = json!({ "material.density": 7800 }));
    write_part(&dir, "heavy", "pin", |d| d["massOverride"] = json!({ "mass": 0.5 }));
    let h = std::f64::consts::FRAC_1_SQRT_2;
    let (rx90, ry180, id) = ([h, h, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [1.0, 0.0, 0.0, 0.0]);
    let doc = json!({
        "format": "opencad-assembly", "version": 2, "name": "a", "units": "MMGS",
        "components": [
            { "id": "c1", "kind": "part", "path": "plate.ocpart", "config": "Default" },
            { "id": "c2", "kind": "part", "path": "pin.ocpart", "config": "Default" },
            { "id": "c3", "kind": "part", "path": "heavy.ocpart", "config": "Default" },
        ],
        "instances": [
            instance("i1", "c1", [0.0; 3], id, false),
            instance("i2", "c2", [15.0, 15.0, 8.0], id, false),
            instance("i3", "c2", [100.0, 0.0, 0.0], rx90, false),
            instance("i4", "c3", [0.0, 50.0, 0.0], ry180, false),
            instance("i5", "c2", [-50.0, 0.0, 0.0], id, true),
        ],
        "mates": [],
    });
    let mut e = engine();
    let path = dir.join("a.ocasm").to_string_lossy().into_owned();
    let b = bytes(&mut e, "asm_build", json!({ "doc": doc, "path": path, "lightweight": false, "quality": 3, "overrides": {}, "probe": false, "base": null }));
    assert_eq!(common::header(&b)["regenerated"], 3);

    let steel = pin(7800e-9);
    let heavy = scaled(&pin(1e-6), 0.5 / pin(1e-6).m);
    let bodies = [
        plate(2700e-9),
        moved(&steel, &rotation(id), [15.0, 15.0, 8.0]),
        moved(&steel, &rotation(rx90), [100.0, 0.0, 0.0]),
        moved(&heavy, &rotation(ry180), [0.0, 50.0, 0.0]),
        moved(&steel, &rotation(id), [-50.0, 0.0, 0.0]),
    ];
    let mass = |e: &mut Engine, options: Value| json(e, "asm_mass", json!({ "quality": 3, "options": options }));
    let densities = json!({ "Test Alloy": 2700 });

    let r = mass(&mut e, json!({ "densities": densities }));
    let occ = r["occurrences"].as_array().unwrap();
    assert_eq!(occ.len(), 5);
    for (o, want) in occ.iter().zip(&bodies) {
        close(o["mass"].as_f64().unwrap(), want.m, want.m, "occurrence mass");
        close3(v3(&o["massCenter"]), want.c, 100.0, "occurrence centre");
        assert_eq!(o["included"], true);
    }
    assert_eq!(occ.iter().map(|o| o["overridden"].as_bool().unwrap()).collect::<Vec<_>>(), [false, false, false, true, false]);
    assert_eq!(occ[0]["material"], "Test Alloy");
    // The earlier fields: unit-density centroid at the placement.
    close3(v3(&occ[2]["center"]), moved(&pin(1.0), &rotation(rx90), [100.0, 0.0, 0.0]).c, 100.0, "unit centroid");
    assert_eq!(r["overriddenParts"], json!(["heavy"]));
    let total = &r["total"];
    same_body(total, &sum(&bodies), "total");
    close(total["volume"].as_f64().unwrap(), PLATE_VOLUME + 4.0 * PIN_VOLUME, 1e4, "total volume");
    close(total["area"].as_f64().unwrap(), PLATE_AREA + 4.0 * PIN_AREA, 1e4, "total area");
    assert_eq!(total["overridden"]["mass"], false);

    // Include hidden bodies/components cleared: the hidden pin left out.
    let r = mass(&mut e, json!({ "densities": densities, "includeHidden": false }));
    same_body(&r["total"], &sum(&bodies[..4]), "without the hidden pin");
    assert_eq!(r["occurrences"][4]["included"], false);

    // Selected items: two components.
    let r = mass(&mut e, json!({ "densities": densities, "selected": [["i2"], ["i4"]] }));
    same_body(&r["total"], &sum(&[bodies[1], bodies[3]]), "selected");
    assert_eq!(r["overriddenParts"], json!(["heavy"]));
    let r = mass(&mut e, json!({ "densities": densities, "selected": [["i3"]] }));
    assert_eq!(r["overriddenParts"], json!([]));

    // The assembly's own override, and an output coordinate system.
    let r = mass(&mut e, json!({ "densities": densities, "override": { "center": [1, 2, 3] }, "frame": { "origin": [1, 2, 3], "x": [1, 0, 0], "y": [0, 1, 0] } }));
    let all = sum(&bodies);
    same_body(&r["total"], &Body { c: [1.0, 2.0, 3.0], ..all }, "assembly override");
    assert_eq!(r["total"]["overridden"]["center"], true);
    close3(v3(&r["total"]["frame"]["center"]), [0.0; 3], 1.0, "frame center");
    close33(m3(&r["total"]["frame"]["atOrigin"]), all.i, "at the frame's origin");

    // Nothing selected that exists: no total.
    let r = mass(&mut e, json!({ "selected": [["nothing"]] }));
    assert!(r["total"].is_null());
}

/// The corpus bracket: the assembly's total equals its parts' own mass properties, placed by
/// the document's transforms and combined here.
#[test]
fn corpus_assembly_equals_its_parts() {
    let path = corpus().join("assemblies/bracket-pins.ocasm");
    let ps = path.to_string_lossy().into_owned();
    let mut e = engine();
    let open = json(&mut e, "asm_open", json!({ "path": ps }));
    let doc = open["doc"].clone();
    bytes(&mut e, "asm_build", json!({ "doc": doc, "path": ps, "lightweight": false, "quality": 3, "overrides": {}, "probe": false, "base": null }));
    let r = json(&mut e, "asm_mass", json!({ "quality": 3 }));

    let mut parts = std::collections::HashMap::new();
    for name in ["plate", "pin"] {
        let p = mass_props(&mut e, &part_doc(name), json!({}));
        parts.insert(name, Body { m: p["mass"].as_f64().unwrap(), c: v3(&p["center"]), i: m3(&p["inertia"]) });
    }
    close(parts["plate"].m, plate(1e-6).m, 1.0, "plate on its own");
    let comps: std::collections::HashMap<String, String> = doc["components"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| (c["id"].as_str().unwrap().to_string(), c["path"].as_str().unwrap().trim_end_matches(".ocpart").to_string()))
        .collect();
    let bodies: Vec<Body> = doc["instances"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| {
            let t = &i["transform"];
            let q: [f64; 4] = serde_json::from_value(t["rotation"].clone()).unwrap();
            moved(&parts[comps[i["component"].as_str().unwrap()].as_str()], &rotation(q), v3(&t["position"]))
        })
        .collect();
    assert_eq!(bodies.len(), 3);
    same_body(&r["total"], &sum(&bodies), "bracket");
    // Two parts, three occurrences, the plate first.
    assert_eq!(r["occurrences"].as_array().unwrap().len(), 3);
}

/// The Accuracy Level's adaptive integration (`Kernel::mass_properties_within`) bounds the
/// volume's error; the second moments can be off by up to about 20 times the bound (2026-12-24,
/// section 8), while the standard integration is exact to rounding on these faces and about
/// five times faster. So the dialog uses the standard integration (its slider is greyed).
#[test]
fn adaptive_integration_bounds_the_volume() {
    let doc = part_doc("pin");
    let mut e = engine();
    let want = pin(1e-6);
    let err = |r: &Value| {
        let i = m3(&r["inertia"]);
        let m = (r["mass"].as_f64().unwrap() - want.m).abs() / want.m;
        let c = (v3(&r["center"])[2] - want.c[2]).abs() / want.c[2].abs();
        let ix = (i[0][0] - want.i[0][0]).abs() / want.i[0][0];
        (m, c, ix)
    };
    for eps in [1e-3, 1e-5, 1e-7, 1e-9, 1e-11] {
        let r = mass_props(&mut e, &doc, json!({ "accuracy": eps }));
        assert_eq!(r["accuracy"], json!(eps));
        let (m, c, ix) = err(&r);
        assert!(m < 1e-12 && c < 1e-12, "eps {eps}: mass {m:e}, centre {c:e}");
        assert!(ix < 100.0 * eps, "eps {eps}: Ixx {ix:e}");
    }
    let (m, c, ix) = err(&mass_props(&mut e, &doc, json!({})));
    assert!(m < 1e-12 && c < 1e-12 && ix < 1e-12, "standard: {m:e} {c:e} {ix:e}");
}
