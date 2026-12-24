//! Drawings through the engine's commands (OVERHAUL_PLAN H2a): views of a part by hidden-line
//! removal, saving with relative model paths, reopening, a missing model.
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
        "format": "opencad-drawing", "version": 1, "name": "Draw1", "units": "MMGS",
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
    assert_eq!(opened["sourceVersion"], 1);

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
