//! The geometry kernel interface of the native engine (`docs/OVERHAUL_PLAN.md`, E3).
//!
//! [`Kernel`] is what features (`oc-graph`) and naming (`oc-naming`) program against.
//! `oc-kernel-occt` implements it on OCCT; a Parasolid implementation must be able to
//! satisfy it too, so nothing here names a kernel type, and every operation states intent
//! rather than an algorithm.
//!
//! Contract for every implementation:
//! - **Results are validated.** Every operation that returns a body has checked it
//!   ([`Kernel::check`]); an invalid result is healed only if healing provably keeps the
//!   part (see [`Tolerances::heal_acceptance`]), otherwise the call fails with
//!   [`KernelError::InvalidResult`]. A body handed out is always valid.
//! - **History is complete for faces** ([`History`]): every input face has a fate, and
//!   profile segments, caps, edges and vertices are reported where they create faces.
//! - **Deterministic:** the same inputs give the same body with the same entity order
//!   and the same history, whatever the thread count.
//! - **Errors, not panics or aborts**, for anything the kernel reports. (A kernel that
//!   crashes the process is contained by the geometry host, section 1.)
//! - Model units are millimetres; angles are radians.

pub mod error;
pub mod geom;
pub mod history;
pub mod hlr;
pub mod mass;
pub mod spec;
pub mod tolerance;
pub mod topo;
pub mod validate;

pub use error::{KResult, KernelError, OpKind};
pub use geom::{v3, Axis, Plane, Profile, Region, Segment, Transform, Wire, P3};
pub use history::{CapEnd, Fate, History, Image, Relation, Source};
pub use hlr::{Curve2, EdgeClass, Hlr, HlrEdge, HlrItem, HlrSource, HlrView, P2};
pub use mass::{InFrame, Inertial, Mat3, Principal};
pub use spec::{
    BooleanOp, ChamferEdge, ChamferSize, DraftSpec, FaceBlendSize, FaceBlendSpec, FilletEdge, FullRoundSpec, LoftSpec,
    MeshParams, PrismSpec, Primitive, Radius, RevolveSpec, ShellSpec, SweepOrientation, SweepSpec, Taper,
    VertexChamferSpec,
};
pub use tolerance::Tolerances;
pub use topo::{
    BBox, Check, Curve, Distance, EdgeId, EdgeInfo, FaceId, FaceInfo, MassProps, Mesh, Problem, Surface, Target,
    TopoKind, Topology, VertexId,
};

/// Result of a modelling operation: the new body and how it came from the inputs.
#[derive(Clone, Debug)]
pub struct Op<B> {
    pub body: B,
    pub history: History,
    /// The raw result was invalid and was healed (accepted under
    /// [`Tolerances::heal_acceptance`]); the history already includes the healing.
    pub healed: bool,
}

/// A geometry kernel.
///
/// `Body` is an immutable handle to a solid (or several solids, or for
/// [`Kernel::section`] a set of edges). Cloning it is cheap and shares geometry.
/// Operations never modify their inputs. Bodies need not be `Send`: a kernel runs on its
/// geometry host's thread and parallelises inside its own calls; a body crosses to another
/// kernel instance as a native blob ([`Kernel::export_native`]).
pub trait Kernel {
    type Body: Clone;

    /// Name and version, e.g. `"OCCT 8.0.1"`.
    fn name(&self) -> String;
    /// What makes this kernel's results what they are: its name and version, without build
    /// details that do not change results (how it is linked). Caches of kernel results are
    /// keyed by it (G3d: `.ocasm` B-rep and mesh caches).
    fn identity(&self) -> String {
        self.name()
    }
    fn tolerances(&self) -> &Tolerances;
    /// Most threads one call may use for its own parallelism (booleans, meshing); 0 = one
    /// per logical processor. Results never depend on it (determinism contract above).
    /// The setting may be process-wide (OCCT's thread pool is) and may be refused while
    /// another call is running; a geometry host sets it once, before work starts.
    fn set_threads(&self, threads: usize) -> KResult<()>;

    // ---- creation (history sources: profile segments and caps)
    fn primitive(&self, p: &Primitive) -> KResult<Op<Self::Body>>;
    fn prism(&self, s: &PrismSpec) -> KResult<Op<Self::Body>>;
    fn revolve(&self, s: &RevolveSpec) -> KResult<Op<Self::Body>>;
    fn sweep(&self, s: &SweepSpec) -> KResult<Op<Self::Body>>;
    fn loft(&self, s: &LoftSpec) -> KResult<Op<Self::Body>>;

    // ---- modification (history sources: entities of the input bodies)
    /// `target` is history argument 0, `tools[k]` argument `k + 1`. Faces that end up on
    /// one surface are merged ([`Tolerances::unify_angular`]).
    fn boolean(&self, op: BooleanOp, target: &Self::Body, tools: &[&Self::Body]) -> KResult<Op<Self::Body>>;
    /// Fillets propagate along tangent edge chains, as in SOLIDWORKS.
    fn fillet(&self, body: &Self::Body, edges: &[FilletEdge]) -> KResult<Op<Self::Body>>;
    fn chamfer(&self, body: &Self::Body, edges: &[ChamferEdge]) -> KResult<Op<Self::Body>>;
    /// A fillet or chamfer between two face sets that need not touch. History: the blend
    /// face is generated from the faces of both sets it lies between; the faces it replaced
    /// are deleted.
    fn blend_faces(&self, body: &Self::Body, s: &FaceBlendSpec) -> KResult<Op<Self::Body>>;
    /// History: the round faces are generated from the centre faces, which are deleted.
    fn full_round(&self, body: &Self::Body, s: &FullRoundSpec) -> KResult<Op<Self::Body>>;
    /// History: the chamfer face is generated from the vertex.
    fn chamfer_vertex(&self, body: &Self::Body, s: &VertexChamferSpec) -> KResult<Op<Self::Body>>;
    /// The result is checked beyond validity: every wall is the thickness it was asked for
    /// (at sample points), and the part really was hollowed.
    fn shell(&self, body: &Self::Body, s: &ShellSpec) -> KResult<Op<Self::Body>>;
    fn draft(&self, body: &Self::Body, s: &DraftSpec) -> KResult<Op<Self::Body>>;
    /// Offset every face by `distance` (outwards if positive), rounding convex edges.
    fn offset(&self, body: &Self::Body, distance: f64) -> KResult<Op<Self::Body>>;
    /// Rigid motion or reflection; every face's image is `Modified`.
    fn transform(&self, body: &Self::Body, t: &Transform) -> KResult<Op<Self::Body>>;
    /// One curve as a body with a single edge: sketch entities, for queries ([`Self::distance`],
    /// [`Self::topology`]; Evaluate > Measure, H1b). Built as in a profile.
    fn curve(&self, s: &Segment) -> KResult<Self::Body>;
    /// A planar region as a body with a single face, for queries (a reference plane is a
    /// square of it, H1b). Built as in a profile.
    fn planar_face(&self, r: &Region) -> KResult<Self::Body>;
    /// Group bodies into one multi-body result without merging them (body `k` is
    /// argument `k`).
    fn compound(&self, bodies: &[&Self::Body]) -> KResult<Op<Self::Body>>;
    /// Intersection curves of the body with a plane, as a body of edges. History images
    /// are edges, generated from the faces they lie on.
    fn section(&self, body: &Self::Body, plane: &Plane) -> KResult<Op<Self::Body>>;
    /// Repair a body (tolerances, orientation, small gaps). Used on imports; results of
    /// modelling operations are healed automatically when needed.
    fn heal(&self, body: &Self::Body) -> KResult<Op<Self::Body>>;
    /// The body's solids as separate bodies, ordered by the lowest index of their faces in
    /// `body`. Each result's history covers every face of `body`: `Same` if the face
    /// belongs to that solid, deleted otherwise. A body without solids gives an empty list.
    fn solids(&self, body: &Self::Body) -> KResult<Vec<Op<Self::Body>>>;

    // ---- queries
    fn topology(&self, body: &Self::Body) -> KResult<Topology>;
    fn bounding_box(&self, body: &Self::Body) -> KResult<BBox>;
    fn mass_properties(&self, body: &Self::Body) -> KResult<MassProps>;
    /// [`Kernel::mass_properties`] integrated adaptively until the kernel's estimate of the
    /// relative error is below `relative` (Evaluate > Mass Properties' Accuracy Level, H1a):
    /// smaller is closer to exact and slower. The standard call is exact for the analytic
    /// surfaces of the corpus; this matters for freeform faces.
    fn mass_properties_within(&self, body: &Self::Body, relative: f64) -> KResult<MassProps>;
    fn distance(&self, a: Target<'_, Self::Body>, b: Target<'_, Self::Body>) -> KResult<Distance>;
    fn check(&self, body: &Self::Body) -> KResult<Check>;
    /// Triangles per face (faces meshed in parallel) and a polyline per edge. Faces that
    /// share an edge have boundary nodes at exactly (bit for bit) that edge's polyline
    /// points, and edges meeting at a vertex end at exactly the same point, so the mesh
    /// welds into a closed surface without tolerances. The result depends only on the body
    /// and `p`, never on meshes made earlier of this or another body.
    fn tessellate(&self, body: &Self::Body, p: &MeshParams) -> KResult<Mesh>;
    /// Hidden-line removal (drawing views, H2): the items' edges and silhouettes projected
    /// along `view`, each piece visible or hidden, with what it comes from ([`hlr`]). Items
    /// hide each other (an assembly view). Deterministic: the same items and view give the
    /// same edges in the same order.
    fn hidden_lines(&self, items: &[HlrItem<'_, Self::Body>], view: &HlrView) -> KResult<Hlr> {
        self.hidden_lines_of(items, items.len(), view)
    }
    /// [`Kernel::hidden_lines`] returning only the pieces of the first `wanted` items; the
    /// others only hide them (a large assembly is computed group by group, H2b).
    fn hidden_lines_of(&self, items: &[HlrItem<'_, Self::Body>], wanted: usize, view: &HlrView) -> KResult<Hlr>;

    // ---- data exchange
    /// Read every body in a STEP file, healed and validated, as one (multi-body) result.
    /// History is empty.
    fn read_step(&self, data: &[u8]) -> KResult<Op<Self::Body>>;
    /// Write bodies to STEP (AP214, millimetres).
    fn write_step(&self, bodies: &[&Self::Body]) -> KResult<Vec<u8>>;

    // ---- native body transfer (G3a)
    /// The body in the kernel's own exact format (OCCT `BinTools`, Parasolid XT), with a
    /// header naming the format, so that another instance of the same kernel (another
    /// thread, another geometry host, later a file cache) can take it over:
    /// [`Kernel::import_native`] gives the same entities in the same order with the same
    /// geometry (equal numbers; a negative zero may read back as zero), the same meshes, and
    /// operations on it give the same results and history. The bytes are not canonical:
    /// equal bodies built separately may export different bytes (OCCT orders shared
    /// locations by memory address), so they are not a content hash. Meshes stored on the
    /// body are not included.
    fn export_native(&self, body: &Self::Body) -> KResult<Vec<u8>>;
    /// A body from [`Kernel::export_native`] of this kernel and version. Anything else
    /// (another format or version, truncated or trailing bytes) is an error, never a crash.
    /// The body is not validated again: it was valid when exported.
    fn import_native(&self, data: &[u8]) -> KResult<Self::Body>;
}
