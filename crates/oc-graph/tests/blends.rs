//! The M5 feature types end to end (plan section 8): the edit tests of `corpus/torture`
//! that the frozen TypeScript engine cannot build (TT9 to TT15, against closed forms),
//! pattern and mirror instances, and what the features say when they cannot be built.
mod common;

use common::*;
use oc_doc::{History, PartDocument};
use oc_graph::{apply_heals, Rebuild, Regenerator};
use oc_kernel::{Kernel, Surface};
use oc_kernel_occt::{Body, OcctKernel};
use serde_json::{json, Value};
use std::f64::consts::PI;

const CASES: [&str; 7] = [
    "TT9-face-fillet-loses-its-chamfer",
    "TT10-full-round-follows-the-rib",
    "TT11-corner-chamfer-follows",
    "TT12-radii-stay-on-their-edges",
    "TT13-thick-floor-stays-the-floor",
    "TT14-face-chamfer-keeps-its-sides",
    "TT15-hollow-stays-closed",
];

fn doc_of(v: &Value) -> PartDocument {
    oc_doc::load(&v.to_string()).unwrap_or_else(|e| panic!("{e:?}")).doc
}

/// `{op: set|remove, path, value}` on the document as JSON.
fn edited(doc: &PartDocument, edits: &Value) -> PartDocument {
    let mut v: Value = serde_json::from_str(&oc_doc::save(doc).unwrap()).unwrap();
    for e in edits.as_array().unwrap() {
        let (last, parents) = e["path"].as_array().unwrap().split_last().unwrap();
        let target = parents.iter().fold(&mut v, |t, k| match k {
            Value::String(s) => &mut t[s.as_str()],
            k => &mut t[k.as_u64().unwrap() as usize],
        });
        match last {
            Value::String(k) => target[k.as_str()] = e["value"].clone(),
            k if e["op"] == "remove" => drop(target.as_array_mut().unwrap().remove(k.as_u64().unwrap() as usize)),
            k => target[k.as_u64().unwrap() as usize] = e["value"].clone(),
        }
    }
    doc_of(&v)
}

/// The document as the app has it once opened: with the names the first rebuild found.
fn open(r: &mut Regenerator<OcctKernel>, doc: PartDocument) -> PartDocument {
    let first = rebuild(r, &doc);
    clean("as opened", &first);
    let mut h = History::new(doc);
    h.heal(|d| {
        apply_heals(d, &first.heals);
    });
    (**h.doc()).clone()
}

fn clean(what: &str, r: &Rebuild<Body>) {
    assert_eq!(r.untracked, 0, "{what}: faces without history");
    for s in &r.steps {
        assert!(s.status.error.is_none() && s.status.warning.is_none(), "{what}: {:?}", s.status);
    }
}

fn volume(r: &Regenerator<OcctKernel>, b: &Rebuild<Body>) -> f64 {
    let body = &b.body.as_ref().unwrap().body;
    assert!(r.kernel().check(body).unwrap().valid);
    r.kernel().mass_properties(body).unwrap().volume
}

fn close(what: &str, got: f64, want: f64) {
    assert!((got - want).abs() <= 1e-6 * want.abs().max(1.0), "{what}: {got}, want {want}");
}

/// The error of the last feature that has one.
fn error(b: &Rebuild<Body>) -> String {
    b.steps.iter().rev().find_map(|s| s.status.error.clone()).unwrap_or_default()
}

/// Faces with a tag `<fid>/<role>/...`.
fn with_role(b: &Rebuild<Body>, fid: &str, role: &str) -> usize {
    let prefix = format!("{fid}/{role}/");
    b.body.as_ref().unwrap().names.faces.iter().filter(|n| n.to_stored().iter().any(|t| t.starts_with(&prefix))).count()
}

#[test]
fn torture_scripts_pass() {
    for name in CASES {
        let text = std::fs::read_to_string(corpus_dir().join(format!("torture/{name}.json"))).unwrap();
        let c: Value = serde_json::from_str(&text).unwrap();
        let expect = &c["expect"];
        let mut r = regen();
        let doc = open(&mut r, doc_of(&c["doc"]));
        let before = rebuild(&mut r, &doc);
        let after = rebuild(&mut r, &edited(&doc, &c["edits"]));
        clean(name, &after);
        close(name, volume(&r, &after), expect["volume"].as_f64().unwrap());
        let t = after.body.as_ref().unwrap().topo(r.kernel()).unwrap();
        assert_eq!(t.faces.len() as u64, expect["faces"].as_u64().unwrap(), "{name}");
        // Its new faces are named for what they are, as many as before the edit.
        for (fid, role) in expect["role"].as_object().unwrap() {
            let role = role.as_str().unwrap();
            assert!(with_role(&after, fid, role) > 0, "{name}: no {fid}/{role} face");
            assert_eq!(with_role(&after, fid, role), with_role(&before, fid, role), "{name}");
        }
        // A later feature on a new face follows it.
        for (fid, p) in expect["point"].as_object().into_iter().flatten() {
            for i in 0..3 {
                close(&format!("{name} {fid}[{i}]"), after.points[fid.as_str()][i], p[i].as_f64().unwrap());
            }
        }
        if let Some(want) = expect["radii"].as_array() {
            let mut radii: Vec<f64> = t.faces.iter().filter_map(|f| if let Surface::Cylinder { radius, .. } = f.surface { Some(radius) } else { None }).collect();
            radii.sort_by(f64::total_cmp);
            assert_eq!(radii.len(), want.len(), "{name}");
            radii.iter().zip(want).for_each(|(g, w)| close(name, *g, w.as_f64().unwrap()));
        }
    }
}

// ---------------------------------------------------------------- documents built here

fn sketch(id: &str, pts: &[[f64; 2]]) -> Value {
    let mut points = json!({ "origin": { "id": "origin", "x": 0, "y": 0 } });
    let mut entities = json!({});
    for (i, p) in pts.iter().enumerate() {
        let (a, b) = (format!("{id}_p{i}"), format!("{id}_p{}", (i + 1) % pts.len()));
        points[&a] = json!({ "id": a, "x": p[0], "y": p[1] });
        let l = format!("{id}_l{i}");
        entities[&l] = json!({ "id": l, "type": "line", "p1": a, "p2": b });
    }
    json!({ "id": id, "name": id, "type": "sketch", "plane": { "kind": "std", "plane": "front" },
        "sketch": { "points": points, "entities": entities, "relations": {}, "dimensions": {}, "nextDim": 1 } })
}

fn boss(id: &str, sketch: &str, depth: f64) -> Value {
    json!({ "id": id, "name": id, "type": "extrude", "cut": false, "sketchId": sketch, "reverse": false, "merge": true, "end1": { "type": "blind", "depth": depth } })
}

fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> [[f64; 2]; 4] {
    [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
}

/// A box from (-20, 0, 0) to (20, 30, 20) and more features.
fn part(more: Vec<Value>) -> PartDocument {
    let mut fs = vec![sketch("s", &rect(-20.0, 0.0, 20.0, 30.0)), boss("b", "s", 20.0)];
    fs.extend(more);
    of(fs)
}

fn of(fs: Vec<Value>) -> PartDocument {
    doc_of(&json!({ "format": "opencad-part", "version": 1, "name": "t", "units": "MMGS", "features": fs, "rollback": null }))
}

fn plane(center: [f64; 3], normal: [f64; 3], area: f64) -> Value {
    json!({ "surface": "PLANE", "center": center, "normal": normal, "area": area })
}

fn line(a: [f64; 3], b: [f64; 3]) -> Value {
    let length = (0..3).map(|i| (b[i] - a[i]) * (b[i] - a[i])).sum::<f64>().sqrt();
    let mid = [0, 1, 2].map(|i| (a[i] + b[i]) / 2.0);
    json!({ "curve": "LINE", "mid": mid, "a": a, "b": b, "length": length })
}

fn right() -> Value {
    plane([20.0, 15.0, 10.0], [1.0, 0.0, 0.0], 600.0)
}

fn top() -> Value {
    plane([0.0, 15.0, 20.0], [0.0, 0.0, 1.0], 1200.0)
}

fn mirrored(seeds: &[&str]) -> Value {
    json!({ "id": "m", "name": "m", "type": "mirror", "seeds": seeds, "plane": { "kind": "plane", "plane": { "kind": "std", "plane": "right" } } })
}

fn built(doc: &PartDocument) -> (Regenerator<OcctKernel>, Rebuild<Body>) {
    let mut r = regen();
    let b = rebuild(&mut r, doc);
    (r, b)
}

/// A seed and its mirror image each take `removed` off the box.
fn mirrors(what: &str, seed: Value, removed: f64) {
    let id = seed["id"].as_str().unwrap().to_string();
    let (r, b) = built(&part(vec![seed, mirrored(&[&id])]));
    clean(what, &b);
    close(what, volume(&r, &b), 24000.0 - 2.0 * removed);
}

#[test]
fn seeds_of_a_mirror() {
    let q = 1.0 - PI / 4.0;
    mirrors("face fillet", json!({ "id": "x", "name": "x", "type": "fillet", "filletType": "face", "radius": 5, "edges": [], "faces": [], "set1": [right()], "set2": [top()] }), 25.0 * q * 30.0);
    mirrors("face chamfer", json!({ "id": "x", "name": "x", "type": "chamfer", "chamferType": "faceFace", "distance": 3, "distance2": 6, "edges": [], "set1": [right()], "set2": [top()] }), 9.0 * 30.0);
    // Three distances: the mirrored corner has them on the mirrored edges.
    mirrors("vertex chamfer", json!({ "id": "x", "name": "x", "type": "chamfer", "chamferType": "vertex", "distance": 3, "distance2": 4, "distance3": 5, "edges": [], "vertex": { "p": [20, 30, 20] } }), 10.0);
    mirrors("offset face", json!({ "id": "x", "name": "x", "type": "chamfer", "chamferType": "offsetFace", "distance": 3, "edges": [line([20.0, 0.0, 20.0], [20.0, 30.0, 20.0])] }), 4.5 * 30.0);
    mirrors("two radii", json!({ "id": "x", "name": "x", "type": "fillet", "radius": 1, "radii": [3, 5], "faces": [], "edges": [line([20.0, 0.0, 0.0], [20.0, 0.0, 20.0]), line([20.0, 30.0, 0.0], [20.0, 30.0, 20.0])] }), 34.0 * q * 20.0);
}

#[test]
fn radii_along_an_edge_keep_their_ends_in_a_mirror() {
    // 2 at the front to 6 at the back, seen from either end of the edge; the image is the
    // same shape (to the tolerance of a surface OCCT approximates).
    let seed = |a: [f64; 3], b: [f64; 3], r: Value| json!({ "id": "x", "name": "x", "type": "fillet", "radius": 1, "faces": [], "edges": [line(a, b)], "variable": [r] });
    let (f, k) = ([20.0, 0.0, 20.0], [20.0, 30.0, 20.0]);
    let forward = seed(f, k, json!({ "start": 2, "end": 6, "points": [[0.25, 5]] }));
    let backward = seed(k, f, json!({ "start": 6, "end": 2, "points": [[0.75, 5]] }));
    let (r, one) = built(&part(vec![forward.clone()]));
    let removed = 24000.0 - volume(&r, &one);
    let (r, other) = built(&part(vec![backward]));
    close("the same from the other end", 24000.0 - volume(&r, &other), removed);
    // The front has the small end.
    let t = one.body.as_ref().unwrap().topo(r.kernel()).unwrap();
    let front = t.faces.iter().find(|f| f.normal[1] < -0.9).unwrap();
    let q = 1.0 - PI / 4.0;
    assert!((front.area - (800.0 - 4.0 * q)).abs() < 1e-3, "{}", front.area);
    let (r, both) = built(&part(vec![forward, mirrored(&["x"])]));
    clean("mirror", &both);
    let two = 24000.0 - volume(&r, &both);
    assert!((two - 2.0 * removed).abs() < 2e-3 * removed, "{two}, one {removed}");
    let t = both.body.as_ref().unwrap().topo(r.kernel()).unwrap();
    let front = t.faces.iter().find(|f| f.normal[1] < -0.9).unwrap();
    assert!((front.area - (800.0 - 8.0 * q)).abs() < 1e-3, "{}", front.area);
}

#[test]
fn a_full_round_patterns_with_its_rib() {
    // Ribs 6 thick on the box, rounded; three of them.
    let mut rib = boss("r", "t", 35.0);
    rib["merge"] = json!(true);
    let round = json!({ "id": "x", "name": "x", "type": "fillet", "filletType": "fullRound", "radius": 0, "edges": [], "faces": [],
        "set1": [plane([0.0, 2.0, 27.5], [0.0, -1.0, 0.0], 600.0)], "center": [plane([0.0, 5.0, 35.0], [0.0, 0.0, 1.0], 240.0)], "set2": [plane([0.0, 8.0, 27.5], [0.0, 1.0, 0.0], 600.0)] });
    let dir = json!({ "kind": "edge", "sig": line([20.0, 0.0, 0.0], [20.0, 30.0, 0.0]) });
    let pattern = json!({ "id": "p", "name": "p", "type": "linearPattern", "seeds": ["r", "x"], "dir1": { "ref": dir, "reverse": false, "spacing": 9, "count": 3 } });
    let (r, b) = built(&part(vec![sketch("t", &rect(-20.0, 2.0, 20.0, 8.0)), rib, round, pattern]));
    clean("ribs", &b);
    close("ribs", volume(&r, &b), 24000.0 + 3.0 * 40.0 * (90.0 - 18.0 + 4.5 * PI));
}

#[test]
fn what_cannot_be_built_says_why() {
    let fails = |f: Value, want: &str| {
        let (_, b) = built(&part(vec![f]));
        let e = error(&b);
        assert!(e.contains(want), "{e:?}, want {want:?}");
        // The part goes on as it was.
        assert_eq!(b.body.unwrap().names.faces.len(), 6);
    };
    fails(json!({ "id": "x", "name": "x", "type": "fillet", "filletType": "face", "radius": 3, "edges": [], "faces": [], "set1": [right()] }), "Select faces for face set 2");
    fails(json!({ "id": "x", "name": "x", "type": "fillet", "filletType": "fullRound", "radius": 0, "edges": [], "faces": [], "set1": [right()], "set2": [top()] }), "center face set");
    fails(json!({ "id": "x", "name": "x", "type": "chamfer", "chamferType": "vertex", "distance": 25, "edges": [], "vertex": { "p": [20, 30, 20] } }), "longer than its edge");
    fails(json!({ "id": "x", "name": "x", "type": "chamfer", "chamferType": "vertex", "distance": 25, "edges": [] }), "Select a vertex");
    fails(json!({ "id": "x", "name": "x", "type": "shell", "thickness": 2, "faces": [top()], "outward": false, "thicknesses": [{ "face": top(), "thickness": 4 }] }), "cannot also have its own thickness");
    // A face to remove that no longer exists: an error, not a shell that is closed.
    fails(json!({ "id": "x", "name": "x", "type": "shell", "thickness": 2, "outward": false, "faces": [{ "surface": "SPHERE", "center": [500, 0, 0], "normal": [1, 0, 0], "area": 1, "name": ["gone/side/x"] }] }), "Missing reference: faces to remove");
    // A face set that no longer exists.
    fails(json!({ "id": "x", "name": "x", "type": "fillet", "filletType": "face", "radius": 3, "edges": [], "faces": [], "set1": [{ "surface": "SPHERE", "center": [500, 0, 0], "normal": [1, 0, 0], "area": 1, "name": ["gone/side/x"] }], "set2": [top()] }), "Missing reference: face set 1");
}
