//! Evaluate > Measure (H1b), parts and assemblies: one path for both.
//!
//! The caller finds the selected faces and edges on their bodies (a part's by persistent
//! name, an occurrence's on its placed body) and [`measure`] does the rest. Every value comes
//! from the kernel's exact geometry (areas, lengths, circles, minimum distances) or from
//! closed forms on the analytic data it reports; nothing is read off a display mesh. Sketch
//! entities become one-edge bodies ([`oc_kernel::Kernel::curve`]) and reference planes squares large
//! enough to contain the nearest point, so they are measured like model edges and faces.
//!
//! Lengths in replies are millimetres, angles radians, points model (or assembly)
//! coordinates; `rel` and `delta` are in the coordinate system of `options.frame`. The
//! webview formats them (`src/app/measure.ts`).
use std::f64::consts::{PI, TAU};
use std::rc::Rc;

use oc_graph::math::{frame_for_plane, Frame as SketchFrame};
use oc_graph::sketch::{entity_curve, geo::Geo};
use oc_kernel::mass::Frame as Coords;
use oc_kernel::{v3, Curve, Distance, EdgeId, FaceId, Kernel, Region, Segment, Surface, Target, Topology, VertexId, Wire, P3};
use oc_kernel_occt::{Body, OcctKernel};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::engine::Reply;
use crate::mass::FrameArg;

/// Directions closer than this (sine of the angle) are parallel, or perpendicular.
const PARALLEL: f64 = 1e-9;
/// Longest list the dialog measures at once.
const MAX_ITEMS: usize = 200;

/// One selected item (`MeasureRef` in `src/kernel/protocol.ts`).
#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum MeasureRef {
    /// A face or edge of the part, by its reference.
    Face { sig: Box<oc_doc::FaceSig> },
    Edge { sig: Box<oc_doc::EdgeSig> },
    /// A vertex of the part, or any point.
    Vertex { p: P3 },
    /// A face, edge or vertex (`entity`) of an assembly's occurrence, by its index in the part.
    Occurrence { occ: usize, entity: String, index: u32 },
    /// A reference or standard plane; also the screen, for Projected On.
    Plane { origin: P3, normal: P3 },
    /// A reference or temporary axis.
    Axis { p: P3, d: P3 },
    /// A coordinate system.
    Csys { origin: P3, x: P3, y: P3 },
    /// One sketch entity (with the points it uses) on its sketch's frame; a point entity or
    /// an entity that is not in `sketch` is reported as missing.
    Sketch { frame: crate::engine::Frame, sketch: Box<oc_doc::SketchData>, entity: String },
    /// Point-to-Point: the point of `of` nearest `p`, or its end, middle, quadrant or centre
    /// point if one lies within `tol` of it. With `dir`, `p` and `dir` are the line of sight of
    /// the click and the point of `of` nearest to that line is meant.
    Snap {
        of: Box<MeasureRef>,
        p: P3,
        #[serde(default)]
        dir: Option<P3>,
        tol: f64,
    },
}

impl MeasureRef {
    /// The entity itself (what Point-to-Point snaps to).
    pub fn entity(&self) -> &MeasureRef {
        match self {
            MeasureRef::Snap { of, .. } => of.entity(),
            r => r,
        }
    }
}

/// Where a distance to an arc or circle is taken.
#[derive(Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Cond {
    #[default]
    Center,
    Minimum,
    Maximum,
}

/// Arc/Circle Measurements.
#[derive(Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ArcMode {
    #[default]
    Center,
    Minimum,
    Maximum,
    /// `first` and `second` say it for each of the two items.
    Custom,
}

/// The Measure dialog's options, for `engine_measure` and `asm_measure`.
#[derive(Deserialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct MeasureOptions {
    pub arc: ArcMode,
    pub first: Cond,
    pub second: Cond,
    /// Projected On: a plane or planar face.
    pub project: Option<MeasureRef>,
    /// XYZ Relative To: a coordinate system; none: the model's.
    pub frame: Option<FrameArg>,
}

/// A face, edge or vertex found on a body.
#[derive(Clone)]
pub struct Located {
    pub body: Body,
    pub topo: Rc<Topology>,
    pub at: Entity,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Entity {
    Face(FaceId),
    Edge(EdgeId),
    Vertex(VertexId),
}

/// Exact geometry of an item, as far as the distances need it.
#[derive(Clone, Debug)]
enum Geom {
    Point(P3),
    Line { a: P3, d: P3 },
    Circle(Arc),
    /// Any other edge.
    Curve,
    PlaneFace { origin: P3, normal: P3 },
    /// `full`: the face goes all the way round.
    Cylinder { p: P3, d: P3, r: f64, full: bool },
    Sphere { c: P3, r: f64, full: bool },
    /// Any other face.
    Surface,
    Plane { origin: P3, normal: P3 },
    Axis { p: P3, d: P3 },
    Csys { origin: P3, axes: [P3; 3] },
}

/// A circular edge: points at `c + r (x cos t + y sin t)`, `0 ≤ t ≤ sweep`.
#[derive(Clone, Copy, Debug)]
struct Arc {
    c: P3,
    n: P3,
    r: f64,
    x: P3,
    y: P3,
    sweep: f64,
}

impl Arc {
    fn new(c: P3, n: P3, r: f64, start: P3, mid: P3, end: P3) -> Option<Arc> {
        let mut n = v3::unit(n)?;
        let x = v3::unit(v3::sub(start, c))?;
        let mut y = v3::cross(n, x);
        if v3::dist(start, end) < 1e-7 {
            return Some(Arc { c, n, r, x, y, sweep: TAU });
        }
        let angle = |p: P3, y: P3| {
            let d = v3::sub(p, c);
            v3::dot(d, y).atan2(v3::dot(d, x)).rem_euclid(TAU)
        };
        if angle(mid, y) > angle(end, y) {
            n = v3::scale(n, -1.0);
            y = v3::scale(y, -1.0);
        }
        Some(Arc { c, n, r, x, y, sweep: angle(end, y) })
    }

    fn full(&self) -> bool {
        self.sweep >= TAU
    }

    fn at(&self, t: f64) -> P3 {
        v3::add(self.c, v3::add(v3::scale(self.x, self.r * t.cos()), v3::scale(self.y, self.r * t.sin())))
    }

    /// The point farthest from `q`.
    fn farthest(&self, q: P3) -> P3 {
        let d = v3::sub(self.c, q);
        let (dx, dy) = (v3::dot(d, self.x), v3::dot(d, self.y));
        // Straight above the centre every point is as far: take the start.
        let t = if dx.hypot(dy) < 1e-12 { 0.0 } else { dy.atan2(dx).rem_euclid(TAU) };
        if t <= self.sweep {
            return self.at(t);
        }
        let (a, b) = (self.at(0.0), self.at(self.sweep));
        if v3::dist(a, q) >= v3::dist(b, q) {
            a
        } else {
            b
        }
    }
}

/// One item, ready to measure.
struct Operand {
    geom: Geom,
    /// The kernel entity, unless it is a point, an infinite plane or an axis.
    on: Option<Located>,
    /// A point on the item, where its callout points.
    anchor: P3,
    item: Value,
}

/// What a side of a pair is when its arcs, circles and cylinders are measured from the centre.
#[derive(Clone, Copy)]
enum Round {
    Arc(Arc),
    Cylinder { p: P3, d: P3, r: f64 },
    Sphere { c: P3, r: f64, full: bool },
}

impl Operand {
    fn point(p: P3) -> Operand {
        Operand { geom: Geom::Point(p), on: None, anchor: p, item: Value::Null }
    }

    fn axis(p: P3, d: P3) -> Operand {
        Operand { geom: Geom::Axis { p, d }, on: None, anchor: p, item: Value::Null }
    }

    fn round(&self) -> Option<Round> {
        match self.geom {
            Geom::Circle(a) => Some(Round::Arc(a)),
            Geom::Cylinder { p, d, r, .. } => Some(Round::Cylinder { p, d, r }),
            Geom::Sphere { c, r, full } => Some(Round::Sphere { c, r, full }),
            _ => None,
        }
    }

    /// The item with its arc, circle, cylinder or sphere replaced by its centre (line).
    fn centered(&self) -> Option<Operand> {
        self.round().map(|r| match r {
            Round::Arc(a) => Operand::point(a.c),
            Round::Sphere { c, .. } => Operand::point(c),
            Round::Cylinder { p, d, .. } => Operand::axis(p, d),
        })
    }

    /// Unit normal of a plane or planar face.
    fn normal(&self) -> Option<(P3, P3)> {
        match self.geom {
            Geom::PlaneFace { origin, normal } | Geom::Plane { origin, normal } => Some((origin, normal)),
            _ => None,
        }
    }

    /// A straight edge, sketch line or axis: a point and the unit direction.
    fn line(&self) -> Option<(P3, P3)> {
        match self.geom {
            Geom::Line { a, d } | Geom::Axis { p: a, d } => Some((a, d)),
            _ => None,
        }
    }
}

fn err(e: oc_kernel::KernelError) -> String {
    e.to_string()
}

fn target(l: &Located) -> Target<'_, Body> {
    match l.at {
        Entity::Face(f) => Target::Face(&l.body, f),
        Entity::Edge(e) => Target::Edge(&l.body, e),
        Entity::Vertex(v) => Target::Vertex(&l.body, v),
    }
}

/// Coordinates of a point in the output coordinate system.
fn rel(f: &Coords, p: P3) -> P3 {
    vec_in(f, v3::sub(p, f.origin))
}

fn vec_in(f: &Coords, v: P3) -> P3 {
    [v3::dot(v, f.x), v3::dot(v, f.y), v3::dot(v, f.z)]
}

/// An item's geometry, its report and its callout's point. `None`: the entity is gone.
fn operand(k: &OcctKernel, r: &MeasureRef, on: Option<Located>, f: &Coords) -> Result<Option<Operand>, String> {
    let point = |p: P3, kind: &str| Operand { item: json!({ "kind": kind, "point": p, "rel": rel(f, p), "anchor": p }), ..Operand::point(p) };
    Ok(match r {
        MeasureRef::Vertex { p } => Some(point(*p, "point")),
        MeasureRef::Plane { origin, normal } => v3::unit(*normal).map(|n| Operand {
            geom: Geom::Plane { origin: *origin, normal: n },
            on: None,
            anchor: *origin,
            item: json!({ "kind": "plane", "dir": n, "anchor": origin }),
        }),
        MeasureRef::Axis { p, d } => v3::unit(*d).map(|d| Operand { item: json!({ "kind": "axis", "dir": d, "anchor": p }), ..Operand::axis(*p, d) }),
        MeasureRef::Csys { origin, x, y } => Coords::from_axes(*origin, *x, *y).map(|c| Operand {
            geom: Geom::Csys { origin: *origin, axes: [c.x, c.y, c.z] },
            on: None,
            anchor: *origin,
            item: json!({ "kind": "csys", "point": origin, "rel": rel(f, *origin), "anchor": origin }),
        }),
        MeasureRef::Sketch { frame, sketch, entity } => {
            let fr = SketchFrame { origin: frame.origin, x: frame.x, y: frame.y, normal: frame.normal };
            match entity_curve(&Geo::new(sketch), entity, &fr) {
                None => None,
                Some(Err(p)) if p.iter().all(|x| x.is_finite()) => Some(point(p, "point")),
                Some(Err(_)) => None,
                Some(Ok(seg)) => {
                    let body = k.curve(&seg).map_err(err)?;
                    let topo = Rc::new(k.topology(&body).map_err(err)?);
                    entity_operand(k, Located { body, topo, at: Entity::Edge(EdgeId(0)) }, f)?
                }
            }
        }
        MeasureRef::Snap { of, p, dir, tol } => match operand(k, of, on, f)? {
            None => None,
            Some(o) => {
                let p = match dir.and_then(v3::unit) {
                    Some(d) => minimum(k, &Operand::axis(*p, d), &o)?.b,
                    None => *p,
                };
                let (q, snap) = snap(k, &o, p, *tol)?;
                let mut o = point(q, "point");
                o.item["snap"] = json!(snap);
                Some(o)
            }
        },
        MeasureRef::Face { .. } | MeasureRef::Edge { .. } | MeasureRef::Occurrence { .. } => match on {
            Some(l) => entity_operand(k, l, f)?,
            None => None,
        },
    })
}

/// A face, edge or vertex of a body.
fn entity_operand(k: &OcctKernel, l: Located, f: &Coords) -> Result<Option<Operand>, String> {
    let topo = l.topo.clone();
    let (geom, anchor, item) = match l.at {
        Entity::Vertex(v) => {
            let Some(p) = topo.vertices.get(v.index()).copied() else { return Ok(None) };
            (Geom::Point(p), p, json!({ "kind": "point", "point": p, "rel": rel(f, p), "anchor": p }))
        }
        Entity::Edge(e) => {
            let Some(e) = topo.edges.get(e.index()) else { return Ok(None) };
            let mut item = json!({ "kind": "edge", "curve": e.curve.name(), "length": e.length, "anchor": e.mid });
            let geom = match e.curve {
                Curve::Line => match v3::unit(v3::sub(e.end, e.start)) {
                    Some(d) => {
                        item["dir"] = json!(d);
                        Geom::Line { a: e.start, d }
                    }
                    None => Geom::Curve,
                },
                Curve::Circle { center, normal, radius } => match Arc::new(center, normal, radius, e.start, e.mid, e.end) {
                    Some(a) => {
                        item["circle"] = json!({ "center": center, "rel": rel(f, center), "diameter": 2.0 * radius, "radius": radius, "normal": a.n, "full": a.full(), "sweep": a.sweep });
                        Geom::Circle(a)
                    }
                    None => Geom::Curve,
                },
                _ => Geom::Curve,
            };
            (geom, e.mid, item)
        }
        Entity::Face(id) => {
            let Some(x) = topo.faces.get(id.index()) else { return Ok(None) };
            // Perimeter: every boundary, the holes' included; a seam is no boundary.
            let edges = x.edges.iter().filter_map(|e| topo.edges.get(e.index()));
            let full = x.edges.iter().any(|e| topo.edges.get(e.index()).is_some_and(|e| e.seam));
            let perimeter: f64 = edges.filter(|e| !e.seam).map(|e| e.length).sum();
            // The centroid may lie off the face (a hole, a curved face): the nearest place on it.
            let anchor = k.distance(Target::Point(x.centroid), Target::Face(&l.body, id)).map_or(x.centroid, |d| d.b);
            let mut item = json!({ "kind": "face", "surface": x.surface.name(), "area": x.area, "perimeter": perimeter, "anchor": anchor });
            let geom = match x.surface {
                Surface::Plane { .. } => {
                    item["dir"] = json!(x.normal);
                    v3::unit(x.normal).map_or(Geom::Surface, |normal| Geom::PlaneFace { origin: x.centroid, normal })
                }
                Surface::Cylinder { axis, radius } => {
                    item["radius"] = json!(radius);
                    item["diameter"] = json!(2.0 * radius);
                    match v3::unit(axis.dir) {
                        Some(d) => {
                            // The axis point beside the face, for the callout.
                            let p = v3::add(axis.origin, v3::scale(d, v3::dot(v3::sub(x.centroid, axis.origin), d)));
                            item["axis"] = json!({ "p": p, "d": d });
                            Geom::Cylinder { p, d, r: radius, full }
                        }
                        None => Geom::Surface,
                    }
                }
                Surface::Sphere { center, radius } => {
                    item["radius"] = json!(radius);
                    item["diameter"] = json!(2.0 * radius);
                    item["point"] = json!(center);
                    item["rel"] = json!(rel(f, center));
                    Geom::Sphere { c: center, r: radius, full: (x.area - 4.0 * PI * radius * radius).abs() < 1e-6 * x.area }
                }
                _ => Geom::Surface,
            };
            (geom, anchor, item)
        }
    };
    Ok(Some(Operand { geom, on: Some(l), anchor, item }))
}

/// Point-to-Point: a distinguished point of the item within `tol` of `p`, else its nearest
/// point to `p`, and what it is.
fn snap(k: &OcctKernel, o: &Operand, p: P3, tol: f64) -> Result<(P3, &'static str), String> {
    let mut at: Vec<(P3, &'static str)> = vec![];
    if let Some(Located { topo, at: Entity::Edge(e), .. }) = &o.on {
        let e = &topo.edges[e.index()];
        if v3::dist(e.start, e.end) > 1e-7 {
            at.extend([(e.start, "end"), (e.end, "end"), (e.mid, "midpoint")]);
        }
    }
    match &o.geom {
        Geom::Point(q) | Geom::Csys { origin: q, .. } => return Ok((*q, "point")),
        Geom::Circle(a) => {
            at.push((a.c, "center"));
            // Quadrant points: along the axes a sketch on the circle's plane would have.
            let f = frame_for_plane(a.c, a.n);
            for d in [f.x, f.y, v3::scale(f.x, -1.0), v3::scale(f.y, -1.0)] {
                let t = v3::dot(d, a.y).atan2(v3::dot(d, a.x)).rem_euclid(TAU);
                if t <= a.sweep {
                    at.push((a.at(t), "quadrant"));
                }
            }
        }
        _ => {}
    }
    let near = at.into_iter().map(|(q, s)| (v3::dist(p, q), q, s)).filter(|x| x.0 <= tol).min_by(|a, b| a.0.total_cmp(&b.0));
    if let Some((_, q, s)) = near {
        return Ok((q, s));
    }
    Ok((minimum(k, &Operand::point(p), o)?.b, "nearest"))
}

/// The minimum distance between two items; reference planes and axes are infinite.
fn minimum(k: &OcctKernel, a: &Operand, b: &Operand) -> Result<Distance, String> {
    let flip = |d: Distance| Distance { distance: d.distance, a: d.b, b: d.a };
    let pair = |a: P3, b: P3| Distance { distance: v3::dist(a, b), a, b };
    let origin = |g: &Geom| match g {
        Geom::Point(p) | Geom::Csys { origin: p, .. } => Some(*p),
        _ => None,
    };
    // Points against points, planes and lines, and infinite items against each other.
    match (&a.geom, &b.geom) {
        (g, h) if origin(g).is_some() && origin(h).is_some() => return Ok(pair(origin(g).unwrap_or_default(), origin(h).unwrap_or_default())),
        (Geom::Plane { origin: o1, normal: n1 }, Geom::Plane { origin: o2, normal: n2 }) => {
            let u = v3::cross(*n1, *n2);
            if v3::len(u) < PARALLEL {
                let d = v3::dot(v3::sub(*o2, *o1), *n1);
                return Ok(pair(v3::sub(*o2, v3::scale(*n1, d)), *o2));
            }
            let (d1, d2) = (v3::dot(*o1, *n1), v3::dot(*o2, *n2));
            let p = v3::scale(v3::add(v3::scale(v3::cross(*n2, u), d1), v3::scale(v3::cross(u, *n1), d2)), 1.0 / v3::dot(u, u));
            return Ok(pair(p, p));
        }
        (Geom::Plane { origin, normal }, Geom::Axis { p, d }) => {
            let (h, s) = (v3::dot(v3::sub(*p, *origin), *normal), v3::dot(*d, *normal));
            if s.abs() < PARALLEL {
                return Ok(pair(v3::sub(*p, v3::scale(*normal, h)), *p));
            }
            let q = v3::sub(*p, v3::scale(*d, h / s));
            return Ok(pair(q, q));
        }
        (Geom::Axis { .. }, Geom::Plane { .. }) => return minimum(k, b, a).map(flip),
        (Geom::Axis { p: p1, d: d1 }, Geom::Axis { p: p2, d: d2 }) => {
            let w = v3::sub(*p2, *p1);
            let c = v3::cross(*d1, *d2);
            let cc = v3::dot(c, c);
            if cc.sqrt() < PARALLEL {
                let along = v3::dot(w, *d1);
                return Ok(pair(v3::add(*p1, v3::scale(*d1, along)), *p2));
            }
            let t = v3::dot(v3::cross(w, *d2), c) / cc;
            let s = v3::dot(v3::cross(w, *d1), c) / cc;
            return Ok(pair(v3::add(*p1, v3::scale(*d1, t)), v3::add(*p2, v3::scale(*d2, s))));
        }
        _ => {}
    }
    // An infinite plane or axis against something finite: the part of it that holds the
    // nearest point (the other item's shadow on it) as an exact face or edge.
    let cover = |x: &Operand, other: &Operand| -> Result<Option<Located>, String> {
        if !matches!(x.geom, Geom::Plane { .. } | Geom::Axis { .. }) {
            return Ok(None);
        }
        let (c, r) = match (&other.on, origin(&other.geom)) {
            (Some(l), _) => {
                let b = k.bounding_box(&l.body).map_err(err)?;
                (v3::scale(v3::add(b.min, b.max), 0.5), b.diagonal() / 2.0 + 1.0)
            }
            (None, Some(p)) => (p, 1.0),
            (None, None) => return Err("this item cannot be measured".into()),
        };
        Ok(Some(match x.geom {
            Geom::Plane { origin, normal } => {
                let f = frame_for_plane(origin, normal);
                let c = v3::sub(c, v3::scale(normal, v3::dot(v3::sub(c, origin), normal)));
                let q = |i: f64, j: f64| v3::add(c, v3::add(v3::scale(f.x, i * r), v3::scale(f.y, j * r)));
                let body = k.planar_face(&Region::new(Wire::polygon(&[q(-1.0, -1.0), q(1.0, -1.0), q(1.0, 1.0), q(-1.0, 1.0)]))).map_err(err)?;
                Located { body, topo: Rc::default(), at: Entity::Face(FaceId(0)) }
            }
            _ => {
                let Geom::Axis { p, d } = x.geom else { return Ok(None) };
                let c = v3::add(p, v3::scale(d, v3::dot(v3::sub(c, p), d)));
                let body = k.curve(&Segment::Line { a: v3::sub(c, v3::scale(d, r)), b: v3::add(c, v3::scale(d, r)) }).map_err(err)?;
                Located { body, topo: Rc::default(), at: Entity::Edge(EdgeId(0)) }
            }
        }))
    };
    let (ca, cb) = (cover(a, b)?, cover(b, a)?);
    let side = |x: &Operand, c: &'_ Option<Located>| -> Option<(Option<Located>, P3)> {
        c.clone().or_else(|| x.on.clone()).map(|l| (Some(l), x.anchor)).or_else(|| origin(&x.geom).map(|p| (None, p)))
    };
    let (Some((la, pa)), Some((lb, pb))) = (side(a, &ca), side(b, &cb)) else { return Err("this item cannot be measured".into()) };
    let ta = la.as_ref().map_or(Target::Point(pa), target);
    let tb = lb.as_ref().map_or(Target::Point(pb), target);
    k.distance(ta, tb).map_err(err)
}

/// A pair's distance under Arc/Circle Measurements, and whether the option could be applied
/// (a maximum to a part of a cylinder, for example, cannot; the minimum is given then).
struct Measured {
    d: Distance,
    /// The condition used on each side; `None`: the side has no arc, circle, cylinder or sphere.
    used: [Option<Cond>; 2],
    fallback: bool,
}

fn conditioned(k: &OcctKernel, a: &Operand, b: &Operand, opts: &MeasureOptions) -> Result<Measured, String> {
    let of = |x: &Operand, custom: Cond| {
        x.round().map(|_| match opts.arc {
            ArcMode::Center => Cond::Center,
            ArcMode::Minimum => Cond::Minimum,
            ArcMode::Maximum => Cond::Maximum,
            ArcMode::Custom => custom,
        })
    };
    let used = [of(a, opts.first), of(b, opts.second)];
    let is = |i: usize, c: Cond| used[i] == Some(c);
    // No condition but Minimum: the kernel's minimum between the entities themselves.
    if used.iter().all(|c| matches!(c, None | Some(Cond::Minimum))) {
        return Ok(Measured { d: minimum(k, a, b)?, used, fallback: false });
    }
    let fall = |k: &OcctKernel| -> Result<Measured, String> {
        Ok(Measured { d: minimum(k, a, b)?, used: used.map(|c| c.map(|_| Cond::Minimum)), fallback: true })
    };
    let ok = |a: P3, b: P3| Ok(Measured { d: Distance { distance: v3::dist(a, b), a, b }, used, fallback: false });
    let (ra, rb) = (a.round(), b.round());
    let ca = a.centered();
    let cb = b.centered();
    let (a0, b0) = (ca.as_ref().unwrap_or(a), cb.as_ref().unwrap_or(b));

    let cylinder = |r: &Option<Round>| matches!(r, Some(Round::Cylinder { .. }));
    if cylinder(&ra) || cylinder(&rb) {
        let centers = used.iter().all(|c| matches!(c, None | Some(Cond::Center)));
        if !cylinder_pair(a, b, centers) || !cylinder_pair(b, a, centers) {
            return fall(k);
        }
        let d0 = minimum(k, a0, b0)?;
        if centers {
            return Ok(Measured { d: d0, used, fallback: false });
        }
        // A whole circle or cylinder reaches `r` beyond its centre, and `r` towards it.
        let radius = |r: &Option<Round>| match r {
            Some(Round::Arc(a)) => a.r,
            Some(Round::Cylinder { r, .. } | Round::Sphere { r, .. }) => *r,
            None => 0.0,
        };
        let (r1, r2) = (radius(&ra), radius(&rb));
        let axis = match (&ra, &rb) {
            (Some(Round::Cylinder { d, .. }), _) | (_, Some(Round::Cylinder { d, .. })) => *d,
            _ => return fall(k),
        };
        let u = v3::unit(v3::sub(d0.b, d0.a)).filter(|_| d0.distance > 1e-9).unwrap_or_else(|| match (a0.normal(), b0.normal()) {
            (Some((_, n)), _) | (_, Some((_, n))) => n,
            _ => frame_for_plane([0.0; 3], axis).x,
        });
        let (mut pa, mut pb) = (d0.a, d0.b);
        if is(0, Cond::Maximum) {
            pa = v3::sub(pa, v3::scale(u, r1));
        }
        if is(1, Cond::Maximum) {
            pb = v3::add(pb, v3::scale(u, r2));
        }
        let toward = |from: P3, to: P3, r: f64, u: P3| v3::add(from, v3::scale(v3::unit(v3::sub(to, from)).filter(|_| v3::dist(from, to) > 1e-9).unwrap_or(u), r));
        if is(0, Cond::Minimum) {
            pa = toward(d0.a, pb, r1, u);
        }
        if is(1, Cond::Minimum) {
            pb = toward(d0.b, pa, r2, v3::scale(u, -1.0));
        }
        return ok(pa, pb);
    }

    // Arcs, circles and spheres: their centres are points.
    let partial = |r: &Option<Round>| matches!(r, Some(Round::Sphere { full: false, .. }));
    if is(0, Cond::Maximum) && partial(&ra) || is(1, Cond::Maximum) && partial(&rb) {
        return fall(k);
    }
    let farthest = |r: &Round, q: P3| match r {
        Round::Arc(a) => a.farthest(q),
        Round::Sphere { c, r, .. } => v3::sub(*c, v3::scale(v3::unit(v3::sub(q, *c)).unwrap_or([1.0, 0.0, 0.0]), *r)),
        Round::Cylinder { p, .. } => *p,
    };
    let center = |r: &Round| match r {
        Round::Arc(a) => a.c,
        Round::Sphere { c, .. } => *c,
        Round::Cylinder { p, .. } => *p,
    };
    match (used, &ra, &rb) {
        ([Some(Cond::Maximum), Some(Cond::Maximum)], Some(x), Some(y)) => {
            let (pa, pb) = match (x, y) {
                // The farthest pair: along the first arc, the farthest point of the second.
                (Round::Arc(p), Round::Arc(q)) => {
                    let t = maximize(p.sweep, p.full(), |t| Ok(v3::dist(p.at(t), q.farthest(p.at(t)))))?;
                    (p.at(t), q.farthest(p.at(t)))
                }
                // From a sphere: through its centre.
                (Round::Sphere { c, .. }, _) => {
                    let q = farthest(y, *c);
                    (farthest(x, q), q)
                }
                _ => {
                    let q = farthest(x, center(y));
                    (q, farthest(y, q))
                }
            };
            ok(pa, pb)
        }
        ([Some(Cond::Maximum), Some(Cond::Minimum)], Some(x), Some(y)) => {
            let p = farthest(x, center(y));
            ok(p, minimum(k, &Operand::point(p), b)?.b)
        }
        ([Some(Cond::Minimum), Some(Cond::Maximum)], Some(x), Some(y)) => {
            let q = farthest(y, center(x));
            ok(minimum(k, a, &Operand::point(q))?.a, q)
        }
        ([Some(Cond::Maximum), Some(Cond::Center)], Some(x), Some(y)) => ok(farthest(x, center(y)), center(y)),
        ([Some(Cond::Center), Some(Cond::Maximum)], Some(x), Some(y)) => ok(center(x), farthest(y, center(x))),
        ([Some(Cond::Minimum), Some(Cond::Center)], ..) => Ok(Measured { d: minimum(k, a, b0)?, used, fallback: false }),
        ([Some(Cond::Center), Some(Cond::Minimum)], ..) => Ok(Measured { d: minimum(k, a0, b)?, used, fallback: false }),
        ([Some(Cond::Maximum), None], Some(x), _) => {
            let (p, q) = farthest_from(k, x, b)?;
            ok(p, q)
        }
        ([None, Some(Cond::Maximum)], _, Some(y)) => {
            let (q, p) = farthest_from(k, y, a)?;
            ok(p, q)
        }
        // Centres only.
        _ => Ok(Measured { d: minimum(k, a0, b0)?, used, fallback: false }),
    }
}

/// Can `b`'s distance be taken from the centre line of `a`, if `a` is a cylinder? For the
/// centre, from anything but a face that is not parallel to it; for a minimum or maximum
/// condition, only where the cylinder's cross-section shows it: from points and from what is
/// parallel to the cylinder.
fn cylinder_pair(a: &Operand, b: &Operand, centers: bool) -> bool {
    let Geom::Cylinder { d, full, .. } = a.geom else { return true };
    let along = |v: P3| v3::len(v3::cross(d, v)) < PARALLEL;
    match b.geom {
        Geom::PlaneFace { normal, .. } | Geom::Plane { normal, .. } => (centers || full) && v3::dot(d, normal).abs() < PARALLEL,
        Geom::Surface => false,
        Geom::Curve => centers,
        Geom::Point(_) | Geom::Csys { .. } => centers || full,
        Geom::Sphere { full: f, .. } => centers || (full && f),
        Geom::Line { d: v, .. } | Geom::Axis { d: v, .. } => centers || (full && along(v)),
        Geom::Circle(c) => centers || (full && c.full() && along(c.n)),
        Geom::Cylinder { d: v, full: f, .. } => centers || (full && f && along(v)),
    }
}

/// The point of an arc, circle or sphere farthest from an item that has no centre, with the
/// item's point nearest to it.
fn farthest_from(k: &OcctKernel, r: &Round, x: &Operand) -> Result<(P3, P3), String> {
    let nearest = |p: P3| minimum(k, &Operand::point(p), x).map(|d| (d.distance, d.b));
    match r {
        Round::Arc(a) => {
            if let Geom::Point(q) | Geom::Csys { origin: q, .. } = x.geom {
                return Ok((a.farthest(q), q));
            }
            let t = maximize(a.sweep, a.full(), |t| match x.geom {
                Geom::Plane { origin, normal } => Ok(v3::dot(v3::sub(a.at(t), origin), normal).abs()),
                _ => nearest(a.at(t)).map(|d| d.0),
            })?;
            Ok((a.at(t), nearest(a.at(t))?.1))
        }
        Round::Sphere { c, r, .. } => {
            let q = nearest(*c)?.1;
            let u = v3::unit(v3::sub(*c, q)).filter(|_| v3::dist(*c, q) > 1e-9).or(x.normal().map(|n| n.1)).unwrap_or([1.0, 0.0, 0.0]);
            Ok((v3::add(*c, v3::scale(u, *r)), q))
        }
        Round::Cylinder { .. } => Err("this item cannot be measured".into()),
    }
}

/// The parameter in `0..=sweep` with the largest `f`: samples, then golden-section search
/// around the best one. `closed`: the range is a full turn.
fn maximize(sweep: f64, closed: bool, f: impl Fn(f64) -> Result<f64, String>) -> Result<f64, String> {
    const N: usize = 48;
    let step = sweep / N as f64;
    let mut best = (0, f64::NEG_INFINITY);
    for i in 0..=N {
        let v = f(step * i as f64)?;
        if v > best.1 + 1e-12 {
            best = (i, v);
        }
    }
    let t0 = step * best.0 as f64;
    let (mut lo, mut hi) = (t0 - step, t0 + step);
    if !closed {
        (lo, hi) = (lo.max(0.0), hi.min(sweep));
    }
    let g = (5f64.sqrt() - 1.0) / 2.0;
    let (mut c, mut d) = (hi - g * (hi - lo), lo + g * (hi - lo));
    let (mut fc, mut fd) = (f(c)?, f(d)?);
    while hi - lo > 1e-10 {
        if fc >= fd {
            (hi, d, fd) = (d, c, fc);
            c = hi - g * (hi - lo);
            fc = f(c)?;
        } else {
            (lo, c, fc) = (c, d, fd);
            d = lo + g * (hi - lo);
            fd = f(d)?;
        }
    }
    let t = (lo + hi) / 2.0;
    // The maximum may be exactly at a sample (an end of the arc, a symmetric place).
    Ok(if f(t)? > best.1 + 1e-12 { t } else { t0 })
}

/// What the dialog reports about two items besides their distance.
fn pair(a: &Operand, b: &Operand, m: &Measured, project: Option<P3>, f: &Coords) -> Value {
    let v = v3::sub(m.d.b, m.d.a);
    let mut out = json!({
        "distance": m.d.distance,
        "p1": m.d.a,
        "p2": m.d.b,
        "delta": vec_in(f, v),
        "arcs": m.used.iter().any(Option::is_some),
        "used": m.used.map(|c| c.map(|c| match c { Cond::Center => "center", Cond::Minimum => "minimum", Cond::Maximum => "maximum" })),
        "fallback": m.fallback,
    });
    // Angle, parallel, perpendicular and normal distance of planes and lines.
    let (na, nb, la, lb) = (a.normal(), b.normal(), a.line(), b.line());
    let sides = match (na.or(la), nb.or(lb)) {
        (Some(x), Some(y)) => Some((x, y, na.is_some() == nb.is_some())),
        _ => None,
    };
    if let Some(((o1, d1), (o2, d2), alike)) = sides {
        let (s, c) = (v3::len(v3::cross(d1, d2)), v3::dot(d1, d2).abs());
        // Between a plane and a line the angle is to the plane, not to its normal.
        let (parallel, perpendicular) = if alike { (s < PARALLEL, c < PARALLEL) } else { (c < PARALLEL, s < PARALLEL) };
        let angle = if alike { s.atan2(c) } else { c.atan2(s) };
        out["angle"] = json!(if parallel { 0.0 } else if perpendicular { PI / 2.0 } else { angle });
        out["parallel"] = json!(parallel);
        out["perpendicular"] = json!(perpendicular);
        if parallel {
            let w = v3::sub(o2, o1);
            out["normalDistance"] = json!(match (na, nb) {
                (Some((_, n)), _) | (_, Some((_, n))) => v3::dot(w, n).abs(),
                _ => v3::len(v3::cross(w, d1)),
            });
        }
    }
    if let (Geom::Csys { axes: p, .. }, Geom::Csys { axes: q, .. }) = (&a.geom, &b.geom) {
        // The second system in the first: roll about X, pitch about Y, yaw about Z.
        let r = |i: usize, j: usize| v3::dot(p[i], q[j]);
        out["rotation"] = json!([(-r(1, 2)).atan2(r(2, 2)), r(0, 2).clamp(-1.0, 1.0).asin(), (-r(0, 1)).atan2(r(0, 0))]);
    }
    if let Some(n) = project {
        let h = v3::dot(v, n);
        out["projected"] = json!({ "distance": v3::len(v3::sub(v, v3::scale(n, h))), "normal": h.abs() });
    }
    out
}

/// Measure the items (`refs[i]` found at `on[i]`) and the Projected On plane.
pub fn measure(k: &OcctKernel, refs: &[MeasureRef], on: Vec<Option<Located>>, project_on: Option<Located>, opts: &MeasureOptions) -> Reply {
    let f = match &opts.frame {
        None => Coords::WORLD,
        Some(f) => Coords::from_axes(f.origin, f.x, f.y).ok_or("the coordinate system has parallel axes")?,
    };
    if refs.len() > MAX_ITEMS {
        return Err(format!("Measure takes up to {MAX_ITEMS} items"));
    }
    let project = match &opts.project {
        None => None,
        Some(r) => operand(k, r, project_on, &f)?.and_then(|o| o.normal()).map(|n| n.1),
    };
    let mut ops = vec![];
    for (r, l) in refs.iter().zip(on) {
        ops.push(operand(k, r, l, &f)?);
    }
    let items: Vec<Value> = ops.iter().map(|o| o.as_ref().map_or(Value::Null, |o| o.item.clone())).collect();
    let mut out = json!({ "items": items, "pair": null, "distance": null, "totals": {} });
    if let [Some(a), Some(b)] = &ops[..] {
        let m = conditioned(k, a, b, opts)?;
        out["distance"] = json!({ "distance": m.d.distance, "p1": m.d.a, "p2": m.d.b });
        out["pair"] = pair(a, b, &m, project, &f);
    }
    if ops.len() > 1 {
        // Several edges: their total length; several faces: their total area.
        for (kind, key) in [("edge", "length"), ("face", "area")] {
            let of: Vec<f64> = items.iter().filter(|i| i["kind"] == kind).filter_map(|i| i[key].as_f64()).collect();
            if of.len() == items.len() {
                out["totals"][key] = json!(of.iter().sum::<f64>());
            }
        }
    }
    // A single planar face on the projection plane: a parallel projection scales its area
    // by the cosine of the angle between the planes.
    if let ([Some(o)], Some(n)) = (&ops[..], project) {
        if let Geom::PlaneFace { normal, .. } = o.geom {
            let c = v3::dot(normal, n).abs();
            out["projectedArea"] = json!(o.item["area"].as_f64().unwrap_or(0.0) * if c < PARALLEL { 0.0 } else { c });
        }
    }
    Ok(out)
}
