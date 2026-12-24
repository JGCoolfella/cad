//! The viewport's frames: the webview sends a frame (scene, camera, graphics-area rectangle)
//! whenever something changes; [`View`] keeps the newest, uploads the meshes it needs,
//! converts its scene and draws it into an off-screen texture the size of the graphics area
//! ([`View::draw`]), which the caller copies to its surface. Rendering is on demand: no frame
//! arrives, nothing is drawn.
//!
//! Picks and box selections ([`crate::pick`]) are answered against the scene of the frame
//! they name; hover picks run on the GPU while the caller goes on ([`View::poll_pending`]).
use crate::pick::{self, Answer, BoxReply, BoxReq, PickReply, PickReq};
use crate::scene_dto::{CameraDto, SceneDto};
use oc_mesh::RenderMesh;
use oc_render::{LabelId, MeshId, PendingPick, PendingStats, Renderer, Scene, Viewport};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
// `std::time::Instant` panics on `wasm32-unknown-unknown`; `web-time`'s reads
// `performance.now()` there.
#[cfg(not(target_arch = "wasm32"))]
use std::time::Instant;
#[cfg(target_arch = "wasm32")]
use web_time::Instant;

/// The graphics area in CSS pixels, and `devicePixelRatio`.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub scale: f64,
}

impl Rect {
    /// The graphics area in physical pixels.
    pub fn viewport(&self) -> Viewport {
        Viewport::new((self.w * self.scale).round() as u32, (self.h * self.scale).round() as u32, self.scale)
    }
}

/// An RGBA8 image (sRGB), rows top to bottom.
pub struct Rgba {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

/// What a frame drew (G2b: the native scripts check the levels of detail during and after
/// a turn of the view).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct FrameStats {
    /// The frame's number (`SceneDto::seq`).
    pub seq: u32,
    /// The frame said the view was moving.
    pub moving: bool,
    /// Its Level of detail slider (0: Off or not applicable).
    pub lod: u32,
    /// Part instances with opaque faces drawn, per level of detail (0 the finest).
    pub levels: Vec<u32>,
    /// Part instances in the GPU lists.
    pub instances: u32,
    /// The render thread's time for the frame (G3a, scripts): the scene converted, meshes
    /// uploaded, the frame encoded and the GPU done (the counts read back), before presenting.
    /// In the browser, until the counts are back (the frame is presented meanwhile).
    #[serde(rename = "renderMs")]
    pub render_ms: f64,
    /// Meshes on the GPU for documents not shown (M1), in bytes, and the GPU's mesh buffers.
    #[serde(rename = "backgroundBytes")]
    pub background_bytes: u64,
    #[serde(rename = "poolBytes")]
    pub pool_bytes: u64,
}

/// The most the meshes of documents in background tabs may take on the GPU (M1): the least
/// recently shown beyond it are dropped, and uploaded again from [`Meshes`] when shown.
/// `OC_BACKGROUND_GPU_MB` overrides it on the desktop.
pub const BACKGROUND_GPU_BYTES: u64 = 512 << 20;

fn background_budget() -> u64 {
    std::env::var("OC_BACKGROUND_GPU_MB").ok().and_then(|v| v.parse::<u64>().ok()).map_or(BACKGROUND_GPU_BYTES, |mb| mb << 20)
}

/// A mesh's size on the GPU.
fn mesh_bytes(m: &RenderMesh) -> u64 {
    m.lods.iter().map(|l| (l.vertices.len() + l.indices.len() + l.segments.len()) as u64).sum()
}

/// Which background meshes to take off the GPU: `items` are (handle, mesh identity, bytes,
/// when it was last shown); handles of one mesh count once and go together, the least
/// recently shown first, until the rest fits in `budget`. Also the bytes left.
fn over_budget(items: &[(u32, usize, u64, u64)], budget: u64) -> (Vec<u32>, u64) {
    let mut by_mesh: HashMap<usize, (u64, u64, Vec<u32>)> = HashMap::new();
    for (h, id, bytes, at) in items {
        let e = by_mesh.entry(*id).or_insert((*at, *bytes, vec![]));
        e.0 = e.0.max(*at);
        e.2.push(*h);
    }
    let mut total: u64 = by_mesh.values().map(|e| e.1).sum();
    let mut order: Vec<_> = by_mesh.into_values().collect();
    order.sort_by(|a, b| (a.0, &a.2).cmp(&(b.0, &b.2)));
    let mut out = vec![];
    for (_, bytes, handles) in order {
        if total <= budget {
            break;
        }
        total -= bytes;
        out.extend(handles);
    }
    (out, total)
}

/// Display meshes by the handle the engine gave them (the engine adds, the view drops the
/// ones the webview no longer holds).
pub type Meshes = Mutex<HashMap<u32, Arc<RenderMesh>>>;

/// Where a query's answer goes.
pub type Reply<T> = Box<dyn FnOnce(T)>;

/// What the view is doing, for the caller's diagnostics (`oc-app`'s stuck-state dump).
#[derive(Clone, Copy)]
pub struct Hooks {
    /// The view enters a phase of its work.
    pub phase: fn(&'static str),
    /// A frame (its `seq`) was drawn.
    pub drawn: fn(u32),
}

impl Default for Hooks {
    fn default() -> Self {
        Hooks { phase: |_| {}, drawn: |_| {} }
    }
}

/// A pick or box selection waiting for its frame.
enum Query {
    Pick(Box<PickReq>, Reply<PickReply>),
    Box(Box<BoxReq>, Reply<BoxReply>),
}

impl Query {
    fn seq(&self) -> u32 {
        match self {
            Query::Pick(q, _) => q.seq,
            Query::Box(q, _) => q.seq,
        }
    }
}

/// How long a query waits for the frame it names before the newest frame answers it (the
/// webview coalesces frames, but one always follows a pick's).
const FRAME_WAIT: Duration = Duration::from_millis(250);

pub struct View {
    renderer: Renderer,
    /// The target's format (sRGB).
    format: wgpu::TextureFormat,
    hooks: Hooks,
    uploaded: HashMap<u32, MeshId>,
    /// When each uploaded mesh was last part of the document shown (M1), by `shows`.
    shown: HashMap<u32, u64>,
    shows: u64,
    /// The handles held and uploaded when the background's budget was last looked at.
    held: (Vec<u32>, usize),
    background: u64,
    budget: u64,
    labels: HashMap<u32, LabelId>,
    target: Option<(wgpu::Texture, wgpu::TextureView, (u32, u32))>,
    last: Option<(Box<SceneDto>, CameraDto, Rect)>,
    /// The newest frame's scene, converted: its `seq` and the scene.
    current: Option<(u32, Scene)>,
    /// The newest frame's scene as picks see it, when some body is drawn away from where it
    /// is picked (a mate animation, G1d).
    pick_scene: Option<Scene>,
    waiting: Vec<(Instant, Query)>,
    /// Hover picks on the GPU.
    pending: Vec<(PendingPick, PickReply, Reply<PickReply>)>,
    /// Draw counts are read back after each frame (a script asked for them).
    count: bool,
    stats: Option<FrameStats>,
    /// The browser's draw counts on their way back from the GPU, and the frame's stats
    /// without them.
    stats_pending: Option<(PendingStats, FrameStats, Instant)>,
    /// When the frame being drawn started (prepared).
    started: Instant,
}

impl View {
    /// A view drawing with `renderer` into targets of `format` (an sRGB format, the one the
    /// renderer was made for).
    pub fn new(renderer: Renderer, format: wgpu::TextureFormat, hooks: Hooks) -> View {
        View {
            renderer,
            format,
            hooks,
            uploaded: HashMap::new(),
            shown: HashMap::new(),
            shows: 0,
            held: (vec![], 0),
            background: 0,
            budget: background_budget(),
            labels: HashMap::new(),
            target: None,
            last: None,
            current: None,
            pick_scene: None,
            waiting: vec![],
            pending: vec![],
            count: false,
            stats: None,
            stats_pending: None,
            started: Instant::now(),
        }
    }

    pub fn renderer(&self) -> &Renderer {
        &self.renderer
    }

    /// Adapter name and backend.
    pub fn info(&self) -> String {
        let i = self.renderer.adapter_info();
        format!("{} ({:?})", i.name, i.backend)
    }

    /// The newest frame prepared (its `seq`).
    pub fn seq(&self) -> Option<u32> {
        self.current.as_ref().map(|c| c.0)
    }

    /// Queries waiting for their frame.
    pub fn waiting(&self) -> usize {
        self.waiting.len()
    }

    /// Picks (and draw counts) on the GPU.
    pub fn pending(&self) -> usize {
        self.pending.len() + usize::from(self.stats_pending.is_some())
    }

    /// A new frame from the webview (needs a redraw).
    pub fn frame(&mut self, mut scene: Box<SceneDto>, camera: CameraDto, rect: Rect) {
        scene.keep_bodies(self.last.as_mut().map(|l| &mut *l.0));
        self.last = Some((scene, camera, rect));
    }

    /// A plane name image under the webview's `key` (needs a redraw).
    pub fn label(&mut self, key: u32, rgba: &[u8], width: u32, height: u32) {
        let id = self.renderer.add_label(rgba, width, height);
        if let Some(old) = self.labels.insert(key, id) {
            self.renderer.remove_label(old);
        }
    }

    pub fn pick(&mut self, q: Box<PickReq>, reply: Reply<PickReply>) {
        self.waiting.push((Instant::now(), Query::Pick(q, reply)));
    }

    pub fn box_select(&mut self, q: Box<BoxReq>, reply: Reply<BoxReply>) {
        self.waiting.push((Instant::now(), Query::Box(q, reply)));
    }

    /// What the last frame drew; the first call turns the counting on.
    pub fn stats(&mut self) -> Option<FrameStats> {
        self.count = true;
        self.stats.clone()
    }

    /// Answers the queries whose frame has arrived (or that waited too long).
    pub fn serve(&mut self) {
        let have = self.current.as_ref().map(|c| c.0);
        let waiting = std::mem::take(&mut self.waiting);
        for (t, q) in waiting {
            let ready = match have {
                Some(seq) => seq >= q.seq() || t.elapsed() > FRAME_WAIT,
                None => q.seq() == 0 || t.elapsed() > FRAME_WAIT,
            };
            if !ready {
                self.waiting.push((t, q));
                continue;
            }
            let empty = Scene::default();
            let (seq, scene) = self.current.as_ref().map_or((0, &empty), |(n, s)| (*n, s));
            let scene = self.pick_scene.as_ref().unwrap_or(scene);
            match q {
                Query::Pick(q, reply) => match pick::pick(&mut self.renderer, scene, seq, &q) {
                    Answer::Now(r) => reply(r),
                    Answer::Later(p, r) => self.pending.push((p, r, reply)),
                },
                Query::Box(q, reply) => reply(pick::box_select(&self.renderer, scene, seq, &q)),
            }
        }
    }

    /// Sends the hover picks the GPU has finished (and keeps the draw counts it has).
    pub fn poll_pending(&mut self) {
        if let Some((p, st, t)) = &mut self.stats_pending {
            if let Some(d) = p.poll(self.renderer.device()) {
                let (levels, instances, render_ms) = (d.opaque_levels, d.instances, t.elapsed().as_secs_f64() * 1e3);
                self.stats = Some(FrameStats { levels, instances, render_ms, ..st.clone() });
                self.stats_pending = None;
            }
        }
        let pending = std::mem::take(&mut self.pending);
        for (mut p, mut r, reply) in pending {
            match p.poll(&self.renderer) {
                Some(hit) => {
                    r.hit = hit.map(Into::into);
                    reply(r);
                }
                None => self.pending.push((p, r, reply)),
            }
        }
    }

    /// Drops meshes the webview no longer holds and uploads the ones the scene needs. An
    /// assembly build hands out new handles for unchanged parts; their meshes are the same
    /// `Arc`s, which the renderer does not upload again (G2).
    fn sync_meshes(&mut self, scene: &SceneDto, meshes: &Meshes) {
        let keep = |h: &u32| *h > scene.seen || scene.retain.contains(h);
        let gone: Vec<u32> = self.uploaded.keys().copied().filter(|h| !keep(h)).collect();
        for h in gone {
            self.unload(h);
        }
        let mut store = meshes.lock().expect("mesh store");
        store.retain(|h, _| keep(h));
        for b in scene.bodies() {
            if !self.uploaded.contains_key(&b.mesh) {
                if let Some(m) = store.get(&b.mesh) {
                    let id = self.renderer.add_mesh(m.clone());
                    self.uploaded.insert(b.mesh, id);
                }
            }
        }
        if self.held.0 != scene.retain || self.held.1 != self.uploaded.len() {
            self.keep_background(scene, &store);
            self.held = (scene.retain.clone(), self.uploaded.len());
        }
    }

    fn unload(&mut self, h: u32) {
        self.shown.remove(&h);
        if let Some(id) = self.uploaded.remove(&h) {
            self.renderer.remove_mesh(id);
        }
    }

    /// Meshes not in the document shown (the other tabs', M1) stay on the GPU within the
    /// budget, so switching back draws at once; the rest is uploaded again when shown.
    fn keep_background(&mut self, scene: &SceneDto, store: &HashMap<u32, Arc<RenderMesh>>) {
        self.shows += 1;
        for b in scene.bodies() {
            if self.uploaded.contains_key(&b.mesh) {
                self.shown.insert(b.mesh, self.shows);
            }
        }
        let at = |h: &u32| self.shown.get(h).copied().unwrap_or(0);
        let ptr = |h: &u32| store.get(h).map(|m| (Arc::as_ptr(m) as usize, mesh_bytes(m)));
        let drawn: std::collections::HashSet<usize> = self.uploaded.keys().filter(|h| at(h) == self.shows).filter_map(|h| ptr(h).map(|p| p.0)).collect();
        let items: Vec<_> = self.uploaded.keys().filter_map(|h| ptr(h).filter(|p| !drawn.contains(&p.0)).map(|(id, bytes)| (*h, id, bytes, at(h)))).collect();
        let (gone, left) = over_budget(&items, self.budget);
        for h in gone {
            self.unload(h);
        }
        self.background = left;
    }

    /// Uploads the newest frame's meshes and converts its scene (for drawing and picks).
    /// Starts the frame's clock.
    pub fn prepare(&mut self, meshes: &Meshes) {
        self.started = Instant::now();
        let Some(last) = self.last.take() else { return };
        self.sync_meshes(&last.0, meshes);
        let scene = last.0.to(&self.uploaded, &self.labels);
        self.pick_scene = last.0.pick_scene(&scene);
        self.current = Some((last.0.seq, scene));
        self.last = Some(last);
    }

    /// Draws the newest frame into the target and returns the graphics area it covers;
    /// `None` when there is no frame yet (the caller clears its surface).
    pub fn draw(&mut self) -> Option<Rect> {
        let (Some((dto, cam_dto, rect)), Some((seq, scene))) = (&self.last, &self.current) else {
            return None;
        };
        let (seq, moving, lod) = (*seq, dto.moving, dto.lod);
        let (camera, rect) = (cam_dto.to(), *rect);
        let vp = rect.viewport();
        if self.target.as_ref().is_none_or(|t| t.2 != (vp.width, vp.height)) {
            let tex = self.renderer.device().create_texture(&wgpu::TextureDescriptor {
                label: Some("viewport"),
                size: wgpu::Extent3d { width: vp.width, height: vp.height, depth_or_array_layers: 1 },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: self.format,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
                view_formats: &[],
            });
            let view = tex.create_view(&Default::default());
            self.target = Some((tex, view, (vp.width, vp.height)));
        }
        let (_, view, _) = self.target.as_ref().expect("target");
        self.renderer.render(scene, &camera, vp, view);
        (self.hooks.drawn)(seq);
        if self.count {
            (self.hooks.phase)("draw_stats");
            #[cfg(not(target_arch = "wasm32"))]
            {
                let st = self.renderer.draw_stats();
                self.stats = Some(FrameStats { seq, moving, lod, levels: st.opaque_levels, instances: st.instances, render_ms: self.started.elapsed().as_secs_f64() * 1e3, background_bytes: self.background, pool_bytes: self.renderer.pool_bytes() });
            }
            #[cfg(target_arch = "wasm32")]
            {
                let st = FrameStats { seq, moving, lod, levels: vec![], instances: 0, render_ms: 0.0, background_bytes: self.background, pool_bytes: self.renderer.pool_bytes() };
                self.stats_pending = Some((self.renderer.draw_stats_async(), st, self.started));
            }
        }
        Some(rect)
    }

    /// The target the last frame was drawn into, and its size in physical pixels.
    pub fn target(&self) -> Option<(&wgpu::Texture, (u32, u32))> {
        self.target.as_ref().map(|(t, _, size)| (t, *size))
    }

    /// The last image drawn, reduced to at most `max` pixels on its longer side (a tab's
    /// picture in the document switcher, M1).
    #[cfg(not(target_arch = "wasm32"))]
    pub fn thumbnail(&self, max: u32) -> Option<Rgba> {
        self.capture().map(|c| reduce(&c, max))
    }

    /// The last viewport image drawn (waits for the GPU: not in the browser, whose checks
    /// capture the page).
    #[cfg(not(target_arch = "wasm32"))]
    pub fn capture(&self) -> Option<Rgba> {
        let (tex, _, (w, h)) = self.target.as_ref()?;
        let d = self.renderer.device();
        let row = (w * 4).div_ceil(256) * 256;
        let buf = d.create_buffer(&wgpu::BufferDescriptor {
            label: Some("capture"),
            size: (row * h) as u64,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut enc = d.create_command_encoder(&Default::default());
        enc.copy_texture_to_buffer(
            tex.as_image_copy(),
            wgpu::TexelCopyBufferInfo { buffer: &buf, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row), rows_per_image: Some(*h) } },
            wgpu::Extent3d { width: *w, height: *h, depth_or_array_layers: 1 },
        );
        self.renderer.queue().submit([enc.finish()]);
        let slice = buf.slice(..);
        slice.map_async(wgpu::MapMode::Read, |_| {});
        d.poll(wgpu::PollType::wait_indefinitely()).ok()?;
        let mapped = slice.get_mapped_range().ok()?;
        let bgra = matches!(self.format.remove_srgb_suffix(), wgpu::TextureFormat::Bgra8Unorm);
        let mut data = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..*h {
            let line = &mapped[(y * row) as usize..(y * row + w * 4) as usize];
            for p in line.chunks_exact(4) {
                data.extend_from_slice(&if bgra { [p[2], p[1], p[0], p[3]] } else { [p[0], p[1], p[2], p[3]] });
            }
        }
        drop(mapped);
        buf.unmap();
        Some(Rgba { width: *w, height: *h, data })
    }
}

/// `c` with its longer side at most `max` pixels: each pixel the mean of those it covers.
pub fn reduce(c: &Rgba, max: u32) -> Rgba {
    let k = c.width.max(c.height).div_ceil(max.max(1)).max(1);
    let (w, h) = ((c.width / k).max(1), (c.height / k).max(1));
    let mut data = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            let mut sum = [0u32; 4];
            let mut n = 0;
            for v in y * k..((y + 1) * k).min(c.height) {
                for u in x * k..((x + 1) * k).min(c.width) {
                    let i = ((v * c.width + u) * 4) as usize;
                    sum.iter_mut().zip(&c.data[i..i + 4]).for_each(|(s, p)| *s += *p as u32);
                    n += 1;
                }
            }
            data.extend(sum.map(|s| (s / n.max(1)) as u8));
        }
    }
    Rgba { width: w, height: h, data }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_meshes_go_least_recently_shown_first() {
        // Two handles of one mesh count once, by the later time either was shown.
        let items = [(1, 10, 100, 1), (2, 10, 100, 5), (3, 11, 100, 2), (4, 12, 100, 3)];
        assert_eq!(over_budget(&items, 300), (vec![], 300));
        assert_eq!(over_budget(&items, 200), (vec![3], 200));
        assert_eq!(over_budget(&items, 100), (vec![3, 4], 100));
        assert_eq!(over_budget(&items, 0).1, 0);
    }

    #[test]
    fn reduced_image() {
        let c = Rgba { width: 4, height: 2, data: [[0, 0, 0, 255], [100, 0, 0, 255], [10, 10, 10, 255], [10, 10, 10, 255]].concat().repeat(2) };
        let r = reduce(&c, 2);
        assert_eq!((r.width, r.height, r.data), (2, 1, vec![50, 0, 0, 255, 10, 10, 10, 255]));
        assert_eq!(reduce(&c, 100).width, 4);
    }
}
