//! Sketch → kernel input: regions to extrude or revolve (all closed areas, Selected
//! Contours, Thin Feature walls), sweep paths, and their world-space curves.

pub mod chain;
pub mod geo;
pub mod profile;
pub mod refs;

use oc_doc::{ThinOptions, ThinType, Vec2};
use oc_kernel::{CapEnd, Segment, Source, Wire};
use oc_naming::hash::key_of_set;
use oc_naming::Tag;

use crate::math::{to_world, v2, v3, Frame, P3};
use crate::FeatureError;
use geo::{spline_through, Geo, Kind};
use profile::{Region, Seg};

/// Regions of a sketch to build from (`profileRegions`): Thin Feature walls, the
/// Selected Contours, or every closed region.
pub fn profile_regions(g: &Geo, thin: Option<&ThinOptions>, contours: Option<&[Vec2]>) -> Result<Vec<Region>, FeatureError> {
    if let Some(t) = thin {
        return thin_regions(g, t);
    }
    let prof = profile::extract(g);
    if prof.regions.is_empty() {
        return Err(if prof.open_ends > 0 {
            "The sketch contains open contours. Use Thin Feature, or close the sketch."
        } else {
            "The sketch has no closed contours"
        }
        .into());
    }
    let Some(points) = contours.filter(|c| !c.is_empty()) else { return Ok(prof.regions) };
    // Each picked point selects the smallest closed area around it (with its holes).
    let mut picked: Vec<(usize, Region)> = vec![];
    for p in points {
        if let Some((i, r)) = profile::region_at_point(&prof.faces, *p) {
            if !picked.iter().any(|(j, _)| *j == i) {
                picked.push((i, r));
            }
        }
    }
    if picked.is_empty() {
        return Err("The selected contours no longer exist".into());
    }
    Ok(picked.into_iter().map(|(_, r)| r).collect())
}

/// Thin Feature: walls of the given thickness along the sketch (`thinRegions`).
fn thin_regions(src: &Geo, o: &ThinOptions) -> Result<Vec<Region>, FeatureError> {
    let mut g = src.clone();
    let ids: Vec<String> = g.entities.values().filter(|e| !matches!(e.kind, Kind::Point { .. }) && e.solid()).map(|e| e.id.clone()).collect();
    if ids.is_empty() {
        return Err("The sketch is empty".into());
    }
    let t1 = o.thickness;
    let t2 = o.thickness2.unwrap_or(o.thickness);
    let rev = o.reverse == Some(true);
    // The walls' entities are made here and their ids are only counters. Faces are named
    // by a key that follows the sketch entity each wall comes from: `<entity>~1` and
    // `<entity>~2` for the two offset copies, `<entity>~cap0|1` for a line closing an end.
    let mut keys: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut run = |g: &mut Geo, d: f64, reverse: bool, side: u8| -> Result<Vec<String>, FeatureError> {
        let made = chain::offset_entities(g, &ids, d, reverse).map_err(FeatureError::from)?;
        Ok(made
            .into_iter()
            .map(|(id, src)| {
                keys.insert(id.clone(), format!("{src}~{side}"));
                id
            })
            .collect())
    };
    let (a, b) = match o.kind {
        ThinType::MidPlane => (run(&mut g, t1 / 2.0, rev, 1)?, run(&mut g, t1 / 2.0, !rev, 2)?),
        ThinType::TwoDirection => (run(&mut g, t1, rev, 1)?, run(&mut g, t2, !rev, 2)?),
        ThinType::OneDirection => (run(&mut g, t1, rev, 1)?, ids.clone()),
    };
    // The walls are bounded by the two offset copies (or the original and one copy).
    g.entities.retain(|id, _| a.contains(id) || b.contains(id));
    // Open chains: close each end of the wall with a straight line.
    let ends = |g: &Geo, list: &[String]| -> Vec<String> {
        let mut count: indexmap::IndexMap<String, usize> = indexmap::IndexMap::new();
        for id in list {
            if let Some(e) = g.entities.get(id) {
                if let Kind::Line { p1, p2 } | Kind::Arc { p1, p2, .. } = &e.kind {
                    for p in [p1, p2] {
                        *count.entry(p.clone()).or_default() += 1;
                    }
                }
            }
        }
        count.into_iter().filter(|(_, c)| *c == 1).map(|(p, _)| p).collect()
    };
    let (ea, eb) = (ends(&g, &a), ends(&g, &b));
    for p in ea {
        let mut best: Option<&String> = None;
        let mut bd = f64::INFINITY;
        for q in &eb {
            let d = v2::dist(g.p(&p), g.p(q));
            if d < bd {
                bd = d;
                best = Some(q);
            }
        }
        if let Some(q) = best.cloned() {
            // Keyed by the wall entity that ends at `p`, and which of its ends that is.
            let owner = a.iter().filter_map(|id| g.entities.get(id)).find(|e| e.points().contains(&p.as_str()));
            let key = owner.map(|e| {
                let end = if e.ends().is_some_and(|(first, _)| first == p) { 0 } else { 1 };
                let base = keys.get(&e.id).map_or(e.id.as_str(), |k| k.trim_end_matches("~1"));
                format!("{base}~cap{end}")
            });
            let id = g.add_entity(Kind::Line { p1: p, p2: q }, None);
            if let Some(k) = key {
                keys.insert(id, k);
            }
        }
    }
    let prof = profile::extract(&g);
    if prof.regions.is_empty() {
        return Err("The thin feature could not be built from this sketch".into());
    }
    let stable = |l: &mut profile::Loop| {
        for e in &mut l.ents {
            if let Some(k) = keys.get(e) {
                *e = k.clone();
            }
        }
    };
    let mut regions = prof.regions;
    for r in &mut regions {
        stable(&mut r.outer);
        r.holes.iter_mut().for_each(stable);
    }
    Ok(regions)
}

/// The tags of the faces a prism, revolve or sweep makes from region `r` (region 0 of
/// its profile): each side face is `<fid>/side/<entity>` after the sketch entity its
/// segment comes from, and the caps are `<fid>/<caps[0]>/<loopKey>` (start) and
/// `<fid>/<caps[1]>/<loopKey>` (end), where the key hashes the entity ids of the outer
/// loop. Holes do not enter the key: a cap is the same face with or without them.
pub fn region_tags(fid: &str, r: &Region, caps: [&str; 2], regions: usize) -> Vec<(Source, Tag)> {
    let mut out = vec![];
    for (w, l) in std::iter::once(&r.outer).chain(&r.holes).enumerate() {
        for (s, e) in l.ents.iter().enumerate() {
            out.push((Source::Segment { region: 0, wire: w as u32, segment: s as u32 }, Tag::birth(fid, "side", e)));
        }
    }
    let key = key_of_set(&r.outer.ents);
    out.push((Source::Cap { region: 0, end: CapEnd::Start }, Tag::cap(fid, caps[0], &key, regions)));
    out.push((Source::Cap { region: 0, end: CapEnd::End }, Tag::cap(fid, caps[1], &key, regions)));
    out
}

fn seg_world(s: &Seg, f: &Frame) -> Segment {
    let w = |p: [f64; 2]| to_world(f, p);
    match s {
        Seg::Line { a, b } => Segment::Line { a: w(*a), b: w(*b) },
        Seg::Arc { a, b, mid } => Segment::Arc { a: w(*a), mid: w(*mid), b: w(*b) },
        Seg::Spline { pts, .. } => Segment::Spline { points: pts.iter().map(|p| w(*p)).collect() },
        Seg::Circle { c, r } => Segment::Circle { center: w(*c), normal: f.normal, radius: *r },
        Seg::Ellipse { c, u, ra, rb } => {
            // The kernel takes the major radius first: swap axes when the second is longer.
            let ax = if ra >= rb { *u } else { [-u[1], u[0]] };
            let major_dir = v3::sub(w(v2::add(*c, ax)), w(*c));
            Segment::Ellipse { center: w(*c), normal: f.normal, major_dir, major: ra.max(*rb), minor: ra.min(*rb) }
        }
    }
}

/// One sketch entity in world coordinates on frame `f` (Evaluate > Measure, H1b): its curve,
/// as a profile would build it, or `Err` with the place of a point entity (`id` may also be a
/// sketch point's). `None`: the sketch has no such entity or point.
pub fn entity_curve(g: &Geo, id: &str, f: &Frame) -> Option<Result<Segment, P3>> {
    let Some(e) = g.entities.get(id) else { return g.points.get(id).map(|p| Err(to_world(f, *p))) };
    if e.points().iter().any(|p| !g.points.contains_key(*p)) {
        return None;
    }
    let seg = match &e.kind {
        Kind::Point { p } => return Some(Err(to_world(f, g.p(p)))),
        Kind::Line { p1, p2 } => Seg::Line { a: g.p(p1), b: g.p(p2) },
        Kind::Circle { c, r } => Seg::Circle { c: g.p(c), r: *r },
        Kind::Arc { c, p1, p2 } => {
            let a = g.arc(c, p1, p2);
            if a.sweep >= std::f64::consts::TAU {
                return Some(Ok(seg_world(&Seg::Circle { c: a.c, r: a.r }, f)));
            }
            Seg::Arc { a: g.p(p1), b: v2::add(a.c, v2::from_angle(a.a1, a.r)), mid: a.mid }
        }
        Kind::Ellipse { c, a, q } => {
            let e = g.ellipse(c, a, q);
            Seg::Ellipse { c: e.c, u: e.u, ra: e.ra, rb: e.rb }
        }
        Kind::Spline { pts } => {
            let pts = spline_through(&pts.iter().map(|p| g.p(p)).collect::<Vec<_>>(), 16);
            return Some(Ok(Segment::Spline { points: pts.into_iter().map(|p| to_world(f, p)).collect() }));
        }
    };
    Some(Ok(seg_world(&seg, f)))
}

/// A region in world coordinates on frame `f`.
pub fn region_world(r: &Region, f: &Frame) -> oc_kernel::Region {
    let wire = |l: &profile::Loop| Wire::new(l.segs.iter().map(|s| seg_world(s, f)).collect());
    oc_kernel::Region { outer: wire(&r.outer), holes: r.holes.iter().map(wire).collect() }
}

/// A sweep path: the sketch's single connected chain, in world coordinates, plus its
/// start point and the direction from there to the point at 0.1 % of the first curve's
/// parameter range (where the TypeScript engine places a circular profile).
pub struct Path {
    pub wire: Wire,
    pub start: P3,
    pub start_dir: P3,
}

pub fn path_wire(g: &Geo, f: &Frame) -> Result<Path, FeatureError> {
    let ids: Vec<String> = g.entities.values().filter(|e| !matches!(e.kind, Kind::Point { .. }) && e.solid()).map(|e| e.id.clone()).collect();
    let chains = chain::order_chains(g, &ids);
    if chains.len() != 1 {
        return Err("The sweep path must be a single connected chain of sketch entities".into());
    }
    let w = |p: [f64; 2]| to_world(f, p);
    let mut segs = vec![];
    let mut first: Option<(P3, P3)> = None;
    for s in &chains[0].segs {
        let e = &g.entities[&s.ent];
        let (seg, start, near) = match &e.kind {
            Kind::Line { .. } => {
                let (a, b) = (w(g.p(&s.from)), w(g.p(&s.to)));
                (Segment::Line { a, b }, a, b)
            }
            Kind::Circle { c, r } => {
                let x = occt_x_dir(f.normal);
                let y = v3::cross(f.normal, x);
                let center = w(g.p(c));
                let at = |t: f64| v3::add(center, v3::add(v3::scale(x, r * t.cos()), v3::scale(y, r * t.sin())));
                (Segment::Circle { center, normal: f.normal, radius: *r }, at(0.0), at(0.001 * std::f64::consts::TAU))
            }
            Kind::Spline { pts } => {
                let mut p: Vec<[f64; 2]> = spline_through(&pts.iter().map(|x| g.p(x)).collect::<Vec<_>>(), 16);
                if pts.first() != Some(&s.from) {
                    p.reverse();
                }
                let (a, b) = (w(p[0]), w(p[1]));
                (Segment::Spline { points: p.into_iter().map(w).collect() }, a, b)
            }
            Kind::Arc { c, p1, .. } => {
                let c = g.p(c);
                let (a, b) = (v2::sub(g.p(&s.from), c), v2::sub(g.p(&s.to), c));
                let t0 = a[1].atan2(a[0]);
                let mut t1 = b[1].atan2(b[0]);
                // Arcs are stored counter-clockwise p1 → p2; traversed backwards from p2.
                if s.from == *p1 {
                    while t1 <= t0 {
                        t1 += std::f64::consts::TAU;
                    }
                } else {
                    while t1 >= t0 {
                        t1 -= std::f64::consts::TAU;
                    }
                }
                let r = a[0].hypot(a[1]);
                let at = |t: f64| w(v2::add(c, v2::from_angle(t, r)));
                let seg = Segment::Arc { a: w(g.p(&s.from)), mid: at((t0 + t1) / 2.0), b: w(g.p(&s.to)) };
                (seg, w(g.p(&s.from)), at(t0 + 0.001 * (t1 - t0)))
            }
            _ => continue,
        };
        if first.is_none() {
            let near = match &seg {
                Segment::Line { a, b } => v3::add(*a, v3::scale(v3::sub(*b, *a), 0.001)),
                _ => near,
            };
            first = Some((start, near));
        }
        segs.push(seg);
    }
    let (start, near) = first.ok_or("The sweep path must be a single connected chain of sketch entities")?;
    Ok(Path { wire: Wire::new(segs), start, start_dir: v3::norm(v3::sub(near, start)) })
}

/// The X direction OCCT's `gp_Ax2(P, N)` picks for a normal (where a full circle starts).
fn occt_x_dir(n: P3) -> P3 {
    let (a, b, c) = (n[0], n[1], n[2]);
    let (aa, ba, ca) = (a.abs(), b.abs(), c.abs());
    let d = if ba <= aa && ba <= ca {
        if aa > ca {
            [-c, 0.0, a]
        } else {
            [c, 0.0, -a]
        }
    } else if aa <= ba && aa <= ca {
        if ba > ca {
            [0.0, -c, b]
        } else {
            [0.0, c, -b]
        }
    } else if aa > ba {
        [-b, a, 0.0]
    } else {
        [b, -a, 0.0]
    };
    v3::norm(d)
}
