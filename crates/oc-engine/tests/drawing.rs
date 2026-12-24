//! Drawings through the engine's commands (OVERHAUL_PLAN H2a): views of a part by hidden-line
//! removal, saving with relative model paths, reopening, a missing model; assemblies, the
//! saved view caches and views that follow a changed model (H2b).
mod common;

use common::*;
use serde_json::{json, Value};
use std::path::PathBuf;

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("oc-engine-drawing-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A drawing of `part` (an absolute path while the drawing is new) with Standard 3 View in
/// first angle: front, top below it, left to its right.
fn drawing(part: &str) -> Value {
    json!({
        "format": "opencad-drawing", "version": 2, "name": "Draw1", "units": "MMGS",
        "models": [{ "id": "m1", "kind": "part", "path": part, "absPath": part, "config": "Default" }],
        "sheets": [{
            "id": "s1", "name": "Sheet1", "size": { "name": "A3", "width": 420, "height": 297 }, "scale": [1, 1], "projection": "first", "format": "iso-a",
            "views": [
                { "id": "v1", "name": "Drawing View1", "type": "model", "model": "m1", "orientation": "front", "at": [140, 180] },
                { "id": "v2", "name": "Drawing View2", "type": "projected", "parent": "v1", "side": "below", "at": [140, 90] },
                { "id": "v3", "name": "Drawing View3", "type": "projected", "parent": "v1", "side": "right", "at": [260, 180] }
            ]
        }]
    })
}

/// The three views' directions as `src/drawing/orient.ts` gives them (first angle: below the
/// front view is the top view, to its right the left view).
fn reqs() -> Value {
    json!([
        { "id": "v1", "model": "m1", "dir": [0, 0, 1], "x": [1, 0, 0] },
        { "id": "v2", "model": "m1", "dir": [0, 1, 0], "x": [1, 0, 0] },
        { "id": "v3", "model": "m1", "dir": [-1, 0, 0], "x": [0, 0, 1] }
    ])
}

fn u32s(b: &[u8], a: &Value) -> Vec<u32> {
    let (at, n) = (a["$b"].as_u64().unwrap() as usize, a["n"].as_u64().unwrap() as usize);
    let s = arrays(b);
    (0..n).map(|k| u32::from_le_bytes(s[at + 4 * k..at + 4 * k + 4].try_into().unwrap())).collect()
}

fn f64s(b: &[u8], a: &Value) -> Vec<f64> {
    let (at, n) = (a["$b"].as_u64().unwrap() as usize, a["n"].as_u64().unwrap() as usize);
    let s = arrays(b);
    (0..n).map(|k| f64::from_le_bytes(s[at + 8 * k..at + 8 * k + 8].try_into().unwrap())).collect()
}

#[test]
fn views_of_a_part_save_and_reopen() {
    let dir = temp("views");
    let part = dir.join("parts").join("block-hole.ocpart");
    std::fs::create_dir_all(part.parent().unwrap()).unwrap();
    std::fs::copy(corpus().join("block-hole.ocpart"), &part).unwrap();
    let abs = part.to_string_lossy().replace('\\', "/");
    let doc = drawing(&abs);
    let mut e = engine();

    let b = bytes(&mut e, "drw_views", json!({ "doc": doc, "path": null, "views": reqs(), "quality": 3 }));
    let h = header(&b);
    let views = h["views"].as_array().unwrap();
    assert_eq!(views.len(), 3);
    // As the HLR golden has them (`corpus/drawings/hlr.json`): the front view of block-hole is
    // its 20 × 10 outline, every piece sourced.
    let front = &views[0];
    assert!(front.get("error").is_none(), "{front}");
    assert_eq!(front["bounds"], json!([0.0, 0.0, 20.0, 10.0]));
    let n = front["n"].as_u64().unwrap() as usize;
    let kind = u32s(&b, &front["kind"]);
    assert_eq!(kind.len(), n);
    assert!(kind.iter().all(|k| k >> 3 == 1), "sharp pieces come from model edges");
    assert_eq!(kind.iter().filter(|k| *k & 4 != 0).count(), 5, "visible pieces: the outline and the hole's rim");
    let ends = u32s(&b, &front["ends"]);
    let pts = f64s(&b, &front["pts"]);
    assert_eq!(*ends.last().unwrap() as usize * 2, pts.len());
    assert_eq!(f64s(&b, &front["curve"]).len(), 6 * n);
    // The top view (looking down y) spans x and -z; the left view z and y.
    assert_eq!(views[1]["bounds"], json!([0.0, -5.0, 20.0, 0.0]));
    assert_eq!(views[2]["bounds"], json!([0.0, 0.0, 5.0, 10.0]));
    assert_eq!(h["models"]["m1"]["errors"], json!([]));

    // Saved next to the part's folder: the model path becomes relative.
    let file = dir.join("Draw1.ocdrw");
    let saved = json(&mut e, "drw_save", json!({ "doc": doc, "path": file.to_string_lossy(), "from": null }));
    assert_eq!(saved["doc"]["models"][0]["path"], "parts/block-hole.ocpart");
    let opened = json(&mut e, "drw_open", json!({ "path": file.to_string_lossy() }));
    assert_eq!(opened["doc"], saved["doc"]);
    assert_eq!(opened["sourceVersion"], 2);

    // Moved with its part: found by the relative path though the absolute one is gone.
    let moved = temp("moved");
    std::fs::create_dir_all(moved.join("parts")).unwrap();
    std::fs::copy(&part, moved.join("parts/block-hole.ocpart")).unwrap();
    std::fs::copy(&file, moved.join("Draw1.ocdrw")).unwrap();
    std::fs::remove_dir_all(&dir).unwrap();
    let file = moved.join("Draw1.ocdrw");
    let reopened = json(&mut e, "drw_open", json!({ "path": file.to_string_lossy() }));
    let b = bytes(&mut e, "drw_views", json!({ "doc": reopened["doc"], "path": file.to_string_lossy(), "views": reqs(), "quality": 3 }));
    let h = header(&b);
    assert_eq!(h["views"][0]["bounds"], json!([0.0, 0.0, 20.0, 10.0]), "{h}");

    // The part gone: every view says so, and the drawing still opens.
    std::fs::remove_file(moved.join("parts/block-hole.ocpart")).unwrap();
    let mut doc = reopened["doc"].clone();
    doc["models"][0]["absPath"] = Value::Null;
    let b = bytes(&mut e, "drw_views", json!({ "doc": doc, "path": file.to_string_lossy(), "views": reqs(), "quality": 3 }));
    let h = header(&b);
    for v in h["views"].as_array().unwrap() {
        assert!(v["error"].as_str().is_some_and(|m| !m.is_empty()), "{v}");
        assert_eq!(v["n"], 0);
    }
    let _ = std::fs::remove_dir_all(&moved);
}

#[test]
fn invalid_drawings_are_refused() {
    let dir = temp("invalid");
    let mut doc = drawing("nowhere.ocpart");
    doc["sheets"][0]["views"][1]["parent"] = json!("v9");
    let mut e = engine();
    let r = oc_engine::request::request(&mut e, "drw_save", json!({ "doc": doc, "path": dir.join("x.ocdrw").to_string_lossy() }));
    assert!(r.is_err_and(|m| m.contains("projected from v9")));
    assert!(!dir.join("x.ocdrw").exists());
    let r = oc_engine::request::request(&mut e, "drw_open", json!({ "path": dir.join("none.ocdrw").to_string_lossy() }));
    assert!(r.is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

fn write_part(path: &std::path::Path, from: &str, edit: impl Fn(&mut Value)) {
    let mut d: Value = serde_json::from_str(&std::fs::read_to_string(corpus().join(from)).unwrap()).unwrap();
    edit(&mut d);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, serde_json::to_string_pretty(&d).unwrap()).unwrap();
}

/// The first boss's depth.
fn deepen(d: &mut Value, depth: f64) {
    let f = d["features"].as_array_mut().unwrap().iter_mut().find(|f| f["type"] == "extrude").unwrap();
    f["end1"]["depth"] = json!(depth);
}

fn text(p: &std::path::Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

#[test]
fn views_come_from_the_cache_until_the_part_changes() {
    let dir = temp("cache");
    let part = dir.join("parts/block.ocpart");
    write_part(&part, "block-hole.ocpart", |_| {});
    let doc = drawing(&text(&part));
    let mut e = engine();
    let ask = |e: &mut oc_engine::engine::Engine, doc: &Value, file: Option<&str>, views: Value, extra: Value| {
        let mut a = json!({ "doc": doc, "path": file, "views": views, "quality": 3 });
        a.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        header(&bytes(e, "drw_views", a))
    };
    let h = ask(&mut e, &doc, None, reqs(), json!({}));
    assert_eq!(h["computed"], 3);
    assert_eq!(h["models"]["m1"]["configs"], json!(["Default"]));
    assert_eq!(h["models"]["m1"]["box"], json!([[0.0, 0.0, 0.0], [20.0, 10.0, 5.0]]));
    let regenerated = e.asm.regenerations;

    // The webview names what it shows: confirmed, nothing sent.
    let mut have = reqs();
    for (r, v) in have.as_array_mut().unwrap().iter_mut().zip(h["views"].as_array().unwrap()) {
        r["have"] = v["key"].clone();
    }
    let h2 = ask(&mut e, &doc, None, have.clone(), json!({}));
    assert_eq!(h2["computed"], 0);
    assert!(h2["views"].as_array().unwrap().iter().all(|v| v["same"] == true), "{h2}");

    // Saved with its views; another engine (a restart) opens it without regenerating.
    let file = text(&dir.join("Draw1.ocdrw"));
    let saved = json(&mut e, "drw_save", json!({ "doc": doc, "path": file, "from": null, "views": reqs() }));
    let mut e2 = engine();
    let opened = json(&mut e2, "drw_open", json!({ "path": file }));
    assert_eq!(opened["doc"], saved["doc"]);
    let b = bytes(&mut e2, "drw_views", json!({ "doc": opened["doc"], "path": file, "views": reqs(), "quality": 3 }));
    let h3 = header(&b);
    assert_eq!((&h3["computed"], e2.asm.regenerations), (&json!(0), 0), "{h3}");
    let first = bytes(&mut e, "drw_views", json!({ "doc": opened["doc"], "path": file, "views": reqs(), "quality": 3 }));
    assert_eq!(arrays(&b), arrays(&first), "the saved views are the computed ones");
    // A new direction needs the model.
    let iso = json!([{ "id": "v9", "model": "m1", "dir": [0, 0, -1], "x": [-1, 0, 0] }]);
    assert_eq!(ask(&mut e2, &opened["doc"], Some(&file), iso, json!({}))["computed"], 1);

    // The part changed on disk: without automatic update the old views, marked; with it new ones.
    write_part(&part, "block-hole.ocpart", |d| deepen(d, 8.0));
    let mut e3 = engine();
    json(&mut e3, "drw_open", json!({ "path": file }));
    let old = ask(&mut e3, &opened["doc"], Some(&file), reqs(), json!({ "update": false }));
    assert_eq!((&old["models"]["m1"]["outdated"], &old["views"][2]["bounds"]), (&json!(true), &json!([0.0, 0.0, 5.0, 10.0])));
    let new = ask(&mut e3, &opened["doc"], Some(&file), have.clone(), json!({}));
    assert_eq!((&new["models"]["m1"]["outdated"], &new["views"][2]["bounds"]), (&json!(false), &json!([0.0, 0.0, 8.0, 10.0])));
    assert_eq!(new["computed"], 3);
    // Open with unsaved edits: the views follow them, and come back when they are undone.
    let mut d: Value = serde_json::from_str(&std::fs::read_to_string(&part).unwrap()).unwrap();
    deepen(&mut d, 6.0);
    let edited = json!({ "overrides": { text(&part): d.to_string() } });
    assert_eq!(ask(&mut e3, &opened["doc"], Some(&file), reqs(), edited)["views"][2]["bounds"], json!([0.0, 0.0, 6.0, 10.0]));
    write_part(&part, "block-hole.ocpart", |_| {});
    let back = ask(&mut e3, &opened["doc"], Some(&file), have, json!({}));
    assert!(back["computed"] == 0 && back["views"][0]["same"] == true, "{back}");
    assert_eq!(regenerated, e.asm.regenerations);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn an_assembly_is_a_model() {
    let dir = temp("asm");
    for f in ["hinge.ocasm", "arm.ocpart", "pin.ocpart", "plate.ocpart", "bracket-pins.ocasm"] {
        std::fs::copy(corpus().join("assemblies").join(f), dir.join(f)).unwrap();
    }
    let asm = text(&dir.join("hinge.ocasm"));
    let mut doc = drawing(&asm);
    doc["models"][0]["kind"] = json!("assembly");
    let mut e = engine();
    let req = json!({ "doc": doc, "path": null, "views": reqs(), "quality": 3 });
    let b = bytes(&mut e, "drw_views", req.clone());
    let h = header(&b);
    let items = h["models"]["m1"]["items"].as_array().unwrap();
    assert!(items.len() >= 2, "{h}");
    let front = &h["views"][0];
    assert!(front.get("error").is_none() && front["n"].as_u64().unwrap() > 10, "{front}");
    // Every piece names its component.
    assert!(u32s(&b, &front["item"]).iter().all(|i| (*i as usize) < items.len()));
    // A component's part changes: the views follow.
    let part = std::fs::read_dir(&dir).unwrap().map(|x| x.unwrap().path()).find(|p| p.ends_with("arm.ocpart")).unwrap();
    let mut d: Value = serde_json::from_str(&std::fs::read_to_string(&part).unwrap()).unwrap();
    deepen(&mut d, 9.0);
    std::fs::write(&part, d.to_string()).unwrap();
    let h2 = header(&bytes(&mut e, "drw_views", req.clone()));
    assert_ne!(h2["models"]["m1"]["key"], h["models"]["m1"]["key"]);
    assert_eq!(h2["computed"], 3);
    // A component missing: the rest is shown and the model says what is not.
    std::fs::remove_file(&part).unwrap();
    let h3 = header(&bytes(&mut e, "drw_views", req));
    assert!(h3["models"]["m1"]["errors"].as_array().unwrap().iter().any(|e| e["message"].as_str().unwrap().contains("arm.ocpart")), "{h3}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// With tabs (M1) an assembly is open beside the drawing, and the ids of both may meet: its
/// components stay lightweight whatever the drawing builds.
#[test]
fn a_drawing_leaves_the_open_assembly_as_it_was() {
    let path = corpus().join("assemblies").join("hinge.ocasm").to_string_lossy().to_string();
    let mut e = engine();
    let asm = json(&mut e, "asm_open", json!({ "session": 1, "path": path }))["doc"].clone();
    let light = |e: &mut oc_engine::engine::Engine| {
        let h = header(&bytes(e, "asm_build", json!({ "session": 1, "doc": asm, "path": path, "lightweight": true, "quality": 3, "overrides": {}, "base": null })));
        let parts: Vec<bool> = h["parts"].as_object().unwrap().values().map(|p| p["lightweight"].as_bool().unwrap()).collect();
        (parts, h["regenerated"].clone())
    };
    let before = light(&mut e);
    assert!(before.0.len() == 3 && before.0.iter().all(|l| *l), "{before:?}");
    // The drawing's model has the id of the assembly's arm, and is another part.
    let id = &asm["components"][1]["id"];
    let mut doc = drawing(&text(&corpus().join("block-hole.ocpart")));
    doc["models"][0]["id"] = id.clone();
    doc["sheets"][0]["views"][0]["model"] = id.clone();
    let mut views = reqs();
    views.as_array_mut().unwrap().iter_mut().for_each(|v| v["model"] = id.clone());
    let h = header(&bytes(&mut e, "drw_views", json!({ "doc": doc, "path": null, "views": views, "quality": 3 })));
    assert!(h["views"].as_array().unwrap().iter().all(|v| v.get("error").is_none()), "{h}");
    assert_eq!(light(&mut e), before);
}
