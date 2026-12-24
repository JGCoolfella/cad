//! The M5 torture set for fillets and chamfers (plan section 8): blends between face sets,
//! full rounds, corner and Offset Face chamfers, and radii along an edge, against closed
//! forms; and the requests that must be refused instead of building something else.
mod common;

use common::*;
use oc_kernel::*;
use oc_kernel_occt::{Body, OcctKernel};
use std::f64::consts::PI;

const X: P3 = [1.0, 0.0, 0.0];
const Y: P3 = [0.0, 1.0, 0.0];
const Z: P3 = [0.0, 0.0, 1.0];
/// Area between a square corner and the unit fillet in it.
const Q: f64 = 1.0 - PI / 4.0;

fn neg(v: P3) -> P3 {
    v.map(|x| -x)
}

/// Prism along Y of a polygon in the XZ plane.
fn extrude_xz(k: &OcctKernel, pts: &[[f64; 2]], y0: f64, y1: f64) -> Body {
    let p: Vec<P3> = pts.iter().map(|p| [p[0], y0, p[1]]).collect();
    prism(k, Region::new(Wire::polygon(&p)), [0.0, y1 - y0, 0.0]).body
}

/// Prism along Z of a polygon in the XY plane.
fn extrude_xy(k: &OcctKernel, pts: &[[f64; 2]], h: f64) -> Body {
    let p: Vec<P3> = pts.iter().map(|p| [p[0], p[1], 0.0]).collect();
    prism(k, Region::new(Wire::polygon(&p)), [0.0, 0.0, h]).body
}

fn at(k: &OcctKernel, b: &Body, box0: P3, box1: P3) -> Body {
    fuse(k, b, &k.primitive(&Primitive::Block { min: box0, size: [0, 1, 2].map(|i| box1[i] - box0[i]) }).unwrap().body)
}

fn cylinder(k: &OcctKernel, c: P3, r: f64, h: f64) -> Body {
    k.primitive(&Primitive::Cylinder { axis: Axis { origin: c, dir: Z }, radius: r, height: h }).unwrap().body
}

/// The planar faces with outward normal `n` at coordinate `v` along `n`'s axis.
fn flat(k: &OcctKernel, b: &Body, n: P3, v: f64) -> Vec<FaceId> {
    let axis = (0..3).find(|&i| n[i] != 0.0).unwrap();
    faces_where(&k.topology(b).unwrap(), planar(n, axis, v))
}

fn round(k: &OcctKernel, b: &Body, r: f64) -> Vec<FaceId> {
    faces_where(&k.topology(b).unwrap(), |f| matches!(f.surface, Surface::Cylinder { radius, .. } if near(radius, r)))
}

fn edge_at(k: &OcctKernel, b: &Body, mid: P3) -> EdgeId {
    let e = edges_where(&k.topology(b).unwrap(), false, |m| v3::dist(m, mid) < 1e-6);
    assert_eq!(e.len(), 1, "edges at {mid:?}: {e:?}");
    e[0]
}

fn blend(k: &OcctKernel, b: &Body, x: Vec<FaceId>, y: Vec<FaceId>, r: f64) -> KResult<Op<Body>> {
    k.blend_faces(b, &FaceBlendSpec { a: x, b: y, size: FaceBlendSize::Radius(r) })
}

fn bevel(k: &OcctKernel, b: &Body, x: Vec<FaceId>, y: Vec<FaceId>, d1: f64, d2: f64) -> KResult<Op<Body>> {
    k.blend_faces(b, &FaceBlendSpec { a: x, b: y, size: FaceBlendSize::Chamfer { d1, d2 } })
}

fn full(k: &OcctKernel, b: &Body, side1: Vec<FaceId>, center: Vec<FaceId>, side2: Vec<FaceId>) -> KResult<Op<Body>> {
    k.full_round(b, &FullRoundSpec { side1, center, side2 })
}

fn chamfered(k: &OcctKernel, b: &Body, e: EdgeId, d: f64) -> Body {
    k.chamfer(b, &[ChamferEdge { edge: e, size: ChamferSize::Equal(d) }]).unwrap().body
}

fn filleted(k: &OcctKernel, b: &Body, edges: &[EdgeId], r: f64) -> Body {
    k.fillet(b, &edges.iter().map(|&edge| FilletEdge { edge, radius: Radius::Constant(r) }).collect::<Vec<_>>()).unwrap().body
}

fn corner_cut(k: &OcctKernel, b: &Body, p: P3, d: [f64; 3]) -> KResult<Op<Body>> {
    let t = k.topology(b).unwrap();
    let v = t.vertices.iter().position(|q| v3::dist(*q, p) < 1e-9).unwrap();
    // The edges at the corner, in the order X, Y, Z of their direction (or as they come).
    let mut e: Vec<(usize, usize)> = (0..t.edges.len())
        .filter(|&i| t.edges[i].vertices.contains(&VertexId(v as u32)))
        .map(|i| {
            let e = &t.edges[i];
            let far = if v3::dist(e.start, p) < 1e-9 { e.end } else { e.start };
            ((0..3).max_by(|&a, &b| (far[a] - p[a]).abs().total_cmp(&(far[b] - p[b]).abs())).unwrap(), i)
        })
        .collect();
    e.sort();
    let distances = e.iter().zip(d).map(|(e, d)| (EdgeId(e.1 as u32), d)).collect();
    k.chamfer_vertex(b, &VertexChamferSpec { vertex: VertexId(v as u32), distances })
}

fn offset_face(k: &OcctKernel, b: &Body, e: EdgeId, d: f64) -> KResult<Op<Body>> {
    k.chamfer(b, &[ChamferEdge { edge: e, size: ChamferSize::OffsetFace(d) }])
}

/// Ring of the fillet corner area at an edge circle of radius `big` (outside it).
fn ring(big: f64, r: f64) -> f64 {
    2.0 * PI * (big + r * (10.0 - 3.0 * PI) / (3.0 * (4.0 - PI))) * r * r * Q
}

#[test]
fn face_fillets() {
    torture(vec![
        ("touching faces", Want::Solid(4000.0 - 9.0 * Q * 20.0, 7), Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            blend(k, &b, flat(k, &b, X, 20.0), flat(k, &b, Z, 10.0), 3.0)
        })),
        ("over a chamfer", Want::Solid(4000.0 - 25.0 * Q * 20.0, 7), Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            let b = chamfered(k, &b, edge_at(k, &b, [20.0, 10.0, 10.0]), 2.0);
            blend(k, &b, flat(k, &b, X, 20.0), flat(k, &b, Z, 10.0), 5.0)
        })),
        ("over a chamfer, too small", Want::Refused("too small"), Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            let b = chamfered(k, &b, edge_at(k, &b, [20.0, 10.0, 10.0]), 2.0);
            blend(k, &b, flat(k, &b, X, 20.0), flat(k, &b, Z, 10.0), 3.0)
        })),
        ("over a fillet", Want::Solid(4000.0 - 16.0 * Q * 20.0, 7), Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            let b = filleted(k, &b, &[edge_at(k, &b, [20.0, 10.0, 10.0])], 2.0);
            blend(k, &b, flat(k, &b, X, 20.0), flat(k, &b, Z, 10.0), 4.0)
        })),
        // A step of two faces, 1 wide and 1 high, taken off by the fillet.
        ("over a step", Want::Solid(20.0 * (200.0 - 64.0 * Q), 7), Box::new(|k| {
            let b = extrude_xz(k, &[[0.0, 0.0], [20.0, 0.0], [20.0, 9.0], [19.0, 9.0], [19.0, 10.0], [0.0, 10.0]], 0.0, 20.0);
            blend(k, &b, flat(k, &b, X, 20.0), flat(k, &b, Z, 10.0), 8.0)
        })),
        // Three faces on the near side, two the long way round.
        ("over a stair", Want::Solid(20.0 * (200.0 - 64.0 * Q), 7), Box::new(|k| {
            let b = extrude_xz(k, &[[0.0, 0.0], [20.0, 0.0], [20.0, 8.6], [19.8, 8.6], [19.4, 9.4], [18.6, 9.8], [18.6, 10.0], [0.0, 10.0]], 0.0, 20.0);
            blend(k, &b, flat(k, &b, X, 20.0), flat(k, &b, Z, 10.0), 8.0)
        })),
        ("over a step, too small", Want::Refused("too small"), Box::new(|k| {
            let b = extrude_xz(k, &[[0.0, 0.0], [20.0, 0.0], [20.0, 8.0], [18.0, 8.0], [18.0, 10.0], [0.0, 10.0]], 0.0, 20.0);
            blend(k, &b, flat(k, &b, X, 20.0), flat(k, &b, Z, 10.0), 5.0)
        })),
        // An inner corner with a chamfer in it: the fillet fills it.
        ("inner corner over a chamfer", Want::Solid(20.0 * (100.0 + 100.0 + 25.0 * Q), 9), Box::new(|k| {
            let b = extrude_xz(k, &[[0.0, 0.0], [20.0, 0.0], [20.0, 5.0], [6.0, 5.0], [5.0, 6.0], [5.0, 25.0], [0.0, 25.0]], 0.0, 20.0);
            blend(k, &b, flat(k, &b, X, 5.0), flat(k, &b, Z, 5.0), 5.0)
        })),
        ("boss with a chamfered foot", Want::Solid(40.0 * 40.0 * 5.0 + 100.0 * PI * 20.0 + ring(10.0, 4.0), 9), Box::new(|k| {
            let b = fuse(k, &block(k, 40.0, 40.0, 5.0), &cylinder(k, [20.0, 20.0, 5.0], 10.0, 20.0));
            let e = edges_where(&k.topology(&b).unwrap(), false, |m| near(m[2], 5.0) && v3::dist(m, [20.0, 20.0, 5.0]) < 10.1)[0];
            let b = chamfered(k, &b, e, 1.0);
            blend(k, &b, round(k, &b, 10.0), flat(k, &b, Z, 5.0), 4.0)
        })),
        // Side faces joined by rounded corners against the top, round the whole block.
        ("round a tangent chain", Want::Solid({
            let rim = 100.0 - 32.0 + 8.0 * PI;
            6000.0 - 640.0 * Q - rim * 4.0 * Q + 8.0 * PI * (5.0 / 3.0 - PI / 2.0)
        }, 18), Box::new(|k| {
            let b = block(k, 30.0, 20.0, 10.0);
            let e = edges_where(&k.topology(&b).unwrap(), true, |m| near(m[2], 5.0));
            let b = filleted(k, &b, &e, 4.0);
            let sides = faces_where(&k.topology(&b).unwrap(), |f| f.normal[2].abs() < 0.5);
            assert_eq!(sides.len(), 8);
            blend(k, &b, sides, flat(k, &b, Z, 10.0), 2.0)
        })),
        ("opposite faces", Want::Refused("Nothing leads"), Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            blend(k, &b, flat(k, &b, neg(Z), 0.0), flat(k, &b, Z, 10.0), 3.0)
        })),
        ("too large", Want::Error, Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            blend(k, &b, flat(k, &b, X, 20.0), flat(k, &b, Z, 10.0), 30.0)
        })),
        ("a face in both sets", Want::Refused("only one"), Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            blend(k, &b, flat(k, &b, X, 20.0), flat(k, &b, X, 20.0), 3.0)
        })),
    ]);
}

#[test]
fn face_face_chamfers() {
    torture(vec![
        ("touching faces, set 1 first", Want::Solid(4000.0 - 0.5 * 2.0 * 5.0 * 20.0, 7), Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            let op = bevel(k, &b, flat(k, &b, X, 20.0), flat(k, &b, Z, 10.0), 2.0, 5.0)?;
            // 2 down the side, 5 along the top.
            assert_eq!(flat(k, &op.body, Z, 10.0).len(), 1);
            let top = k.topology(&op.body).unwrap().faces[flat(k, &op.body, Z, 10.0)[0].index()].area;
            assert!(near(top, 15.0 * 20.0), "{top}");
            Ok(op)
        })),
        ("over a fillet", Want::Solid(4000.0 - 0.5 * 25.0 * 20.0, 7), Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            let b = filleted(k, &b, &[edge_at(k, &b, [20.0, 10.0, 10.0])], 2.0);
            bevel(k, &b, flat(k, &b, X, 20.0), flat(k, &b, Z, 10.0), 5.0, 5.0)
        })),
        ("over a larger chamfer", Want::Refused("too small"), Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            let b = chamfered(k, &b, edge_at(k, &b, [20.0, 10.0, 10.0]), 4.0);
            bevel(k, &b, flat(k, &b, X, 20.0), flat(k, &b, Z, 10.0), 3.0, 3.0)
        })),
    ]);
}

#[test]
fn full_rounds() {
    // Half a disc of radius 3 instead of a 6 x 3 rectangle.
    let half: f64 = 18.0 - 4.5 * PI;
    torture(vec![
        ("rib", Want::Solid(4800.0 - 40.0 * half, 6), Box::new(|k| {
            let b = block(k, 40.0, 6.0, 20.0);
            full(k, &b, flat(k, &b, neg(Y), 0.0), flat(k, &b, Z, 20.0), flat(k, &b, Y, 6.0))
        })),
        // Sides leaning 10 in 20: the circle touches all three lines.
        ("leaning sides", Want::Solid({
            // The outline turns by `turn` at each top corner; the tangents are half the top.
            let turn = PI / 2.0 - 0.2f64.atan();
            let r = 4.0 / (turn / 2.0).tan();
            40.0 * (240.0 - 2.0 * (r * 4.0 - r * r * turn / 2.0))
        }, 6), Box::new(|k| {
            let b = extrude_xz(k, &[[0.0, 0.0], [16.0, 0.0], [12.0, 20.0], [4.0, 20.0]], 0.0, 40.0);
            let t = k.topology(&b).unwrap();
            let s1 = faces_where(&t, |f| f.normal[0] < -0.5);
            let s2 = faces_where(&t, |f| f.normal[0] > 0.5);
            full(k, &b, s1, flat(k, &b, Z, 20.0), s2)
        })),
        ("wall of a tube", Want::Solid(20.0 * PI * (400.0 - 196.0) - 2.0 * PI * 17.0 * half, 4), Box::new(|k| {
            let b = cut(k, &cylinder(k, [0.0; 3], 20.0, 20.0), &cylinder(k, [0.0, 0.0, -1.0], 14.0, 30.0));
            full(k, &b, round(k, &b, 20.0), flat(k, &b, Z, 20.0), round(k, &b, 14.0))
        })),
        ("groove", Want::Solid(40.0 * (400.0 - 60.0 + half), 10), Box::new(|k| {
            let b = extrude_xz(k, &[[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [13.0, 20.0], [13.0, 10.0], [7.0, 10.0], [7.0, 20.0], [0.0, 20.0]], 0.0, 40.0);
            full(k, &b, flat(k, &b, X, 7.0), flat(k, &b, Z, 10.0), flat(k, &b, neg(X), 13.0))
        })),
        // A wall round a U: straight, half turn, straight.
        ("wall along a tangent chain", Want::Solid((17.0 * PI + 60.0) * (120.0 - half), 12), Box::new(|k| {
            let arc = |a: P3, m: P3, b: P3| Segment::Arc { a, mid: m, b };
            let line = |a: P3, b: P3| Segment::Line { a, b };
            let p = |x: f64, y: f64| [x, y, 0.0];
            let w = Wire::new(vec![
                line(p(20.0, -30.0), p(20.0, 0.0)), arc(p(20.0, 0.0), p(0.0, 20.0), p(-20.0, 0.0)), line(p(-20.0, 0.0), p(-20.0, -30.0)),
                line(p(-20.0, -30.0), p(-14.0, -30.0)), line(p(-14.0, -30.0), p(-14.0, 0.0)),
                arc(p(-14.0, 0.0), p(0.0, 14.0), p(14.0, 0.0)), line(p(14.0, 0.0), p(14.0, -30.0)), line(p(14.0, -30.0), p(20.0, -30.0)),
            ]);
            let b = prism(k, Region::new(w), [0.0, 0.0, 20.0]).body;
            let outer = [flat(k, &b, X, 20.0), round(k, &b, 20.0), flat(k, &b, neg(X), -20.0)].concat();
            let inner = [flat(k, &b, neg(X), 14.0), round(k, &b, 14.0), flat(k, &b, X, -14.0)].concat();
            full(k, &b, outer, flat(k, &b, Z, 20.0), inner)
        })),
        // The rib ends at a taller block, which must stay whole.
        ("rib against a taller wall", Want::Solid(4800.0 + 10.0 * 6.0 * 30.0 - 40.0 * half, 8), Box::new(|k| {
            let b = at(k, &block(k, 40.0, 6.0, 20.0), [40.0, 0.0, 0.0], [50.0, 6.0, 30.0]);
            full(k, &b, flat(k, &b, neg(Y), 0.0), flat(k, &b, Z, 20.0), flat(k, &b, Y, 6.0))
        })),
        ("rib against a wider wall", Want::Solid(4800.0 + 10.0 * 26.0 * 30.0 - 40.0 * half, 10), Box::new(|k| {
            let b = at(k, &block(k, 40.0, 6.0, 20.0), [40.0, -10.0, 0.0], [50.0, 16.0, 30.0]);
            full(k, &b, flat(k, &b, neg(Y), 0.0), flat(k, &b, Z, 20.0), flat(k, &b, Y, 6.0))
        })),
        ("sides too low", Want::Refused("larger than a side"), Box::new(|k| {
            let b = block(k, 40.0, 6.0, 2.0);
            full(k, &b, flat(k, &b, neg(Y), 0.0), flat(k, &b, Z, 2.0), flat(k, &b, Y, 6.0))
        })),
        ("slanted end", Want::Refused(""), Box::new(|k| {
            let b = extrude_xy(k, &[[0.0, 0.0], [40.0, 0.0], [40.0, 6.0], [5.0, 6.0]], 20.0);
            full(k, &b, flat(k, &b, neg(Y), 0.0), flat(k, &b, Z, 20.0), flat(k, &b, Y, 6.0))
        })),
        ("tapering sides", Want::Refused(""), Box::new(|k| {
            let b = extrude_xy(k, &[[0.0, 0.0], [40.0, 0.0], [40.0, 6.0], [0.0, 10.0]], 20.0);
            let s2 = faces_where(&k.topology(&b).unwrap(), |f| f.normal[1] > 0.5);
            full(k, &b, flat(k, &b, neg(Y), 0.0), flat(k, &b, Z, 20.0), s2)
        })),
        ("a hole through the rounding", Want::Refused(""), Box::new(|k| {
            let b = cut(k, &block(k, 40.0, 6.0, 20.0), &cylinder(k, [20.0, 3.0, -1.0], 1.0, 40.0));
            full(k, &b, flat(k, &b, neg(Y), 0.0), flat(k, &b, Z, 20.0), flat(k, &b, Y, 6.0))
        })),
        ("sides that are not opposite", Want::Refused(""), Box::new(|k| {
            let b = block(k, 40.0, 6.0, 20.0);
            full(k, &b, flat(k, &b, neg(Y), 0.0), flat(k, &b, Z, 20.0), flat(k, &b, X, 40.0))
        })),
    ]);
}

#[test]
fn vertex_chamfers() {
    let l = |k: &OcctKernel| at(k, &block(k, 20.0, 20.0, 10.0), [0.0, 0.0, 10.0], [8.0, 20.0, 30.0]);
    torture(vec![
        ("three distances", Want::Solid(4000.0 - 3.0 * 4.0 * 5.0 / 6.0, 7), Box::new(|k| {
            corner_cut(k, &block(k, 20.0, 20.0, 10.0), [20.0, 20.0, 10.0], [3.0, 4.0, 5.0])
        })),
        ("the whole edge", Want::Solid(4000.0 - 10.0 * 4.0 * 5.0 / 6.0, 7), Box::new(|k| {
            corner_cut(k, &block(k, 20.0, 20.0, 10.0), [20.0, 20.0, 10.0], [5.0, 4.0, 10.0])
        })),
        ("longer than an edge", Want::Refused("longer than its edge"), Box::new(|k| {
            corner_cut(k, &block(k, 20.0, 20.0, 10.0), [20.0, 20.0, 10.0], [5.0, 4.0, 11.0])
        })),
        // The plane also crosses the tall part of the body, which stays.
        ("only the corner", Want::Solid(4000.0 + 3200.0 - 9.0 * 9.0 * 9.0 / 6.0, 9), Box::new(move |k| {
            corner_cut(k, &l(k), [20.0, 20.0, 10.0], [9.0, 9.0, 9.0])
        })),
        ("inner corner", Want::Refused("three outward edges"), Box::new(|k| {
            let b = at(k, &block(k, 20.0, 20.0, 10.0), [0.0, 0.0, 10.0], [8.0, 20.0, 30.0]);
            corner_cut(k, &b, [8.0, 20.0, 10.0], [2.0, 2.0, 2.0])
        })),
        ("filleted corner", Want::Refused("three outward edges"), Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            let b = filleted(k, &b, &[edge_at(k, &b, [20.0, 20.0, 5.0])], 3.0);
            corner_cut(k, &b, [20.0, 17.0, 10.0], [2.0, 2.0, 2.0])
        })),
        ("over a hole", Want::Refused("more than the corner"), Box::new(|k| {
            let b = cut(k, &block(k, 20.0, 20.0, 10.0), &cylinder(k, [18.0, 18.0, -1.0], 1.0, 20.0));
            corner_cut(k, &b, [20.0, 20.0, 10.0], [8.0, 8.0, 8.0])
        })),
    ]);
}

#[test]
fn offset_face_chamfers() {
    // Interior angle 60 degrees: the legs are d / tan 30.
    let leg = 2.0 * 3.0f64.sqrt();
    torture(vec![
        ("square edge", Want::Solid(4000.0 - 0.5 * 4.0 * 20.0, 7), Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            offset_face(k, &b, edge_at(k, &b, [20.0, 10.0, 10.0]), 2.0)
        })),
        ("sharp edge", Want::Solid(30.0 * (20.0 * 20.0 * 3.0f64.sqrt() / 4.0 - 0.5 * leg * leg * 3.0f64.sqrt() / 2.0), 6), Box::new(|k| {
            let b = extrude_xy(k, &[[0.0, 0.0], [20.0, 0.0], [10.0, 10.0 * 3.0f64.sqrt()]], 30.0);
            offset_face(k, &b, edge_at(k, &b, [0.0, 0.0, 15.0]), 2.0)
        })),
        ("inner corner", Want::Solid(20.0 * (200.0 + 2.0), 9), Box::new(|k| {
            let b = extrude_xz(k, &[[0.0, 0.0], [20.0, 0.0], [20.0, 5.0], [5.0, 5.0], [5.0, 25.0], [0.0, 25.0]], 0.0, 20.0);
            offset_face(k, &b, edge_at(k, &b, [5.0, 10.0, 5.0]), 2.0)
        })),
        ("rim of a shaft", Want::Solid(2000.0 * PI - 2.0 * PI * (10.0 - 2.0 / 3.0) * 2.0, 4), Box::new(|k| {
            let b = cylinder(k, [0.0; 3], 10.0, 20.0);
            let e = edges_where(&k.topology(&b).unwrap(), false, |m| near(m[2], 20.0));
            offset_face(k, &b, e[0], 2.0)
        })),
        ("too large", Want::Error, Box::new(|k| {
            let b = block(k, 20.0, 20.0, 10.0);
            offset_face(k, &b, edge_at(k, &b, [20.0, 10.0, 10.0]), 40.0)
        })),
    ]);
}

#[test]
fn radii_along_an_edge() {
    let on = |k: &OcctKernel, b: &Body, mid: P3, radius: Radius| FilletEdge { edge: edge_at(k, b, mid), radius };
    torture(vec![
        ("two radii on two edges", Want::Solid(4000.0 - (9.0 + 25.0) * Q * 10.0, 8), Box::new(move |k| {
            let b = block(k, 20.0, 20.0, 10.0);
            k.fillet(&b, &[on(k, &b, [20.0, 20.0, 5.0], Radius::Constant(3.0)), on(k, &b, [0.0, 0.0, 5.0], Radius::Constant(5.0))])
        })),
        ("control points, all the same", Want::Solid(8000.0 - 9.0 * Q * 40.0, 7), Box::new(move |k| {
            let b = block(k, 40.0, 20.0, 10.0);
            k.fillet(&b, &[on(k, &b, [20.0, 20.0, 10.0], Radius::Points(vec![(0.0, 3.0), (0.4, 3.0), (1.0, 3.0)]))])
        })),
        // 2 to 4 to 2: between the constant fillets, and near the piecewise linear law.
        ("control points", Want::Within(8000.0 - Q * 40.0 * 11.0, 8000.0 - Q * 40.0 * 9.0, 7), Box::new(move |k| {
            let b = block(k, 40.0, 20.0, 10.0);
            k.fillet(&b, &[on(k, &b, [20.0, 20.0, 10.0], Radius::Points(vec![(0.0, 2.0), (0.5, 4.0), (1.0, 2.0)]))])
        })),
    ]);
}

/// Full rounds on wall ends that stop at a face of the same rib, and round a closed groove.
#[test]
fn full_rounds_turned() {
    let half: f64 = 18.0 - 4.5 * PI;
    torture(vec![
        // A ring groove in the top of a disc.
        ("ring groove", Want::Solid(900.0 * PI * 20.0 - PI * (400.0 - 196.0) * 10.0 + 2.0 * PI * 17.0 * half, 7), Box::new(|k| {
            let tool = cut(k, &cylinder(k, [0.0, 0.0, 10.0], 20.0, 20.0), &cylinder(k, [0.0, 0.0, 5.0], 14.0, 30.0));
            let b = cut(k, &cylinder(k, [0.0; 3], 30.0, 20.0), &tool);
            full(k, &b, round(k, &b, 20.0), flat(k, &b, Z, 10.0), round(k, &b, 14.0))
        })),
        // The edge of a disc 6 thick: the sides are its flat faces. The torus's own seam runs
        // round its rim, so the rounding is two faces.
        ("edge of a disc", Want::Solid(400.0 * PI * 6.0 - 2.0 * {
            // One corner, r = 3: the ring between the square corner and the arc.
            let area = 9.0 * Q;
            area * 2.0 * PI * (20.0 - 3.0 * (10.0 - 3.0 * PI) / (3.0 * (4.0 - PI)))
        }, 4), Box::new(|k| {
            let b = cylinder(k, [0.0; 3], 20.0, 6.0);
            full(k, &b, flat(k, &b, neg(Z), 0.0), round(k, &b, 20.0), flat(k, &b, Z, 6.0))
        })),
    ]);
}

/// The radius is what was asked for at both ends, the same shape from either end, and never
/// outside the values given (OCCT's own interpolation of (0, 2) (0.25, 5) (1, 6) goes to 6.6).
#[test]
fn control_points_hold_their_radii() {
    let k = kernel();
    let b = block(&k, 40.0, 30.0, 20.0);
    let e = edge_at(&k, &b, [40.0, 15.0, 20.0]);
    let run = |points: Vec<(f64, f64)>| {
        let op = k.fillet(&b, &[FilletEdge { edge: e, radius: Radius::Points(points) }]).unwrap();
        let t = k.topology(&op.body).unwrap();
        let end = |n: P3, y: f64| {
            let area = t.faces[flat(&k, &op.body, n, y)[0].index()].area;
            ((800.0 - area) / Q).sqrt()
        };
        // Where the fillet begins on the top: 40 minus the radius there.
        let least = t.faces[flat(&k, &op.body, Z, 20.0)[0].index()].area;
        (24000.0 - k.mass_properties(&op.body).unwrap().volume, end(neg(Y), 0.0), end(Y, 30.0), least)
    };
    let (v, front, back, top) = run(vec![(0.0, 2.0), (0.25, 5.0), (1.0, 6.0)]);
    assert!((front - 2.0).abs() < 1e-3 && (back - 6.0).abs() < 1e-3, "{front} {back}");
    let (w, front, back, _) = run(vec![(0.0, 6.0), (0.75, 5.0), (1.0, 2.0)]);
    assert!((front - 6.0).abs() < 1e-3 && (back - 2.0).abs() < 1e-3, "{front} {back}");
    assert!((v - w).abs() < 2e-3 * v, "{v} {w}");
    // Never more than 6 wide, 5 or more after the first quarter.
    assert!(top > 1200.0 - (7.5 * 5.0 + 22.5 * 6.0) && top < 1200.0 - (7.5 * 2.0 + 22.5 * 5.0), "{top}");
}

/// The new faces come from what the plan's names need: both sides of a face blend, the
/// centre of a full round, the vertex of a corner chamfer.
#[test]
fn sources_of_the_new_faces() {
    let k = kernel();
    let made = |op: &Op<Body>, s: Source| -> Vec<u32> {
        op.history.fate(s).unwrap().images.iter().filter(|i| i.relation == Relation::Generated).map(|i| i.index).collect()
    };
    let b = block(&k, 40.0, 6.0, 20.0);
    let (x, z) = (flat(&k, &b, X, 40.0)[0], flat(&k, &b, Z, 20.0)[0]);
    let op = blend(&k, &b, vec![x], vec![z], 2.0).unwrap();
    let new = round(&k, &op.body, 2.0)[0].0;
    assert_eq!(made(&op, Source::Face { arg: 0, face: x }), [new]);
    assert_eq!(made(&op, Source::Face { arg: 0, face: z }), [new]);
    let op = full(&k, &b, flat(&k, &b, neg(Y), 0.0), vec![z], flat(&k, &b, Y, 6.0)).unwrap();
    assert_eq!(made(&op, Source::Face { arg: 0, face: z }), [round(&k, &op.body, 3.0)[0].0]);
    let op = corner_cut(&k, &b, [40.0, 6.0, 20.0], [2.0, 2.0, 2.0]).unwrap();
    let v = k.topology(&b).unwrap().vertices.iter().position(|p| v3::dist(*p, [40.0, 6.0, 20.0]) < 1e-9).unwrap();
    assert_eq!(made(&op, Source::Vertex { arg: 0, vertex: VertexId(v as u32) }).len(), 1);
}
