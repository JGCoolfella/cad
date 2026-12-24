//! Hidden-line removal of large assemblies (OVERHAUL_PLAN H2b): the occurrences of a view are
//! computed in groups, several at once.
//!
//! One kernel call over every occurrence grows with the square of their number (OCCT looks
//! at every face for each pair of shapes that overlap; section 8, H2b). But an occurrence is
//! only hidden by those that overlap it on the view's plane and reach in front of it, so
//! [`plan`] puts neighbours on that plane into groups of at most [`GROUP`], each with the
//! occurrences that may hide them, and [`hidden_lines`] computes each group exactly
//! ([`Kernel::hidden_lines_of`]). The result is the same edges, in the order of the items.
//! The groups depend only on the items and the view, never on the number of threads.
use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};

use oc_kernel::{BBox, Hlr, HlrEdge, HlrItem, HlrView, Kernel, KernelError, OpKind, Transform, P3};

use crate::parallel::{worker_count, THREADS};

/// Most occurrences computed in one kernel call.
pub const GROUP: usize = 12;

/// Up to this many occurrences are one kernel call.
pub const SINGLE: usize = 24;

/// What a kernel call computes: `wanted` items, hidden by each other and by `hiding`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Group {
    pub wanted: Vec<usize>,
    pub hiding: Vec<usize>,
}

/// An item's box in the view's coordinates: x, y on its plane and depth towards the viewer.
#[derive(Clone, Copy, Debug)]
pub struct ViewBox {
    pub min: P3,
    pub max: P3,
}

/// The box of `b` (body coordinates) placed by `t`, seen in `view`.
pub fn view_box(b: &BBox, t: &Transform, view: &HlrView) -> ViewBox {
    let (d, x) = (view.dir, view.x);
    let y = [d[1] * x[2] - d[2] * x[1], d[2] * x[0] - d[0] * x[2], d[0] * x[1] - d[1] * x[0]];
    let mut out = ViewBox { min: [f64::INFINITY; 3], max: [f64::NEG_INFINITY; 3] };
    for k in 0..8 {
        let c: P3 = std::array::from_fn(|i| if k >> i & 1 == 0 { b.min[i] } else { b.max[i] });
        let w: P3 = std::array::from_fn(|r| t.m[r][0] * c[0] + t.m[r][1] * c[1] + t.m[r][2] * c[2] + t.m[r][3] - view.origin[r]);
        for (i, axis) in [x, y, d].iter().enumerate() {
            let v = axis[0] * w[0] + axis[1] * w[1] + axis[2] * w[2];
            out.min[i] = out.min[i].min(v);
            out.max[i] = out.max[i].max(v);
        }
    }
    out
}

/// Whether `a` may hide a part of `b`: they overlap on the plane and `a` reaches in front of
/// `b`'s back.
fn may_hide(a: &ViewBox, b: &ViewBox, tol: f64) -> bool {
    a.min[0] <= b.max[0] + tol && b.min[0] <= a.max[0] + tol && a.min[1] <= b.max[1] + tol && b.min[1] <= a.max[1] + tol && a.max[2] >= b.min[2] - tol
}

/// Groups of the items with these boxes: every item is wanted by exactly one group.
pub fn plan(boxes: &[ViewBox]) -> Vec<Group> {
    if boxes.len() <= SINGLE {
        return if boxes.is_empty() { vec![] } else { vec![Group { wanted: (0..boxes.len()).collect(), hiding: vec![] }] };
    }
    // Tiles of the plane: twice the median item's size.
    let mut sizes: Vec<f64> = boxes.iter().map(|b| (b.max[0] - b.min[0]).max(b.max[1] - b.min[1])).collect();
    sizes.sort_by(f64::total_cmp);
    let extent = (0..2).map(|i| boxes.iter().map(|b| b.max[i]).fold(f64::NEG_INFINITY, f64::max) - boxes.iter().map(|b| b.min[i]).fold(f64::INFINITY, f64::min)).fold(0.0, f64::max);
    let tile = (2.0 * sizes[sizes.len() / 2]).max(extent / 256.0).max(1e-6);
    let tol = 1e-6 * extent.max(1.0);
    let cell = |v: f64| (v / tile).floor() as i64;
    let mut at: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
    let mut home: std::collections::BTreeMap<(i64, i64), Vec<usize>> = Default::default();
    for (i, b) in boxes.iter().enumerate() {
        for u in cell(b.min[0] - tol)..=cell(b.max[0] + tol) {
            for v in cell(b.min[1] - tol)..=cell(b.max[1] + tol) {
                at.entry((u, v)).or_default().push(i);
            }
        }
        home.entry((cell(0.5 * (b.min[0] + b.max[0])), cell(0.5 * (b.min[1] + b.max[1])))).or_default().push(i);
    }
    let mut out = vec![];
    let mut seen = vec![usize::MAX; boxes.len()];
    for (_, mut items) in home {
        // Front to back: a group's items lie at similar depths, so the front ones, with little
        // before them, do not carry what hides the back ones.
        items.sort_by(|a, b| boxes[*b].max[2].total_cmp(&boxes[*a].max[2]).then(a.cmp(b)));
        for wanted in items.chunks(GROUP) {
            let g = out.len();
            for w in wanted {
                seen[*w] = g;
            }
            let mut hiding = vec![];
            for w in wanted {
                let b = &boxes[*w];
                for u in cell(b.min[0] - tol)..=cell(b.max[0] + tol) {
                    for v in cell(b.min[1] - tol)..=cell(b.max[1] + tol) {
                        for &c in at.get(&(u, v)).into_iter().flatten() {
                            if seen[c] != g && may_hide(&boxes[c], b, tol) {
                                seen[c] = g;
                                hiding.push(c);
                            }
                        }
                    }
                }
            }
            hiding.sort_unstable();
            let mut wanted = wanted.to_vec();
            wanted.sort_unstable();
            out.push(Group { wanted, hiding });
        }
    }
    out
}

/// One group's pieces, their items numbered as in `items`.
fn group<K: Kernel>(k: &K, bodies: &[K::Body], items: &[(usize, Transform)], g: &Group, view: &HlrView) -> Result<Vec<HlrEdge>, KernelError> {
    let at: Vec<usize> = g.wanted.iter().chain(&g.hiding).copied().collect();
    let list: Vec<HlrItem<'_, K::Body>> = at.iter().map(|&i| HlrItem { body: &bodies[items[i].0], placement: items[i].1 }).collect();
    let mut h = k.hidden_lines_of(&list, g.wanted.len(), view)?;
    for e in &mut h.edges {
        e.item = at[e.item];
    }
    Ok(h.edges)
}

/// The hidden lines of `items` (a body of `bodies` and its placement) seen in `view`, on
/// `workers` threads (0: [`crate::parallel::default_workers`]; one where the target has no
/// threads). Each worker reads the bodies from their native form into its own kernel.
pub fn hidden_lines<K: Kernel + Clone + Send>(k: &K, bodies: &[K::Body], items: &[(usize, Transform)], view: &HlrView, workers: usize) -> Result<Hlr, KernelError> {
    let boxes = bodies.iter().map(|b| k.bounding_box(b)).collect::<Result<Vec<_>, _>>()?;
    let boxes: Vec<ViewBox> = items.iter().map(|(b, t)| view_box(&boxes[*b], t, view)).collect();
    let groups = plan(&boxes);
    let n = if THREADS { worker_count(workers, groups.len()) } else { 1 };
    let mut results: Vec<Option<Result<Vec<HlrEdge>, KernelError>>> = groups.iter().map(|_| None).collect();
    if n <= 1 {
        for (g, r) in groups.iter().zip(&mut results) {
            *r = Some(group(k, bodies, items, g, view));
        }
    } else {
        let blobs = bodies.iter().map(|b| k.export_native(b)).collect::<Result<Vec<_>, _>>()?;
        let next = AtomicUsize::new(0);
        std::thread::scope(|s| {
            let handles: Vec<_> = (0..n)
                .map(|i| {
                    let (k, next, blobs, groups) = (k.clone(), &next, &blobs, &groups);
                    std::thread::Builder::new()
                        .name(format!("hlr-worker-{i}"))
                        .spawn_scoped(s, move || {
                            let mut done = vec![];
                            let bodies = blobs.iter().map(|b| k.import_native(b)).collect::<Result<Vec<_>, _>>();
                            loop {
                                let j = next.fetch_add(1, Ordering::Relaxed);
                                let Some(g) = groups.get(j) else { break };
                                let r = match &bodies {
                                    Ok(b) => catch_unwind(AssertUnwindSafe(|| group(&k, b, items, g, view))).unwrap_or_else(|_| Err(KernelError::input(OpKind::HiddenLines, "the hidden-line worker failed"))),
                                    Err(e) => Err(e.clone()),
                                };
                                done.push((j, r));
                            }
                            done
                        })
                        .expect("hidden-line worker thread")
                })
                .collect();
            for h in handles {
                for (j, r) in h.join().unwrap_or_default() {
                    results[j] = Some(r);
                }
            }
        });
    }
    let mut edges = vec![];
    for r in results {
        edges.extend(r.unwrap_or_else(|| Err(KernelError::input(OpKind::HiddenLines, "the hidden-line worker stopped")))?);
    }
    // In the order of the items, as one call gives them within each class; stable, so each
    // item's own pieces keep the kernel's order.
    if groups.len() > 1 {
        edges.sort_by_key(|e| e.item);
    }
    Ok(Hlr { edges })
}
