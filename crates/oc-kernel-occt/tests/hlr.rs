//! Hidden-line removal (`Kernel::hidden_lines`, OVERHAUL_PLAN H2a): classes, visibility,
//! the view's direction, sources, placements and determinism. The corpus goldens are in
//! `oc-graph`'s `tests/hlr.rs`.
mod common;

use common::*;
use oc_kernel::*;
use oc_kernel_occt::Body;
use std::f64::consts::PI;

fn view(dir: P3, x: P3) -> HlrView {
    HlrView { origin: [0.0; 3], dir, x, exact: true, deflection: 0.01, angular: 0.05 }
}

const FRONT: (P3, P3) = ([0.0, 0.0, 1.0], [1.0, 0.0, 0.0]);
const BACK: (P3, P3) = ([0.0, 0.0, -1.0], [-1.0, 0.0, 0.0]);
const TOP: (P3, P3) = ([0.0, 1.0, 0.0], [1.0, 0.0, 0.0]);
const RIGHT: (P3, P3) = ([1.0, 0.0, 0.0], [0.0, 0.0, -1.0]);

fn hlr(k: &oc_kernel_occt::OcctKernel, b: &Body, v: (P3, P3)) -> Hlr {
    k.hidden_lines(&[HlrItem { body: b, placement: Transform::IDENTITY }], &view(v.0, v.1)).expect("hidden lines")
}

fn pick(h: &Hlr, class: EdgeClass, visible: bool) -> Vec<&HlrEdge> {
    h.edges.iter().filter(|e| e.class == class && e.visible == visible).collect()
}

fn total(es: &[&HlrEdge]) -> f64 {
    es.iter().map(|e| e.length).sum()
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-6 * b.abs().max(1.0)
}

/// A 20 × 10 × 5 block with a Ø4 blind hole 3 deep from its top face (z = 5) at (10, 5).
fn blind_hole(k: &oc_kernel_occt::OcctKernel) -> Body {
    let b = block(k, 20.0, 10.0, 5.0);
    let tool = prism(k, Region::new(circle(10.0, 5.0, 2.0, 2.0)), [0.0, 0.0, 10.0]).body;
    cut(k, &b, &tool)
}

#[test]
fn a_block_from_the_front_is_its_outline() {
    let k = kernel();
    let b = block(&k, 20.0, 10.0, 5.0);
    let h = hlr(&k, &b, FRONT);
    let vis = pick(&h, EdgeClass::Sharp, true);
    assert_eq!(vis.len(), 4, "{:#?}", h.edges);
    assert!(close(total(&vis), 60.0));
    assert!(vis.iter().all(|e| matches!(e.curve, Curve2::Line { .. })));
    assert!(pick(&h, EdgeClass::Outline, true).is_empty() && pick(&h, EdgeClass::Smooth, true).is_empty());
    assert_eq!(h.bounds().map(|b| b.map(|x| (x * 1e6).round() / 1e6)), Some([0.0, 0.0, 20.0, 10.0]));
}

#[test]
fn the_view_direction_points_at_the_viewer() {
    let k = kernel();
    let b = blind_hole(&k);
    let t = k.topology(&b).unwrap();
    // The hole's rim (z = 5) and its floor's edge (z = 2).
    let rim = edges_where(&t, false, |m| near(m[2], 5.0) && near(((m[0] - 10.0).powi(2) + (m[1] - 5.0).powi(2)).sqrt(), 2.0));
    let floor = edges_where(&t, false, |m| near(m[2], 2.0) && near(((m[0] - 10.0).powi(2) + (m[1] - 5.0).powi(2)).sqrt(), 2.0));
    assert_eq!((rim.len(), floor.len()), (1, 1));
    let circle = |h: &Hlr, edge: EdgeId, visible: bool| -> f64 {
        h.edges
            .iter()
            .filter(|e| e.visible == visible && e.source == HlrSource::Edge(edge))
            .map(|e| match e.curve {
                Curve2::Arc { radius, start, end, .. } if close(radius, 2.0) => end - start,
                _ => panic!("the hole's edge is not an arc of radius 2: {e:?}"),
            })
            .sum()
    };
    // From above the rim is seen whole. The floor's edge lies exactly behind it, so it is
    // hidden (by the rim's own faces, which meet the view edge-on).
    let top = hlr(&k, &b, FRONT);
    assert!(close(circle(&top, rim[0], true), 2.0 * PI), "{:#?}", top.edges);
    assert!(close(circle(&top, rim[0], false), 0.0));
    assert!(close(circle(&top, floor[0], false), 2.0 * PI));
    // From below both are behind the bottom face.
    let bottom = hlr(&k, &b, BACK);
    for e in [rim[0], floor[0]] {
        assert!(close(circle(&bottom, e, true), 0.0), "{:#?}", bottom.edges);
        assert!(close(circle(&bottom, e, false), 2.0 * PI));
    }
    // The block's top face edges (z = 5) are seen from above and hidden from below.
    let at_top = |h: &Hlr, visible: bool| h.edges.iter().filter(|e| e.visible == visible && matches!(e.source, HlrSource::Edge(id) if matches!(t.edges[id.index()].curve, Curve::Line) && near(t.edges[id.index()].mid[2], 5.0))).count();
    assert_eq!((at_top(&top, true), at_top(&top, false)), (4, 0));
    assert_eq!((at_top(&bottom, true), at_top(&bottom, false)), (0, 4));
}

#[test]
fn sources_are_the_bodys_edges() {
    let k = kernel();
    let b = blind_hole(&k);
    let t = k.topology(&b).unwrap();
    let h = hlr(&k, &b, TOP);
    let sharp: Vec<_> = h.edges.iter().filter(|e| e.class == EdgeClass::Sharp).collect();
    assert!(!sharp.is_empty());
    for e in &sharp {
        let HlrSource::Edge(id) = e.source else { panic!("a sharp edge without a model edge: {e:?}") };
        // The model edge projects (top view: x stays, y is -z) onto the piece's ends.
        let info = &t.edges[id.index()];
        let proj = |p: P3| [p[0], -p[2]];
        let (a, z) = (e.points[0], *e.points.last().unwrap());
        let on = |q: [f64; 2]| {
            let (s, f, m) = (proj(info.start), proj(info.end), proj(info.mid));
            let inside = |lo: f64, hi: f64, x: f64| x >= lo.min(hi) - 1e-6 && x <= lo.max(hi) + 1e-6;
            // A line's piece lies between its ends; a curve's within its box (start, mid, end).
            inside(s[0].min(m[0]), f[0].max(m[0]), q[0]) || inside(s[0], f[0], q[0]) && inside(s[1], f[1], q[1])
        };
        if matches!(info.curve, Curve::Line) {
            assert!(on(a) && on(z), "piece {e:?} is not on edge {id:?} {info:?}");
        }
    }
}

#[test]
fn a_cylinder_side_on_has_two_silhouettes_on_its_face() {
    let k = kernel();
    let b = prism(&k, Region::new(circle(0.0, 0.0, 5.0, 0.0)), [0.0, 0.0, 10.0]).body;
    let t = k.topology(&b).unwrap();
    let h = hlr(&k, &b, RIGHT);
    let out = pick(&h, EdgeClass::Outline, true);
    assert_eq!(out.len(), 2, "{:#?}", h.edges);
    assert!(close(total(&out), 20.0));
    for e in &out {
        let HlrSource::Face(f) = e.source else { panic!("a silhouette without its face: {e:?}") };
        assert!(matches!(t.faces[f.index()].surface, Surface::Cylinder { .. }));
    }
    // The end circles are seen edge-on: lines 10 long.
    assert!(close(total(&pick(&h, EdgeClass::Sharp, true)), 20.0), "{:#?}", h.edges);
}

#[test]
fn tangent_edges_are_smooth() {
    let k = kernel();
    let b = block(&k, 20.0, 10.0, 5.0);
    let t = k.topology(&b).unwrap();
    // The top back edge (along x at y = 10, z = 5), rounded.
    let e = edges_where(&t, true, |m| near(m[1], 10.0) && near(m[2], 5.0));
    assert_eq!(e.len(), 1);
    let b = k.fillet(&b, &[FilletEdge { edge: e[0], radius: Radius::Constant(2.0) }]).unwrap().body;
    let h = hlr(&k, &b, FRONT);
    let smooth = pick(&h, EdgeClass::Smooth, true);
    assert_eq!(smooth.len(), 1, "{:#?}", h.edges);
    assert!(close(smooth[0].length, 20.0));
    assert!(smooth[0].points.iter().all(|p| near(p[1], 8.0)));
}

#[test]
fn placements_move_items_and_keep_their_sources() {
    let k = kernel();
    let b = blind_hole(&k);
    let at = Transform::translation([100.0, 0.0, 0.0]);
    let moved = k.hidden_lines(&[HlrItem { body: &b, placement: at }], &view(TOP.0, TOP.1)).unwrap();
    let here = hlr(&k, &b, TOP);
    assert_eq!(moved.edges.len(), here.edges.len());
    for (m, h) in moved.edges.iter().zip(&here.edges) {
        assert_eq!((m.class, m.visible, m.source), (h.class, h.visible, h.source));
        assert!(m.points.iter().zip(&h.points).all(|(p, q)| near(p[0], q[0] + 100.0) && near(p[1], q[1])));
    }
    // Rotated a quarter turn about z: the same sources, other geometry.
    let r = Transform::rotation(Axis { origin: [0.0; 3], dir: [0.0, 0.0, 1.0] }, PI / 2.0);
    let turned = k.hidden_lines(&[HlrItem { body: &b, placement: r }], &view(TOP.0, TOP.1)).unwrap();
    assert!(turned.edges.iter().filter(|e| e.class == EdgeClass::Sharp).all(|e| matches!(e.source, HlrSource::Edge(_))));
}

#[test]
fn items_hide_each_other() {
    let k = kernel();
    let small = block(&k, 20.0, 10.0, 5.0);
    let big = block(&k, 40.0, 30.0, 5.0);
    let items = [
        HlrItem { body: &small, placement: Transform::translation([10.0, 10.0, 10.0]) },
        HlrItem { body: &big, placement: Transform::IDENTITY },
    ];
    let h = k.hidden_lines(&items, &view(FRONT.0, FRONT.1)).unwrap();
    let of = |item: usize, visible: bool| h.edges.iter().filter(|e| e.item == item && e.visible == visible && e.class == EdgeClass::Sharp).count();
    // The big block's outline is seen around the small one, which hides none of it; the
    // small block in front is wholly visible.
    assert_eq!(of(0, true), 4, "{:#?}", h.edges);
    assert!(of(1, true) >= 4);
    // From behind, the small block is hidden by the big one.
    let back = k.hidden_lines(&items, &view(BACK.0, BACK.1)).unwrap();
    let small_back = |visible: bool| back.edges.iter().filter(|e| e.item == 0 && e.visible == visible && e.class == EdgeClass::Sharp).count();
    assert_eq!(small_back(true), 0, "{:#?}", back.edges);
    assert!(small_back(false) >= 4);
}

#[test]
fn hidden_lines_are_deterministic() {
    let k = kernel();
    let b = blind_hole(&k);
    let v = view([1.0 / 3f64.sqrt(); 3], [1.0 / 2f64.sqrt(), 0.0, -1.0 / 2f64.sqrt()]);
    let a = k.hidden_lines(&[HlrItem { body: &b, placement: Transform::IDENTITY }], &v).unwrap();
    let again = k.hidden_lines(&[HlrItem { body: &b, placement: Transform::IDENTITY }], &v).unwrap();
    assert_eq!(a, again);
    assert!(a.edges.iter().any(|e| !e.visible), "the isometric view hides the hole's floor");
}

#[test]
fn bad_views_are_input_errors() {
    let k = kernel();
    let b = block(&k, 1.0, 1.0, 1.0);
    let items = [HlrItem { body: &b, placement: Transform::IDENTITY }];
    let bad = |v: HlrView| matches!(k.hidden_lines(&items, &v), Err(KernelError::InvalidInput { .. }));
    assert!(bad(view([0.0; 3], [1.0, 0.0, 0.0])));
    assert!(bad(view([0.0, 0.0, 1.0], [0.0, 0.6, 0.8])));
    assert!(bad(HlrView { exact: false, ..view(FRONT.0, FRONT.1) }));
    assert!(bad(HlrView { deflection: 0.0, ..view(FRONT.0, FRONT.1) }));
    let mirror = Transform { m: [[-1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]] };
    assert!(matches!(k.hidden_lines(&[HlrItem { body: &b, placement: mirror }], &view(FRONT.0, FRONT.1)), Err(KernelError::InvalidInput { .. })));
    assert_eq!(k.hidden_lines(&[], &view(FRONT.0, FRONT.1)).unwrap().edges.len(), 0);
}
