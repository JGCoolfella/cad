//! The radius along a variable fillet with control points.

/// Values between two given radii.
const STEPS: usize = 8;

/// `points` (position, radius) with values in between: through every point, level at both
/// ends and at every highest and lowest point, and never beyond the two radii on either side
/// (monotone cubic interpolation, Fritsch and Carlson). OCCT interpolates the points it is
/// given with a curve that overshoots, so it gets enough of them to follow this one. Two
/// points or fewer are OCCT's own constant and linear laws and stay as they are.
pub fn eased(points: Vec<(f64, f64)>) -> Vec<(f64, f64)> {
    let n = points.len();
    if n < 3 {
        return points;
    }
    let slope = |i: usize| (points[i + 1].1 - points[i].1) / (points[i + 1].0 - points[i].0);
    let tangent = |i: usize| {
        if i == 0 || i == n - 1 || slope(i - 1) * slope(i) <= 0.0 {
            return 0.0;
        }
        2.0 / (1.0 / slope(i - 1) + 1.0 / slope(i))
    };
    let mut out = vec![points[0]];
    for i in 0..n - 1 {
        let ((a, ra), (b, rb)) = (points[i], points[i + 1]);
        let (ta, tb) = (tangent(i) * (b - a), tangent(i + 1) * (b - a));
        for j in 1..STEPS {
            let t = j as f64 / STEPS as f64;
            let s = 1.0 - t;
            out.push((a + (b - a) * t, (1.0 + 2.0 * t) * s * s * ra + t * s * s * ta + t * t * (3.0 - 2.0 * t) * rb - t * t * s * tb));
        }
        out.push((b, rb));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passes_through_its_points_and_stays_between_them() {
        let given = vec![(0.0, 2.0), (0.25, 5.0), (0.5, 5.0), (0.8, 1.0), (1.0, 6.0)];
        let law = eased(given.clone());
        assert_eq!(law.len(), 4 * STEPS + 1);
        for w in given.windows(2) {
            let (lo, hi) = (w[0].1.min(w[1].1), w[0].1.max(w[1].1));
            let inside: Vec<_> = law.iter().filter(|p| p.0 >= w[0].0 && p.0 <= w[1].0).collect();
            assert!(inside.iter().all(|p| p.1 >= lo - 1e-12 && p.1 <= hi + 1e-12), "{w:?}: {inside:?}");
            assert!(inside.first() == Some(&&w[0]) && inside.last() == Some(&&w[1]));
        }
        assert!(law.windows(2).all(|w| w[0].0 < w[1].0));
    }

    #[test]
    fn constant_and_linear_are_left_alone() {
        assert_eq!(eased(vec![(0.0, 3.0)]), [(0.0, 3.0)]);
        assert_eq!(eased(vec![(0.0, 3.0), (1.0, 4.0)]), [(0.0, 3.0), (1.0, 4.0)]);
    }
}
