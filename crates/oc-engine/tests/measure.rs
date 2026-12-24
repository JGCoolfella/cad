//! Evaluate > Measure through the engine (H1b) against values worked out by hand: arcs,
//! circles and cylinders from their centres, nearest and farthest points, parallel and
//! angled planes, projections, perimeters, sketch entities and reference geometry, and the
//! same entities placed and turned in an assembly.
mod common;

use std::f64::consts::PI;
use std::path::PathBuf;

use common::{bytes, corpus, engine, header, json};
use oc_engine::engine::Engine;
use serde_json::{json, Value};

#[track_caller]
fn close(v: &Value, want: f64, what: &str) {
    let got = v.as_f64().unwrap_or_else(|| panic!("{what}: {v}"));
    assert!((got - want).abs() < 1e-7, "{what}: {got} != {want}");
}

#[track_caller]
fn close3(v: &Value, want: [f64; 3], what: &str) {
    for k in 0..3 {
        close(&v[k], want[k], &format!("{what}[{k}]"));
    }
}

fn part_doc(name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(corpus().join(format!("assemblies/{name}.ocpart"))).unwrap()).unwrap()
}

/// A part's faces and edges: their references and what Measure says of each alone.
struct Part {
    features: Value,
    faces: Vec<(Value, Value)>,
    edges: Vec<(Value, Value)>,
}

impl Part {
    fn new(e: &mut Engine, name: &str) -> Part {
        let features = part_doc(name)["features"].clone();
        let h = header(&bytes(e, "engine_rebuild", json!({ "features": features, "quality": 3 })));
        let mut load = |kind: &str, list: &Value| -> Vec<(Value, Value)> {
            let refs: Vec<Value> = list.as_array().unwrap().iter().map(|x| json!({ "kind": kind, "sig": x["sig"] })).collect();
            let r = json(e, "engine_measure", json!({ "features": features, "refs": refs }));
            assert!(r["pair"].is_null());
            refs.into_iter().zip(r["items"].as_array().unwrap().iter().cloned()).collect()
        };
        let faces = load("face", &h["mesh"]["faces"]);
        let edges = load("edge", &h["mesh"]["edges"]);
        Part { features, faces, edges }
    }

    #[track_caller]
    fn face(&self, f: impl Fn(&Value) -> bool) -> (usize, Value) {
        let i = self.faces.iter().position(|x| f(&x.1)).expect("face");
        (i, self.faces[i].0.clone())
    }

    /// The planar face whose normal is `n`.
    #[track_caller]
    fn planar(&self, n: [f64; 3]) -> (usize, Value) {
        self.face(|i| i["surface"] == "plane" && (0..3).all(|k| (i["dir"][k].as_f64().unwrap() - n[k]).abs() < 1e-9))
    }

    /// The cylindrical face whose axis passes through (x, y), along Z, with radius `r`.
    #[track_caller]
    fn cylinder(&self, x: f64, y: f64, r: f64) -> (usize, Value) {
        self.face(|i| i["surface"] == "cylinder" && (i["axis"]["p"][0].as_f64().unwrap() - x).hypot(i["axis"]["p"][1].as_f64().unwrap() - y) < 1e-9 && (i["radius"].as_f64().unwrap() - r).abs() < 1e-9)
    }

    /// The circular edge with this centre.
    #[track_caller]
    fn circle(&self, c: [f64; 3]) -> (usize, Value) {
        let i = self.edges.iter().position(|x| x.1["circle"].is_object() && (0..3).all(|k| (x.1["circle"]["center"][k].as_f64().unwrap() - c[k]).abs() < 1e-9)).expect("circle");
        (i, self.edges[i].0.clone())
    }

    /// The straight edge whose middle is `m`.
    #[track_caller]
    fn line(&self, m: [f64; 3]) -> (usize, Value) {
        let i = self.edges.iter().position(|x| x.1["curve"] == "line" && (0..3).all(|k| (x.1["anchor"][k].as_f64().unwrap() - m[k]).abs() < 1e-9)).expect("line");
        (i, self.edges[i].0.clone())
    }

    fn measure(&self, e: &mut Engine, refs: &[&Value], options: Value) -> Value {
        json(e, "engine_measure", json!({ "features": self.features, "refs": refs, "options": options }))
    }

    #[track_caller]
    fn distance(&self, e: &mut Engine, a: &Value, b: &Value, options: Value, want: f64) -> Value {
        let r = self.measure(e, &[a, b], options.clone());
        close(&r["pair"]["distance"], want, &format!("{options}"));
        // The points are that far apart, and the other order gives the same distance.
        let d: f64 = (0..3).map(|k| (r["pair"]["p1"][k].as_f64().unwrap() - r["pair"]["p2"][k].as_f64().unwrap()).powi(2)).sum::<f64>().sqrt();
        close(&json!(d), want, &format!("{options} points"));
        if options["arc"] != "custom" {
            close(&self.measure(e, &[b, a], options.clone())["pair"]["distance"], want, &format!("{options} swapped"));
        }
        r
    }
}

fn arc(mode: &str) -> Value {
    json!({ "arc": mode })
}

fn custom(first: &str, second: &str) -> Value {
    json!({ "arc": "custom", "first": first, "second": second })
}

const TOP: [f64; 3] = [0.0, 0.0, 1.0];
const BOTTOM: [f64; 3] = [0.0, 0.0, -1.0];

/// The corpus plate: 60 × 30 × 8 with through holes r3 at (15, 15) and (45, 15).
#[test]
fn single_items() {
    let mut e = engine();
    let p = Part::new(&mut e, "plate");
    assert_eq!(p.faces.len(), 8);
    let top = &p.faces[p.planar(TOP).0].1;
    close(&top["area"], 1800.0 - 18.0 * PI, "top area");
    close(&top["perimeter"], 180.0 + 12.0 * PI, "perimeter with the holes'");
    close(&top["anchor"][2], 8.0, "anchor on the face");
    let hole = &p.faces[p.cylinder(15.0, 15.0, 3.0).0].1;
    close(&hole["area"], 48.0 * PI, "hole area");
    close(&hole["perimeter"], 12.0 * PI, "both rims, not the seam");
    close(&hole["diameter"], 6.0, "hole diameter");
    let rim = &p.edges[p.circle([15.0, 15.0, 8.0]).0].1;
    close(&rim["length"], 6.0 * PI, "rim length");
    close(&rim["circle"]["diameter"], 6.0, "rim diameter");
    assert_eq!(rim["circle"]["full"], true);
    let side = &p.edges[p.line([30.0, 0.0, 8.0]).0].1;
    close(&side["length"], 60.0, "side length");
    // A point, and the coordinates in another coordinate system.
    let v = json!({ "kind": "vertex", "p": [60, 30, 8] });
    let f = json!({ "frame": { "origin": [10, 0, 0], "x": [0, 1, 0], "y": [-1, 0, 0] } });
    let r = p.measure(&mut e, &[&v], f);
    close3(&r["items"][0]["point"], [60.0, 30.0, 8.0], "vertex");
    close3(&r["items"][0]["rel"], [30.0, -50.0, 8.0], "vertex in the frame");
    // Several edges, several faces.
    let (a, b, c) = (p.circle([15.0, 15.0, 8.0]).1, p.line([30.0, 0.0, 8.0]).1, p.line([0.0, 15.0, 8.0]).1);
    let r = p.measure(&mut e, &[&a, &b, &c], Value::Null);
    close(&r["totals"]["length"], 90.0 + 6.0 * PI, "total length");
    assert!(r["pair"].is_null() && r["totals"]["area"].is_null());
    let (a, b) = (p.planar(TOP).1, p.planar(BOTTOM).1);
    close(&p.measure(&mut e, &[&a, &b], Value::Null)["totals"]["area"], 2.0 * (1800.0 - 18.0 * PI), "total area");
    // An entity that is gone.
    let mut gone = a.clone();
    gone["sig"].as_object_mut().unwrap().remove("name");
    gone["sig"]["center"] = json!([1e4, 1e4, 1e4]);
    let r = p.measure(&mut e, &[&gone, &b], Value::Null);
    assert!(r["items"][0].is_null() && r["pair"].is_null() && r["items"][1].is_object(), "{r}");
}

/// Circles: centre to centre (the default), minimum, maximum, and each end on its own.
#[test]
fn circles() {
    let mut e = engine();
    let p = Part::new(&mut e, "plate");
    let (a, b) = (p.circle([15.0, 15.0, 8.0]).1, p.circle([45.0, 15.0, 8.0]).1);
    let r = p.distance(&mut e, &a, &b, Value::Null, 30.0);
    assert_eq!(r["pair"]["used"], json!(["center", "center"]));
    close3(&r["pair"]["p1"], [15.0, 15.0, 8.0], "from the centre");
    close3(&r["pair"]["delta"], [30.0, 0.0, 0.0], "delta");
    p.distance(&mut e, &a, &b, arc("minimum"), 24.0);
    p.distance(&mut e, &a, &b, arc("maximum"), 36.0);
    for (first, second, want) in [("center", "center", 30.0), ("center", "minimum", 27.0), ("center", "maximum", 33.0), ("minimum", "maximum", 30.0), ("maximum", "minimum", 30.0), ("maximum", "center", 33.0), ("minimum", "minimum", 24.0), ("maximum", "maximum", 36.0)] {
        let r = p.distance(&mut e, &a, &b, custom(first, second), want);
        assert_eq!(r["pair"]["used"], json!([first, second]));
    }
    // The top rim of one hole and the bottom rim of the other.
    let c = p.circle([45.0, 15.0, 0.0]).1;
    p.distance(&mut e, &a, &c, arc("center"), (900f64 + 64.0).sqrt());
    p.distance(&mut e, &a, &c, arc("minimum"), (576f64 + 64.0).sqrt());
    p.distance(&mut e, &a, &c, arc("maximum"), (1296f64 + 64.0).sqrt());
    // Concentric rims: every point is as far.
    let d = p.circle([15.0, 15.0, 0.0]).1;
    p.distance(&mut e, &a, &d, arc("center"), 8.0);
    p.distance(&mut e, &a, &d, arc("maximum"), (36f64 + 64.0).sqrt());
    // A circle and a straight edge beside it: the edge runs along y = 0, 15 from the centre.
    let side = p.line([30.0, 0.0, 8.0]).1;
    p.distance(&mut e, &a, &side, arc("center"), 15.0);
    p.distance(&mut e, &a, &side, arc("minimum"), 12.0);
    let r = p.distance(&mut e, &a, &side, arc("maximum"), 18.0);
    assert_eq!(r["pair"]["used"], json!(["maximum", null]));
    // A circle and a corner.
    let v = json!({ "kind": "vertex", "p": [15, 0, 8] });
    p.distance(&mut e, &a, &v, arc("center"), 15.0);
    p.distance(&mut e, &a, &v, arc("minimum"), 12.0);
    p.distance(&mut e, &a, &v, arc("maximum"), 18.0);
}

/// Cylinders: between centre lines, nearest and farthest.
#[test]
fn cylinders() {
    let mut e = engine();
    let p = Part::new(&mut e, "plate");
    let (a, b) = (p.cylinder(15.0, 15.0, 3.0).1, p.cylinder(45.0, 15.0, 3.0).1);
    let r = p.distance(&mut e, &a, &b, arc("center"), 30.0);
    close(&r["pair"]["delta"][0], 30.0, "delta");
    p.distance(&mut e, &a, &b, arc("minimum"), 24.0);
    p.distance(&mut e, &a, &b, arc("maximum"), 36.0);
    p.distance(&mut e, &a, &b, custom("minimum", "center"), 27.0);
    p.distance(&mut e, &a, &b, custom("maximum", "minimum"), 30.0);
    // A hole and a side parallel to it; a face across it has no centre distance.
    let left = p.planar([-1.0, 0.0, 0.0]).1;
    p.distance(&mut e, &a, &left, arc("center"), 15.0);
    p.distance(&mut e, &a, &left, arc("minimum"), 12.0);
    p.distance(&mut e, &a, &left, arc("maximum"), 18.0);
    let r = p.distance(&mut e, &a, &p.planar(TOP).1, arc("center"), 0.0);
    assert_eq!(r["pair"]["fallback"], true);
    // A hole and the rim of the other one.
    let rim = p.circle([45.0, 15.0, 8.0]).1;
    p.distance(&mut e, &a, &rim, arc("center"), 30.0);
    p.distance(&mut e, &a, &rim, arc("maximum"), 36.0);
    // The pin: its head r5 and shank r3 on one axis.
    let pin = Part::new(&mut e, "pin");
    let (head, shank) = (pin.cylinder(0.0, 0.0, 5.0).1, pin.cylinder(0.0, 0.0, 3.0).1);
    pin.distance(&mut e, &head, &shank, arc("center"), 0.0);
    pin.distance(&mut e, &head, &shank, arc("minimum"), 2.0);
    pin.distance(&mut e, &head, &shank, arc("maximum"), 8.0);
}

/// Parallel and angled planes, lines, and planes that never end.
#[test]
fn planes_and_lines() {
    let mut e = engine();
    let p = Part::new(&mut e, "plate");
    let (top, bottom, left) = (p.planar(TOP).1, p.planar(BOTTOM).1, p.planar([-1.0, 0.0, 0.0]).1);
    let r = p.distance(&mut e, &top, &bottom, Value::Null, 8.0);
    assert_eq!((&r["pair"]["parallel"], &r["pair"]["arcs"]), (&json!(true), &json!(false)));
    close(&r["pair"]["normalDistance"], 8.0, "normal distance");
    close(&r["pair"]["angle"], 0.0, "parallel");
    let r = p.distance(&mut e, &top, &left, Value::Null, 0.0);
    assert_eq!(r["pair"]["perpendicular"], true);
    assert!(r["pair"]["normalDistance"].is_null());
    // A plane beside the part, parallel to its top but above empty space: the nearest points
    // are not opposite each other for faces, always for planes.
    let plane = |o: [f64; 3], n: [f64; 3]| json!({ "kind": "plane", "origin": o, "normal": n });
    p.distance(&mut e, &top, &plane([500.0, 500.0, 20.0], [0.0, 0.0, 2.0]), Value::Null, 12.0);
    // Tilted by 30° through the line x = 100, z = 8: nearest the edge x = 60.
    let (s, c) = 30f64.to_radians().sin_cos();
    let tilted = plane([100.0, 0.0, 8.0], [s, 0.0, c]);
    let r = p.distance(&mut e, &top, &tilted, Value::Null, 40.0 * s);
    close(&r["pair"]["angle"], 30f64.to_radians(), "tilted");
    assert_eq!((&r["pair"]["parallel"], &r["pair"]["perpendicular"]), (&json!(false), &json!(false)));
    // Two planes; a plane and an axis; two axes.
    let axis = |p: [f64; 3], d: [f64; 3]| json!({ "kind": "axis", "p": p, "d": d });
    let r = p.distance(&mut e, &plane([1.0, 2.0, 3.0], TOP), &plane([9.0, 9.0, -4.0], BOTTOM), Value::Null, 7.0);
    close(&r["pair"]["normalDistance"], 7.0, "planes");
    p.distance(&mut e, &plane([0.0; 3], TOP), &tilted, Value::Null, 0.0);
    let r = p.distance(&mut e, &plane([0.0; 3], TOP), &axis([5.0, 5.0, 6.0], [1.0, 1.0, 0.0]), Value::Null, 6.0);
    assert_eq!(r["pair"]["parallel"], true);
    let r = p.distance(&mut e, &plane([0.0; 3], TOP), &axis([5.0, 5.0, 6.0], [0.0, 0.0, 1.0]), Value::Null, 0.0);
    assert_eq!(r["pair"]["perpendicular"], true);
    p.distance(&mut e, &axis([0.0; 3], [1.0, 0.0, 0.0]), &axis([7.0, 5.0, 9.0], [0.0, 1.0, 0.0]), Value::Null, 9.0);
    let r = p.distance(&mut e, &axis([0.0; 3], [1.0, 0.0, 0.0]), &axis([7.0, 3.0, 4.0], [-1.0, 0.0, 0.0]), Value::Null, 5.0);
    close(&r["pair"]["normalDistance"], 5.0, "axes");
    // An axis and an edge far along it; a hole and an axis.
    p.distance(&mut e, &axis([1000.0, -5.0, 8.0], [1.0, 0.0, 0.0]), &p.line([30.0, 0.0, 8.0]).1, Value::Null, 5.0);
    p.distance(&mut e, &p.cylinder(15.0, 15.0, 3.0).1, &axis([0.0, 15.0, 4.0], TOP), arc("maximum"), 18.0);
    // Opposite edges of the top, and an edge with a side.
    let (a, b) = (p.line([30.0, 0.0, 8.0]).1, p.line([30.0, 30.0, 0.0]).1);
    let r = p.distance(&mut e, &a, &b, Value::Null, (900f64 + 64.0).sqrt());
    close(&r["pair"]["normalDistance"], (900f64 + 64.0).sqrt(), "parallel edges");
}

/// Projected On: along the plane and normal to it, and the projected area of a face.
#[test]
fn projections() {
    let mut e = engine();
    let p = Part::new(&mut e, "plate");
    let (a, b) = (p.circle([15.0, 15.0, 8.0]).1, p.circle([45.0, 15.0, 0.0]).1);
    let on = |r: Value| json!({ "project": r });
    let r = p.distance(&mut e, &a, &b, on(p.planar(TOP).1), 964f64.sqrt());
    close(&r["pair"]["projected"]["distance"], 30.0, "on the top face");
    close(&r["pair"]["projected"]["normal"], 8.0, "normal to it");
    let (s, c) = 30f64.to_radians().sin_cos();
    let tilted = json!({ "kind": "plane", "origin": [0, 0, 0], "normal": [s, 0, c] });
    let r = p.distance(&mut e, &a, &b, on(tilted.clone()), 964f64.sqrt());
    let n = (30.0 * s - 8.0 * c).abs();
    close(&r["pair"]["projected"]["normal"], n, "normal to a tilted plane");
    close(&r["pair"]["projected"]["distance"], (964.0 - n * n).sqrt(), "on a tilted plane");
    let r = p.measure(&mut e, &[&p.planar(TOP).1], on(tilted));
    close(&r["projectedArea"], (1800.0 - 18.0 * PI) * c, "projected area");
    // Something that is not a plane projects nothing.
    assert!(p.measure(&mut e, &[&a, &b], on(a.clone()))["pair"]["projected"].is_null());
}

/// Point-to-Point: ends, middles, centres and quadrants within reach, else the nearest point.
#[test]
fn point_to_point() {
    let mut e = engine();
    let p = Part::new(&mut e, "plate");
    let snap = |of: &Value, at: [f64; 3], tol: f64| json!({ "kind": "snap", "of": of, "p": at, "tol": tol });
    let (rim, side, top) = (p.circle([15.0, 15.0, 8.0]).1, p.line([30.0, 0.0, 8.0]).1, p.planar(TOP).1);
    let mut one = |r: Value| p.measure(&mut e, &[&r], Value::Null)["items"][0].clone();
    for (r, want, what) in [
        (snap(&side, [59.0, 0.1, 8.0], 2.0), [60.0, 0.0, 8.0], "end"),
        (snap(&side, [30.5, 0.1, 8.0], 2.0), [30.0, 0.0, 8.0], "midpoint"),
        (snap(&side, [40.0, 0.1, 8.0], 2.0), [40.0, 0.0, 8.0], "nearest"),
        (snap(&rim, [17.8, 15.3, 8.0], 1.0), [18.0, 15.0, 8.0], "quadrant"),
        (snap(&rim, [15.1, 15.3, 8.0], 1.0), [15.0, 15.0, 8.0], "center"),
        (snap(&rim, [20.0, 20.0, 8.0], 1.0), [15.0 + 3.0 / 2f64.sqrt(), 15.0 + 3.0 / 2f64.sqrt(), 8.0], "nearest"),
        (snap(&top, [30.0, 20.0, 8.01], 1.0), [30.0, 20.0, 8.0], "nearest"),
    ] {
        let i = one(r);
        assert_eq!((&i["kind"], &i["snap"]), (&json!("point"), &json!(what)));
        close3(&i["point"], want, what);
    }
    // Clicked along a line of sight: straight down at (20, 0.4), and at an angle.
    let i = one(json!({ "kind": "snap", "of": side, "p": [20, 0.4, 1000], "dir": [0, 0, -1], "tol": 1 }));
    close3(&i["point"], [20.0, 0.0, 8.0], "seen from above");
    let i = one(json!({ "kind": "snap", "of": side, "p": [-79.9, 100, 108], "dir": [1, -1, -1], "tol": 1 }));
    close3(&i["point"], [20.1, 0.0, 8.0], "seen at an angle");
    p.distance(&mut e, &snap(&side, [59.0, 0.0, 8.0], 2.0), &snap(&rim, [18.0, 15.0, 8.0], 1.0), Value::Null, (42f64 * 42.0 + 225.0).sqrt());
}

/// Sketch entities and coordinate systems.
#[test]
fn sketch_and_reference_geometry() {
    let mut e = engine();
    let p = Part::new(&mut e, "plate");
    // On the Top plane moved up by 10: x along X, y along −Z.
    let frame = json!({ "origin": [0, 10, 0], "x": [1, 0, 0], "y": [0, 0, -1], "normal": [0, 1, 0] });
    let point = |id: &str, x: f64, y: f64| json!({ "id": id, "x": x, "y": y });
    let sketch = json!({
        "points": { "p1": point("p1", 0.0, 0.0), "p2": point("p2", 30.0, 40.0), "p3": point("p3", 10.0, 0.0), "p4": point("p4", 0.0, 10.0), "p5": point("p5", 100.0, 0.0) },
        "entities": {
            "line": { "type": "line", "id": "line", "p1": "p1", "p2": "p2" },
            "arc": { "type": "arc", "id": "arc", "c": "p1", "p1": "p3", "p2": "p4" },
            "circle": { "type": "circle", "id": "circle", "c": "p5", "r": 5 },
            "dot": { "type": "point", "id": "dot", "p": "p2" },
            "spline": { "type": "spline", "id": "spline", "pts": ["p3", "p5"] },
            "bad": { "type": "line", "id": "bad", "p1": "p1", "p2": "p9" },
        },
        "relations": {}, "dimensions": {}, "nextDim": 1,
    });
    let s = |id: &str| json!({ "kind": "sketch", "frame": frame, "sketch": sketch, "entity": id });
    let r = p.measure(&mut e, &[&s("line"), &s("arc"), &s("dot"), &s("p3"), &s("bad"), &s("nothing"), &s("spline")], Value::Null);
    let i = &r["items"];
    close(&i[0]["length"], 50.0, "line");
    close(&i[1]["length"], 5.0 * PI, "arc");
    close(&i[1]["circle"]["diameter"], 20.0, "arc diameter");
    assert_eq!(i[1]["circle"]["full"], false);
    close3(&i[2]["point"], [30.0, 10.0, -40.0], "sketch point entity");
    close3(&i[3]["point"], [10.0, 10.0, 0.0], "sketch point");
    assert!(i[4].is_null() && i[5].is_null());
    close(&i[6]["length"], 90.0, "spline");
    // An arc does not reach its circle's far side: the farthest point of the quarter from the
    // circle beyond its start is its other end.
    p.distance(&mut e, &s("arc"), &s("circle"), arc("center"), 100.0);
    p.distance(&mut e, &s("arc"), &s("circle"), arc("minimum"), 85.0);
    p.distance(&mut e, &s("arc"), &s("circle"), arc("maximum"), (100f64 * 100.0 + 100.0).sqrt() + 5.0);
    // The sketch's line starts under the plate's corner line: 10 below y = 0? It is above it.
    p.distance(&mut e, &s("p1"), &p.line([30.0, 0.0, 0.0]).1, Value::Null, 10.0);
    p.distance(&mut e, &s("circle"), &p.planar([1.0, 0.0, 0.0]).1, arc("minimum"), 35.0);
    // Coordinate systems: the distance of the origins and the turn between them.
    let csys = |o: [f64; 3], x: [f64; 3], y: [f64; 3]| json!({ "kind": "csys", "origin": o, "x": x, "y": y });
    let (sin, cos) = 20f64.to_radians().sin_cos();
    let r = p.distance(&mut e, &csys([0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]), &csys([3.0, 4.0, 0.0], [cos, sin, 0.0], [-sin, cos, 0.0]), Value::Null, 5.0);
    close3(&r["pair"]["rotation"], [0.0, 0.0, 20f64.to_radians()], "yaw");
    let r = p.measure(&mut e, &[&csys([0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]), &csys([0.0; 3], [1.0, 0.0, 0.0], [0.0, cos, sin])], Value::Null);
    close3(&r["pair"]["rotation"], [20f64.to_radians(), 0.0, 0.0], "roll");
}

/// A scratch folder for the assembly below, removed when dropped.
struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The same entities placed and turned in an assembly: the same path as the part's.
#[test]
fn placed_and_turned() {
    let dir = std::env::temp_dir().join(format!("oc-engine-measure-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let _scratch = Scratch(dir.clone());
    for f in ["plate", "pin"] {
        std::fs::copy(corpus().join(format!("assemblies/{f}.ocpart")), dir.join(format!("{f}.ocpart"))).unwrap();
    }
    let h = std::f64::consts::FRAC_1_SQRT_2;
    // Turned 30° about the axis (1, 2, 3)/√14, and moved.
    let (s15, c15) = 15f64.to_radians().sin_cos();
    let k = s15 / 14f64.sqrt();
    let turned = [c15, k, 2.0 * k, 3.0 * k];
    let (sx, cx) = 15f64.to_radians().sin_cos();
    let instance = |id: &str, component: &str, position: [f64; 3], rotation: [f64; 4]| json!({ "id": id, "component": component, "name": format!("{id}<1>"), "fixed": id == "i1", "transform": { "position": position, "rotation": rotation } });
    let doc = json!({
        "format": "opencad-assembly", "version": 2, "name": "a", "units": "MMGS",
        "components": [{ "id": "c1", "kind": "part", "path": "plate.ocpart", "config": "Default" }, { "id": "c2", "kind": "part", "path": "pin.ocpart", "config": "Default" }],
        "instances": [
            instance("i1", "c1", [0.0; 3], [1.0, 0.0, 0.0, 0.0]),
            instance("i2", "c2", [15.0, 15.0, 8.0], [1.0, 0.0, 0.0, 0.0]),
            instance("i3", "c2", [100.0, 0.0, 0.0], [h, h, 0.0, 0.0]),
            instance("i4", "c1", [200.0, -70.0, 33.0], turned),
            instance("i5", "c1", [0.0, 0.0, 50.0], [cx, sx, 0.0, 0.0]),
        ],
        "mates": [],
    });
    let mut e = engine();
    let path = dir.join("a.ocasm").to_string_lossy().into_owned();
    bytes(&mut e, "asm_build", json!({ "doc": doc, "path": path, "lightweight": false, "quality": 3, "overrides": {}, "probe": false, "base": null }));
    let (plate, pin) = (Part::new(&mut e, "plate"), Part::new(&mut e, "pin"));
    let at = |occ: usize, entity: &str, index: usize| json!({ "kind": "occurrence", "occ": occ, "entity": entity, "index": index });
    let mut asm = |a: &Value, b: &Value, options: Value| json(&mut e, "asm_measure", json!({ "refs": [a, b], "quality": 3, "options": options }));

    // The turned plate measures as the part does.
    let (c1, c2) = (plate.circle([15.0, 15.0, 8.0]).0, plate.circle([45.0, 15.0, 8.0]).0);
    let (h1, h2) = (plate.cylinder(15.0, 15.0, 3.0).0, plate.cylinder(45.0, 15.0, 3.0).0);
    let (top, bottom) = (plate.planar(TOP).0, plate.planar(BOTTOM).0);
    for (mode, want) in [("center", 30.0), ("minimum", 24.0), ("maximum", 36.0)] {
        close(&asm(&at(3, "edge", c1), &at(3, "edge", c2), arc(mode))["pair"]["distance"], want, mode);
        let r = asm(&at(3, "face", h1), &at(3, "face", h2), arc(mode));
        close(&r["pair"]["distance"], want, mode);
        assert_eq!(r["pair"]["fallback"], false);
    }
    let r = asm(&at(3, "face", top), &at(3, "face", bottom), json!({ "project": at(3, "face", top) }));
    close(&r["pair"]["normalDistance"], 8.0, "thickness");
    close(&r["pair"]["projected"]["normal"], 8.0, "along the turned normal");
    close(&r["pair"]["projected"]["distance"], 0.0, "on the turned face");
    close(&r["items"][0]["perimeter"], 180.0 + 12.0 * PI, "perimeter");
    // A corner where it lies now: R (60, 30, 8) + t.
    let v = plate.edges.iter().position(|x| x.1["curve"] == "line").unwrap();
    assert!(asm(&at(3, "edge", v), &at(3, "edge", v), Value::Null)["pair"]["parallel"] == true);

    // Between components. The first pin sits on the plate in the first hole, its head 3 high.
    let head = pin.planar(TOP).0;
    let r = asm(&at(0, "face", top), &at(1, "face", head), Value::Null);
    close(&r["pair"]["normalDistance"], 3.0, "head above the plate");
    close(&r["pair"]["angle"], 0.0, "parallel");
    let (shank, r5) = (pin.cylinder(0.0, 0.0, 3.0).0, pin.cylinder(0.0, 0.0, 5.0).0);
    close(&asm(&at(1, "face", shank), &at(0, "face", h1), Value::Null)["pair"]["distance"], 0.0, "in its hole");
    close(&asm(&at(1, "face", shank), &at(0, "face", h2), Value::Null)["pair"]["distance"], 30.0, "to the other hole");
    close(&asm(&at(1, "face", r5), &at(0, "face", h2), arc("maximum"))["pair"]["distance"], 38.0, "farthest");
    // The second pin lies along −Y through (100, 0, 0): 85 between the crossing axes.
    let r = asm(&at(1, "face", shank), &at(2, "face", shank), Value::Null);
    close(&r["pair"]["distance"], 85.0, "crossing axes");
    close3(&r["pair"]["p1"], [15.0, 15.0, 0.0], "on the first axis");
    close3(&r["pair"]["p2"], [100.0, 15.0, 0.0], "on the second axis");
    close(&asm(&at(1, "face", shank), &at(2, "face", shank), arc("minimum"))["pair"]["distance"], 79.0, "between the pins");
    let r = asm(&at(1, "face", shank), &at(2, "face", shank), arc("maximum"));
    assert_eq!(r["pair"]["fallback"], true);
    close(&r["pair"]["distance"], 79.0, "no farthest points");
    // The last plate is tilted by 30° about X, 50 up.
    let r = asm(&at(0, "face", top), &at(4, "face", top), Value::Null);
    close(&r["pair"]["angle"], 30f64.to_radians(), "tilted");
    let (s, c) = 30f64.to_radians().sin_cos();
    let r = asm(&at(4, "edge", c1), &json!({ "kind": "plane", "origin": [0, 0, 0], "normal": [0, 0, 1] }), Value::Null);
    close3(&r["items"][0]["circle"]["center"], [15.0, 15.0 * c - 8.0 * s, 15.0 * s + 8.0 * c + 50.0], "turned centre");
    close(&r["pair"]["distance"], 15.0 * s + 8.0 * c + 50.0, "above the Front plane");
}
