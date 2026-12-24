//! View caches (OVERHAUL_PLAN H2b): the results of hidden-line removal, kept in memory and
//! in the `.ocdrw` container, and how they are found out of date.
//!
//! A drawing's model is known by the files its build read ([`Dep`]: each file's content, and
//! each path where a file was looked for and not found). [`Model::key`] is a hash of their
//! contents, the configuration and the engine build; a view's key adds its direction
//! ([`view_key`]). So a saved drawing opens with its views without regenerating anything
//! when no file changed, and a view is recomputed exactly when a file under it did: a part
//! saved again unchanged, or open with unsaved edits undone, keeps its views.
//!
//! In the container: `cache/hlr/manifest.json` and one `cache/hlr/<key>.och` per view. Like
//! an assembly's caches (G3d) they are used only by the engine build that wrote them.
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use oc_asm::cache::Engine;
use oc_asm::locate::{normalize, relative, Store};
use oc_doc::container::{content_hash, Container};
use oc_kernel::{Curve2, EdgeClass, Hlr, HlrSource, P3};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Changes when hidden lines or their layout do.
const FORMAT: u32 = 1;
const MAGIC: &[u8; 4] = b"OCHV";
const MANIFEST: &str = "cache/hlr/manifest.json";
/// Results kept in memory (all open drawings together).
const BUDGET: usize = 256 << 20;

fn view_entry(key: &str) -> String {
    format!("cache/hlr/{key}.och")
}

/// A file a model's build read, or looked for in vain (`hash` none).
#[derive(Clone, Debug, PartialEq)]
pub struct Dep {
    pub path: PathBuf,
    pub hash: Option<String>,
}

/// A model as last built: what it was built from and what the webview is told of it.
#[derive(Clone, Debug, PartialEq)]
pub struct Model {
    pub key: String,
    pub deps: Vec<Dep>,
    pub info: Value,
}

/// A view's pieces as sent (`pack_view` in `drawing.rs`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Flat {
    pub kind: Vec<u32>,
    pub src: Vec<u32>,
    pub item: Vec<u32>,
    pub ends: Vec<u32>,
    pub curve: Vec<f64>,
    pub pts: Vec<f64>,
    pub bounds: Option<[f64; 4]>,
    pub length: f64,
}

impl Flat {
    /// Per piece: `class | visible << 2 | source << 3` (class 0 sharp, 1 smooth (tangent),
    /// 2 sewn (seam), 3 silhouette; source 0 none, 1 edge, 2 face), the model entity's
    /// index, its curve (six numbers: 0 and the ends of a line, 1 and the centre, radius,
    /// start and end angles of a counter-clockwise arc, 2 for any other curve) and its
    /// polyline (`ends[i]` is where piece i's points end).
    pub fn new(h: &Hlr) -> Flat {
        let mut f = Flat { bounds: h.bounds(), length: h.edges.iter().map(|e| e.length).sum(), ..Flat::default() };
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
            f.kind.push(class | (e.visible as u32) << 2 | s << 3);
            f.src.push(index);
            f.item.push(e.item as u32);
            f.curve.extend_from_slice(&match e.curve {
                Curve2::Line { a, b } => [0.0, a[0], a[1], b[0], b[1], 0.0],
                Curve2::Arc { center, radius, start, end } => [1.0, center[0], center[1], radius, start, end],
                Curve2::Other => [2.0, 0.0, 0.0, 0.0, 0.0, 0.0],
            });
            for q in &e.points {
                f.pts.extend_from_slice(q);
            }
            f.ends.push((f.pts.len() / 2) as u32);
        }
        f
    }

    fn bytes(&self) -> usize {
        4 * (self.kind.len() + self.src.len() + self.item.len() + self.ends.len()) + 8 * (self.curve.len() + self.pts.len()) + 64
    }

    /// `OCHV`, format, pieces, points, whether there is a box, the box, the total length,
    /// then the arrays (little endian).
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.bytes());
        out.extend_from_slice(MAGIC);
        for v in [FORMAT, self.kind.len() as u32, (self.pts.len() / 2) as u32, self.bounds.is_some() as u32] {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for v in self.bounds.unwrap_or_default().iter().chain([&self.length]) {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for a in [&self.kind, &self.src, &self.item, &self.ends] {
            a.iter().for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
        }
        for a in [&self.curve, &self.pts] {
            a.iter().for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
        }
        out
    }

    /// `None` when `b` is not such an entry (another format, cut off).
    pub fn decode(b: &[u8]) -> Option<Flat> {
        let u32s = |at: usize, n: usize| -> Option<Vec<u32>> { Some(b.get(at..at.checked_add(n.checked_mul(4)?)?)?.chunks_exact(4).map(|c| u32::from_le_bytes(c.try_into().expect("4 bytes"))).collect()) };
        let f64s = |at: usize, n: usize| -> Option<Vec<f64>> { Some(b.get(at..at.checked_add(n.checked_mul(8)?)?)?.chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().expect("8 bytes"))).collect()) };
        if b.get(..4)? != MAGIC {
            return None;
        }
        let head = u32s(4, 4)?;
        let (n, points) = (head[1] as usize, head[2] as usize);
        // A piece takes 64 bytes and a point 16: counts beyond that are damage, and would
        // overflow the sizes below where `usize` has 32 bits.
        if n > b.len() / 64 || points > b.len() / 16 {
            return None;
        }
        let nums = f64s(20, 5)?;
        let mut at = 60;
        let mut ints = || {
            let v = u32s(at, n);
            at += 4 * n;
            v
        };
        let (kind, src, item, ends) = (ints()?, ints()?, ints()?, ints()?);
        let curve = f64s(at, 6 * n)?;
        let pts = f64s(at + 48 * n, 2 * points)?;
        if head[0] != FORMAT || b.len() != at + 48 * n + 16 * points || ends.last().copied().unwrap_or(0) as usize != points || ends.windows(2).any(|w| w[0] > w[1]) {
            return None;
        }
        let bounds = (head[3] != 0).then(|| [nums[0], nums[1], nums[2], nums[3]]);
        Some(Flat { kind, src, item, ends, curve, pts, bounds, length: nums[4] })
    }
}

/// A store that notes what is read from it.
pub struct Recorder<'a> {
    inner: &'a dyn Store,
    seen: RefCell<BTreeMap<PathBuf, Option<Vec<u8>>>>,
}

impl<'a> Recorder<'a> {
    pub fn new(inner: &'a dyn Store) -> Self {
        Recorder { inner, seen: RefCell::default() }
    }

    fn deps(self, hashes: &mut Hashes) -> Vec<Dep> {
        self.seen.into_inner().into_iter().map(|(path, b)| Dep { hash: b.map(|b| hashes.of(&path, &b)), path }).collect()
    }
}

impl Store for Recorder<'_> {
    fn read(&self, path: &Path) -> Option<Vec<u8>> {
        let b = self.inner.read(path);
        self.seen.borrow_mut().insert(normalize(path), b.clone());
        b
    }

    fn exists(&self, path: &Path) -> bool {
        let e = self.inner.exists(path);
        if !e {
            self.seen.borrow_mut().entry(normalize(path)).or_insert(None);
        }
        e
    }
}

/// Contents of files as the views depend on them: a part's document and an assembly's
/// `document.json`, canonical, so writing the same document again (or its caches) changes
/// nothing. Remembered by the bytes.
#[derive(Default)]
pub struct Hashes(HashMap<String, String>);

impl Hashes {
    pub fn of(&mut self, path: &Path, bytes: &[u8]) -> String {
        let raw = content_hash(&[bytes]);
        if let Some(h) = self.0.get(&raw) {
            return h.clone();
        }
        let asm = path.extension().is_some_and(|x| x.eq_ignore_ascii_case("ocasm"));
        let text = if asm { Container::from_bytes(bytes).ok().and_then(|c| c.document().map(str::to_string).ok()) } else { std::str::from_utf8(bytes).ok().map(str::to_string) };
        let h = text.and_then(|t| oc_doc::canonicalize_json(&t).ok()).map_or_else(|| raw.clone(), |t| content_hash(&[t.as_bytes()]));
        if self.0.len() > 1 << 16 {
            self.0.clear();
        }
        self.0.insert(raw, h.clone());
        h
    }
}

/// The key of a view of the model `model` (its [`Model::key`]).
pub fn view_key(model: &str, dir: &P3, x: &P3) -> String {
    let bits: Vec<u8> = dir.iter().chain(x).flat_map(|v| (v + 0.0).to_bits().to_le_bytes()).collect();
    content_hash(&[model.as_bytes(), &bits])
}

#[derive(Serialize, Deserialize)]
struct StoredDep {
    /// Relative to the drawing's folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rel: Option<String>,
    abs: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hash: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct StoredModel {
    /// The model's own file, among `deps`.
    file: usize,
    config: String,
    key: String,
    deps: Vec<StoredDep>,
    info: Value,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    format: u32,
    engine: Engine,
    models: Vec<StoredModel>,
    views: Vec<String>,
}

/// Models as last built and their views, of every open drawing.
#[derive(Default)]
pub struct ViewCache {
    /// By [`ViewCache::slot`].
    models: HashMap<(String, String), Model>,
    views: HashMap<String, (Arc<Flat>, u64)>,
    clock: u64,
    pub hashes: Hashes,
}

impl ViewCache {
    /// A model by its file and configuration.
    pub fn slot(file: &Path, config: &str) -> (String, String) {
        let p = normalize(file).to_string_lossy().into_owned();
        (if cfg!(windows) { p.to_lowercase() } else { p }, config.to_string())
    }

    pub fn model(&self, slot: &(String, String)) -> Option<&Model> {
        self.models.get(slot)
    }

    /// Whether every file model `slot` was built from is as it was.
    pub fn is_current(&mut self, slot: &(String, String), store: &dyn Store) -> bool {
        let Some(m) = self.models.get(slot) else { return false };
        for d in &m.deps {
            let now = if d.hash.is_some() { store.read(&d.path).map(|b| self.hashes.of(&d.path, &b)) } else { store.exists(&d.path).then(String::new) };
            if now != d.hash {
                return false;
            }
        }
        true
    }

    /// Registers a model built through `seen` from `file`.
    pub fn insert_model(&mut self, slot: (String, String), file: &Path, engine: &Engine, seen: Recorder<'_>, info: Value) -> String {
        let deps = seen.deps(&mut self.hashes);
        let base = file.parent().map(Path::to_path_buf).unwrap_or_default();
        let mut parts: Vec<String> = deps
            .iter()
            .filter_map(|d| Some(format!("{}\n{}", relative(&d.path, &base).unwrap_or_else(|| d.path.to_string_lossy().into_owned()), d.hash.as_ref()?)))
            .collect();
        parts.sort();
        let key = content_hash(&[parts.join("\n").as_bytes(), slot.1.as_bytes(), engine.app.as_bytes(), engine.kernel.as_bytes(), &FORMAT.to_le_bytes()]);
        self.models.insert(slot, Model { key: key.clone(), deps, info });
        key
    }

    pub fn has_view(&self, key: &str) -> bool {
        self.views.contains_key(key)
    }

    pub fn view(&mut self, key: &str) -> Option<Arc<Flat>> {
        self.clock += 1;
        let clock = self.clock;
        self.views.get_mut(key).map(|(f, used)| {
            *used = clock;
            f.clone()
        })
    }

    pub fn insert_view(&mut self, key: String, f: Arc<Flat>) {
        self.clock += 1;
        self.views.insert(key, (f, self.clock));
        let mut total: usize = self.views.values().map(|(f, _)| f.bytes()).sum();
        while total > BUDGET && self.views.len() > 1 {
            let oldest = self.views.iter().min_by_key(|(_, (_, used))| *used).map(|(k, _)| k.clone()).expect("not empty");
            total -= self.views.remove(&oldest).map_or(0, |(f, _)| f.bytes());
        }
    }

    /// Takes over the caches of a drawing opened from folder `dir`, when `engine` wrote
    /// them. A model whose files moved with the drawing is found by their relative paths.
    pub fn read(&mut self, c: &Container, dir: &Path, engine: &Engine, store: &dyn Store) {
        let Some(m) = c.get(MANIFEST).and_then(|b| serde_json::from_slice::<Manifest>(b).ok()) else { return };
        if m.format != FORMAT || m.engine != *engine {
            return;
        }
        for s in m.models {
            let deps: Vec<Dep> = s
                .deps
                .into_iter()
                .map(|d| {
                    let near = d.rel.map(|r| normalize(&dir.join(r)));
                    let path = match near {
                        Some(p) if d.hash.is_none() || store.exists(&p) => p,
                        _ => PathBuf::from(d.abs),
                    };
                    Dep { path, hash: d.hash }
                })
                .collect();
            let Some(file) = deps.get(s.file).map(|d| d.path.clone()) else { continue };
            self.models.entry(Self::slot(&file, &s.config)).or_insert(Model { key: s.key, deps, info: s.info });
        }
        for key in m.views {
            if self.has_view(&key) {
                continue;
            }
            if let Some(f) = c.get(&view_entry(&key)).and_then(Flat::decode) {
                self.insert_view(key, Arc::new(f));
            }
        }
    }

    /// Writes the models in `slots` and the views `keys` into a drawing saved to `dir`.
    pub fn write(&mut self, c: &mut Container, dir: &Path, engine: &Engine, slots: &[(String, String)], keys: &[String]) {
        let mut models = vec![];
        for slot in slots {
            let Some(m) = self.models.get(slot) else { continue };
            let Some(file) = m.deps.iter().position(|d| Self::slot(&d.path, &slot.1) == *slot) else { continue };
            let deps = m.deps.iter().map(|d| StoredDep { rel: relative(&d.path, &normalize(dir)), abs: d.path.to_string_lossy().into_owned(), hash: d.hash.clone() }).collect();
            models.push(StoredModel { file, config: slot.1.clone(), key: m.key.clone(), deps, info: m.info.clone() });
        }
        let mut views: Vec<String> = vec![];
        for key in keys {
            if views.contains(key) {
                continue;
            }
            if let Some(f) = self.view(key) {
                c.insert(view_entry(key), f.encode());
                views.push(key.clone());
            }
        }
        if views.is_empty() {
            return;
        }
        let m = Manifest { format: FORMAT, engine: engine.clone(), models, views };
        c.insert(MANIFEST, serde_json::to_vec(&m).expect("plain data"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use oc_asm::locate::Memory;

    fn flat() -> Flat {
        Flat { kind: vec![12, 9], src: vec![3, 4], item: vec![0, 1], ends: vec![2, 5], curve: (0..12).map(f64::from).collect(), pts: (0..10).map(|x| f64::from(x) * 0.1).collect(), bounds: Some([0.0, 1.0, 2.0, 3.0]), length: 7.5 }
    }

    #[test]
    fn entries_round_trip_and_refuse_damage() {
        let f = flat();
        let b = f.encode();
        assert_eq!(Flat::decode(&b), Some(f));
        assert_eq!(Flat::decode(&Flat::default().encode()), Some(Flat::default()));
        assert_eq!(Flat::decode(&b[..b.len() - 1]), None);
        assert_eq!(Flat::decode(b"OCHV"), None);
        let mut other = b.clone();
        other[4] = 99;
        assert_eq!(Flat::decode(&other), None);
        let mut huge = b;
        huge[8..12].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(Flat::decode(&huge), None);
        huge[8..12].copy_from_slice(&2u32.to_le_bytes());
        huge[12..16].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(Flat::decode(&huge), None);
    }

    #[test]
    fn a_model_is_current_until_a_file_changes_or_appears() {
        let store = |files: &[(&str, &str)]| Memory(files.iter().map(|(p, t)| (PathBuf::from(p), t.as_bytes().to_vec())).collect());
        let engine = Engine { app: "1".into(), kernel: "k".into() };
        let mut c = ViewCache::default();
        let slot = ViewCache::slot(Path::new("/w/a.ocpart"), "Default");
        let build = |c: &mut ViewCache, s: &Memory| {
            let r = Recorder::new(s);
            assert!(!r.exists(Path::new("/w/sub/a.ocpart")));
            r.read(Path::new("/w/a.ocpart"));
            c.insert_model(slot.clone(), Path::new("/w/a.ocpart"), &engine, r, Value::Null)
        };
        let s1 = store(&[("/w/a.ocpart", r#"{"a":1,"b":2}"#)]);
        let key = build(&mut c, &s1);
        assert!(c.is_current(&slot, &s1));
        // The same document written differently.
        assert!(c.is_current(&slot, &store(&[("/w/a.ocpart", "{ \"b\": 2,\n \"a\": 1 }")])));
        let s2 = store(&[("/w/a.ocpart", r#"{"a":2,"b":2}"#)]);
        assert!(!c.is_current(&slot, &s2));
        // A file where one was looked for first.
        assert!(!c.is_current(&slot, &store(&[("/w/a.ocpart", r#"{"a":1,"b":2}"#), ("/w/sub/a.ocpart", "{}")])));
        assert!(!c.is_current(&slot, &store(&[])));
        assert_ne!(build(&mut c, &s2), key);
        assert_eq!(build(&mut c, &s1), key, "changed back: the same key, so the old views serve");
        assert_ne!(view_key(&key, &[0.0, 0.0, 1.0], &[1.0, 0.0, 0.0]), view_key(&key, &[0.0, 1.0, 0.0], &[1.0, 0.0, 0.0]));
        assert_eq!(view_key(&key, &[0.0, -0.0, 1.0], &[1.0, 0.0, 0.0]), view_key(&key, &[0.0, 0.0, 1.0], &[1.0, 0.0, 0.0]));
    }

    #[test]
    fn caches_travel_with_a_moved_drawing_and_need_their_engine() {
        let engine = Engine { app: "1".into(), kernel: "k".into() };
        let files = |root: &str| Memory([(PathBuf::from(format!("{root}/parts/a.ocpart")), b"{\"a\":1}".to_vec())].into());
        let mut c = ViewCache::default();
        let old = files("/old");
        let file = PathBuf::from("/old/parts/a.ocpart");
        let slot = ViewCache::slot(&file, "Default");
        let r = Recorder::new(&old);
        r.read(&file);
        let key = c.insert_model(slot.clone(), &file, &engine, r, serde_json::json!({ "x": 1 }));
        let vk = view_key(&key, &[0.0, 0.0, 1.0], &[1.0, 0.0, 0.0]);
        c.insert_view(vk.clone(), Arc::new(flat()));
        let mut box_ = Container::new();
        c.write(&mut box_, Path::new("/old"), &engine, &[slot], &[vk.clone(), "unknown".into()]);
        let new = files("/new");
        let mut d = ViewCache::default();
        d.read(&box_, Path::new("/new"), &engine, &new);
        let slot = ViewCache::slot(Path::new("/new/parts/a.ocpart"), "Default");
        assert_eq!(d.model(&slot).map(|m| m.key.clone()), Some(key));
        assert!(d.is_current(&slot, &new));
        assert_eq!(d.view(&vk).as_deref(), Some(&flat()));
        let mut e = ViewCache::default();
        e.read(&box_, Path::new("/new"), &Engine { app: "2".into(), kernel: "k".into() }, &new);
        assert!(!e.has_view(&vk));
    }
}
