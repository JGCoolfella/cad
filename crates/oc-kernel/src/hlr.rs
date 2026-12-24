//! Hidden-line removal: a body's edges and silhouettes as a drawing view shows them
//! (`docs/OVERHAUL_PLAN.md` H2, "Hidden-line removal").
//!
//! A view is a parallel projection along [`HlrView::dir`] (towards the viewer). Results are
//! 2D, in view coordinates: model millimetres along [`HlrView::x`] and `dir × x` (up), with
//! the projection of [`HlrView::origin`] at (0, 0). Every result edge says what it is
//! ([`EdgeClass`]), whether it is visible, and what it comes from ([`HlrSource`]): a model
//! edge, or for a silhouette the curved face it outlines. Drawing annotations attach to
//! those sources by persistent name (`oc-naming`), so they follow model edits.

use crate::geom::{Transform, P3};
use crate::topo::{EdgeId, FaceId};

/// A point in view coordinates (mm).
pub type P2 = [f64; 2];

/// The projection of a drawing view.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HlrView {
    /// A point of the model at the view's origin.
    pub origin: P3,
    /// Unit direction from the model towards the viewer (the view's normal).
    pub dir: P3,
    /// Unit direction of the view's x axis (to the right on the sheet), perpendicular to
    /// `dir`. The view's y axis is `dir × x`.
    pub x: P3,
    /// Exact HLR on the B-rep (drawing views' "High quality"). `false`: the faster polygonal
    /// algorithm on a tessellation ("Draft quality"); not every kernel has it.
    pub exact: bool,
    /// Largest distance (mm) between a curve and the polyline that stands for it.
    pub deflection: f64,
    /// Largest angle (radians) between consecutive polyline segments of a curve.
    pub angular: f64,
}

/// One body to project, at a placement (an assembly occurrence; identity for a part).
pub struct HlrItem<'a, B> {
    pub body: &'a B,
    pub placement: Transform,
}

/// What a projected edge is, as drawings distinguish them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum EdgeClass {
    /// A model edge where the faces meet at an angle.
    Sharp,
    /// A model edge between tangent faces (tangent edges: shown, shown in a font, or
    /// removed).
    Smooth,
    /// A model edge between faces continuous beyond tangency (a seam of a periodic face):
    /// never drawn by default.
    Sewn,
    /// A silhouette of a curved face: where the face turns away from the viewer.
    Outline,
}

impl EdgeClass {
    pub const ALL: [EdgeClass; 4] = [EdgeClass::Sharp, EdgeClass::Smooth, EdgeClass::Sewn, EdgeClass::Outline];

    pub fn name(self) -> &'static str {
        match self {
            EdgeClass::Sharp => "sharp",
            EdgeClass::Smooth => "smooth",
            EdgeClass::Sewn => "sewn",
            EdgeClass::Outline => "outline",
        }
    }
}

/// What a projected edge comes from, on its item's body.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum HlrSource {
    Edge(EdgeId),
    /// A silhouette (outline) on this face.
    Face(FaceId),
    /// Nothing the body enumerates (should not happen; reported rather than guessed).
    None,
}

/// The exact 2D curve of a projected edge where it is a line or a circular arc (what
/// centre marks, dimensions and DXF/PDF output use); other curves are only polylines.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Curve2 {
    Line { a: P2, b: P2 },
    /// Counter-clockwise from `start` to `end` (radians, `end > start`; a full circle spans
    /// 2π).
    Arc { center: P2, radius: f64, start: f64, end: f64 },
    Other,
}

/// A visible or hidden piece of a projected edge.
#[derive(Clone, Debug, PartialEq)]
pub struct HlrEdge {
    pub class: EdgeClass,
    pub visible: bool,
    /// Index of the item in the request.
    pub item: usize,
    pub source: HlrSource,
    pub curve: Curve2,
    /// Length of the exact 2D curve (mm).
    pub length: f64,
    /// The curve as a polyline within the view's deflections, from start to end.
    pub points: Vec<P2>,
}

/// A view's projected edges, in a deterministic order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Hlr {
    pub edges: Vec<HlrEdge>,
}

impl Hlr {
    /// Box of every polyline point: `[min_x, min_y, max_x, max_y]`, or `None` when empty.
    pub fn bounds(&self) -> Option<[f64; 4]> {
        let mut b = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        for p in self.edges.iter().flat_map(|e| &e.points) {
            b = [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])];
        }
        (b[0] <= b[2]).then_some(b)
    }
}
