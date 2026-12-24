//! Drawings on the engine thread (OVERHAUL_PLAN H2a): open, compute views, save.
//!
//! A drawing's model is read the way an assembly reads a component: the drawing is built as
//! a one-instance assembly of it ([`model_assembly`]), so the file is found by the
//! assembly's path search, a part shares the regeneration cache (and the parts of an open
//! assembly), and an assembly's occurrences come with their placements (H2b). A view is the
//! exact hidden-line removal of the model's bodies (`Kernel::hidden_lines`) seen along the
//! direction `src/drawing/orient.ts` computed; the reply carries each piece's class,
//! visibility, model entity, analytic curve and polyline, in model millimetres on the view's
//! plane (the webview scales and places them on the sheet).
use crate::asm::{Overlay, Overrides};
use crate::engine::{BytesReply, Reply};
use crate::pack::Packer;
use oc_asm::locate::{locate, normalize, relative};
use oc_asm::evaluate::{kernel_transform, placed_box};
use oc_asm::{Assembler, Options};
use oc_doc::container::Container;
use oc_doc::{AssemblyDocument, Component, DrawingDocument, Id, Instance, Transform};
use oc_kernel::{Curve2, EdgeClass, HlrItem, HlrSource, HlrView, Kernel, P3};
use oc_kernel_occt::OcctKernel;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn dir_of(path: Option<&Path>) -> PathBuf {
    path.and_then(Path::parent).map(Path::to_path_buf).unwrap_or_default()
}

/// A view to compute: the model it shows and the direction it looks from (towards the
/// viewer) with the sheet's x axis, in model coordinates.
#[derive(Clone, Debug, Deserialize)]
pub struct ViewReq {
    pub id: String,
    pub model: String,
    pub dir: P3,
    pub x: P3,
}

/// Reads an `.ocdrw` file: its document, migrated, as JSON.
pub fn open(path: &Path) -> Reply {
    let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let c = Container::from_bytes(&bytes).map_err(err)?;
    let loaded = oc_doc::load_drawing(c.document().map_err(err)?).map_err(err)?;
    Ok(json!({ "doc": loaded.doc, "sourceVersion": loaded.source_version, "path": path }))
}

/// The one-instance assembly that reads model `m` (fixed at the origin).
pub fn model_assembly(d: &DrawingDocument, m: &Component) -> AssemblyDocument {
    let mut a = AssemblyDocument::new(d.name.clone(), d.units);
    a.components.push_back(m.clone());
    a.instances.push_back(Instance {
        id: Id::new("drawing"),
        component: m.id.clone(),
        name: format!("{}<1>", m.id),
        fixed: true,
        transform: Transform::IDENTITY,
        suppressed: None,
        hidden: None,
        color: None,
        display: None,
        transparent: None,
        config: None,
    });
    a
}

/// One view's pieces, packed: per piece its kind (`class | visible << 2 | source << 3`, class
/// 0 sharp, 1 smooth (tangent), 2 sewn (seam), 3 silhouette; source 0 none, 1 edge, 2 face),
/// the model entity's index, its curve (six numbers: 0 and the ends of a line, 1 and the
/// centre, radius, start and end angles of a counter-clockwise arc, 2 for any other curve)
/// and its polyline (`ends[i]` is where piece i's points end).
fn pack_view(p: &mut Packer, id: &str, h: &oc_kernel::Hlr) -> Value {
    let n = h.edges.len();
    let (mut kind, mut src, mut item, mut curve, mut ends, mut pts) = (Vec::with_capacity(n), Vec::with_capacity(n), Vec::with_capacity(n), Vec::with_capacity(6 * n), Vec::with_capacity(n), vec![]);
    for e in &h.edges {
        let class = match e.class {
            EdgeClass::Sharp => 0,
            EdgeClass::Smooth => 1,
            EdgeClass::Sewn => 2,
            EdgeClass::Outline => 3,
        };
        let (s, index) = match e.source {
            HlrSource::None => (0, 0),
            HlrSource::Edge(x) => (1, x.0),
            HlrSource::Face(x) => (2, x.0),
        };
        kind.push(class | (e.visible as u32) << 2 | s << 3);
        src.push(index);
        item.push(e.item as u32);
        curve.extend_from_slice(&match e.curve {
            Curve2::Line { a, b } => [0.0, a[0], a[1], b[0], b[1], 0.0],
            Curve2::Arc { center, radius, start, end } => [1.0, center[0], center[1], radius, start, end],
            Curve2::Other => [2.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        });
        for q in &e.points {
            pts.extend_from_slice(q);
        }
        ends.push((pts.len() / 2) as u32);
    }
    let length: f64 = h.edges.iter().map(|e| e.length).sum();
    json!({
        "id": id,
        "n": n,
        "bounds": h.bounds(),
        "length": length,
        "kind": p.u32(&kind),
        "src": p.u32(&src),
        "item": p.u32(&item),
        "ends": p.u32(&ends),
        "curve": p.f64(&curve),
        "pts": p.f64(&pts),
    })
}

/// Computes `views` of drawing `doc` (its file is `path`, or none yet). Models are found
/// from the drawing's folder; `overrides` are documents open with unsaved edits. A view
/// whose model is missing or has no body carries an `error` and no pieces.
pub fn views(a: &mut Assembler<OcctKernel>, doc: &DrawingDocument, path: Option<&Path>, views: &[ViewReq], quality: f64, overrides: &Overrides) -> BytesReply {
    let t0 = Instant::now();
    let store = Overlay::new(overrides);
    let opts = Options { quality, lightweight: false, search: vec![] };
    let dir = dir_of(path);
    // Each model read once: its bodies with their placements, or why there are none.
    let mut models: HashMap<String, Result<Vec<(oc_kernel_occt::Body, Transform)>, String>> = HashMap::new();
    let mut found = serde_json::Map::new();
    for v in views {
        if models.contains_key(&v.model) {
            continue;
        }
        let r = (|| {
            let m = doc.model(&v.model).ok_or_else(|| format!("the drawing has no model {}", v.model))?;
            let b = a.build(&model_assembly(doc, m), &dir, &store, &opts);
            let c = b.components.first().ok_or("the model was not read")?;
            if let Some(e) = &c.error {
                return Err(e.clone());
            }
            let mut errors = vec![];
            if let Some(p) = c.part.as_ref().and_then(|h| a.parts.get(h)) {
                errors.extend(p.live.iter().flat_map(|l| l.errors.iter().map(|(id, e)| json!({ "id": id, "message": e }))));
            }
            found.insert(v.model.clone(), json!({ "path": c.path, "warning": c.warning, "errors": errors }));
            let mut bodies = vec![];
            for o in &b.occurrences {
                if o.hidden || !a.resolve(&o.part, quality) {
                    continue;
                }
                let Some(s) = a.parts.get(&o.part).and_then(|p| p.live.as_ref()).and_then(|l| l.shape.clone()) else { continue };
                bodies.push((s.body.clone(), o.world));
            }
            if bodies.is_empty() {
                return Err("the model has no solid body".to_string());
            }
            Ok(bodies)
        })();
        models.insert(v.model.clone(), r);
    }
    let k = a.regen.kernel();
    let mut p = Packer::default();
    let mut out = vec![];
    for v in views {
        let r = models[&v.model].as_ref().map_err(Clone::clone).and_then(|bodies| {
            // Chord height a ten-thousandth of the model's size (a 100 mm part: 0.01 mm).
            let mut lo = [f64::INFINITY; 3];
            let mut hi = [f64::NEG_INFINITY; 3];
            for (b, t) in bodies {
                let bb = placed_box(&k.bounding_box(b).map_err(|e| e.to_string())?, t);
                for i in 0..3 {
                    lo[i] = lo[i].min(bb.min[i]);
                    hi[i] = hi[i].max(bb.max[i]);
                }
            }
            let diag = (0..3).map(|i| (hi[i] - lo[i]).powi(2)).sum::<f64>().sqrt().max(1e-3);
            let items: Vec<HlrItem<'_, _>> = bodies.iter().map(|(b, t)| HlrItem { body: b, placement: kernel_transform(t) }).collect();
            let view = HlrView { origin: [0.0; 3], dir: v.dir, x: v.x, exact: true, deflection: diag * 1e-4, angular: 0.05 };
            k.hidden_lines(&items, &view).map_err(|e| e.to_string())
        });
        out.push(match r {
            Ok(h) => pack_view(&mut p, &v.id, &h),
            Err(e) => json!({ "id": v.id, "error": e, "n": 0 }),
        });
    }
    let head = json!({ "views": out, "models": found, "timeMs": t0.elapsed().as_secs_f64() * 1e3 });
    Ok(p.finish(&head))
}

/// Writes `doc` to `path`, the model paths made relative to the new folder (absolute ones
/// kept as the fallback). `from` is where the document was (its relative paths start
/// there; none for a new drawing). Returns the document as saved.
pub fn save(doc: &DrawingDocument, path: &Path, from: Option<&Path>, overrides: &Overrides) -> Reply {
    let issues = doc.validate();
    if !issues.is_empty() {
        return Err(format!("the drawing is not valid: {}", issues.join("; ")));
    }
    let mut doc = doc.clone();
    let dir = dir_of(Some(path));
    let store = Overlay::new(overrides);
    let src = dir_of(from);
    for m in doc.models.iter_mut() {
        let Some((found, _)) = locate(&store, &src, &m.path, m.abs_path.as_deref(), &[], &[]) else { continue };
        let abs = normalize(&found);
        m.path = relative(&abs, &normalize(&dir)).unwrap_or_else(|| abs.to_string_lossy().into_owned());
        m.abs_path = Some(abs.to_string_lossy().into_owned());
    }
    let text = oc_doc::save_drawing(&doc).map_err(|e| e.0)?;
    let mut c = Container::new();
    c.insert(oc_doc::container::DOCUMENT_ENTRY, text.into_bytes());
    let bytes = c.to_bytes();
    if let Some(d) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
        std::fs::create_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?;
    }
    let tmp = path.with_extension("ocdrw.tmp");
    std::fs::write(&tmp, &bytes).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(json!({ "doc": doc, "bytes": bytes.len() }))
}
