//! Inertial properties of rigid bodies (H1a: Evaluate > Mass Properties).
//!
//! [`Kernel::mass_properties`](crate::Kernel::mass_properties) integrates a body for unit
//! density; this module turns that into what the Mass Properties dialog reports, kernel
//! independent and exact up to floating point: a density, a placement in an assembly, several
//! bodies combined (parallel axis theorem), overridden values, the principal moments and
//! axes, and the values in an output coordinate system.
//!
//! Conventions:
//! - An [`Inertial`]'s tensor is the **inertia tensor** about the centre of mass with axes
//!   parallel to the world's: `I[0][0] = ∫(y² + z²) dm`, `I[0][1] = −∫xy dm` (the
//!   kernel's `MassProps::inertia` and OCCT's `MatrixOfInertia`). SOLIDWORKS' default
//!   "positive tensor notation" reports the products as `Lxy = +∫xy dm`, i.e. the negated
//!   off-diagonal terms: [`products`] converts.
//! - Units are the caller's, used consistently (the engine: kg, mm, kg·mm²).

use crate::geom::{v3, Transform, P3};
use crate::topo::MassProps;

/// A 3×3 matrix, row major.
pub type Mat3 = [[f64; 3]; 3];

const IDENTITY: Mat3 = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

/// Mass, centre of mass, and the inertia tensor about the centre of mass (world axes).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Inertial {
    pub mass: f64,
    pub center: P3,
    pub inertia: Mat3,
}

/// Principal moments of inertia, ascending, and their unit axes (each with its largest
/// component positive). Equal moments keep the world axes' order (a cube: X, Y, Z).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Principal {
    pub moments: [f64; 3],
    pub axes: [P3; 3],
}

/// An output coordinate system: origin and orthonormal axes, in world coordinates.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub origin: P3,
    pub x: P3,
    pub y: P3,
    pub z: P3,
}

impl Frame {
    pub const WORLD: Frame = Frame { origin: [0.0; 3], x: [1.0, 0.0, 0.0], y: [0.0, 1.0, 0.0], z: [0.0, 0.0, 1.0] };

    /// A frame from an origin and two directions: `x` normalised, `y` made perpendicular to
    /// it (Gram–Schmidt), `z = x × y`. `None` if they are parallel or zero.
    pub fn from_axes(origin: P3, x: P3, y: P3) -> Option<Frame> {
        let x = v3::unit(x)?;
        let y = v3::unit(v3::sub(y, v3::scale(x, v3::dot(x, y))))?;
        Some(Frame { origin, x, y, z: v3::cross(x, y) })
    }

    /// Rows are the frame's axes: `R · w` gives a world vector's frame components.
    fn rows(&self) -> Mat3 {
        [self.x, self.y, self.z]
    }
}

/// The values of an [`Inertial`] in an output coordinate system ([`Inertial::in_frame`]).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct InFrame {
    /// Centre of mass in the frame's coordinates.
    pub center: P3,
    /// Inertia tensor about the centre of mass, aligned with the frame's axes.
    pub at_center: Mat3,
    /// Inertia tensor about the frame's origin, aligned with its axes.
    pub at_origin: Mat3,
}

impl Inertial {
    /// From unit-density mass properties (volume as mass) and a density.
    pub fn from_props(p: &MassProps, density: f64) -> Self {
        Inertial { mass: p.volume * density, center: p.center, inertia: scale(&p.inertia, density) }
    }

    /// Moved by the rigid motion `t` (a rotation and a translation): the centre moves and
    /// the tensor turns, `R I Rᵀ`.
    pub fn placed(&self, t: &Transform) -> Self {
        let r: Mat3 = [0, 1, 2].map(|i| [t.m[i][0], t.m[i][1], t.m[i][2]]);
        Inertial { mass: self.mass, center: t.apply(self.center), inertia: mul(&mul(&r, &self.inertia), &transpose(&r)) }
    }

    /// Several bodies as one: total mass, mass-weighted centre, and each tensor moved to
    /// the common centre (parallel axis theorem). `None` for no bodies or no mass.
    pub fn combine(items: impl IntoIterator<Item = Inertial>) -> Option<Self> {
        let items: Vec<Inertial> = items.into_iter().collect();
        let mass: f64 = items.iter().map(|b| b.mass).sum();
        if items.is_empty() || mass <= 0.0 {
            return None;
        }
        let center = v3::scale(items.iter().fold([0.0; 3], |c, b| v3::add(c, v3::scale(b.center, b.mass))), 1.0 / mass);
        let inertia = items.iter().fold([[0.0; 3]; 3], |acc, b| add(&acc, &b.about(center)));
        Some(Inertial { mass, center, inertia })
    }

    /// The tensor about point `p`, world axes: `I + m (|d|² E − d dᵀ)`, `d = centre − p`.
    pub fn about(&self, p: P3) -> Mat3 {
        add(&self.inertia, &shift(self.mass, v3::sub(self.center, p)))
    }

    /// Principal moments and axes of the tensor about the centre of mass.
    pub fn principal(&self) -> Principal {
        principal(&self.inertia)
    }

    /// Centre of mass and tensors in the output coordinate system `f`.
    pub fn in_frame(&self, f: &Frame) -> InFrame {
        let r = f.rows();
        let rt = transpose(&r);
        let turn = |m: &Mat3| mul(&mul(&r, m), &rt);
        InFrame { center: apply(&r, v3::sub(self.center, f.origin)), at_center: turn(&self.inertia), at_origin: turn(&self.about(f.origin)) }
    }

    /// Override Mass Properties: each given value replaces the computed one. An overridden
    /// mass without an overridden tensor scales the tensor with it when `scale_inertia`
    /// (the same shape at another density, 🔍 SOLIDWORKS); an overridden centre keeps the
    /// tensor about the centre of mass.
    pub fn overridden(&self, mass: Option<f64>, center: Option<P3>, inertia: Option<Mat3>, scale_inertia: bool) -> Self {
        let mut out = *self;
        if let Some(m) = mass {
            out.mass = m;
            if inertia.is_none() && scale_inertia && self.mass > 0.0 {
                out.inertia = scale(&self.inertia, m / self.mass);
            }
        }
        if let Some(c) = center {
            out.center = c;
        }
        if let Some(i) = inertia {
            out.inertia = i;
        }
        out
    }
}

/// The tensor's products of inertia in SOLIDWORKS' positive notation (`Lxy = +∫xy dm`):
/// the off-diagonal terms negated, the moments kept. Applied twice it gives the tensor back.
pub fn products(m: &Mat3) -> Mat3 {
    let mut out = *m;
    for (i, row) in out.iter_mut().enumerate() {
        for (j, x) in row.iter_mut().enumerate() {
            if i != j {
                *x = -*x;
            }
        }
    }
    out
}

/// Principal moments (ascending) and unit axes of a symmetric tensor.
pub fn principal(m: &Mat3) -> Principal {
    let (values, vectors) = symmetric_eigen(m);
    let mut order = [0usize, 1, 2];
    // Stable: equal moments keep the world axes' order.
    order.sort_by(|&a, &b| values[a].total_cmp(&values[b]));
    let axes = order.map(|k| {
        let v = vectors[k];
        let big = (0..3).fold(0, |b, i| if v[i].abs() > v[b].abs() + 1e-12 { i } else { b });
        if v[big] < 0.0 {
            v3::scale(v, -1.0)
        } else {
            v
        }
    });
    Principal { moments: order.map(|k| values[k]), axes }
}

/// Eigenvalues and unit eigenvectors of a symmetric 3×3 matrix (cyclic Jacobi rotations,
/// to machine precision). Vector `k` belongs to value `k`; no particular order.
pub fn symmetric_eigen(m: &Mat3) -> ([f64; 3], [P3; 3]) {
    let mut a = *m;
    let mut v = IDENTITY;
    let norm = a.iter().flatten().map(|x| x * x).sum::<f64>().sqrt();
    for _ in 0..64 {
        let off = (a[0][1] * a[0][1] + a[0][2] * a[0][2] + a[1][2] * a[1][2]).sqrt();
        if off <= 1e-15 * norm.max(f64::MIN_POSITIVE) {
            break;
        }
        for (p, q) in [(0, 1), (0, 2), (1, 2)] {
            if a[p][q] == 0.0 {
                continue;
            }
            // Rotation in the (p, q) plane that zeroes a[p][q].
            let theta = (a[q][q] - a[p][p]) / (2.0 * a[p][q]);
            let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
            let t = if theta == 0.0 { 1.0 } else { t };
            let c = 1.0 / (t * t + 1.0).sqrt();
            let s = t * c;
            let mut j = IDENTITY;
            j[p][p] = c;
            j[q][q] = c;
            j[p][q] = s;
            j[q][p] = -s;
            a = mul(&mul(&transpose(&j), &a), &j);
            a[p][q] = 0.0;
            a[q][p] = 0.0;
            v = mul(&v, &j);
        }
    }
    let values = [a[0][0], a[1][1], a[2][2]];
    let vectors = [0, 1, 2].map(|k| [v[0][k], v[1][k], v[2][k]]);
    (values, vectors)
}

/// `m (|d|² E − d dᵀ)`: what the parallel axis theorem adds for a centre offset by `d`.
fn shift(m: f64, d: P3) -> Mat3 {
    let dd = v3::dot(d, d);
    let mut out = [[0.0; 3]; 3];
    for i in 0..3 {
        for j in 0..3 {
            out[i][j] = m * (if i == j { dd } else { 0.0 } - d[i] * d[j]);
        }
    }
    out
}

fn scale(m: &Mat3, s: f64) -> Mat3 {
    m.map(|r| r.map(|x| x * s))
}

fn add(a: &Mat3, b: &Mat3) -> Mat3 {
    let mut out = *a;
    for i in 0..3 {
        for j in 0..3 {
            out[i][j] += b[i][j];
        }
    }
    out
}

fn transpose(a: &Mat3) -> Mat3 {
    [0, 1, 2].map(|i| [a[0][i], a[1][i], a[2][i]])
}

fn mul(a: &Mat3, b: &Mat3) -> Mat3 {
    [0, 1, 2].map(|i| [0, 1, 2].map(|j| (0..3).map(|k| a[i][k] * b[k][j]).sum()))
}

fn apply(a: &Mat3, p: P3) -> P3 {
    [0, 1, 2].map(|i| (0..3).map(|k| a[i][k] * p[k]).sum())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Axis;

    fn close(a: &Mat3, b: &Mat3, tol: f64) -> bool {
        (0..3).all(|i| (0..3).all(|j| (a[i][j] - b[i][j]).abs() <= tol))
    }

    fn diag(x: f64, y: f64, z: f64) -> Mat3 {
        [[x, 0.0, 0.0], [0.0, y, 0.0], [0.0, 0.0, z]]
    }

    /// A box of mass `m` and sides `a`, `b`, `c` along X, Y, Z centred at `c0`.
    fn cuboid(m: f64, a: f64, b: f64, c: f64, c0: P3) -> Inertial {
        Inertial { mass: m, center: c0, inertia: diag(m * (b * b + c * c) / 12.0, m * (a * a + c * c) / 12.0, m * (a * a + b * b) / 12.0) }
    }

    #[test]
    fn parallel_axis_and_combination() {
        // Two unit point-like cubes of mass 2 and 1 at x = 0 and x = 3: centre at x = 1.
        let a = cuboid(2.0, 1.0, 1.0, 1.0, [0.0; 3]);
        let b = cuboid(1.0, 1.0, 1.0, 1.0, [3.0, 0.0, 0.0]);
        let s = Inertial::combine([a, b]).unwrap();
        assert_eq!(s.mass, 3.0);
        assert!(v3::dist(s.center, [1.0, 0.0, 0.0]) < 1e-15);
        // Each cube: m/6 about its centre; offsets 1 and 2 add m d² about Y and Z.
        let own = 3.0 / 6.0;
        assert!(close(&s.inertia, &diag(own, own + 2.0 * 1.0 + 1.0 * 4.0, own + 2.0 + 4.0), 1e-12), "{:?}", s.inertia);
        // About the origin: products appear for an off-axis centre.
        let p = cuboid(1.0, 2.0, 2.0, 2.0, [1.0, 2.0, 0.0]).about([0.0; 3]);
        assert!((p[0][1] - (-2.0)).abs() < 1e-12 && (p[2][2] - (2.0 / 3.0 + 5.0)).abs() < 1e-12);
        assert!(Inertial::combine([]).is_none());
    }

    #[test]
    fn placement_turns_the_tensor() {
        // A 4 × 2 × 1 box turned 90° about Z: its X and Y moments swap.
        let b = cuboid(12.0, 4.0, 2.0, 1.0, [1.0, 0.0, 0.0]);
        let t = Transform::rotation(Axis { origin: [0.0; 3], dir: [0.0, 0.0, 1.0] }, std::f64::consts::FRAC_PI_2);
        let p = b.placed(&t);
        assert!(v3::dist(p.center, [0.0, 1.0, 0.0]) < 1e-12);
        assert!(close(&p.inertia, &diag(b.inertia[1][1], b.inertia[0][0], b.inertia[2][2]), 1e-12));
        // At 30° the products are (Ixx − Iyy) sin cos: the principal values do not change.
        let t = Transform::rotation(Axis { origin: [0.0; 3], dir: [0.0, 0.0, 1.0] }, std::f64::consts::FRAC_PI_6);
        let p = b.placed(&t).principal();
        let mut want = [b.inertia[0][0], b.inertia[1][1], b.inertia[2][2]];
        want.sort_by(f64::total_cmp);
        assert!((0..3).all(|k| (p.moments[k] - want[k]).abs() < 1e-12), "{p:?}");
        // The smallest moment is about the box's long side, now at 30°.
        let (s, c) = (0.5, 3f64.sqrt() / 2.0);
        assert!(v3::dist(p.axes[0], [c, s, 0.0]) < 1e-12, "{p:?}");
    }

    #[test]
    fn principal_axes_order_and_signs() {
        let cube = principal(&diag(2.0, 2.0, 2.0));
        assert_eq!(cube.axes, [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]);
        // A cylinder along Z: the axial moment is the smallest, then X, then Y.
        let cyl = principal(&diag(5.0, 5.0, 3.0));
        assert_eq!(cyl.moments, [3.0, 5.0, 5.0]);
        assert_eq!(cyl.axes, [[0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]);
        // A full symmetric tensor: eigen pairs satisfy I a = λ a and the axes are orthonormal.
        let m = [[4.0, -1.0, 0.5], [-1.0, 3.0, -0.25], [0.5, -0.25, 6.0]];
        let p = principal(&m);
        for k in 0..3 {
            let a = p.axes[k];
            let ia = apply(&m, a);
            assert!(v3::dist(ia, v3::scale(a, p.moments[k])) < 1e-12);
            assert!((v3::len(a) - 1.0).abs() < 1e-12);
            assert!(a.iter().fold(0.0f64, |b, x| if x.abs() > b.abs() { *x } else { b }) > 0.0);
        }
        assert!(v3::dot(p.axes[0], p.axes[1]).abs() < 1e-12 && p.moments[0] <= p.moments[1] && p.moments[1] <= p.moments[2]);
        // Trace is invariant.
        assert!((p.moments.iter().sum::<f64>() - 13.0).abs() < 1e-12);
    }

    #[test]
    fn output_coordinate_system() {
        let b = cuboid(6.0, 3.0, 2.0, 1.0, [1.0, 2.0, 3.0]);
        // The world frame: the centre as is, the tensor about the origin by the parallel axis.
        let w = b.in_frame(&Frame::WORLD);
        assert_eq!(w.center, b.center);
        assert!(close(&w.at_center, &b.inertia, 0.0) && close(&w.at_origin, &b.about([0.0; 3]), 1e-12));
        // A frame at (1, 2, 0) turned 90° about Z (x' = Y, y' = −X): the centre is (0, 0, 3)
        // there and the X and Y moments swap; about the frame's origin only Z is offset.
        let f = Frame::from_axes([1.0, 2.0, 0.0], [0.0, 1.0, 0.0], [-1.0, 0.0, 0.0]).unwrap();
        assert_eq!(f.z, [0.0, 0.0, 1.0]);
        let r = b.in_frame(&f);
        assert!(v3::dist(r.center, [0.0, 0.0, 3.0]) < 1e-15);
        let d = diag(b.inertia[1][1], b.inertia[0][0], b.inertia[2][2]);
        assert!(close(&r.at_center, &d, 1e-12));
        assert!(close(&r.at_origin, &add(&d, &diag(6.0 * 9.0, 6.0 * 9.0, 0.0)), 1e-12), "{:?}", r.at_origin);
        assert!(Frame::from_axes([0.0; 3], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]).is_none());
    }

    #[test]
    fn overrides() {
        let b = cuboid(2.0, 1.0, 1.0, 1.0, [0.0; 3]);
        let m = b.overridden(Some(4.0), None, None, true);
        assert_eq!(m.mass, 4.0);
        assert!(close(&m.inertia, &scale(&b.inertia, 2.0), 1e-15));
        assert_eq!(b.overridden(Some(4.0), None, None, false).inertia, b.inertia);
        let c = b.overridden(None, Some([1.0, 2.0, 3.0]), None, true);
        assert_eq!((c.mass, c.center, c.inertia), (2.0, [1.0, 2.0, 3.0], b.inertia));
        let i = b.overridden(Some(4.0), None, Some(diag(1.0, 2.0, 3.0)), true);
        assert_eq!(i.inertia, diag(1.0, 2.0, 3.0));
        // Positive notation negates the products only.
        let t = [[1.0, -2.0, -3.0], [-2.0, 4.0, -5.0], [-3.0, -5.0, 6.0]];
        assert_eq!(products(&t), [[1.0, 2.0, 3.0], [2.0, 4.0, 5.0], [3.0, 5.0, 6.0]]);
        assert_eq!(products(&products(&t)), t);
    }
}
