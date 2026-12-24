//! The M5 torture set for shells (plan section 8): walls of several thicknesses, walls that
//! reach a fillet's radius, openings that run smoothly into fillets, sharp joins, and shells
//! with no face removed, against closed forms.
mod common;

use common::*;
use oc_kernel::*;
use oc_kernel_occt::{Body, OcctKernel};
use std::f64::consts::PI;

const Z: P3 = [0.0, 0.0, 1.0];
const Q4: f64 = 4.0 - PI;

/// A box with every edge rounded.
fn rounded_box(a: f64, b: f64, c: f64, r: f64) -> f64 {
    let (aa, bb, cc) = (a - 2.0 * r, b - 2.0 * r, c - 2.0 * r);
    aa * bb * cc + 2.0 * r * (aa * bb + bb * cc + aa * cc) + PI * r * r * (aa + bb + cc) + 4.0 / 3.0 * PI * r.powi(3)
}

/// What rounding the rim of an outline takes away (`corners`: pi for a smooth outline, 4 for
/// a rectangle with mitred corners).
fn rim(outline: f64, r: f64, corners: f64) -> f64 {
    outline * r * r * (1.0 - PI / 4.0) - corners * r.powi(3) * (5.0 / 3.0 - PI / 2.0)
}

fn shell(k: &OcctKernel, b: &Body, open: &[FaceId], thickness: f64, outward: bool, special: Vec<(FaceId, f64)>) -> KResult<Op<Body>> {
    k.shell(b, &ShellSpec { open: open.to_vec(), thickness, outward, special })
}

fn flat(k: &OcctKernel, b: &Body, n: P3, v: f64) -> FaceId {
    let axis = (0..3).find(|&i| n[i] != 0.0).unwrap();
    face_where(&k.topology(b).unwrap(), planar(n, axis, v))
}

fn fillet(k: &OcctKernel, b: &Body, r: f64, pick: impl Fn(P3) -> bool) -> Body {
    let e = edges_where(&k.topology(b).unwrap(), false, pick);
    k.fillet(b, &e.iter().map(|&edge| FilletEdge { edge, radius: Radius::Constant(r) }).collect::<Vec<_>>()).unwrap().body
}

const BOTTOM: P3 = [0.0, 0.0, -1.0];
const LEFT: P3 = [-1.0, 0.0, 0.0];
const RIGHT: P3 = [1.0, 0.0, 0.0];

#[test]
fn several_thicknesses() {
    torture(vec![
        ("thick floor", Want::Solid(6000.0 - 26.0 * 16.0 * 6.0, 11), Box::new(|k| {
            let b = block(k, 30.0, 20.0, 10.0);
            shell(k, &b, &[flat(k, &b, Z, 10.0)], 2.0, false, vec![(flat(k, &b, BOTTOM, 0.0), 4.0)])
        })),
        ("three thicknesses", Want::Solid(6000.0 - (30.0 - 1.0 - 5.0) * 16.0 * 7.0, 11), Box::new(|k| {
            let b = block(k, 30.0, 20.0, 10.0);
            let s = vec![(flat(k, &b, LEFT, 0.0), 1.0), (flat(k, &b, RIGHT, 30.0), 5.0), (flat(k, &b, BOTTOM, 0.0), 3.0)];
            shell(k, &b, &[flat(k, &b, Z, 10.0)], 2.0, false, s)
        })),
        ("outward", Want::Solid(34.0 * 24.0 * 14.0 - 6000.0, 11), Box::new(|k| {
            let b = block(k, 30.0, 20.0, 10.0);
            shell(k, &b, &[flat(k, &b, Z, 10.0)], 2.0, true, vec![(flat(k, &b, BOTTOM, 0.0), 4.0)])
        })),
        ("the same thickness again", Want::Solid(6000.0 - 26.0 * 16.0 * 8.0, 11), Box::new(|k| {
            let b = block(k, 30.0, 20.0, 10.0);
            shell(k, &b, &[flat(k, &b, Z, 10.0)], 2.0, false, vec![(flat(k, &b, BOTTOM, 0.0), 2.0)])
        })),
        ("a cup with a thick floor", Want::Solid(100.0 * PI * 20.0 - 64.0 * PI * 15.0, 5), Box::new(|k| {
            let b = prism(k, Region::new(circle(0.0, 0.0, 10.0, 0.0)), [0.0, 0.0, 20.0]).body;
            shell(k, &b, &[flat(k, &b, Z, 20.0)], 2.0, false, vec![(flat(k, &b, BOTTOM, 0.0), 5.0)])
        })),
        // The floor is another thickness than walls joined by fillets r 5: they stay fillets.
        ("rounded corners, thick floor", Want::Solid((1200.0 - 25.0 * Q4) * 20.0 - (36.0 * 26.0 - 9.0 * Q4) * 16.0, 19), Box::new(|k| {
            let b = fillet(k, &block(k, 40.0, 30.0, 20.0), 5.0, |m| near(m[2], 10.0));
            shell(k, &b, &[flat(k, &b, Z, 20.0)], 2.0, false, vec![(flat(k, &b, BOTTOM, 0.0), 4.0)])
        })),
        ("smooth walls that differ", Want::Refused("smoothly"), Box::new(|k| {
            let b = fillet(k, &block(k, 40.0, 30.0, 20.0), 5.0, |m| near(m[2], 10.0));
            shell(k, &b, &[flat(k, &b, Z, 20.0)], 2.0, false, vec![(flat(k, &b, LEFT, 0.0), 4.0)])
        })),
        ("a removed face with a thickness", Want::Refused("cannot also"), Box::new(|k| {
            let b = block(k, 40.0, 30.0, 20.0);
            shell(k, &b, &[flat(k, &b, Z, 20.0)], 2.0, false, vec![(flat(k, &b, Z, 20.0), 4.0)])
        })),
    ]);
}

#[test]
fn walls_that_reach_a_fillet() {
    let outer = (1200.0 - 4.0 * Q4) * 20.0;
    let corners = |k: &OcctKernel, r: f64| fillet(k, &block(k, 40.0, 30.0, 20.0), r, |m| near(m[2], 10.0));
    let open = move |k: &OcctKernel, r: f64, t: f64| {
        let b = corners(k, r);
        shell(k, &b, &[flat(k, &b, Z, 20.0)], t, false, vec![])
    };
    torture(vec![
        ("thinner", Want::Solid(outer - (37.0 * 27.0 - 0.25 * Q4) * 18.5, 19), Box::new(move |k| open(k, 2.0, 1.5))),
        ("equal", Want::Solid(outer - 36.0 * 26.0 * 18.0, 15), Box::new(move |k| open(k, 2.0, 2.0))),
        ("thicker", Want::Solid(outer - 34.0 * 24.0 * 17.0, 15), Box::new(move |k| open(k, 2.0, 3.0))),
        ("small fillet round the bottom", Want::Solid(6000.0 - rim(100.0, 1.0, 4.0) - 28.0 * 18.0 * 9.0, 15), Box::new(|k| {
            let b = fillet(k, &block(k, 30.0, 20.0, 10.0), 1.0, |m| near(m[2], 0.0));
            shell(k, &b, &[flat(k, &b, Z, 10.0)], 1.0, false, vec![])
        })),
        ("too thick", Want::Error, Box::new(move |k| open(k, 2.0, 16.0))),
        ("too thick, no fillets", Want::Error, Box::new(|k| {
            let b = block(k, 30.0, 20.0, 10.0);
            shell(k, &b, &[flat(k, &b, Z, 10.0)], 12.0, false, vec![])
        })),
    ]);
}

#[test]
fn openings_that_run_into_fillets() {
    let open = |k: &OcctKernel, t: f64| {
        let b = fillet(k, &block(k, 30.0, 20.0, 10.0), 2.0, |_| true);
        shell(k, &b, &[flat(k, &b, Z, 10.0)], t, false, vec![])
    };
    let v = rounded_box(30.0, 20.0, 10.0, 2.0);
    let disc = |k: &OcctKernel, t: f64| {
        let b = fillet(k, &prism(k, Region::new(circle(0.0, 0.0, 10.0, 0.0)), [0.0, 0.0, 10.0]).body, 3.0, |m| near(m[2], 10.0));
        shell(k, &b, &[flat(k, &b, Z, 10.0)], t, false, vec![])
    };
    torture(vec![
        // The inside is the rounded box 1 smaller, and the opening above its flat top.
        ("all edges, thinner", Want::Solid(v - rounded_box(28.0, 18.0, 8.0, 1.0) - 26.0 * 16.0, 54), Box::new(move |k| open(k, 1.0))),
        // The opening is as large as the flat top: no rim is left.
        ("all edges, equal", Want::Solid(v - 26.0 * 16.0 * 8.0, 30), Box::new(move |k| open(k, 2.0))),
        ("all edges, thicker", Want::Solid(v - 24.0 * 14.0 * 7.0, 31), Box::new(move |k| open(k, 3.0))),
        ("rounded disc", Want::Solid(1000.0 * PI - rim(20.0 * PI, 3.0, PI) - (648.0 * PI - rim(18.0 * PI, 2.0, PI)) - 49.0 * PI, 7), Box::new(move |k| disc(k, 1.0))),
    ]);
}

/// A Ø20 pipe along Z (-20..20) with a branch along X to 30, every face `d` further out.
fn tee(k: &OcctKernel, d: f64) -> Body {
    let run = prism(k, Region::new(circle(0.0, 0.0, 10.0 + d, -20.0 - d)), [0.0, 0.0, 40.0 + 2.0 * d]).body;
    let branch = Wire::new(vec![Segment::Circle { center: [0.0; 3], normal: RIGHT, radius: 6.0 + d }]);
    fuse(k, &run, &prism(k, Region::new(branch), [30.0 + d, 0.0, 0.0]).body)
}

fn volume(k: &OcctKernel, b: &Body) -> f64 {
    k.mass_properties(b).unwrap().volume
}

fn ell(k: &OcctKernel) -> Body {
    let p = |x: f64, y: f64| [x, y, 0.0];
    prism(k, Region::new(Wire::polygon(&[p(0.0, 0.0), p(30.0, 0.0), p(30.0, 10.0), p(10.0, 10.0), p(10.0, 30.0), p(0.0, 30.0)])), [0.0, 0.0, 20.0]).body
}

fn cylinder(k: &OcctKernel) -> Body {
    prism(k, Region::new(circle(0.0, 0.0, 10.0, 0.0)), [0.0, 0.0, 20.0]).body
}

/// Walls meet in sharp edges on both sides of every sharp edge (plan section 8, M5 owner
/// decision 1).
#[test]
fn sharp_joins() {
    let k = &kernel();
    let (t0, t1, t3) = (volume(k, &tee(k, 0.0)), volume(k, &tee(k, 1.0)), volume(k, &tee(k, -3.0)));
    // The open run: its cavity goes on through the removed end.
    let end = |k: &OcctKernel, b: &Body| flat(k, b, Z, 20.0);
    torture(vec![
        ("box outwards", Want::Solid(34.0 * 24.0 * 12.0 - 6000.0, 11), Box::new(|k| {
            let b = block(k, 30.0, 20.0, 10.0);
            shell(k, &b, &[flat(k, &b, Z, 10.0)], 2.0, true, vec![])
        })),
        ("cup outwards", Want::Solid(PI * (132.25 * 21.5 - 2000.0), 5), Box::new(|k| {
            let b = cylinder(k);
            shell(k, &b, &[flat(k, &b, Z, 20.0)], 1.5, true, vec![])
        })),
        ("inner corner of an L", Want::Solid(10000.0 - (28.0 * 8.0 + 8.0 * 20.0) * 19.0, 15), Box::new(|k| {
            let b = ell(k);
            shell(k, &b, &[flat(k, &b, Z, 20.0)], 1.0, false, vec![])
        })),
        // OCCT cannot extend the curved edge of a tee; its rounded wall is made sharp.
        ("pipe tee outwards", Want::Solid(t1 - 121.0 * PI - t0, 9), Box::new(move |k| {
            let b = tee(k, 0.0);
            shell(k, &b, &[end(k, &b)], 1.0, true, vec![])
        })),
        // Thicker walls came out valid with a wrong inside before the facing check (8038 mm³).
        ("pipe tee, thick walls", Want::Solid(t0 - t3 - 49.0 * PI * 3.0, 9), Box::new(move |k| {
            let b = tee(k, 0.0);
            shell(k, &b, &[end(k, &b)], 3.0, false, vec![])
        })),
        // Closed form 7520.288249, which adaptive integration gives too; the standard one these
        // tests measure with is 6e-6 high here.
        ("pipe cross", Want::Within(7520.288249 * (1.0 - 1e-5), 7520.288249 * (1.0 + 1e-5), 13), Box::new(move |k| {
            let arm = Wire::new(vec![Segment::Circle { center: [0.0; 3], normal: RIGHT, radius: 6.0 }]);
            let b = fuse(k, &tee(k, 0.0), &prism(k, Region::new(arm), [-30.0, 0.0, 0.0]).body);
            shell(k, &b, &[end(k, &b)], 2.0, false, vec![])
        })),
        ("pipe tee, three ends open", Want::Solid(t0 - t3 - (2.0 * 49.0 + 9.0) * PI * 3.0, 7), Box::new(move |k| {
            let b = tee(k, 0.0);
            let ends = [end(k, &b), flat(k, &b, BOTTOM, -20.0), flat(k, &b, RIGHT, 30.0)];
            shell(k, &b, &ends, 3.0, false, vec![])
        })),
    ]);
}

/// No face removed: a closed space inside, or a closed skin around the space the part took.
#[test]
fn closed() {
    let k = &kernel();
    let (t0, t1, inner) = (volume(k, &tee(k, 0.0)), volume(k, &tee(k, 1.0)), volume(k, &tee(k, -1.0)));
    let v = rounded_box(30.0, 20.0, 10.0, 2.0);
    let all = |k: &OcctKernel| fillet(k, &block(k, 30.0, 20.0, 10.0), 2.0, |_| true);
    torture(vec![
        ("box", Want::Solid(6000.0 - 26.0 * 16.0 * 6.0, 12), Box::new(|k| shell(k, &block(k, 30.0, 20.0, 10.0), &[], 2.0, false, vec![]))),
        ("box outwards", Want::Solid(34.0 * 24.0 * 14.0 - 6000.0, 12), Box::new(|k| shell(k, &block(k, 30.0, 20.0, 10.0), &[], 2.0, true, vec![]))),
        ("thick floor", Want::Solid(6000.0 - 26.0 * 16.0 * 4.0, 12), Box::new(|k| {
            let b = block(k, 30.0, 20.0, 10.0);
            shell(k, &b, &[], 2.0, false, vec![(flat(k, &b, BOTTOM, 0.0), 4.0)])
        })),
        ("cylinder", Want::Solid(PI * (2000.0 - 64.0 * 16.0), 6), Box::new(|k| shell(k, &cylinder(k), &[], 2.0, false, vec![]))),
        ("L", Want::Solid(10000.0 - (28.0 * 8.0 + 8.0 * 20.0) * 18.0, 16), Box::new(|k| shell(k, &ell(k), &[], 1.0, false, vec![]))),
        ("every edge rounded", Want::Solid(v - rounded_box(28.0, 18.0, 8.0, 1.0), 52), Box::new(move |k| shell(k, &all(k), &[], 1.0, false, vec![]))),
        ("as thick as the fillets", Want::Solid(v - 26.0 * 16.0 * 6.0, 32), Box::new(move |k| shell(k, &all(k), &[], 2.0, false, vec![]))),
        ("pipe tee", Want::Solid(t0 - inner, 10), Box::new(|k| shell(k, &tee(k, 0.0), &[], 1.0, false, vec![]))),
        ("pipe tee outwards", Want::Solid(t1 - t0, 10), Box::new(|k| shell(k, &tee(k, 0.0), &[], 1.0, true, vec![]))),
        ("half as thick as the part", Want::Error, Box::new(|k| shell(k, &block(k, 30.0, 20.0, 10.0), &[], 5.0, false, vec![]))),
        ("thicker than that", Want::Error, Box::new(|k| shell(k, &block(k, 30.0, 20.0, 10.0), &[], 6.0, false, vec![]))),
        ("thicker than the part", Want::Error, Box::new(|k| shell(k, &block(k, 30.0, 20.0, 10.0), &[], 40.0, false, vec![]))),
    ]);
}
