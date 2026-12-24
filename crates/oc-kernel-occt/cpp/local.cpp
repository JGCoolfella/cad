// Local geometry around edges and faces (local.h).
#include "oc-kernel-occt/cpp/local.h"

#include <cmath>

#include <BRepClass_FaceClassifier.hxx>
#include <BRepGProp.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <GProp_GProps.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <Geom2d_Curve.hxx>
#include <Precision.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <gp_Pnt2d.hxx>

namespace occ {

EdgeFaces edge_faces(const TopoDS_Shape &s) {
  EdgeFaces ef;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, ef);
  return ef;
}

std::vector<TopoDS_Face> faces_of(const EdgeFaces &ef, const TopoDS_Shape &e) {
  std::vector<TopoDS_Face> out;
  if (const ShapeList *l = ef.Seek(e))
    for (ShapeList::Iterator it(*l); it.More(); it.Next()) {
      bool seen = false;
      for (const auto &f : out) seen |= f.IsSame(it.Value());
      if (!seen) out.push_back(TopoDS::Face(it.Value()));
    }
  return out;
}

static gp_Vec normal_at(const BRepAdaptor_Surface &a, const TopoDS_Face &f, double u, double v) {
  gp_Pnt p;
  gp_Vec du, dv;
  a.D1(u, v, p, du, dv);
  gp_Vec n = du.Crossed(dv);
  if (n.Magnitude() < 1e-14) return gp_Vec(0, 0, 0);
  n.Normalize();
  return f.Orientation() == TopAbs_REVERSED ? n.Reversed() : n;
}

OnEdge on_edge(const TopoDS_Edge &e, const TopoDS_Face &f, double t) {
  OnEdge out;
  double a, b;
  Handle(Geom2d_Curve) pc = BRep_Tool::CurveOnSurface(e, f, a, b);
  if (pc.IsNull()) fail("failed", "an edge has no curve on its face");
  BRepAdaptor_Surface s(f);
  const gp_Pnt2d uv = pc->Value(a + (b - a) * t);
  out.normal = normal_at(s, f, uv.X(), uv.Y());
  BRepAdaptor_Curve c(e);
  c.D1(c.FirstParameter() + (c.LastParameter() - c.FirstParameter()) * t, out.p, out.tangent);
  if (out.tangent.Magnitude() > 1e-14) out.tangent.Normalize();
  return out;
}

static const double ALONG[3] = {0.5, 0.05, 0.95};

bool smooth(const TopoDS_Edge &e, const TopoDS_Face &a, const TopoDS_Face &b) {
  for (double t : ALONG)
    if (on_edge(e, a, t).normal.Dot(on_edge(e, b, t).normal) < std::cos(0.5 * M_PI / 180)) return false;
  return true;
}

bool convex(const TopoDS_Edge &e, const TopoDS_Face &a, const TopoDS_Face &b) {
  // The direction into `a` across the edge, from the edge's orientation in `a`'s boundary.
  TopAbs_Orientation o = TopAbs_FORWARD;
  for (TopExp_Explorer ex(a, TopAbs_EDGE); ex.More(); ex.Next())
    if (ex.Current().IsSame(e)) o = ex.Current().Orientation();
  const OnEdge x = on_edge(e, a, 0.5);
  gp_Vec into = x.normal.Crossed(x.tangent);
  if (o == TopAbs_REVERSED) into.Reverse();
  return into.Dot(on_edge(e, b, 0.5).normal) < 0;
}

std::vector<Inside> inside_points(const TopoDS_Face &f, int per_side) {
  std::vector<Inside> out;
  double u0, u1, v0, v1;
  BRepTools::UVBounds(f, u0, u1, v0, v1);
  BRepAdaptor_Surface s(f);
  // A coarse grid first; finer ones until a point falls inside a narrow or ring-shaped face.
  for (int n = per_side; n <= 64 && out.empty(); n = n * 2 + 1)
    for (int i = 1; i <= n; ++i)
      for (int j = 1; j <= n; ++j) {
        const double u = u0 + (u1 - u0) * i / (n + 1.0), v = v0 + (v1 - v0) * j / (n + 1.0);
        BRepClass_FaceClassifier c(f, gp_Pnt2d(u, v), Precision::Confusion());
        if (c.State() != TopAbs_IN) continue;
        const gp_Vec k = normal_at(s, f, u, v);
        if (k.Magnitude() < 0.5) continue;
        out.push_back({s.Value(u, v), k});
        if (n > per_side) return out;
      }
  return out;
}

double volume(const TopoDS_Shape &s) {
  GProp_GProps g;
  BRepGProp::VolumeProperties(s, g);
  return g.Mass();
}

bool contains(const std::vector<TopoDS_Shape> &list, const TopoDS_Shape &s) {
  for (const auto &x : list)
    if (x.IsSame(s)) return true;
  return false;
}

std::vector<TopoDS_Shape> images(BRepBuilderAPI_MakeShape &op, const TopoDS_Shape &s) {
  std::vector<TopoDS_Shape> out;
  for (ShapeList::Iterator it(op.Modified(s)); it.More(); it.Next())
    if (it.Value().ShapeType() == s.ShapeType()) out.push_back(it.Value());
  // Not the other way round: a face split and joined again (SimplifyResult) counts as both
  // modified and deleted.
  if (out.empty() && !op.IsDeleted(s)) out.push_back(s);
  return out;
}

Faces face_list(const Body &b, rust::Slice<const uint32_t> ids) {
  Faces out;
  for (uint32_t i : ids) out.push_back(face_at(b, i));
  return out;
}

std::vector<TopoDS_Edge> edges_of(const TopoDS_Shape &f) {
  std::vector<TopoDS_Edge> out;
  ShapeMap m;
  TopExp::MapShapes(f, TopAbs_EDGE, m);
  for (int i = 1; i <= m.Extent(); ++i)
    if (!BRep_Tool::Degenerated(TopoDS::Edge(m(i)))) out.push_back(TopoDS::Edge(m(i)));
  return out;
}

void combine(BRepAlgoAPI_BooleanOperation &op, const Tol &tol, const TopoDS_Shape &a,
             const std::vector<TopoDS_Shape> &tools, bool simplify) {
  ShapeList la, lt;
  la.Append(a);
  for (const auto &t : tools) lt.Append(t);
  op.SetArguments(la);
  op.SetTools(lt);
  op.SetNonDestructive(true);
  op.SetRunParallel(tol.parallel);
  op.Build();
  if (!op.IsDone() || op.HasErrors()) fail("failed", "the new faces could not be combined with the part");
  if (simplify) op.SimplifyResult(true, true, tol.unify_angular);
}

// ------------------------------------------------------------------ Offset Face chamfer

namespace {

// A point's foot on the surface under `f` and its signed distance (outside positive).
struct Foot {
  gp_Pnt p;
  gp_Vec n;
  double d = 0;
};

Foot foot(const gp_Pnt &q, const TopoDS_Face &f) {
  GeomAPI_ProjectPointOnSurf pr(q, BRep_Tool::Surface(f));
  if (!pr.NbPoints()) fail("failed", "a face has no point nearest the chamfer");
  double u, v;
  pr.LowerDistanceParameters(u, v);
  Foot out;
  out.p = pr.NearestPoint();
  out.n = normal_at(BRepAdaptor_Surface(f, false), f, u, v);
  out.d = gp_Vec(out.p, q).Dot(out.n);
  return out;
}

// Distances from the edge, on faces `a` and `b`, of the chamfer at parameter `t`.
std::pair<double, double> legs(const TopoDS_Edge &e, const TopoDS_Face &a, const TopoDS_Face &b, double d, double t) {
  const OnEdge x = on_edge(e, a, t), y = on_edge(e, b, t);
  const double side = convex(e, a, b) ? -d : d;
  const double turn = 1 + x.normal.Dot(y.normal);
  if (turn < 1e-6 || turn > 2 - 1e-6) fail("refused", "The faces of an edge to chamfer must meet at an angle");
  // Where the offset faces meet, in the plane across the edge: exact for flat faces, then
  // corrected for curved ones.
  gp_Pnt c = x.p.Translated((x.normal + y.normal) * (side / turn));
  for (int i = 0; i < 50; ++i) {
    const Foot fa = foot(c, a), fb = foot(c, b);
    const double ra = side - fa.d, rb = side - fb.d;
    if (std::abs(ra) + std::abs(rb) < 1e-11) return {fa.p.Distance(x.p), fb.p.Distance(x.p)};
    // Step s with s.na = ra, s.nb = rb in the plane of the two normals.
    const double k = fa.n.Dot(fb.n), det = 1 - k * k;
    if (det < 1e-9) break;
    c.Translate(fa.n * ((ra - k * rb) / det) + fb.n * ((rb - k * ra) / det));
  }
  fail("refused", "The offset faces do not meet at this distance");
}

} // namespace

void add_offset_face(BRepFilletAPI_MakeChamfer &mk, const EdgeFaces &ef, const TopoDS_Edge &e, double d) {
  std::vector<TopoDS_Face> two = faces_of(ef, e);
  if (two.size() != 2) fail("refused", "An edge to chamfer must lie between two faces");
  const std::pair<double, double> l = legs(e, two[0], two[1], d, 0.5);
  mk.Add(l.first, l.second, e, two[0]);
  // OCCT's chamfer has one size along the whole tangent chain.
  auto same = [](double x, double y) { return std::abs(x - y) <= 1e-6 * std::max(1.0, x); };
  const int c = mk.Contour(e);
  for (int i = 1; c && i <= mk.NbEdges(c); ++i) {
    const TopoDS_Edge &x = mk.Edge(c, i);
    std::vector<TopoDS_Face> f = faces_of(ef, x);
    for (double t : ALONG) {
      const std::pair<double, double> m = f.size() == 2 ? legs(x, f[0], f[1], d, t) : std::pair<double, double>(0, 0);
      if (!((same(m.first, l.first) && same(m.second, l.second)) || (same(m.first, l.second) && same(m.second, l.first))))
        fail("refused", "Offset Face needs edges whose faces meet at the same angle all along");
    }
  }
}

} // namespace occ
