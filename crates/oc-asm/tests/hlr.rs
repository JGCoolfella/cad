//! Hidden lines of assemblies (OVERHAUL_PLAN H2b): the corpus assemblies' golden
//! (`corpus/drawings/hlr-assemblies.json`, per edge class and visibility the number of pieces
//! and their length, and the view's extent, to six significant figures), and a generated
//! assembly computed in groups (`oc_asm::hlr`) against one kernel call and against what its
//! parts' tessellations hide.
//!
//! Re-record after an intended change:   UPDATE_GOLDEN=1 cargo test -p oc-asm --test hlr
mod common;

use common::*;
use oc_asm::evaluate::kernel_transform;
use oc_asm::hlr::{hidden_lines, plan, view_box, Group, GROUP, SINGLE};
use oc_asm::{Assembler, Built, Memory};
use oc_kernel::{Curve2, EdgeClass, Hlr, HlrItem, HlrSource, HlrView, Kernel, MeshParams, Transform, P3};
use oc_kernel_occt::{Body, OcctKernel};
use serde_json::{json, Map, Value};
use std::collections::HashMap;

/// The drawing's standard orientations (`src/drawing/orient.ts`).
fn views() -> [(&'static str, P3, P3); 4] {
    let (s3, s2) = (1.0 / 3f64.sqrt(), 1.0 / 2f64.sqrt());
    [("front", [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]), ("top", [0.0, 1.0, 0.0], [1.0, 0.0, 0.0]), ("right", [1.0, 0.0, 0.0], [0.0, 0.0, -1.0]), ("isometric", [s3, s3, s3], [s2, 0.0, -s2])]
}

fn view(dir: P3, x: P3) -> HlrView {
    HlrView { origin: [0.0; 3], dir, x, exact: true, deflection: 0.01, angular: 0.05 }
}

/// The distinct bodies of a build and its occurrences.
fn bodies(a: &mut Assembler<OcctKernel>, built: &Built) -> (Vec<Body>, Vec<(usize, Transform)>) {
    let (mut bodies, mut items, mut known) = (vec![], vec![], HashMap::new());
    for o in &built.occurrences {
        assert!(a.resolve(&o.part, 3.0));
        let shape = a.parts[&o.part].live.as_ref().and_then(|l| l.shape.clone()).expect("a body");
        let b = *known.entry(o.part.clone()).or_insert_with(|| {
            bodies.push(shape.body.clone());
            bodies.len() - 1
        });
        items.push((b, kernel_transform(&o.world)));
    }
    (bodies, items)
}

fn sig6(x: f64) -> f64 {
    if x.abs() < 1e-7 { 0.0 } else { format!("{x:.5e}").parse().unwrap() }
}

fn summary(h: &Hlr) -> Value {
    let mut m = Map::new();
    for class in EdgeClass::ALL {
        for visible in [true, false] {
            let es: Vec<_> = h.edges.iter().filter(|e| e.class == class && e.visible == visible).collect();
            if !es.is_empty() {
                m.insert(format!("{} {}", class.name(), if visible { "visible" } else { "hidden" }), json!([es.len(), sig6(es.iter().map(|e| e.length).sum())]));
            }
        }
    }
    m.insert("bounds".into(), json!(h.bounds().map(|b| b.map(sig6))));
    Value::Object(m)
}

/// Equal, numbers within the rounding of six figures.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(v, w)| same(v, w)),
        (Value::Number(x), Value::Number(y)) => {
            let (x, y) = (x.as_f64().unwrap(), y.as_f64().unwrap());
            (x - y).abs() <= 6e-6 * y.abs().max(1e-7)
        }
        _ => a == b,
    }
}

#[test]
fn corpus_assemblies_hidden_lines_match_the_golden() {
    let file = corpus_dir().join("../drawings/hlr-assemblies.json");
    let mut ours = Map::new();
    for name in ASSEMBLIES {
        let (_, mut a, built) = corpus_assembly(name);
        let (b, items) = bodies(&mut a, &built);
        let mut per = Map::new();
        for (v, dir, x) in views() {
            let h = hidden_lines(a.regen.kernel(), &b, &items, &view(dir, x), 0).unwrap();
            // Every piece leads to its occurrence and model entity (H2c names it).
            for e in &h.edges {
                assert!(e.item < items.len() && if e.class == EdgeClass::Outline { matches!(e.source, HlrSource::Face(_)) } else { matches!(e.source, HlrSource::Edge(_)) }, "{name} {v}: {e:?}");
            }
            check(a.regen.kernel(), &b, &items, &view(dir, x), &h, &format!("{name} {v}"));
            per.insert(v.into(), summary(&h));
        }
        ours.insert(name.into(), Value::Object(per));
    }
    let ours = json!({ "format": "opencad-hlr-golden", "version": 1, "assemblies": ours });
    if std::env::var("UPDATE_GOLDEN").is_ok_and(|v| v == "1") {
        std::fs::write(&file, serde_json::to_string_pretty(&ours).unwrap() + "\n").unwrap();
    }
    let want: Value = serde_json::from_str(&std::fs::read_to_string(&file).expect("the golden; record it with UPDATE_GOLDEN=1")).unwrap();
    for (name, views) in ours["assemblies"].as_object().unwrap() {
        for (v, s) in views.as_object().unwrap() {
            assert!(same(s, &want["assemblies"][name][v]), "{name} {v}: {s} vs golden {}", want["assemblies"][name][v]);
        }
    }
}

/// Checks every piece of `h` against the parts' tessellations: at the middle of a visible
/// piece nothing lies in front of its edge, at the middle of a hidden one something does.
/// Pieces nothing can decide (within the tessellation's tolerance of an edge of what covers
/// them, or on a face touching theirs) are left out; returns how many were decided.
fn check(k: &OcctKernel, bodies: &[Body], items: &[(usize, Transform)], v: &HlrView, h: &Hlr, what: &str) -> usize {
    const EPS: f64 = 0.05;
    let y = [v.dir[1] * v.x[2] - v.dir[2] * v.x[1], v.dir[2] * v.x[0] - v.dir[0] * v.x[2], v.dir[0] * v.x[1] - v.dir[1] * v.x[0]];
    let see = |t: &Transform, p: P3| -> P3 {
        let w: P3 = std::array::from_fn(|r| t.m[r][0] * p[0] + t.m[r][1] * p[1] + t.m[r][2] * p[2] + t.m[r][3]);
        [v.x, y, v.dir].map(|a| a[0] * w[0] + a[1] * w[1] + a[2] * w[2])
    };
    let meshes: Vec<_> = bodies.iter().map(|b| k.tessellate(b, &MeshParams { linear: 0.005, angular: 0.05 }).unwrap()).collect();
    let mut tris: Vec<[P3; 3]> = vec![];
    for (b, t) in items {
        for q in &meshes[*b].triangles {
            tris.push(q.map(|i| see(t, meshes[*b].positions[i as usize])));
        }
    }
    let boxes: Vec<[f64; 4]> = tris.iter().map(|t| [0, 1].map(|i| t.iter().map(|p| p[i]).fold(f64::INFINITY, f64::min)).into_iter().chain([0, 1].map(|i| t.iter().map(|p| p[i]).fold(f64::NEG_INFINITY, f64::max))).collect::<Vec<_>>().try_into().unwrap()).collect();
    // Depth of what covers (u, v) nearest to the viewer.
    let front = |u: f64, w: f64| -> Option<f64> {
        let mut best: Option<f64> = None;
        for (t, b) in tris.iter().zip(&boxes) {
            if u < b[0] || w < b[1] || u > b[2] || w > b[3] {
                continue;
            }
            let area = |a: &P3, b: &P3, c: [f64; 2]| (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            let whole = area(&t[0], &t[1], [t[2][0], t[2][1]]);
            if whole.abs() < 1e-9 {
                continue;
            }
            let s = [area(&t[1], &t[2], [u, w]) / whole, area(&t[2], &t[0], [u, w]) / whole, area(&t[0], &t[1], [u, w]) / whole];
            if s.iter().all(|x| *x >= 0.0) {
                let z = s[0] * t[0][2] + s[1] * t[1][2] + s[2] * t[2][2];
                best = Some(best.map_or(z, |b: f64| b.max(z)));
            }
        }
        best
    };
    let mut decided = 0;
    for e in &h.edges {
        // The piece's own depth, from its model edge's polyline (silhouettes have none).
        let (HlrSource::Edge(id), true) = (e.source, e.length > 4.0 * EPS) else { continue };
        let m = match e.curve {
            Curve2::Line { a, b } => [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])],
            _ => e.points[e.points.len() / 2],
        };
        let (b, t) = &items[e.item];
        let line: Vec<P3> = meshes[*b].edges[id.index()].iter().map(|p| see(t, *p)).collect();
        let mut depths = vec![];
        for w in line.windows(2) {
            let d = [w[1][0] - w[0][0], w[1][1] - w[0][1]];
            let l2 = d[0] * d[0] + d[1] * d[1];
            let s = if l2 > 0.0 { (((m[0] - w[0][0]) * d[0] + (m[1] - w[0][1]) * d[1]) / l2).clamp(0.0, 1.0) } else { 0.0 };
            if (w[0][0] + s * d[0] - m[0]).hypot(w[0][1] + s * d[1] - m[1]) < EPS {
                depths.push(w[0][2] + s * (w[1][2] - w[0][2]));
            }
        }
        let (Some(lo), Some(hi)) = (depths.iter().copied().reduce(f64::min), depths.iter().copied().reduce(f64::max)) else { continue };
        if hi - lo > EPS {
            continue; // the edge passes this point at two depths
        }
        let round: Vec<Option<f64>> = [(0.0, 0.0), (EPS, 0.0), (-EPS, 0.0), (0.0, EPS), (0.0, -EPS)].iter().map(|(u, w)| front(m[0] + u, m[1] + w)).collect();
        // Slopes: a face rising from the edge may be higher EPS away, by its slope.
        let covered = round.iter().all(|z| z.is_some_and(|z| z > hi + 20.0 * EPS));
        let free = round.iter().all(|z| z.is_none_or(|z| z < lo - 20.0 * EPS || (z - lo).abs() < 1e-6));
        if covered || free {
            decided += 1;
            assert_eq!(e.visible, free, "{what}: {e:?} at depth {lo}, in front {round:?}");
        }
    }
    decided
}

/// `n` occurrences of the generated scale assembly, spread so that no two overlap.
fn scale(n: usize) -> (Assembler<OcctKernel>, Vec<Body>, Vec<(usize, Transform)>) {
    let (files, mut doc) = oc_asm::scale::generate(20, n);
    for i in doc.instances.iter_mut() {
        // Off the grid's planes too: parts do not lie edge to edge.
        let k = i.id.as_str()[1..].parse::<f64>().unwrap();
        i.transform.position = [k % 5.0 * 62.0, (k / 5.0).floor() % 4.0 * 62.0 + 0.37 * k, (k / 20.0).floor() * 23.0 + 0.11 * k];
    }
    let store = Memory(files.into_iter().map(|(name, text)| (std::path::PathBuf::from("/w").join(name), text.into_bytes())).collect());
    let mut a = assembler();
    let built = a.build(&doc, std::path::Path::new("/w"), &store, &opts(false));
    let (b, items) = bodies(&mut a, &built);
    assert_eq!(items.len(), n);
    (a, b, items)
}

#[test]
fn groups_give_the_same_pieces_as_one_call() {
    let (a, b, items) = scale(60);
    let k = a.regen.kernel();
    for (name, dir, x) in views() {
        let v = view(dir, x);
        let list: Vec<HlrItem<'_, _>> = items.iter().map(|(i, t)| HlrItem { body: &b[*i], placement: *t }).collect();
        let one = k.hidden_lines(&list, &v).unwrap();
        let h = hidden_lines(k, &b, &items, &v, 1).unwrap();
        assert!(same(&summary(&h), &summary(&one)), "{name}: {} vs {}", summary(&h), summary(&one));
        assert!(h.edges.windows(2).all(|w| w[0].item <= w[1].item), "{name}: in the items' order");
        let decided = check(k, &b, &items, &v, &h, name);
        // (Edge-on, most edges pass a point at two depths and are left out.)
        assert!(decided > 300, "{name}: only {decided} of {} pieces decided", h.edges.len());
        // The same bytes whatever the number of threads.
        if oc_asm::parallel::THREADS {
            assert_eq!(hidden_lines(k, &b, &items, &v, 4).unwrap(), h, "{name}: four threads");
        }
    }
}

#[test]
fn a_plan_wants_every_item_once_and_hides_it_by_all_in_front() {
    let (a, b, items) = scale(60);
    let k = a.regen.kernel();
    for (name, dir, x) in views() {
        let v = view(dir, x);
        let boxes: Vec<_> = items.iter().map(|(i, t)| view_box(&k.bounding_box(&b[*i]).unwrap(), t, &v)).collect();
        let groups = plan(&boxes);
        let mut wanted: Vec<usize> = groups.iter().flat_map(|g| g.wanted.clone()).collect();
        wanted.sort_unstable();
        assert_eq!(wanted, (0..items.len()).collect::<Vec<_>>(), "{name}");
        for g in &groups {
            assert!(g.wanted.len() <= GROUP);
            for w in &g.wanted {
                let q = &boxes[*w];
                for (i, o) in boxes.iter().enumerate() {
                    let over = (0..2).all(|c| o.min[c] < q.max[c] && q.min[c] < o.max[c]) && o.max[2] > q.min[2];
                    assert!(!over || g.wanted.contains(&i) || g.hiding.contains(&i), "{name}: {i} may hide {w}");
                }
            }
        }
        // Few enough items are one call.
        assert_eq!(plan(&boxes[..SINGLE]), [Group { wanted: (0..SINGLE).collect(), hiding: vec![] }]);
    }
    assert!(plan(&[]).is_empty());
}
