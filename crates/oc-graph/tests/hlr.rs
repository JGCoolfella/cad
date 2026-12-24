//! Hidden lines of every corpus part (OVERHAUL_PLAN H2a): each part's final body seen from
//! the front, top, right and isometric views, as a drawing's views see it. Per edge class
//! and visibility, the number of edges and their total length; and the view's extent.
//! Golden: `corpus/drawings/hlr.json`, compared to six significant figures.
//!
//! Re-record after an intended change:   UPDATE_GOLDEN=1 cargo test -p oc-graph --test hlr
mod common;

use common::*;
use oc_kernel::{EdgeClass, Hlr, HlrItem, HlrSource, HlrView, Kernel, Transform};
use serde_json::{json, Map, Value};

/// The drawing's standard orientations (`src/drawing/orient.ts`): the view direction
/// (towards the viewer) and the sheet's x axis, in model space.
fn views() -> [(&'static str, [f64; 3], [f64; 3]); 4] {
    let (s3, s2) = (1.0 / 3f64.sqrt(), 1.0 / 2f64.sqrt());
    [
        ("front", [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]),
        ("top", [0.0, 1.0, 0.0], [1.0, 0.0, 0.0]),
        ("right", [1.0, 0.0, 0.0], [0.0, 0.0, -1.0]),
        ("isometric", [s3, s3, s3], [s2, 0.0, -s2]),
    ]
}

fn summary(h: &Hlr) -> Value {
    let mut m = Map::new();
    for class in EdgeClass::ALL {
        for visible in [true, false] {
            let es: Vec<_> = h.edges.iter().filter(|e| e.class == class && e.visible == visible).collect();
            if es.is_empty() {
                continue;
            }
            let len: f64 = es.iter().map(|e| e.length).sum();
            m.insert(format!("{} {}", class.name(), if visible { "visible" } else { "hidden" }), json!([es.len(), sig6(len)]));
        }
    }
    m.insert("bounds".into(), json!(h.bounds().map(|b| b.map(sig6))));
    Value::Object(m)
}

fn record() -> bool {
    std::env::var("UPDATE_GOLDEN").is_ok_and(|v| v == "1")
}

#[test]
fn corpus_hidden_lines_match_the_golden() {
    let file = corpus_dir().join("drawings/hlr.json");
    let mut ours = Map::new();
    let mut slowest = (0.0, String::new());
    for part in PARTS {
        let doc = load(part);
        let mut r = regen();
        let reb = rebuild(&mut r, &doc);
        let body = &reb.body.as_ref().unwrap_or_else(|| panic!("{part}: no body")).body;
        let k = r.kernel();
        let bb = k.bounding_box(body).unwrap();
        let diag = (0..3).map(|i| (bb.max[i] - bb.min[i]).powi(2)).sum::<f64>().sqrt();
        let mut per = Map::new();
        for (name, dir, x) in views() {
            let v = HlrView { origin: [0.0; 3], dir, x, exact: true, deflection: diag * 1e-4, angular: 0.05 };
            let t = std::time::Instant::now();
            let h = k.hidden_lines(&[HlrItem { body, placement: Transform::IDENTITY }], &v).unwrap_or_else(|e| panic!("{part} {name}: {e:?}"));
            let ms = t.elapsed().as_secs_f64() * 1e3;
            eprintln!("{part:>18} {name:<9} {:>5} edges {ms:>8.1} ms", h.edges.len());
            if ms > slowest.0 {
                slowest = (ms, format!("{part} {name}"));
            }
            // Every piece leads back to the model: edges to their edge, silhouettes to their
            // face (what a dimension or a selection on the sheet names, H2c).
            for e in &h.edges {
                let ok = match e.class {
                    EdgeClass::Outline => matches!(e.source, HlrSource::Face(_)),
                    _ => matches!(e.source, HlrSource::Edge(_)),
                };
                assert!(ok, "{part} {name}: {e:?} has no model source of its kind");
            }
            per.insert(name.into(), summary(&h));
        }
        ours.insert(part.into(), Value::Object(per));
    }
    eprintln!("slowest: {} ({:.1} ms)", slowest.1, slowest.0);
    let ours = json!({ "format": "opencad-hlr-golden", "version": 1, "parts": ours });
    if record() {
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, serde_json::to_string_pretty(&ours).unwrap() + "\n").unwrap();
        return;
    }
    let want: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap_or_else(|_| panic!("{} is missing; record it with UPDATE_GOLDEN=1", file.display()))).unwrap();
    let (mut diffs, mut boundary) = (vec![], 0);
    compare("hlr", &ours, &want, &mut diffs, &mut boundary);
    // Every recorded key is compared; a class that appears only in ours is a difference too.
    for (part, views) in ours["parts"].as_object().unwrap() {
        for (view, s) in views.as_object().unwrap() {
            for k in s.as_object().unwrap().keys() {
                if want["parts"][part][view].get(k).is_none() {
                    diffs.push(format!("hlr.parts.{part}.{view}.{k}: not in the golden ({})", s[k]));
                }
            }
        }
    }
    assert!(diffs.is_empty(), "{} differences:\n{}", diffs.len(), diffs.join("\n"));
}

/// Every piece of one view, for looking into a difference:
/// `HLR_PART=holes HLR_VIEW=top cargo test -p oc-graph --test hlr dump -- --ignored --nocapture`
#[test]
#[ignore]
fn dump() {
    let part = std::env::var("HLR_PART").unwrap();
    let view = std::env::var("HLR_VIEW").unwrap();
    let doc = load(&part);
    let mut r = regen();
    let reb = rebuild(&mut r, &doc);
    let body = &reb.body.as_ref().unwrap().body;
    let k = r.kernel();
    let t = k.topology(body).unwrap();
    let (_, dir, x) = views().into_iter().find(|v| v.0 == view).unwrap();
    let h = k.hidden_lines(&[HlrItem { body, placement: Transform::IDENTITY }], &HlrView { origin: [0.0; 3], dir, x, exact: true, deflection: 0.01, angular: 0.05 }).unwrap();
    for e in &h.edges {
        let src = match e.source {
            HlrSource::Edge(id) => format!("edge {:?} {:?}", t.edges[id.index()].curve, t.edges[id.index()].mid),
            HlrSource::Face(id) => format!("face {:?}", t.faces[id.index()].surface),
            HlrSource::None => "none".into(),
        };
        eprintln!("{:?} {} {:.4} {:?} <- {}", e.class, e.visible, e.length, e.curve, src);
    }
}
