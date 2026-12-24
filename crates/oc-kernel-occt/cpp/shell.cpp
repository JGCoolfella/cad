// Shell (hollow) with one or several wall thicknesses.
//
// OCCT's thick solid is right for most parts, but (measured in M5, OVERHAUL_PLAN section 8):
// - it fails where the wall reaches the radius of a convex fillet, whose inner face then
//   vanishes. Built here on the part without those fillets and trimmed by the real outside;
// - it returns an invalid part, or the part unchanged and "done", where the removed face runs
//   smoothly into fillets. Built here as the closed offset plus the opening;
// - with different thicknesses, faces that run smoothly into each other must agree.
// Whatever built it, `verify` measures the walls before the result is accepted.
#include "oc-kernel-occt/cpp/local.h"

#include <cmath>

#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepOffsetAPI_MakeOffsetShape.hxx>
#include <BRepOffsetAPI_MakeThickSolid.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRep_Tool.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Sphere.hxx>
#include <gp_Torus.hxx>

namespace occ {

namespace {

struct Walls {
  std::vector<TopoDS_Shape> open;
  std::vector<std::pair<TopoDS_Shape, double>> special;
  double thickness = 0;
  bool outward = false;

  bool is_open(const TopoDS_Shape &f) const { return contains(open, f); }
  double of(const TopoDS_Shape &f) const {
    for (const auto &s : special)
      if (s.first.IsSame(f)) return s.second;
    return thickness;
  }
  double least() const {
    double t = thickness;
    for (const auto &s : special) t = std::min(t, s.second);
    return t;
  }
};

// BRepOffsetAPI_MakeThickSolid with a thickness per face.
struct ThickSolid : BRepOffsetAPI_MakeThickSolid {
  void perform(const Tol &tol, const TopoDS_Shape &s, const Walls &w) {
    const double sign = w.outward ? 1 : -1;
    // Different walls meet in sharp edges only when the offset faces are extended until they
    // intersect; one thickness keeps the rounded join the corpus was recorded with.
    const GeomAbs_JoinType join = w.special.empty() ? GeomAbs_Arc : GeomAbs_Intersection;
    myLastUsedAlgo = OffsetAlgo_JOIN;
    myOffsetShape.Initialize(s, sign * w.thickness, tol.offset, BRepOffset_Skin, false, false, join, false, false);
    for (const auto &f : w.open) myOffsetShape.AddFace(TopoDS::Face(f));
    for (const auto &f : w.special) myOffsetShape.SetOffsetOnFace(TopoDS::Face(f.first), sign * f.second);
    myOffsetShape.MakeThickSolid();
    if (!myOffsetShape.IsDone())
      fail("failed", "the shell could not be built (offset error " + std::to_string(myOffsetShape.Error()) + ")");
    myShape = myOffsetShape.Shape();
    Done();
  }
};

// Radius of a fillet-like face that curves away from the material; 0 for any other.
double convex_radius(const TopoDS_Face &f) {
  BRepAdaptor_Surface a(f);
  double r = 0;
  gp_Pnt c;
  std::vector<Inside> in = inside_points(f, 1);
  if (in.empty()) return 0;
  const gp_Pnt p = in[0].p;
  if (a.GetType() == GeomAbs_Cylinder) {
    const gp_Ax1 ax = a.Cylinder().Axis();
    r = a.Cylinder().Radius();
    c = ax.Location().Translated(gp_Vec(ax.Direction()) * gp_Vec(ax.Location(), p).Dot(gp_Vec(ax.Direction())));
  } else if (a.GetType() == GeomAbs_Sphere) {
    r = a.Sphere().Radius();
    c = a.Sphere().Location();
  } else if (a.GetType() == GeomAbs_Torus) {
    const gp_Torus t = a.Torus();
    const gp_Vec z(t.Axis().Direction());
    gp_Vec d(t.Location(), p);
    d -= z * d.Dot(z);
    if (d.Magnitude() < 1e-9) return 0;
    r = t.MinorRadius();
    c = t.Location().Translated(d.Normalized() * t.MajorRadius());
  } else {
    return 0;
  }
  return gp_Vec(c, p).Dot(in[0].normal) > 0 ? r : 0;
}

// Convex fillets no thicker than the wall: they have no inner face.
std::vector<TopoDS_Shape> absorbed(const Tol &tol, const Body &b, const Walls &w) {
  std::vector<TopoDS_Shape> out;
  if (w.outward) return out;
  EdgeFaces ef = edge_faces(b.s);
  for (int i = 1; i <= b.faces.Extent(); ++i) {
    const TopoDS_Face &f = TopoDS::Face(b.faces(i));
    if (w.is_open(f)) continue;
    const double r = convex_radius(f);
    if (r <= 0) continue;
    // The thickness that reaches it is that of the walls it rounds off.
    int tangent = 0;
    double t = 0;
    for (TopExp_Explorer ex(f, TopAbs_EDGE); ex.More(); ex.Next()) {
      const TopoDS_Edge &e = TopoDS::Edge(ex.Current());
      std::vector<TopoDS_Face> two = faces_of(ef, e);
      if (two.size() != 2 || BRep_Tool::Degenerated(e) || !smooth(e, two[0], two[1])) continue;
      ++tangent;
      const TopoDS_Face &other = two[0].IsSame(f) ? two[1] : two[0];
      if (!w.is_open(other)) t = std::max(t, w.of(other));
    }
    if (tangent >= 2 && r <= t + tol.offset) out.push_back(f);
  }
  return out;
}

// Offset faces of a wall must be one surface where the outside is smooth.
void check_tangent_walls(const TopoDS_Shape &s, const Walls &w) {
  if (w.special.empty()) return;
  EdgeFaces ef = edge_faces(s);
  for (int i = 1; i <= ef.Extent(); ++i) {
    const TopoDS_Edge &e = TopoDS::Edge(ef.FindKey(i));
    std::vector<TopoDS_Face> two = faces_of(ef, e);
    if (two.size() != 2 || BRep_Tool::Degenerated(e) || w.is_open(two[0]) || w.is_open(two[1])) continue;
    if (std::abs(w.of(two[0]) - w.of(two[1])) > 1e-9 && smooth(e, two[0], two[1]))
      fail("refused", "Faces that run smoothly into each other must have the same thickness");
  }
}

// How far `p` is from the surface under `f`.
double surface_distance(const gp_Pnt &p, const TopoDS_Face &f) {
  GeomAPI_ProjectPointOnSurf q(p, BRep_Tool::Surface(f));
  return q.NbPoints() ? q.LowerDistance() : -1;
}

struct Built {
  TopoDS_Shape shape;
  Hist h;
};

// The part really was hollowed, and each wall made from a face is as thick as asked.
void verify(const Tol &tol, const Body &b, const Walls &w, const Built &r) {
  const double before = volume(b.s), after = volume(r.shape);
  if (!(after > 0) || std::abs(after - before) <= 1e-9 * before || (!w.outward && after > before))
    fail("failed", "the shell left the part as it was");
  bool any = false;
  for (const FateS &f : r.h) {
    if (f.src != SrcFace || f.generated.empty()) continue;
    const TopoDS_Face &from = TopoDS::Face(b.faces(static_cast<int>(f.a) + 1));
    if (w.is_open(from)) continue;
    any = true;
    const double t = w.of(from);
    for (const auto &g : f.generated)
      for (const Inside &in : inside_points(TopoDS::Face(g), 2)) {
        const double d = surface_distance(in.p, from);
        if (d >= 0 && std::abs(d - t) > 2 * tol.offset)
          fail("failed", "a wall of the shell is " + std::to_string(d) + " thick instead of " + std::to_string(t));
      }
  }
  if (!any) fail("failed", "the shell has no inner walls");
}

Built direct(const Tol &tol, const Body &b, const Walls &w) {
  check_tangent_walls(b.s, w);
  ThickSolid mk;
  mk.perform(tol, b.s, w);
  Built r{mk.Shape(), {}};
  record_body(mk, b, 0, r.h);
  return r;
}

// Shell the part without its small fillets, then keep what is inside the real part.
Built over_fillets(const Tol &tol, const Body &b, const Walls &w, const std::vector<TopoDS_Shape> &fillets) {
  BRepAlgoAPI_Defeaturing plain;
  plain.SetShape(b.s);
  for (const auto &f : fillets) plain.AddFaceToRemove(f);
  plain.SetRunParallel(tol.parallel);
  plain.Build();
  if (!plain.IsDone() || plain.HasErrors() || plain.HasWarnings())
    fail("refused", "The thickness reaches the radius of a fillet that cannot be left out of the inside");
  Walls pw = w;
  pw.open.clear();
  pw.special.clear();
  for (const auto &f : w.open)
    for (const auto &i : images(plain, f)) pw.open.push_back(i);
  for (const auto &f : w.special)
    for (const auto &i : images(plain, f.first)) pw.special.push_back({i, f.second});
  check_tangent_walls(plain.Shape(), pw);
  ThickSolid mk;
  mk.perform(tol, plain.Shape(), pw);
  BRepAlgoAPI_Common op;
  combine(op, tol, b.s, {mk.Shape()}, true);
  Built r{op.Shape(), {}};
  record_body(op, b, 0, r.h);
  for (FateS &f : r.h) {
    if (f.src != SrcFace) continue;
    const TopoDS_Shape &face = b.faces(static_cast<int>(f.a) + 1);
    const bool open = w.is_open(face);
    for (const auto &i : images(plain, face)) {
      const ShapeList &from = open ? mk.Modified(i) : mk.Generated(i);
      for (ShapeList::Iterator it(from); it.More(); it.Next()) {
        if (it.Value().ShapeType() != TopAbs_FACE) continue;
        for (const auto &g : images(op, it.Value())) (open ? f.modified : f.generated).push_back(g);
      }
    }
    if (!f.modified.empty()) f.deleted = false;
  }
  return r;
}

// Open planar faces whose every edge is smooth. Fails when only some edges are.
bool open_faces_smooth(const Body &b, const Walls &w) {
  EdgeFaces ef = edge_faces(b.s);
  int smooth_edges = 0, sharp = 0;
  for (const auto &f : w.open) {
    if (BRepAdaptor_Surface(TopoDS::Face(f)).GetType() != GeomAbs_Plane) return false;
    for (TopExp_Explorer ex(f, TopAbs_EDGE); ex.More(); ex.Next()) {
      std::vector<TopoDS_Face> two = faces_of(ef, ex.Current());
      if (two.size() != 2) return false;
      (smooth(TopoDS::Edge(ex.Current()), two[0], two[1]) ? smooth_edges : sharp)++;
    }
  }
  return smooth_edges > 0 && sharp == 0;
}

// The closed inward offset of the whole part, opened by a prism through each removed face.
Built through_smooth_opening(const Tol &tol, const Body &b, const Walls &w) {
  BRepOffsetAPI_MakeOffsetShape inner;
  inner.PerformByJoin(b.s, -w.thickness, tol.offset, BRepOffset_Skin, false, false, GeomAbs_Arc, false);
  if (!inner.IsDone()) fail("failed", "the inside of the shell could not be built");
  TopoDS_Shape core = inner.Shape();
  if (core.ShapeType() != TopAbs_SOLID) {
    TopExp_Explorer ex(core, TopAbs_SHELL);
    if (!ex.More()) fail("failed", "the inside of the shell is not closed");
    core = BRepBuilderAPI_MakeSolid(TopoDS::Shell(ex.Current())).Shape();
  }
  if (volume(core) < 0) core.Reverse();
  if (!check_shape(core).valid) fail("failed", "the inside of the shell is not a solid");
  std::vector<TopoDS_Shape> plugs;
  std::vector<std::unique_ptr<BRepPrimAPI_MakePrism>> made;
  for (const auto &f : w.open) {
    std::vector<Inside> in = inside_points(TopoDS::Face(f), 1);
    if (in.empty()) fail("failed", "the face to remove has no inside");
    made.push_back(std::make_unique<BRepPrimAPI_MakePrism>(f, in[0].normal * -w.thickness));
    plugs.push_back(made.back()->Shape());
  }
  BRepAlgoAPI_Fuse cavity;
  combine(cavity, tol, core, plugs, true);
  BRepAlgoAPI_Cut op;
  combine(op, tol, b.s, {cavity.Shape()}, true);
  Built r{op.Shape(), {}};
  record_body(op, b, 0, r.h);
  auto carry = [&](const TopoDS_Shape &s, std::vector<TopoDS_Shape> &dst) {
    for (const auto &c : images(cavity, s))
      for (const auto &g : images(op, c)) dst.push_back(g);
  };
  for (FateS &f : r.h) {
    if (f.src != SrcFace) continue;
    const TopoDS_Shape &face = b.faces(static_cast<int>(f.a) + 1);
    for (size_t k = 0; k < w.open.size(); ++k) {
      if (!w.open[k].IsSame(face)) continue;
      // The rim: the walls of the opening keep the removed face's name.
      for (TopExp_Explorer ex(face, TopAbs_EDGE); ex.More(); ex.Next())
        for (ShapeList::Iterator it(made[k]->Generated(ex.Current())); it.More(); it.Next()) carry(it.Value(), f.modified);
      if (!f.modified.empty()) f.deleted = false;
    }
    if (w.is_open(face)) continue;
    for (ShapeList::Iterator it(inner.Generated(face)); it.More(); it.Next())
      if (it.Value().ShapeType() == TopAbs_FACE) carry(it.Value(), f.generated);
  }
  return r;
}

} // namespace

OpOut shell(const Tol &tol, const Body &body, rust::Slice<const uint32_t> open, double thickness, bool outward,
            rust::Slice<const uint32_t> special, rust::Slice<const double> thick) {
  Walls w;
  w.thickness = thickness;
  w.outward = outward;
  w.open = face_list(body, open);
  for (size_t i = 0; i < special.size(); ++i)
    if (std::abs(thick[i] - thickness) > 1e-9) w.special.push_back({face_at(body, special[i]), thick[i]});
  auto accept = [&](Built r) {
    verify(tol, body, w, r);
    return finish(tol, r.shape, std::move(r.h), 0);
  };
  const std::vector<TopoDS_Shape> small = absorbed(tol, body, w);
  // With several thicknesses, or none left to try, the errors below are the user's.
  if (!small.empty()) return accept(over_fillets(tol, body, w, small));
  if (!outward && open_faces_smooth(body, w)) {
    if (!w.special.empty()) fail("refused", "Different thicknesses need sharp edges around the faces to remove");
    return accept(through_smooth_opening(tol, body, w));
  }
  return accept(direct(tol, body, w));
}

} // namespace occ
