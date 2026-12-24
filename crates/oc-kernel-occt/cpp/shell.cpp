// Shell (hollow) with one or several wall thicknesses.
//
// OCCT's thick solid is right for most parts, but (measured in M5, OVERHAUL_PLAN section 8):
// - it fails where the wall reaches the radius of a convex fillet, whose inner face then
//   vanishes. Built here on the part without those fillets and trimmed by the real outside;
// - it returns an invalid part, or the part unchanged and "done", where the removed face runs
//   smoothly into fillets. Built here as the closed offset plus the opening;
// - with different thicknesses, faces that run smoothly into each other must agree.
// Walls keep sharp edges sharp (the offset faces are extended until they meet), also where
// the wall goes round the outside of an edge. With no face removed the part becomes hollow
// and stays closed: the closed offset and the part are its two sides.
// Whatever built it, `verify` measures the walls before the result is accepted.
#include "oc-kernel-occt/cpp/local.h"

#include <cmath>

#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepOffsetAPI_MakeThickSolid.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepGProp.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRep_Tool.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <GProp_GProps.hxx>
#include <Precision.hxx>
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
};

// Edges between two walls whose offset faces move apart: sharp and convex outwards, sharp
// and concave inwards.
std::vector<TopoDS_Shape> parting_edges(const TopoDS_Shape &s, const Walls &w) {
  std::vector<TopoDS_Shape> out;
  EdgeFaces ef = edge_faces(s);
  for (int i = 1; i <= ef.Extent(); ++i) {
    const TopoDS_Edge &e = TopoDS::Edge(ef.FindKey(i));
    std::vector<TopoDS_Face> two = faces_of(ef, e);
    if (two.size() != 2 || BRep_Tool::Degenerated(e) || w.is_open(two[0]) || w.is_open(two[1])) continue;
    if (!smooth(e, two[0], two[1]) && convex(e, two[0], two[1]) == w.outward) out.push_back(e);
  }
  return out;
}

// How the walls meet at those edges: sharp in every case.
enum class Join {
  Extend,  // OCCT extends the offset faces until they meet; fails on many curved edges
  Unround, // OCCT puts a pipe or sphere in between, which is then removed; for a closed offset
           // only (removing them from an open one gave valid parts with the wrong inside)
};

// BRepOffsetAPI_MakeThickSolid with a thickness per face, and its walls sharp.
struct ThickSolid : BRepOffsetAPI_MakeThickSolid {
  // Without faces to remove, the closed offset of the whole part.
  void perform(const Tol &tol, const TopoDS_Shape &s, const Walls &w, Join how) {
    const double sign = w.outward ? 1 : -1;
    const std::vector<TopoDS_Shape> parting = parting_edges(s, w);
    // Without such edges the two agree, and Arc is the more robust.
    const bool extend = !w.special.empty() || (!parting.empty() && how == Join::Extend);
    myLastUsedAlgo = OffsetAlgo_JOIN;
    myOffsetShape.Initialize(s, sign * w.thickness, tol.offset, BRepOffset_Skin, false, false,
                             extend ? GeomAbs_Intersection : GeomAbs_Arc, false, false);
    for (const auto &f : w.open) myOffsetShape.AddFace(TopoDS::Face(f));
    for (const auto &f : w.special) myOffsetShape.SetOffsetOnFace(TopoDS::Face(f.first), sign * f.second);
    if (w.open.empty()) myOffsetShape.MakeOffsetShape();
    else myOffsetShape.MakeThickSolid();
    if (!myOffsetShape.IsDone())
      fail("failed", "the shell could not be built (offset error " + std::to_string(myOffsetShape.Error()) + ")");
    myShape = myOffsetShape.Shape();
    if (myShape.IsNull()) fail("failed", "the walls of the shell run into each other");
    Done();
    if (!extend && !parting.empty()) unround(tol, s, parting);
  }

  const ShapeList &Generated(const TopoDS_Shape &s) override { return through(BRepOffsetAPI_MakeThickSolid::Generated(s)); }
  const ShapeList &Modified(const TopoDS_Shape &s) override {
    const ShapeList &list = BRepOffsetAPI_MakeThickSolid::Modified(s);
    return list.IsEmpty() && sharp ? sharp->Modified(s) : through(list);
  }

private:
  std::unique_ptr<BRepAlgoAPI_Defeaturing> sharp;
  ShapeList mapped;

  void unround(const Tol &tol, const TopoDS_Shape &s, const std::vector<TopoDS_Shape> &parting) {
    std::vector<TopoDS_Shape> rounds;
    auto add = [&](const TopoDS_Shape &from) {
      for (ShapeList::Iterator it(BRepOffsetAPI_MakeThickSolid::Generated(from)); it.More(); it.Next())
        if (it.Value().ShapeType() == TopAbs_FACE && !contains(rounds, it.Value())) rounds.push_back(it.Value());
    };
    for (const auto &e : parting) add(e);
    ShapeMap vertices;
    TopExp::MapShapes(s, TopAbs_VERTEX, vertices);
    for (int i = 1; i <= vertices.Extent(); ++i) add(vertices(i));
    // Never the rounded wall instead of the sharp one.
    if (rounds.empty()) fail("failed", "the walls of the shell do not meet at a sharp edge");
    TopoDS_Shape body = myShape;
    if (body.ShapeType() == TopAbs_SHELL) body = BRepBuilderAPI_MakeSolid(TopoDS::Shell(body)).Shape();
    auto op = std::make_unique<BRepAlgoAPI_Defeaturing>();
    op->SetShape(body);
    for (const auto &f : rounds) op->AddFaceToRemove(f);
    op->SetRunParallel(tol.parallel);
    op->Build();
    if (!op->IsDone() || op->HasErrors() || op->HasWarnings())
      fail("failed", "the walls of the shell do not meet at a sharp edge");
    myShape = op->Shape();
    sharp = std::move(op);
  }

  const ShapeList &through(const ShapeList &list) {
    if (!sharp) return list;
    ShapeList out;
    for (ShapeList::Iterator it(list); it.More(); it.Next())
      for (const auto &x : images(*sharp, it.Value())) out.Append(x);
    mapped = out;
    return mapped;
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

// How far a wall's point is from the surface under `f`, and whether the wall faces the way
// an offset of `f` must (an offset turned inside out has the right distance too).
struct Wall {
  double distance = -1;
  bool faces_right = true;
};
Wall wall_at(const Inside &in, const TopoDS_Face &f, bool outward) {
  Wall out;
  GeomAPI_ProjectPointOnSurf q(in.p, BRep_Tool::Surface(f));
  if (!q.NbPoints()) return out;
  out.distance = q.LowerDistance();
  double u, v;
  q.LowerDistanceParameters(u, v);
  gp_Pnt p;
  gp_Vec du, dv;
  BRep_Tool::Surface(f)->D1(u, v, p, du, dv);
  gp_Vec n = du.Crossed(dv);
  if (n.Magnitude() < 1e-12) return out;
  if (f.Orientation() == TopAbs_REVERSED) n.Reverse();
  out.faces_right = (n.Dot(in.normal) > 0) == outward;
  return out;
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
  ShapeMap faces;
  TopExp::MapShapes(r.shape, TopAbs_FACE, faces);
  for (const FateS &f : r.h) {
    if (f.src != SrcFace || f.generated.empty()) continue;
    const TopoDS_Face &from = TopoDS::Face(b.faces(static_cast<int>(f.a) + 1));
    if (w.is_open(from)) continue;
    any = true;
    const double t = w.of(from);
    for (const auto &g : f.generated) {
      // As it lies in the result: the history does not keep the side.
      const int at = faces.FindIndex(g);
      if (!at) continue;
      for (const Inside &in : inside_points(TopoDS::Face(faces(at)), 2)) {
        const Wall x = wall_at(in, from, w.outward);
        if (x.distance >= 0 && std::abs(x.distance - t) > 2 * tol.offset)
          fail("failed", "a wall of the shell is " + std::to_string(x.distance) + " thick instead of " + std::to_string(t));
        if (!x.faces_right) fail("failed", "the walls of the shell run into each other");
      }
    }
  }
  if (!any) fail("failed", "the shell has no inner walls");
}

Built direct(const Tol &tol, const Body &b, const Walls &w, Join how) {
  check_tangent_walls(b.s, w);
  ThickSolid mk;
  mk.perform(tol, b.s, w, how);
  Built r{mk.Shape(), {}};
  record_body(mk, b, 0, r.h);
  return r;
}

// The offset of the whole part as one solid.
TopoDS_Shape solid_of(const TopoDS_Shape &offset) {
  if (offset.IsNull()) fail("failed", "the walls of the shell leave no inside");
  TopoDS_Shape s = offset;
  if (s.ShapeType() != TopAbs_SOLID) {
    TopExp_Explorer ex(s, TopAbs_SHELL);
    if (!ex.More()) fail("failed", "the inside of the shell is not closed");
    s = BRepBuilderAPI_MakeSolid(TopoDS::Shell(ex.Current())).Shape();
  }
  if (volume(s) < 0) s.Reverse();
  if (!check_shape(s).valid) fail("failed", "the inside of the shell is not a solid");
  return s;
}

// The part without its small fillets, and the walls on it.
struct Plain {
  BRepAlgoAPI_Defeaturing op;
  Walls w;
  Plain(const Tol &tol, const Body &b, const Walls &from, const std::vector<TopoDS_Shape> &fillets) : w(from) {
    op.SetShape(b.s);
    for (const auto &f : fillets) op.AddFaceToRemove(f);
    op.SetRunParallel(tol.parallel);
    op.Build();
    if (!op.IsDone() || op.HasErrors() || op.HasWarnings())
      fail("refused", "The thickness reaches the radius of a fillet that cannot be left out of the inside");
    w.open.clear();
    w.special.clear();
    for (const auto &f : from.open)
      for (const auto &i : images(op, f)) w.open.push_back(i);
    for (const auto &f : from.special)
      for (const auto &i : images(op, f.first)) w.special.push_back({i, f.second});
    check_tangent_walls(op.Shape(), w);
  }
};

// The walls next to a flat face to remove go straight up to it, and none of them is removed.
bool straight_opening(const TopoDS_Shape &s, const Walls &w, const TopoDS_Shape &open) {
  const BRepAdaptor_Surface top(TopoDS::Face(open));
  if (top.GetType() != GeomAbs_Plane) return false;
  const gp_Dir n = top.Plane().Axis().Direction();
  EdgeFaces ef = edge_faces(s);
  for (const TopoDS_Edge &e : edges_of(open)) {
    std::vector<TopoDS_Face> two = faces_of(ef, e);
    if (two.size() != 2) return false;
    const TopoDS_Face &wall = two[0].IsSame(open) ? two[1] : two[0];
    if (w.is_open(wall)) return false;
    const BRepAdaptor_Surface a(wall);
    const double tol = Precision::Angular();
    if (!(a.GetType() == GeomAbs_Plane && a.Plane().Axis().Direction().IsNormal(n, tol)) &&
        !(a.GetType() == GeomAbs_Cylinder && a.Cylinder().Axis().Direction().IsParallel(n, tol)) &&
        !(a.GetType() == GeomAbs_SurfaceOfExtrusion && a.Direction().IsParallel(n, tol)))
      return false;
  }
  return true;
}

// `volume` can be out by 3e-6 on crossing cylinders; this one is out by less than 1e-8.
double exact_volume(const TopoDS_Shape &s) {
  GProp_GProps g;
  BRepGProp::VolumeProperties(s, g, 1e-5, true);
  return g.Mass();
}

// The part and its closed offset as the two sides of the result: with no face removed a
// closed space inside, or a closed skin around the space of the part. Faces to remove are
// opened by prisms between the two sides.
Built two_sided(const Tol &tol, const Body &b, const Walls &w, const std::vector<TopoDS_Shape> &fillets, Join how) {
  std::unique_ptr<Plain> plain;
  if (fillets.empty()) check_tangent_walls(b.s, w);
  else plain = std::make_unique<Plain>(tol, b, w, fillets);
  const TopoDS_Shape from = plain ? plain->op.Shape() : b.s;
  Walls all = plain ? plain->w : w;
  for (const auto &f : all.open)
    if (!straight_opening(from, all, f)) fail("failed", "the walls of the shell do not meet at a sharp edge");
  const std::vector<TopoDS_Shape> open = std::move(all.open);
  all.open.clear();
  ThickSolid mk;
  mk.perform(tol, from, all, how);
  const TopoDS_Shape other = solid_of(mk.Shape());
  const TopoDS_Shape &outer = w.outward ? other : b.s, &inner = w.outward ? b.s : other;
  std::vector<TopoDS_Shape> tools{inner};
  double cut = exact_volume(inner);
  std::vector<std::pair<TopoDS_Shape, TopoDS_Shape>> rims; // removed face, end of its prism
  for (const auto &f : open)
    for (ShapeList::Iterator it(mk.Generated(f)); it.More(); it.Next()) {
      const std::vector<Inside> in = inside_points(TopoDS::Face(f), 1);
      if (in.empty()) fail("failed", "the face to remove has no inside");
      // From the opening to the space, not the other way round: OCCT then joins the round
      // walls of the two in every order of the openings.
      const gp_Vec way = in[0].normal * (w.outward ? -w.thickness : w.thickness);
      gp_Trsf there;
      there.SetTranslation(way);
      BRepPrimAPI_MakePrism plug(BRepBuilderAPI_Transform(it.Value(), there, true).Shape(), way.Reversed());
      tools.push_back(plug.Shape());
      cut += std::abs(exact_volume(plug.Shape()));
      rims.push_back({f, plug.FirstShape()});
    }
  if (rims.size() < open.size()) fail("failed", "the face to remove has no inside");
  BRepAlgoAPI_Cut op;
  combine(op, tol, outer, tools, !open.empty());
  // One side lies wholly inside the other, and the openings between them.
  const double whole = exact_volume(outer);
  if (!(cut < whole) || std::abs(exact_volume(op.Shape()) - (whole - cut)) > 1e-6 * whole)
    fail("failed", "the walls of the shell run into each other");
  Built r{op.Shape(), {}};
  record_body(op, b, 0, r.h);
  for (FateS &f : r.h) {
    if (f.src != SrcFace) continue;
    const TopoDS_Shape &face = b.faces(static_cast<int>(f.a) + 1);
    for (const auto &i : plain ? images(plain->op, face) : std::vector<TopoDS_Shape>{face}) {
      if (contains(open, i)) {
        // Outwards the rim is the end of the prism; inwards it is what is left of the face.
        for (const auto &x : rims)
          if (w.outward && x.first.IsSame(i))
            for (const auto &g : images(op, x.second)) f.modified.push_back(g);
        if (!f.modified.empty()) f.deleted = false;
        continue;
      }
      for (ShapeList::Iterator it(mk.Generated(i)); it.More(); it.Next())
        if (it.Value().ShapeType() == TopAbs_FACE)
          for (const auto &g : images(op, it.Value())) f.generated.push_back(g);
    }
  }
  return r;
}

// Shell the part without its small fillets, then keep what is inside the real part.
Built over_fillets(const Tol &tol, const Body &b, const Walls &w, const std::vector<TopoDS_Shape> &fillets, Join how) {
  Plain plain(tol, b, w, fillets);
  ThickSolid mk;
  mk.perform(tol, plain.op.Shape(), plain.w, how);
  BRepAlgoAPI_Common op;
  combine(op, tol, b.s, {mk.Shape()}, true);
  Built r{op.Shape(), {}};
  record_body(op, b, 0, r.h);
  for (FateS &f : r.h) {
    if (f.src != SrcFace) continue;
    const TopoDS_Shape &face = b.faces(static_cast<int>(f.a) + 1);
    const bool open = w.is_open(face);
    for (const auto &i : images(plain.op, face)) {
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
Built through_smooth_opening(const Tol &tol, const Body &b, const Walls &w, Join how) {
  Walls all = w;
  all.open.clear();
  ThickSolid inner;
  inner.perform(tol, b.s, all, how);
  const TopoDS_Shape core = solid_of(inner.Shape());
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
  const std::vector<TopoDS_Shape> small = absorbed(tol, body, w);
  const bool runs_smooth = !outward && small.empty() && !w.open.empty() && open_faces_smooth(body, w);
  if (runs_smooth && !w.special.empty()) fail("refused", "Different thicknesses need sharp edges around the faces to remove");
  auto build = [&](Join how) {
    const bool two = w.open.empty() || (how == Join::Unround && !runs_smooth);
    Built r = two              ? two_sided(tol, body, w, small, how)
              : !small.empty() ? over_fillets(tol, body, w, small, how)
              : runs_smooth    ? through_smooth_opening(tol, body, w, how)
                               : direct(tol, body, w, how);
    verify(tol, body, w, r);
    return finish(tol, r.shape, std::move(r.h), 0);
  };
  if (!w.special.empty() || parting_edges(body.s, w).empty()) return build(Join::Extend);
  try {
    return build(Join::Extend);
  } catch (const std::runtime_error &) {
  } catch (const Standard_Failure &) {
  }
  return build(Join::Unround);
}

} // namespace occ
