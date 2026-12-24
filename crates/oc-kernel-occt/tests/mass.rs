//! Mass properties against analytic values (H1a): the inertia tensors of a box, a cylinder
//! and a sphere, products of inertia of a turned body and their sign, the accuracy-bounded
//! integration, and the inertial math of `oc_kernel::mass` on real bodies.
mod common;

use common::*;
use oc_kernel::mass::{products, Frame};
use oc_kernel::*;
use std::f64::consts::PI;

fn close(a: &Mat3, b: &Mat3, rel: f64) -> bool {
    let scale = a.iter().flatten().chain(b.iter().flatten()).fold(0.0f64, |m, x| m.max(x.abs()));
    (0..3).all(|i| (0..3).all(|j| (a[i][j] - b[i][j]).abs() <= rel * scale))
}

fn diag(x: f64, y: f64, z: f64) -> Mat3 {
    [[x, 0.0, 0.0], [0.0, y, 0.0], [0.0, 0.0, z]]
}

fn z_axis(origin: P3) -> Axis {
    Axis { origin, dir: [0.0, 0.0, 1.0] }
}

#[test]
fn box_cylinder_sphere() {
    let k = kernel();
    // Box 40 × 20 × 10 at (5, 6, 7): V = 8000, I = m (b² + c²) / 12 ...
    let b = k.primitive(&Primitive::Block { min: [5.0, 6.0, 7.0], size: [40.0, 20.0, 10.0] }).unwrap().body;
    let m = k.mass_properties(&b).unwrap();
    let v = 8000.0;
    assert!((m.volume - v).abs() < 1e-9 * v && (m.area - 2.0 * (800.0 + 400.0 + 200.0)).abs() < 1e-9 * 2800.0);
    assert!(v3::dist(m.center, [25.0, 16.0, 12.0]) < 1e-9);
    let want = diag(v * (400.0 + 100.0) / 12.0, v * (1600.0 + 100.0) / 12.0, v * (1600.0 + 400.0) / 12.0);
    assert!(close(&m.inertia, &want, 1e-12), "{:?}", m.inertia);

    // Cylinder r = 10, h = 30 along Z: Izz = m r² / 2, Ixx = Iyy = m (3 r² + h²) / 12.
    let c = k.primitive(&Primitive::Cylinder { axis: z_axis([1.0, 2.0, 3.0]), radius: 10.0, height: 30.0 }).unwrap().body;
    let m = k.mass_properties(&c).unwrap();
    let v = PI * 100.0 * 30.0;
    assert!((m.volume - v).abs() < 1e-12 * v, "{}", m.volume - v);
    assert!((m.area - (2.0 * PI * 100.0 + 2.0 * PI * 10.0 * 30.0)).abs() < 1e-9);
    assert!(v3::dist(m.center, [1.0, 2.0, 18.0]) < 1e-9);
    let t = v * (300.0 + 900.0) / 12.0;
    assert!(close(&m.inertia, &diag(t, t, v * 50.0), 1e-12), "{:?}", m.inertia);
    let p = Inertial::from_props(&m, 1.0).principal();
    assert!((p.moments[0] - v * 50.0).abs() < 1e-9 * v && v3::dist(p.axes[0], [0.0, 0.0, 1.0]) < 1e-12, "{p:?}");

    // Sphere r = 12: I = 2/5 m r² about every axis.
    let s = k.primitive(&Primitive::Sphere { center: [-3.0, 4.0, 5.0], radius: 12.0 }).unwrap().body;
    let m = k.mass_properties(&s).unwrap();
    let v = 4.0 / 3.0 * PI * 1728.0;
    assert!((m.volume - v).abs() < 1e-9 * v, "{}", (m.volume - v) / v);
    assert!((m.area - 4.0 * PI * 144.0).abs() < 1e-9 * m.area);
    assert!(v3::dist(m.center, [-3.0, 4.0, 5.0]) < 1e-9);
    let i = 0.4 * v * 144.0;
    assert!(close(&m.inertia, &diag(i, i, i), 1e-9), "{:?}", m.inertia);
}

/// A 40 × 20 × 10 box turned 30° about Z: the kernel's tensor has the turned box's products
/// with the tensor's sign (`I_xy = −∫xy dm`), equal to `oc_kernel::mass` turning the
/// axis-aligned box's; positive notation gives `+∫xy dm`.
#[test]
fn turned_box_products() {
    let k = kernel();
    let b = k.primitive(&Primitive::Block { min: [-20.0, -10.0, -5.0], size: [40.0, 20.0, 10.0] }).unwrap().body;
    let a = 30f64.to_radians();
    let t = Transform::rotation(z_axis([0.0; 3]), a);
    let turned = k.transform(&b, &t).unwrap().body;
    let m = k.mass_properties(&turned).unwrap();
    let v = 8000.0;
    let (ixx, iyy) = (v * 500.0 / 12.0, v * 1700.0 / 12.0);
    // ∫xy dm of the turned box: (I_yy⁰ − I_xx⁰) sin a cos a with I⁰ about its own axes.
    let pxy = (iyy - ixx) * a.sin() * a.cos();
    assert!(pxy > 0.0);
    assert!((m.inertia[0][1] + pxy).abs() < 1e-9 * iyy, "tensor sign: {:?}", m.inertia);
    assert!((products(&m.inertia)[0][1] - pxy).abs() < 1e-9 * iyy);
    let mine = Inertial::from_props(&k.mass_properties(&b).unwrap(), 1.0).placed(&t);
    assert!(close(&m.inertia, &mine.inertia, 1e-12), "{:?} vs {:?}", m.inertia, mine.inertia);
    // The principal axes are the box's turned axes; the moments those of the box.
    let p = Inertial::from_props(&m, 1.0).principal();
    assert!(v3::dist(p.axes[0], [a.cos(), a.sin(), 0.0]) < 1e-9, "{p:?}");
    assert!((p.moments[0] - ixx).abs() < 1e-9 * ixx && (p.moments[1] - iyy).abs() < 1e-9 * iyy);
}

/// Two bodies combined by the parallel axis theorem equal the kernel's mass properties of
/// both as one compound, and the values in an output coordinate system equal the kernel's
/// for the body moved into it.
#[test]
fn combination_and_output_frame_match_the_kernel() {
    let k = kernel();
    let a = k.primitive(&Primitive::Block { min: [0.0; 3], size: [10.0, 20.0, 30.0] }).unwrap().body;
    let c = k.primitive(&Primitive::Cylinder { axis: Axis { origin: [40.0, 5.0, 0.0], dir: [1.0, 1.0, 0.0] }, radius: 4.0, height: 25.0 }).unwrap().body;
    let both = k.compound(&[&a, &c]).unwrap().body;
    let whole = Inertial::from_props(&k.mass_properties(&both).unwrap(), 1.0);
    let sum = Inertial::combine([&a, &c].map(|b| Inertial::from_props(&k.mass_properties(b).unwrap(), 1.0))).unwrap();
    assert!((whole.mass - sum.mass).abs() < 1e-9 * whole.mass);
    assert!(v3::dist(whole.center, sum.center) < 1e-9);
    assert!(close(&whole.inertia, &sum.inertia, 1e-12), "{:?} vs {:?}", whole.inertia, sum.inertia);
    // Output coordinate system at (7, −3, 2), turned 40° about (1, 2, 2).
    let r = Transform::rotation(Axis { origin: [0.0; 3], dir: [1.0, 2.0, 2.0] }, 40f64.to_radians());
    let f = Frame::from_axes([7.0, -3.0, 2.0], r.apply([1.0, 0.0, 0.0]), r.apply([0.0, 1.0, 0.0])).unwrap();
    let got = sum.in_frame(&f);
    // The body expressed in the frame's coordinates: world → frame is the inverse motion.
    let inv = Transform { m: [0, 1, 2].map(|i| {
        let axis = [f.x, f.y, f.z][i];
        [axis[0], axis[1], axis[2], -v3::dot(axis, f.origin)]
    }) };
    let moved = k.transform(&both, &inv).unwrap().body;
    let there = k.mass_properties(&moved).unwrap();
    assert!(v3::dist(got.center, there.center) < 1e-9);
    assert!(close(&got.at_center, &there.inertia, 1e-12));
    let at_origin = Inertial::from_props(&there, 1.0).about([0.0; 3]);
    assert!(close(&got.at_origin, &at_origin, 1e-12));
}

/// Accuracy Level: the adaptive integration agrees with the standard one on analytic
/// bodies and is at least as close on a freeform (lofted) frustum.
#[test]
fn accuracy_bounded_integration() {
    let k = kernel();
    let c = k.primitive(&Primitive::Cylinder { axis: z_axis([0.0; 3]), radius: 10.0, height: 30.0 }).unwrap().body;
    for eps in [1e-2, 1e-4, 1e-6, 1e-9] {
        let m = k.mass_properties_within(&c, eps).unwrap();
        let v = PI * 3000.0;
        assert!((m.volume - v).abs() < 1e-9 * v, "eps {eps}: {}", m.volume - v);
    }
    assert!(k.mass_properties_within(&c, 0.0).is_err() && k.mass_properties_within(&c, f64::NAN).is_err());
    // Loft between circles r = 10 at z = 0 and r = 5 at z = 20: a frustum on a freeform face.
    let loft = k
        .loft(&LoftSpec { sections: vec![circle(0.0, 0.0, 10.0, 0.0), circle(0.0, 0.0, 5.0, 20.0)], ruled: false })
        .unwrap()
        .body;
    let exact = PI * 20.0 / 3.0 * (100.0 + 50.0 + 25.0);
    let t0 = std::time::Instant::now();
    let std_ = k.mass_properties(&loft).unwrap().volume;
    let t_std = t0.elapsed();
    let t0 = std::time::Instant::now();
    let fine = k.mass_properties_within(&loft, 1e-9).unwrap().volume;
    let t_fine = t0.elapsed();
    let (e_std, e_fine) = ((std_ - exact).abs() / exact, (fine - exact).abs() / exact);
    println!("H1a loft frustum: standard rel. error {e_std:.2e} in {t_std:?}, eps 1e-9 {e_fine:.2e} in {t_fine:?}");
    assert!(e_fine <= e_std.max(1e-9) && e_fine < 1e-6, "{e_std:e} {e_fine:e}");
    // A smooth loft through three sections (a waisted freeform face): the adaptive values
    // converge as the bound tightens.
    let waist = k
        .loft(&LoftSpec { sections: vec![circle(0.0, 0.0, 10.0, 0.0), circle(0.0, 0.0, 4.0, 10.0), rect(-9.0, -9.0, 9.0, 9.0, 20.0)], ruled: false })
        .unwrap()
        .body;
    let mut last = None;
    for eps in [1e-3, 1e-5, 1e-7, 1e-9] {
        let t0 = std::time::Instant::now();
        let m = k.mass_properties_within(&waist, eps).unwrap();
        println!("H1a waisted loft: eps {eps:e}: volume {:.12} Izz {:.6} in {:?}", m.volume, m.inertia[2][2], t0.elapsed());
        last = Some(m);
    }
    let t0 = std::time::Instant::now();
    let s = k.mass_properties(&waist).unwrap();
    println!("H1a waisted loft: standard: volume {:.12} Izz {:.6} in {:?}", s.volume, s.inertia[2][2], t0.elapsed());
    let fine = last.unwrap();
    let e7 = k.mass_properties_within(&waist, 1e-7).unwrap();
    assert!((e7.volume - fine.volume).abs() < 1e-6 * fine.volume && (e7.inertia[2][2] - fine.inertia[2][2]).abs() < 1e-6 * fine.inertia[2][2]);
}
