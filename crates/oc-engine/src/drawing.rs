//! Drawings on the engine thread (OVERHAUL_PLAN H2a): open, compute views, save.
//!
//! A drawing's model is read the way an assembly reads a component: the drawing is built as
//! a one-instance assembly of it ([`model_assembly`]), so the file is found by the
//! assembly's path search, a part shares the regeneration cache (and the parts of an open
//! assembly), and an assembly's occurrences come with their placements (H2b). A view is the
//! exact hidden-line removal of the model's bodies (`Kernel::hidden_lines`) seen along the
//! direction `src/drawing/orient.ts` computed; the reply carries each piece's class,
//! visibility, model entity, analytic curve and polyline, in model millimetres on the view's
//! plane (the webview scales and places them on the sheet). A large assembly's hidden lines
//! are computed in groups on several threads (`oc_asm::hlr`), and results are kept in
//! memory and in the drawing's file until a file under the model changes ([`cache`]).
pub mod cache;

use cache::{view_key, Flat, Recorder, ViewCache};
use crate::asm::{Overlay, Overrides};
use crate::engine::{BytesReply, Reply};
use crate::pack::Packer;
use oc_asm::locate::{locate, normalize, relative, Store};
use oc_asm::evaluate::{kernel_transform, placed_box};
use oc_asm::{Assembler, Options};
use oc_doc::container::Container;
use oc_doc::{AssemblyDocument, Component, ComponentKind, DrawingDocument, Id, Instance, Transform};
use oc_kernel::{HlrView, Kernel, Transform as KernelTransform, P3};
use oc_kernel_occt::{Body, OcctKernel};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

/// Distinct bodies, and per occurrence its body and placement.
type Geometry = (Vec<Body>, Vec<(usize, KernelTransform)>);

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
    /// The key of the result the webview shows (`key` of an earlier reply).
    #[serde(default)]
    pub have: Option<String>,
}

/// Reads an `.ocdrw` file: its document, migrated, as JSON; its views go into `cache`.
pub fn open(a: &Assembler<OcctKernel>, cache: &mut ViewCache, path: &Path, overrides: &Overrides) -> Reply {
    let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let c = Container::from_bytes(&bytes).map_err(err)?;
    let loaded = oc_doc::load_drawing(c.document().map_err(err)?).map_err(err)?;
    cache.read(&c, &dir_of(Some(path)), &a.engine(), &Overlay::new(overrides));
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

/// One view's pieces, packed (their layout: [`Flat::new`]).
fn pack_view(p: &mut Packer, id: &str, key: &str, f: &Flat) -> Value {
    json!({
        "id": id,
        "key": key,
        "n": f.kind.len(),
        "bounds": f.bounds,
        "length": f.length,
        "kind": p.u32(&f.kind),
        "src": p.u32(&f.src),
        "item": p.u32(&f.item),
        "ends": p.u32(&f.ends),
        "curve": p.f64(&f.curve),
        "pts": p.f64(&f.pts),
    })
}

/// A model read for a views request.
struct Loaded {
    key: String,
    /// Computed from files that changed since (automatic view update is off).
    outdated: bool,
    /// Its bodies, distinct, and where each occurrence places one of them; none when every
    /// view asked for is known.
    geometry: Option<Geometry>,
}

/// Builds model `m` of `doc`: what the webview is told of it, its bodies and placements.
/// Hidden and suppressed components are left out.
fn build_model(a: &mut Assembler<OcctKernel>, doc: &DrawingDocument, m: &Component, dir: &Path, store: &dyn Store, quality: f64) -> Result<(Value, Geometry), String> {
    let opts = Options { quality, lightweight: false, search: vec![] };
    let b = a.build(&model_assembly(doc, m), dir, store, &opts);
    let c = b.components.first().ok_or("the model was not read")?;
    if let Some(e) = &c.error {
        return Err(e.clone());
    }
    let mut errors: Vec<Value> = b.nested.iter().map(|e| json!({ "id": null, "message": e })).collect();
    let (mut bodies, mut items, mut paths, mut parts): (Vec<Body>, _, Vec<String>, Vec<&str>) = (vec![], vec![], vec![], vec![]);
    let mut known: HashMap<&str, Option<usize>> = HashMap::new();
    for o in b.occurrences.iter().filter(|o| !o.hidden) {
        let at = match known.get(o.part.as_str()) {
            Some(x) => *x,
            None => {
                let live = if a.resolve(&o.part, quality) { a.parts.get(&o.part).and_then(|p| p.live.as_ref()) } else { None };
                errors.extend(live.iter().flat_map(|l| l.errors.iter().map(|(id, e)| json!({ "id": id, "message": e }))));
                let x = live.and_then(|l| l.shape.clone()).map(|s| {
                    bodies.push(s.body.clone());
                    parts.push(&o.part);
                    bodies.len() - 1
                });
                known.insert(&o.part, x);
                x
            }
        };
        let Some(at) = at else { continue };
        items.push((at, kernel_transform(&o.world)));
        // Without the instance that holds the model itself.
        paths.push(o.path.iter().skip(1).map(|i| i.as_str()).collect::<Vec<_>>().join("/"));
    }
    if bodies.is_empty() {
        return Err(if m.kind == ComponentKind::Part { "the model has no solid body" } else { "the assembly shows no solid body" }.to_string());
    }
    let (mut min, mut max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    let k = a.regen.kernel();
    let boxes = bodies.iter().map(|b| k.bounding_box(b)).collect::<Result<Vec<_>, _>>().map_err(err)?;
    for o in b.occurrences.iter().filter(|o| !o.hidden) {
        let Some(Some(i)) = known.get(o.part.as_str()) else { continue };
        let x = placed_box(&boxes[*i], &o.world);
        min = std::array::from_fn(|i| min[i].min(x.min[i]));
        max = std::array::from_fn(|i| max[i].max(x.max[i]));
    }
    let info = json!({
        "warning": c.warning,
        "errors": errors,
        "configs": c.configs,
        "box": [min, max],
        // Per item of the pieces: its instance path in an assembly (H2c finds the model
        // entity behind a piece by it), none for a part.
        "items": if m.kind == ComponentKind::Assembly { json!(paths) } else { Value::Null },
    });
    Ok((info, (bodies, items)))
}

/// Computes `views` of drawing `doc` (its file is `path`, or none yet). Models are found
/// from the drawing's folder; `overrides` are documents open with unsaved edits. A view
/// whose model is missing or has no body carries an `error` and no pieces.
///
/// Views of models whose files are as they were come from `cache` without building the
/// model; one the webview has already (`have`) is only confirmed (`same`). Without `update`
/// (automatic view update off) known views are answered though a file changed, and their
/// model is reported `outdated`.
#[allow(clippy::too_many_arguments)]
pub fn views(a: &mut Assembler<OcctKernel>, cache: &mut ViewCache, doc: &DrawingDocument, path: Option<&Path>, views: &[ViewReq], quality: f64, overrides: &Overrides, update: bool) -> BytesReply {
    let t0 = Instant::now();
    let store = Overlay::new(overrides);
    let dir = dir_of(path);
    let engine = a.engine();
    // Each model read once.
    let mut models: HashMap<&str, Result<Loaded, String>> = HashMap::new();
    let mut found = serde_json::Map::new();
    for v in views {
        if models.contains_key(v.model.as_str()) {
            continue;
        }
        let r = (|| {
            let m = doc.model(&v.model).ok_or_else(|| format!("the drawing has no model {}", v.model))?;
            let (file, _) = locate(&store, &dir, &m.path, m.abs_path.as_deref(), &[], &[]).ok_or_else(|| format!("{} was not found", m.path))?;
            let slot = ViewCache::slot(&file, &m.config);
            let all = |cache: &ViewCache, key: &str| views.iter().filter(|w| w.model == v.model).all(|w| cache.has_view(&view_key(key, &w.dir, &w.x)));
            let current = cache.is_current(&slot, &store);
            let known = cache.model(&slot).filter(|m| (current || !update) && all(cache, &m.key)).map(|m| m.key.clone());
            let r = match known {
                Some(key) => Loaded { key, outdated: !current, geometry: None },
                None => {
                    let seen = Recorder::new(&store);
                    // The model belongs to no open assembly: the one in front keeps its file's
                    // caches to itself, and is not told that a component of its strayed (M1).
                    let mut own = oc_asm::Cache::default();
                    a.swap_cache(&mut own);
                    let built = build_model(a, doc, m, &dir, &seen, quality);
                    a.swap_cache(&mut own);
                    let (info, geometry) = built?;
                    let key = cache.insert_model(slot.clone(), &file, &engine, seen, info);
                    Loaded { key, outdated: false, geometry: Some(geometry) }
                }
            };
            let mut info = cache.model(&slot).map(|m| m.info.clone()).unwrap_or_default();
            info["path"] = json!(file);
            info["key"] = json!(r.key);
            info["outdated"] = json!(r.outdated);
            found.insert(v.model.clone(), info);
            Ok(r)
        })();
        models.insert(&v.model, r);
    }
    let k = a.regen.kernel();
    let mut p = Packer::default();
    let mut out = vec![];
    let mut computed = 0;
    for v in views {
        let r = models[v.model.as_str()].as_ref().map_err(Clone::clone).and_then(|m| {
            let key = view_key(&m.key, &v.dir, &v.x);
            if v.have.as_ref() == Some(&key) {
                return Ok((key, None));
            }
            if let Some(f) = cache.view(&key) {
                return Ok((key, Some(f)));
            }
            let (bodies, items) = m.geometry.as_ref().ok_or("the view was dropped from the cache")?;
            // Chord height a ten-thousandth of the model's size (a 100 mm part: 0.01 mm).
            let b: [[f64; 3]; 2] = serde_json::from_value(found[&v.model]["box"].clone()).map_err(err)?;
            let diag = (0..3).map(|i| (b[1][i] - b[0][i]).powi(2)).sum::<f64>().sqrt().max(1e-3);
            let view = HlrView { origin: [0.0; 3], dir: v.dir, x: v.x, exact: true, deflection: diag * 1e-4, angular: 0.05 };
            let h = oc_asm::hlr::hidden_lines(k, bodies, items, &view, 0).map_err(err)?;
            computed += 1;
            let f = Arc::new(Flat::new(&h));
            cache.insert_view(key.clone(), f.clone());
            Ok((key, Some(f)))
        });
        out.push(match r {
            Ok((key, Some(f))) => pack_view(&mut p, &v.id, &key, &f),
            Ok((key, None)) => json!({ "id": v.id, "key": key, "same": true }),
            Err(e) => json!({ "id": v.id, "error": e, "n": 0 }),
        });
    }
    let head = json!({ "views": out, "models": found, "computed": computed, "timeMs": t0.elapsed().as_secs_f64() * 1e3 });
    Ok(p.finish(&head))
}

/// Writes `doc` to `path`, the model paths made relative to the new folder (absolute ones
/// kept as the fallback). `from` is where the document was (its relative paths start
/// there; none for a new drawing). The known results of `views` are saved with it, so it
/// opens without computing them. Returns the document as saved.
pub fn save(a: &Assembler<OcctKernel>, cache: &mut ViewCache, doc: &DrawingDocument, path: &Path, from: Option<&Path>, views: &[ViewReq], overrides: &Overrides) -> Reply {
    let issues = doc.validate();
    if !issues.is_empty() {
        return Err(format!("the drawing is not valid: {}", issues.join("; ")));
    }
    let mut doc = doc.clone();
    let dir = dir_of(Some(path));
    let store = Overlay::new(overrides);
    let src = dir_of(from);
    let (mut slots, mut keys) = (vec![], vec![]);
    for m in doc.models.iter_mut() {
        let Some((found, _)) = locate(&store, &src, &m.path, m.abs_path.as_deref(), &[], &[]) else { continue };
        let abs = normalize(&found);
        let slot = ViewCache::slot(&abs, &m.config);
        if let Some(key) = cache.model(&slot).map(|m| m.key.clone()) {
            keys.extend(views.iter().filter(|v| m.id == *v.model.as_str()).map(|v| view_key(&key, &v.dir, &v.x)));
            slots.push(slot);
        }
        m.path = relative(&abs, &normalize(&dir)).unwrap_or_else(|| abs.to_string_lossy().into_owned());
        m.abs_path = Some(abs.to_string_lossy().into_owned());
    }
    let text = oc_doc::save_drawing(&doc).map_err(|e| e.0)?;
    let mut c = Container::new();
    c.insert(oc_doc::container::DOCUMENT_ENTRY, text.into_bytes());
    cache.write(&mut c, &dir, &a.engine(), &slots, &keys);
    let bytes = c.to_bytes();
    if let Some(d) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
        std::fs::create_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?;
    }
    let tmp = path.with_extension("ocdrw.tmp");
    std::fs::write(&tmp, &bytes).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(json!({ "doc": doc, "bytes": bytes.len() }))
}
