//! The engine thread: owns the OCCT kernel and the `oc-graph` regenerator (neither is
//! `Send`), serves the requests `src/kernel/client.ts` sent to the WebAssembly worker, and
//! hands display meshes to the renderer through the [`MeshStore`].
//!
//! Every request carries the feature list, as the worker protocol does; the regenerator's
//! cache makes repeated lists cheap.
use crate::asm::{self, AsmState};
use crate::bodymesh;
use crate::measure::{self, Entity, Located, MeasureOptions, MeasureRef};
use crate::pack::Packer;
use oc_doc::{EdgeSig, FaceSig, Feature, RefSlot};
use oc_asm::Assembler;
use oc_doc::AssemblyDocument;
use oc_graph::{CancelToken, Shape};
use oc_kernel::{v3, BooleanOp, Curve, EdgeId, Kernel, MeshParams, Topology, P3};
use oc_kernel_occt::{Body, OcctKernel};
use oc_mesh::{MeshOptions, RenderMesh};
use oc_naming::{resolve, Live, Rules};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// Display meshes made by the engine, by handle, until the renderer drops them.
#[derive(Default)]
pub struct MeshStore {
    pub meshes: Mutex<HashMap<u32, Arc<RenderMesh>>>,
    next: AtomicU32,
}

impl MeshStore {
    pub fn add(&self, m: RenderMesh) -> u32 {
        self.add_arc(Arc::new(m))
    }

    /// Adds a shared mesh (an assembly part drawn by every one of its occurrences).
    pub fn add_arc(&self, m: Arc<RenderMesh>) -> u32 {
        let h = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        self.meshes.lock().expect("mesh store").insert(h, m);
        h
    }
}

pub type Reply = Result<Value, String>;
pub type BytesReply = Result<Vec<u8>, String>;

#[derive(Deserialize, Clone, Copy, Debug)]
pub struct Frame {
    pub origin: P3,
    pub x: P3,
    pub y: P3,
    pub normal: P3,
}

pub enum Job {
    /// `config`: the part's active configuration (G1e); its results are kept in the cache
    /// for when it is activated again (`Regenerator::pin`).
    Rebuild { features: Vec<Arc<Feature>>, preview: Option<Arc<Feature>>, quality: f64, config: Option<String>, reply: Sender<BytesReply> },
    Export { features: Vec<Arc<Feature>>, format: String, quality: f64, reply: Sender<BytesReply> },
    MassProps { features: Vec<Arc<Feature>>, opts: Box<crate::mass::MassOptions>, reply: Sender<Reply> },
    Measure { features: Vec<Arc<Feature>>, refs: Vec<MeasureRef>, opts: Box<MeasureOptions>, reply: Sender<Reply> },
    Convert { features: Vec<Arc<Feature>>, frame: Frame, edges: Vec<EdgeSig>, faces: Vec<FaceSig>, reply: Sender<Reply> },
    ClearCache,
    /// `job` for the open document `session` (M1): assemblies keep their last build, the
    /// record of what the webview was told and their file's caches per session.
    In { session: u32, job: Box<Job> },
    /// The document of `session` was closed: what only it used is let go.
    Close { session: u32 },
    AsmOpen { path: PathBuf, reply: Sender<Reply> },
    AsmBuild { doc: Box<AssemblyDocument>, path: Option<PathBuf>, lightweight: bool, quality: f64, overrides: asm::Overrides, keep: bool, base: Option<u64>, reply: Sender<BytesReply> },
    AsmDrag { instance: String, grab: P3, target: P3, lever: f64, reply: Sender<Reply> },
    AsmPlace { instance: String, to: oc_doc::Transform, reply: Sender<Reply> },
    AsmEntity { part: String, kind: String, index: u32, quality: f64, reply: Sender<Reply> },
    AsmRef { path: Vec<oc_doc::Id>, entity: Box<oc_doc::MateEntity>, quality: f64, reply: Sender<Reply> },
    AsmMass { quality: f64, opts: Box<crate::mass::MassOptions>, reply: Sender<Reply> },
    AsmInterference { opts: oc_asm::InterferenceOptions, quality: f64, reply: Sender<Reply> },
    AsmMeasure { refs: Vec<MeasureRef>, opts: Box<MeasureOptions>, quality: f64, reply: Sender<Reply> },
    AsmSave { doc: Box<AssemblyDocument>, path: PathBuf, from: Option<PathBuf>, quality: f64, overrides: asm::Overrides, reply: Sender<Reply> },
    DrwOpen { path: PathBuf, overrides: asm::Overrides, reply: Sender<Reply> },
    DrwViews { doc: Box<oc_doc::DrawingDocument>, path: Option<PathBuf>, views: Vec<crate::drawing::ViewReq>, quality: f64, overrides: asm::Overrides, update: bool, reply: Sender<BytesReply> },
    DrwSave { doc: Box<oc_doc::DrawingDocument>, path: PathBuf, from: Option<PathBuf>, views: Vec<crate::drawing::ViewReq>, overrides: asm::Overrides, reply: Sender<Reply> },
}

/// The argument that makes this program a geometry host (G3b).
pub const GEOMETRY_HOST: &str = "--geometry-host";

impl Job {
    /// The job's name (the stuck-state dump of the app's check runs).
    pub fn name(&self) -> &'static str {
        match self {
            Job::Rebuild { .. } => "Rebuild",
            Job::Export { .. } => "Export",
            Job::MassProps { .. } => "MassProps",
            Job::Measure { .. } => "Measure",
            Job::Convert { .. } => "Convert",
            Job::ClearCache => "ClearCache",
            Job::In { job, .. } => job.name(),
            Job::Close { .. } => "Close",
            Job::AsmOpen { .. } => "AsmOpen",
            Job::AsmBuild { .. } => "AsmBuild",
            Job::AsmDrag { .. } => "AsmDrag",
            Job::AsmPlace { .. } => "AsmPlace",
            Job::AsmEntity { .. } => "AsmEntity",
            Job::AsmRef { .. } => "AsmRef",
            Job::AsmMass { .. } => "AsmMass",
            Job::AsmInterference { .. } => "AsmInterference",
            Job::AsmMeasure { .. } => "AsmMeasure",
            Job::AsmSave { .. } => "AsmSave",
            Job::DrwOpen { .. } => "DrwOpen",
            Job::DrwViews { .. } => "DrwViews",
            Job::DrwSave { .. } => "DrwSave",
        }
    }
}

/// Starts the engine thread; jobs run one at a time in arrival order. `on_job` is told when
/// a job starts (`Some`, its name) and ends (`None`): the app's stuck-state dump.
pub fn spawn(store: Arc<MeshStore>, on_job: fn(Option<&'static str>)) -> Sender<Job> {
    let (tx, rx) = channel::<Job>();
    std::thread::Builder::new()
        .name("engine".into())
        .spawn(move || {
            let mut asm = Assembler::new(OcctKernel::default());
            // Parts regenerated at once on half the logical processors (G3a, G3d);
            // `OC_PART_WORKERS=1` regenerates them one by one on this thread (measurements).
            if let Some(n) = std::env::var("OC_PART_WORKERS").ok().and_then(|v| v.parse().ok()) {
                asm.workers = n;
            }
            // The workers are geometry-host processes (G3b): this program started again with
            // `--geometry-host`, so a crash or hang in the kernel fails only that part.
            // `OC_GEOMETRY_HOSTS=0` keeps them as threads in this process (measurements).
            // Bodies kept within an estimated 2 GB (G3c); the least recently used beyond are
            // dropped and read back from their B-rep caches. `OC_BODY_BUDGET_MB` overrides.
            let mb = std::env::var("OC_BODY_BUDGET_MB").ok().and_then(|v| v.parse::<usize>().ok()).unwrap_or(2048);
            asm.body_budget = Some(mb << 20);
            let mut hosts = None;
            if asm.workers != 1 && std::env::var("OC_GEOMETRY_HOSTS").as_deref() != Ok("0") {
                if let Ok(exe) = std::env::current_exe() {
                    let pool = oc_host::Pool::new(oc_host::HostCommand::new(exe).arg(GEOMETRY_HOST), asm.workers);
                    hosts = Some(pool.stats());
                    asm.runner = Some(Box::new(pool));
                }
            }
            let mut e = Engine::new(asm, store, hosts);
            // While idle, every 30 s: geometry hosts unused for 5 minutes are stopped (G3b).
            loop {
                match rx.recv_timeout(std::time::Duration::from_secs(30)) {
                    Ok(job) => {
                        on_job(Some(job.name()));
                        e.run(job);
                        on_job(None);
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                        if let Some(r) = e.asm.runner.as_mut() {
                            r.idle();
                        }
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
        })
        .expect("engine thread");
    tx
}

/// The engine's state: what the engine thread (or the browser's engine worker) owns.
pub struct Engine {
    /// Assemblies, and the part regenerator they and part documents share (`asm.regen`).
    pub asm: Assembler<OcctKernel>,
    /// The session jobs work on now: a job without one of its own uses the last one's (the
    /// scripts' direct calls).
    session: u32,
    /// Its assembly; its file's caches are in `asm`.
    asm_state: AsmState,
    /// The other open documents' assemblies, with their files' caches (M1).
    others: HashMap<u32, (AsmState, oc_asm::Cache)>,
    /// Drawing views as last computed (H2b).
    views: crate::drawing::cache::ViewCache,
    pub store: Arc<MeshStore>,
    /// The geometry hosts' counts (G3b), reported with every assembly build.
    hosts: Option<Arc<oc_host::HostStats>>,
    /// The last job was deferred ([`crate::hosts`]).
    deferred: bool,
}

type Sh = Rc<Shape<Body>>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Feature types whose preview is the part before the feature plus the body it adds or
/// removes (`rebuild` in `src/kernel/engine.ts`).
const TOOL_PREVIEWS: [&str; 9] = ["extrude", "revolve", "sweep", "loft", "hole", "rib", "linearPattern", "circularPattern", "mirror"];

impl Engine {
    /// An engine on `asm` (its kernel, regenerator and part runner), handing meshes to `store`.
    pub fn new(asm: Assembler<OcctKernel>, store: Arc<MeshStore>, hosts: Option<Arc<oc_host::HostStats>>) -> Engine {
        let mut asm = asm;
        // Every open document pins its results (M1), each of its configurations too.
        asm.regen.pinned_limit = asm.regen.pinned_limit.max(48);
        Engine { asm, session: 0, asm_state: AsmState::default(), others: HashMap::new(), views: Default::default(), store, hosts, deferred: false }
    }

    /// Makes `session` the one jobs work on.
    fn enter(&mut self, session: u32) {
        if session == self.session {
            return;
        }
        let (mut state, mut cache) = self.others.remove(&session).unwrap_or_default();
        std::mem::swap(&mut self.asm_state, &mut state);
        self.asm.swap_cache(&mut cache);
        self.others.insert(std::mem::replace(&mut self.session, session), (state, cache));
    }

    /// Forgets `session`: its assembly, its pinned results, and the assembly parts no other
    /// open assembly draws.
    fn close(&mut self, session: u32) {
        if session == self.session {
            self.asm_state = AsmState::default();
            self.asm.set_cache(oc_asm::Cache::default());
        } else {
            self.others.remove(&session);
        }
        self.asm.regen.unpin(&format!("{session}/"));
        let mut used = std::collections::HashSet::new();
        for b in self.others.values().map(|o| &o.0).chain([&self.asm_state]).filter_map(|s| s.built.as_ref()) {
            used.extend(b.components.iter().filter_map(|c| c.part.clone()));
            used.extend(b.occurrences.iter().map(|o| o.part.clone()));
        }
        self.asm.parts.retain(|h, _| used.contains(h));
    }

    /// Open sessions with an assembly built (tests).
    pub fn sessions(&self) -> usize {
        self.others.values().map(|o| &o.0).chain([&self.asm_state]).filter(|s| s.built.is_some()).count()
    }

    /// Whether the last job was deferred: its parts are wanted by [`crate::hosts::Prepared`].
    pub fn deferred(&self) -> bool {
        self.deferred
    }

    /// Runs one job and sends its reply. A job whose parts were deferred to other workers
    /// ([`crate::hosts::Deferred`]) sends none: it is run again once they are ready.
    pub fn run(&mut self, job: Job) {
        self.deferred = false;
        let job = match job {
            Job::In { session, job } => {
                self.enter(session);
                *job
            }
            job => job,
        };
        // A panic in one request must not take the engine down with it.
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match job {
            Job::Rebuild { features, preview, quality, config, reply } => {
                let pin = preview.is_none().then_some(config).flatten();
                let r = self.rebuild(&features, preview, quality);
                if let (Some(c), Ok(_)) = (pin, &r) {
                    self.asm.regen.pin(&c);
                }
                let _ = reply.send(r);
            }
            Job::Export { features, format, quality, reply } => {
                let _ = reply.send(self.export(&features, &format, quality));
            }
            Job::MassProps { features, opts, reply } => {
                let _ = reply.send(self.mass_props(&features, &opts));
            }
            Job::Measure { features, refs, opts, reply } => {
                let _ = reply.send(self.measure(&features, &refs, &opts));
            }
            Job::Convert { features, frame, edges, faces, reply } => {
                let _ = reply.send(self.convert(&features, frame, &edges, &faces));
            }
            Job::ClearCache => {
                self.asm.regen.clear_cache();
                self.asm.parts.clear();
            }
            Job::In { .. } => unreachable!("a session within a session"),
            Job::Close { session } => self.close(session),
            Job::AsmOpen { path, reply } => {
                let _ = reply.send(asm::open(&mut self.asm, &path));
            }
            Job::AsmBuild { doc, path, lightweight, quality, overrides, keep, base, reply } => {
                let hosts = self.hosts.as_ref().map(|h| {
                    let n = |a: &std::sync::atomic::AtomicUsize| a.load(Ordering::Relaxed);
                    json!({ "hosts": { "started": n(&h.started), "died": n(&h.died), "timedOut": n(&h.timed_out), "failedToStart": n(&h.failed_to_start) } })
                });
                let _ = reply.send(asm::build(&mut self.asm, &mut self.asm_state, &self.store, &doc, path.as_deref(), lightweight, quality, &overrides, keep, base, hosts));
            }
            Job::AsmPlace { instance, to, reply } => {
                let _ = reply.send(asm::place(&mut self.asm_state, &instance, to));
            }
            Job::AsmMass { quality, opts, reply } => {
                let _ = reply.send(asm::mass(&mut self.asm, &self.asm_state, quality, &opts));
            }
            Job::AsmInterference { opts, quality, reply } => {
                let _ = reply.send(asm::interference(&mut self.asm, &self.asm_state, &self.store, &opts, quality));
            }
            Job::AsmMeasure { refs, opts, quality, reply } => {
                let _ = reply.send(asm::measure(&mut self.asm, &self.asm_state, &refs, &opts, quality));
            }
            Job::AsmDrag { instance, grab, target, lever, reply } => {
                let _ = reply.send(asm::drag(&mut self.asm_state, &instance, grab, target, lever));
            }
            Job::AsmEntity { part, kind, index, quality, reply } => {
                let _ = reply.send(asm::entity(&mut self.asm, &part, &kind, index, quality));
            }
            Job::AsmRef { path, entity, quality, reply } => {
                let _ = reply.send(asm::reference(&mut self.asm, &self.asm_state, &path, &entity, quality));
            }
            Job::AsmSave { doc, path, from, quality, overrides, reply } => {
                let _ = reply.send(asm::save(&mut self.asm, &mut self.asm_state, &doc, &path, from.as_deref(), quality, &overrides));
            }
            Job::DrwOpen { path, overrides, reply } => {
                let _ = reply.send(crate::drawing::open(&self.asm, &mut self.views, &path, &overrides));
            }
            Job::DrwViews { doc, path, views, quality, overrides, update, reply } => {
                let _ = reply.send(crate::drawing::views(&mut self.asm, &mut self.views, &doc, path.as_deref(), &views, quality, &overrides, update));
            }
            Job::DrwSave { doc, path, from, views, overrides, reply } => {
                let _ = reply.send(crate::drawing::save(&self.asm, &mut self.views, &doc, &path, from.as_deref(), &views, &overrides));
            }
        }));
        if let Err(p) = r {
            if p.is::<crate::hosts::Deferred>() {
                self.deferred = true;
                return;
            }
            eprintln!("engine: request panicked; cache cleared");
            self.asm.regen.clear_cache();
        }
    }

    fn final_body(&mut self, features: &[Arc<Feature>]) -> Result<Option<Sh>, String> {
        let r = self.asm.regen.regenerate(features, &CancelToken::new()).map_err(|_| "cancelled".to_string())?;
        Ok(r.body)
    }

    fn mesh(&self, body: &Body, quality: f64) -> Result<RenderMesh, String> {
        oc_mesh::build(self.asm.regen.kernel(), body, &MeshOptions { quality, max_lods: 4, threads: 0 }).map_err(err)
    }

    fn rebuild(&mut self, features: &[Arc<Feature>], preview: Option<Arc<Feature>>, quality: f64) -> BytesReply {
        let t0 = Instant::now();
        let mut all = features.to_vec();
        all.extend(preview.iter().cloned());
        let r = self.asm.regen.regenerate(&all, &CancelToken::new()).map_err(|_| "cancelled".to_string())?;
        let k = self.asm.regen.kernel();
        let order: HashMap<&str, usize> = all.iter().enumerate().map(|(i, f)| (f.id.as_str(), i)).collect();
        let order_fn = |id: &str| order.get(id).copied();

        // Preview: the part before the feature and the body it adds (or, for a cut, the
        // part of the old body it removes).
        let mut base = r.body.clone();
        let mut tool: Option<Body> = None;
        let mut instances = Value::Null;
        if let Some(p) = &preview {
            let i = all.len() - 1;
            let pv = serde_json::to_value(&**p).map_err(err)?;
            let ty = pv["type"].as_str().unwrap_or("");
            if let Some(x) = r.instances.get(p.id.as_str()) {
                instances = Value::Array(x.iter().map(|x| json!({ "key": x.key, "p": x.p, "skipped": x.skipped })).collect());
            }
            let out = r.outs.get(p.id.as_str());
            let tools = out.and_then(|o| o.tools.as_ref()).filter(|t| !t.is_empty());
            if let (true, true, Some(tools)) = (r.steps[i].status.error.is_none(), TOOL_PREVIEWS.contains(&ty), tools) {
                let before = if i > 0 { r.steps[i - 1].body.clone() } else { None };
                let cut = match pv.get("cut") {
                    Some(c) => c.as_bool().unwrap_or(false),
                    None if ty.ends_with("Pattern") || ty == "mirror" => tools.iter().all(|t| t.cut),
                    None => false,
                };
                let bodies: Vec<&Body> = tools.iter().map(|t| &t.shape.body).collect();
                if let Ok(c) = k.compound(&bodies) {
                    let mut t = c.body;
                    if let (true, Some(b)) = (cut, &before) {
                        if let Ok(x) = k.boolean(BooleanOp::Common, &b.body, &[&t]) {
                            t = x.body;
                        }
                    }
                    tool = Some(t);
                    base = before;
                }
            }
        }

        let mut packer = Packer::default();
        let mesh = match &base {
            Some(s) => {
                let topo = s.topo(k).map_err(|e| e.message.clone())?;
                let rm = self.mesh(&s.body, quality)?;
                let h = self.store.add(rm.clone());
                bodymesh::encode(&mut packer, bodymesh::Input { handle: h, mesh: &rm, topo, names: Some(&s.names), order: &order_fn })
            }
            None => Value::Null,
        };
        let tool_mesh = match &tool {
            Some(b) => match (k.topology(b), self.mesh(b, quality)) {
                (Ok(topo), Ok(rm)) if !topo.faces.is_empty() => {
                    let h = self.store.add(rm.clone());
                    bodymesh::encode(&mut packer, bodymesh::Input { handle: h, mesh: &rm, topo: &topo, names: None, order: &order_fn })
                }
                _ => Value::Null,
            },
            None => Value::Null,
        };
        let frame = |f: &oc_graph::math::Frame| json!({ "origin": f.origin, "x": f.x, "y": f.y, "normal": f.normal });
        let statuses: Vec<Value> = r
            .steps
            .iter()
            .map(|s| {
                let mut v = json!({ "id": s.status.id });
                if let Some(e) = &s.status.error {
                    v["error"] = json!(e);
                }
                if let Some(w) = &s.status.warning {
                    v["warning"] = json!(w);
                }
                v
            })
            .collect();
        let missing = missing_refs(k, &all, &r.steps);
        let heals: Vec<Value> = r.heals.iter().map(|h| json!({ "id": h.to.id.as_str(), "from": &*h.from, "feature": &*h.to })).collect();
        let header = json!({
            "mesh": mesh,
            "toolMesh": tool_mesh,
            "statuses": statuses,
            "frames": r.frames.iter().map(|(k, f)| (k.clone(), frame(f))).collect::<serde_json::Map<_, _>>(),
            "planes": r.planes.iter().map(|(k, f)| (k.clone(), json!({ "frame": frame(f), "size": 60 }))).collect::<serde_json::Map<_, _>>(),
            "axes": r.axes.iter().map(|(k, a)| (k.clone(), json!({ "p": a.p, "d": a.d }))).collect::<serde_json::Map<_, _>>(),
            "points": r.points.iter().map(|(k, p)| (k.clone(), json!(p))).collect::<serde_json::Map<_, _>>(),
            "csys": r.csys.iter().map(|(k, f)| (k.clone(), frame(f))).collect::<serde_json::Map<_, _>>(),
            "sketches": r.sketches.iter().map(|(k, s)| (k.clone(), json!(&**s))).collect::<serde_json::Map<_, _>>(),
            "instances": instances,
            "heals": heals,
            "missing": missing,
            "untracked": r.untracked,
            // Features served from the regeneration cache (G1e: a configuration activated
            // again regenerates nothing).
            "cachedSteps": r.steps.iter().filter(|s| s.cached).count(),
            "evaluatedSteps": r.steps.iter().filter(|s| s.key.is_some() && !s.cached).count(),
            "timeMs": t0.elapsed().as_secs_f64() * 1e3,
        });
        Ok(packer.finish(&header))
    }

    fn export(&mut self, features: &[Arc<Feature>], format: &str, quality: f64) -> BytesReply {
        let body = self.final_body(features)?.ok_or("Nothing to export")?;
        let k = self.asm.regen.kernel();
        match format {
            "step" => k.write_step(&[&body.body]).map_err(err),
            "stl" => {
                let size = body.bbox(k).map(|b| b.diagonal()).unwrap_or(1.0);
                let m = k.tessellate(&body.body, &k.tolerances().display_mesh(quality, size)).map_err(err)?;
                Ok(stl(&m.positions, &m.triangles))
            }
            f => Err(format!("unknown export format {f}")),
        }
    }

    /// Mass Properties of a part (H1a, `crate::mass::part`); `null` without a body.
    fn mass_props(&mut self, features: &[Arc<Feature>], opts: &crate::mass::MassOptions) -> Reply {
        let Some(body) = self.final_body(features)? else { return Ok(Value::Null) };
        crate::mass::part(self.asm.regen.kernel(), &body.body, opts)
    }

    /// Evaluate > Measure in a part: the selected faces and edges are found on the final body
    /// by reference; the rest is [`crate::measure`]'s, as for assemblies.
    fn measure(&mut self, features: &[Arc<Feature>], refs: &[MeasureRef], opts: &MeasureOptions) -> Reply {
        let body = self.final_body(features)?;
        let k = self.asm.regen.kernel();
        let topo = match &body {
            Some(b) => Some(Rc::new(b.topo(k).map_err(|e| e.message.clone())?.clone())),
            None => None,
        };
        let rules = Rules::default();
        let find = |r: &MeasureRef| -> Option<Located> {
            let (b, t) = (body.as_ref()?, topo.as_ref()?);
            let live = Live::new(t, &b.names);
            let at = match r.entity() {
                MeasureRef::Face { sig } => Entity::Face(resolve::face(&live, sig, &rules)?.id),
                MeasureRef::Edge { sig } => Entity::Edge(resolve::edge(&live, sig, &rules)?.id),
                _ => return None,
            };
            Some(Located { body: b.body.clone(), topo: t.clone(), at })
        };
        // A picked vertex comes from the display mesh: take the body's own point.
        let exact = |r: &MeasureRef| match (r, &topo) {
            (MeasureRef::Vertex { p }, Some(t)) => {
                let near = t.vertices.iter().map(|v| (v3::dist(*v, *p), *v)).min_by(|a, b| a.0.total_cmp(&b.0));
                MeasureRef::Vertex { p: near.filter(|n| n.0 < 1e-3).map_or(*p, |n| n.1) }
            }
            _ => r.clone(),
        };
        let refs: Vec<MeasureRef> = refs.iter().map(exact).collect();
        let on = refs.iter().map(find).collect();
        measure::measure(k, &refs, on, opts.project.as_ref().and_then(find), opts)
    }

    /// Convert Entities: model edges (and the boundary edges of faces) projected onto the
    /// sketch plane, in sketch coordinates (`ConvertedCurve`).
    fn convert(&mut self, features: &[Arc<Feature>], frame: Frame, edges: &[EdgeSig], faces: &[FaceSig]) -> Reply {
        let Some(body) = self.final_body(features)? else { return Ok(json!([])) };
        let k = self.asm.regen.kernel();
        let topo = body.topo(k).map_err(|e| e.message.clone())?;
        let live = Live::new(topo, &body.names);
        let rules = Rules::default();
        let mut ids: Vec<EdgeId> = vec![];
        for s in edges {
            if let Some(e) = resolve::edge(&live, s, &rules) {
                ids.push(e.id);
            }
        }
        for s in faces {
            if let Some(f) = resolve::face(&live, s, &rules) {
                ids.extend(topo.faces[f.id.index()].edges.iter().copied());
            }
        }
        let mut seen = std::collections::HashSet::new();
        ids.retain(|e| seen.insert(*e) && !topo.edges[e.index()].seam);
        let mut polylines: Option<Vec<Vec<P3>>> = None;
        let mut out = vec![];
        for e in ids {
            match curve_2d(topo, e, &frame) {
                Some(c) => out.push(c),
                None => {
                    if polylines.is_none() {
                        let size = body.bbox(k).map(|b| b.diagonal()).unwrap_or(1.0);
                        let p: MeshParams = k.tolerances().display_mesh(3.0, size);
                        polylines = Some(k.tessellate(&body.body, &p).map_err(err)?.edges);
                    }
                    let pts = polylines.as_ref().and_then(|p| p.get(e.index())).cloned().unwrap_or_default();
                    if pts.len() > 1 {
                        out.push(json!({ "kind": "poly", "pts": pts.iter().map(|p| to_frame(&frame, *p)).collect::<Vec<_>>() }));
                    }
                }
            }
        }
        Ok(Value::Array(out))
    }
}

/// References of features with an error or warning that do not resolve on the body before them, per
/// feature (the stored signatures, or `{p}` for vertices): the UI shows them as Missing
/// in the feature's selection boxes (plan section 3.3, step 3).
fn missing_refs(k: &OcctKernel, all: &[Arc<Feature>], steps: &[oc_graph::Step<Body>]) -> serde_json::Map<String, Value> {
    let rules = Rules::default();
    let mut out = serde_json::Map::new();
    for (i, s) in steps.iter().enumerate() {
        if s.status.error.is_none() && s.status.warning.is_none() {
            continue;
        }
        let before = if i > 0 { steps[i - 1].body.clone() } else { None };
        let topo = before.as_ref().and_then(|b| b.topo(k).ok());
        let mut f = (*all[i]).clone();
        let mut list = vec![];
        f.refs_mut(&mut |slot| {
            let found = match (&before, topo) {
                (Some(b), Some(t)) => {
                    let live = Live::new(t, &b.names);
                    match &slot {
                        RefSlot::Face(sig) => resolve::face(&live, sig, &rules).is_some(),
                        RefSlot::Edge(sig) => resolve::edge(&live, sig, &rules).is_some(),
                        RefSlot::Vertex { p, name } => resolve::vertex(&live, **p, name.as_deref(), &rules).is_some(),
                    }
                }
                _ => false,
            };
            if !found {
                list.push(match slot {
                    RefSlot::Face(sig) => json!(sig),
                    RefSlot::Edge(sig) => json!(sig),
                    RefSlot::Vertex { p, .. } => json!({ "p": p }),
                });
            }
        });
        if !list.is_empty() {
            out.insert(s.status.id.clone(), Value::Array(list));
        }
    }
    out
}

fn sub(a: P3, b: P3) -> P3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: P3, b: P3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn to_frame(f: &Frame, p: P3) -> [f64; 2] {
    let d = sub(p, f.origin);
    [dot(d, f.x), dot(d, f.y)]
}

/// Lines, and circles and arcs in a plane parallel to the sketch, map to sketch entities;
/// anything else is sampled (`None`).
fn curve_2d(t: &Topology, e: EdgeId, f: &Frame) -> Option<Value> {
    let x = &t.edges[e.index()];
    match x.curve {
        Curve::Line => Some(json!({ "kind": "line", "a": to_frame(f, x.start), "b": to_frame(f, x.end) })),
        Curve::Circle { center, normal, radius } if dot(normal, f.normal).abs() > 1.0 - 1e-9 => {
            let closed = dot(sub(x.start, x.end), sub(x.start, x.end)).sqrt() < 1e-7;
            Some(if closed {
                json!({ "kind": "circle", "c": to_frame(f, center), "r": radius })
            } else {
                json!({ "kind": "arc", "a": to_frame(f, x.start), "m": to_frame(f, x.mid), "b": to_frame(f, x.end) })
            })
        }
        _ => None,
    }
}

/// Binary STL.
fn stl(pos: &[P3], tris: &[[u32; 3]]) -> Vec<u8> {
    let mut out = vec![0u8; 80];
    out[..14].copy_from_slice(b"OpenCAD binary");
    out.extend_from_slice(&(tris.len() as u32).to_le_bytes());
    for t in tris {
        let [a, b, c] = t.map(|i| pos[i as usize]);
        let (u, v) = (sub(b, a), sub(c, a));
        let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        let l = dot(n, n).sqrt().max(1e-300);
        for x in [n.map(|q| q / l), a, b, c] {
            for q in x {
                out.extend_from_slice(&(q as f32).to_le_bytes());
            }
        }
        out.extend_from_slice(&[0, 0]);
    }
    out
}
