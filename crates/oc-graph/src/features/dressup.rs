//! Fillet and chamfer (`applyDressup` in `engine.ts`), also re-applied per instance by
//! patterns and mirrors.

use oc_doc::{ChamferFeature, ChamferType, EdgeRadii, EdgeSig, FaceSig, FilletFeature, FilletType};
use oc_kernel::{
    ChamferEdge, ChamferSize, EdgeId, FaceBlendSize, FaceBlendSpec, FaceId, FilletEdge, FullRoundSpec, Kernel, Radius, Surface, Topology, VertexChamferSpec, VertexId,
};
use oc_naming::signature::{nearest_edge, nearest_face, surface_name};

use crate::eval::{Ctx, DressKind, Dressup, FResult, Shape};
use crate::math::{v3, P3};
use crate::resolve::{edge_sig, face_sig, missing};

pub fn of_fillet(f: &FilletFeature) -> Dressup {
    let sets = match f.fillet_type {
        Some(FilletType::Face) => vec![f.set1.clone(), f.set2.clone()],
        Some(FilletType::FullRound) => vec![f.set1.clone(), f.center.clone(), f.set2.clone()],
        None => vec![],
    };
    Dressup { kind: DressKind::Fillet(f.clone()), edges: f.edges.clone(), radii: vec![], faces: f.faces.clone(), sets, exact: false }
}

pub fn of_chamfer(f: &ChamferFeature) -> Dressup {
    let sets = if f.chamfer_type == Some(ChamferType::FaceFace) { vec![f.set1.clone(), f.set2.clone()] } else { vec![] };
    Dressup { kind: DressKind::Chamfer(f.clone()), edges: f.edges.clone(), radii: vec![], faces: vec![], sets, exact: false }
}

/// How far an instance's edge or face may be from where the pattern's transform puts it.
/// Transformed copies are exact to modelling precision, so only a small error is allowed.
const INSTANCE_EDGE: f64 = 0.05;
const INSTANCE_FACE: f64 = 0.5;

/// The face an unequal chamfer measures its first distance on.
///
/// The TypeScript engine takes "the edge's first face" in replicad's (OCCT traversal)
/// order, an enumeration artefact the kernel trait does not reproduce (E3 finding 3).
/// Resolved by geometry instead: the face on the left of the edge as it runs from its
/// start to its end, i.e. the face whose normal turns into the other face's normal
/// counter-clockwise about the edge direction. This reproduces the corpus (Chamfer2: the
/// y = 0 face, Chamfer3: the x = 40 face). `flip` takes the other face.
fn first_face(t: &Topology, e: EdgeId, flip: bool) -> FaceId {
    let x = &t.edges[e.index()];
    let faces = &x.faces;
    if faces.len() < 2 {
        return faces[0];
    }
    let (a, b) = (faces[0], faces[1]);
    let (na, nb) = (t.faces[a.index()].normal, t.faces[b.index()].normal);
    let along = v3::sub(x.end, x.start);
    let (first, second) = if v3::dot(v3::cross(na, nb), along) >= 0.0 { (a, b) } else { (b, a) };
    if flip {
        second
    } else {
        first
    }
}

/// Edges a fillet or chamfer applies to, with the radii of each when it is a fillet.
type Picked = Vec<(EdgeId, EdgeRadii)>;

/// `r` as seen from the other end of the edge.
fn reversed(r: &EdgeRadii) -> EdgeRadii {
    EdgeRadii { start: r.end, end: r.start, points: r.points.iter().rev().map(|p| [1.0 - p[0], p[1]]).collect() }
}

/// `r`, given along `sig` from its `a` to its `b` end, along the live edge from its start to
/// its end.
fn along(t: &Topology, e: EdgeId, sig: &EdgeSig, r: &EdgeRadii) -> EdgeRadii {
    let x = &t.edges[e.index()];
    if v3::dot(v3::sub(sig.b, sig.a), v3::sub(x.end, x.start)) < 0.0 {
        reversed(r)
    } else {
        r.clone()
    }
}

/// The edges a fillet or chamfer applies to, each once.
///
/// A feature's own references are found by name (section 3.3); missing ones are left out
/// with a warning, and the feature fails only if none is left. A pattern instance's edges
/// are positions the pattern computed from the seed's edges, so they are matched by
/// position, and all of them must exist.
fn edges_of<K: Kernel>(c: &Ctx<'_, K>, t: &Topology, d: &Dressup) -> FResult<Picked> {
    let mut picked: Picked = vec![];
    let mut add = |e: EdgeId, r: EdgeRadii| {
        if !picked.iter().any(|p| p.0 == e) {
            picked.push((e, r));
        }
    };
    if d.exact {
        for (i, sig) in d.edges.iter().enumerate() {
            let e = nearest_edge(t, sig, INSTANCE_EDGE).ok_or("Instance edges not found")?;
            add(e, d.radii.get(i).map(|r| along(t, e, sig, r)).unwrap_or_default());
        }
        return Ok(picked);
    }
    let mut lost = 0;
    let fillet = match &d.kind {
        DressKind::Fillet(f) => Some(f),
        DressKind::Chamfer(_) => None,
    };
    let own = |i: usize| fillet.and_then(|f| f.radii.as_ref()?.get(i).copied().flatten());
    for (i, sig) in d.edges.iter().enumerate() {
        let Some((_, e)) = c.find_edge(sig)? else {
            lost += 1;
            continue;
        };
        let r = match (fillet, fillet.and_then(|f| f.variable.as_ref()?.get(i)?.as_ref())) {
            (_, Some(v)) => along(t, e, sig, v),
            (Some(f), None) => even(f, own(i)),
            (None, None) => EdgeRadii::default(),
        };
        add(e, r);
    }
    // Fillet "faces": every edge of the face.
    if let Some(f) = fillet {
        for (i, sig) in d.faces.iter().enumerate() {
            match c.find_face(sig)? {
                Some((_, face)) => t.faces[face.index()].edges.iter().for_each(|&e| add(e, even(f, own(d.edges.len() + i)))),
                None => lost += 1,
            }
        }
    }
    let of = d.edges.len() + if fillet.is_some() { d.faces.len() } else { 0 };
    c.partly_missing(lost, of, picked.is_empty(), if fillet.is_some() { "fillet edges" } else { "chamfer edges" })?;
    Ok(picked)
}

/// The radii of an edge without its own (or with one of its own, for Multi Radius Fillet).
fn even(f: &FilletFeature, own: Option<f64>) -> EdgeRadii {
    let start = own.unwrap_or(f.radius);
    EdgeRadii { start, end: if own.is_some() { start } else { f.radius2.unwrap_or(start) }, points: vec![] }
}

fn radius(r: &EdgeRadii) -> Radius {
    if r.points.is_empty() {
        return if r.start == r.end { Radius::Constant(r.start) } else { Radius::Linear(r.start, r.end) };
    }
    let inner = r.points.iter().map(|p| (p[0], p[1]));
    Radius::Points(std::iter::once((0.0, r.start)).chain(inner).chain([(1.0, r.end)]).collect())
}

/// Faces of one set of a face blend: by name, or by position for a pattern instance, which
/// needs all of them.
fn set_of<K: Kernel>(c: &Ctx<'_, K>, t: &Topology, d: &Dressup, set: usize, what: &str) -> FResult<Vec<FaceId>> {
    let sigs = d.sets.get(set).map(Vec::as_slice).unwrap_or_default();
    if sigs.is_empty() {
        return Err(format!("Select faces for {what}").into());
    }
    if d.exact {
        return sigs.iter().map(|s| instance_face(t, s).ok_or_else(|| "Instance face not found".into())).collect();
    }
    c.find_faces(sigs, what)
}

/// The face of an instance at `sig`: the one with its centre there, or a flat face the
/// centre lies on that another blend (the seed's own, on a face both share) made smaller.
fn instance_face(t: &Topology, sig: &FaceSig) -> Option<FaceId> {
    nearest_face(t, sig, INSTANCE_FACE).or_else(|| {
        let inside = |f: &&oc_kernel::FaceInfo| {
            let points = || f.edges.iter().flat_map(|e| [t.edges[e.index()].start, t.edges[e.index()].end, t.edges[e.index()].mid]);
            (0..3).all(|i| {
                let (lo, hi) = points().fold((f64::MAX, f64::MIN), |(lo, hi), p| (lo.min(p[i]), hi.max(p[i])));
                sig.center[i] > lo - INSTANCE_EDGE && sig.center[i] < hi + INSTANCE_EDGE
            })
        };
        let mut on = t.faces.iter().enumerate().filter(|(_, f)| {
            matches!(f.surface, Surface::Plane { .. })
                && sig.surface == surface_name(&f.surface)
                && v3::dot(f.normal, sig.normal) > 1.0 - 1e-6
                && v3::dot(v3::sub(sig.center, f.centroid), f.normal).abs() < INSTANCE_EDGE
                && inside(f)
        });
        // Two such faces: which one is a guess.
        on.next().filter(|_| on.next().is_none()).map(|(i, _)| FaceId(i as u32))
    })
}

/// The corner of an instance: where the given edges meet, and the edge there in the
/// direction of each (another blend may have shortened them).
fn instance_corner(t: &Topology, sigs: &[EdgeSig]) -> Option<(VertexId, Vec<EdgeId>)> {
    let near = |a: P3, b: P3| v3::len(v3::sub(a, b)) < INSTANCE_EDGE;
    let first = sigs.first()?;
    let p = [first.a, first.b].into_iter().find(|p| sigs.iter().all(|s| near(s.a, *p) || near(s.b, *p)))?;
    let v = VertexId(t.vertices.iter().position(|q| near(*q, p))? as u32);
    // Where an edge leads from the corner.
    let leads = |a: P3, b: P3| v3::norm(if near(a, p) { v3::sub(b, a) } else { v3::sub(a, b) });
    let mut out: Vec<EdgeId> = vec![];
    for s in sigs {
        let e = (0..t.edges.len()).map(|i| EdgeId(i as u32)).find(|e| {
            let x = &t.edges[e.index()];
            x.vertices.contains(&v) && !out.contains(e) && v3::dot(leads(x.start, x.end), leads(s.a, s.b)) > 1.0 - 1e-6
        })?;
        out.push(e);
    }
    Some((v, out))
}

/// The corner a vertex chamfer cuts off, with its edges: the stored vertex and its edges in
/// the order of their names, or for a pattern instance the edges given and where they meet.
fn corner<K: Kernel>(c: &Ctx<'_, K>, s: &Shape<K::Body>, t: &Topology, d: &Dressup, f: &ChamferFeature) -> FResult<(VertexId, Vec<EdgeId>)> {
    if d.exact {
        return instance_corner(t, &d.edges).ok_or_else(|| "Instance corner not found".into());
    }
    let r = f.vertex.as_ref().ok_or("Select a vertex")?;
    let (p, _) = c.find_vertex(r.p, r.name.as_ref())?.ok_or_else(|| missing("the vertex to chamfer"))?;
    let v = t.vertices.iter().position(|q| *q == p).ok_or_else(|| missing("the vertex to chamfer"))?;
    let v = VertexId(v as u32);
    let mut edges: Vec<EdgeId> = (0..t.edges.len() as u32).map(EdgeId).filter(|e| t.edges[e.index()].vertices.contains(&v)).collect();
    let live = oc_naming::Live::new(t, &s.names);
    edges.sort_by_cached_key(|e| live.edge_name(*e).to_stored());
    Ok((v, edges))
}

/// Apply a fillet or chamfer to what it refers to. Returns it as applied: the edges and
/// faces actually used, where they were before the operation (what patterns transform).
pub fn apply_dressup<K: Kernel>(c: &Ctx<'_, K>, d: &Dressup) -> FResult<Dressup> {
    let fillet = matches!(d.kind, DressKind::Fillet(_));
    let s = c.shape().ok_or(if fillet { "Nothing to fillet" } else { "Nothing to chamfer" })?;
    let t = c.topo(&s)?;
    // Positions only: a pattern transforms them and matches each instance by position.
    let done = |edges: &[EdgeId], radii: Vec<EdgeRadii>, sets: &[&Vec<FaceId>]| Dressup {
        kind: d.kind.clone(),
        edges: edges.iter().map(|&e| edge_sig(t, None, e)).collect(),
        radii,
        faces: vec![],
        sets: sets.iter().map(|set| set.iter().map(|&f| face_sig(t, None, f)).collect()).collect(),
        exact: false,
    };
    let blend = |size: FaceBlendSize| {
        let (a, b) = (set_of(c, t, d, 0, "face set 1")?, set_of(c, t, d, 1, "face set 2")?);
        let applied = done(&[], vec![], &[&a, &b]);
        FResult::Ok((c.blend_faces(&s, &FaceBlendSpec { a, b, size })?, applied))
    };
    let (body, applied) = match &d.kind {
        DressKind::Fillet(f) => match f.fillet_type {
            Some(FilletType::Face) => blend(FaceBlendSize::Radius(f.radius))?,
            Some(FilletType::FullRound) => {
                let side1 = set_of(c, t, d, 0, "side face set 1")?;
                let center = set_of(c, t, d, 1, "the center face set")?;
                let side2 = set_of(c, t, d, 2, "side face set 2")?;
                let applied = done(&[], vec![], &[&side1, &center, &side2]);
                (c.full_round(&s, &FullRoundSpec { side1, center, side2 })?, applied)
            }
            None => {
                let picked = edges_of(c, t, d)?;
                if picked.is_empty() {
                    return Err("Fillet edges could not be found".into());
                }
                let list: Vec<FilletEdge> = picked.iter().map(|(edge, r)| FilletEdge { edge: *edge, radius: radius(r) }).collect();
                let (edges, radii): (Vec<EdgeId>, Vec<EdgeRadii>) = picked.into_iter().unzip();
                (c.fillet(&s, &list)?, done(&edges, radii, &[]))
            }
        },
        DressKind::Chamfer(f) => match f.chamfer_type.unwrap_or(ChamferType::Equal) {
            ChamferType::FaceFace => blend(FaceBlendSize::Chamfer { d1: f.distance, d2: f.distance2.unwrap_or(f.distance) })?,
            ChamferType::Vertex => {
                let (vertex, edges) = corner(c, &s, t, d, f)?;
                let size = [f.distance, f.distance2.unwrap_or(f.distance), f.distance3.unwrap_or(f.distance)];
                let distances = edges.iter().copied().zip(size).collect();
                (c.chamfer_vertex(&s, &VertexChamferSpec { vertex, distances })?, done(&edges, vec![], &[]))
            }
            kind => {
                let picked = edges_of(c, t, d)?;
                if picked.is_empty() {
                    return Err("Chamfer edges could not be found".into());
                }
                let edges: Vec<EdgeId> = picked.into_iter().map(|p| p.0).collect();
                let list: Vec<ChamferEdge> = edges.iter().map(|&edge| ChamferEdge { edge, size: size_at(t, edge, kind, f) }).collect();
                (c.chamfer(&s, &list)?, done(&edges, vec![], &[]))
            }
        },
    };
    c.set_body(body);
    Ok(applied)
}

/// The size of a chamfer along `edge`.
fn size_at(t: &Topology, edge: EdgeId, kind: ChamferType, f: &ChamferFeature) -> ChamferSize {
    let face = || first_face(t, edge, f.flip == Some(true));
    match kind {
        ChamferType::DistanceDistance => ChamferSize::Distances { d1: f.distance, d2: f.distance2.unwrap_or(f.distance), face: face() },
        ChamferType::AngleDistance => {
            ChamferSize::DistanceAngle { distance: f.distance, angle: f.angle.unwrap_or(std::f64::consts::FRAC_PI_4), face: face() }
        }
        ChamferType::OffsetFace => ChamferSize::OffsetFace(f.distance),
        ChamferType::Equal | ChamferType::Vertex | ChamferType::FaceFace => ChamferSize::Equal(f.distance),
    }
}
