// Full round fillets. OCCT's rolling ball fails when the fillet has to use up the whole centre
// face (measured in M5, OVERHAUL_PLAN section 8), so the rounding is built from its
// cross-section: a circle that touches the lines of the three faces, swept along the centre
// face. That is exact for flat faces along one direction and for faces turned about one axis;
// anything else is refused with the reason.
#include "oc-kernel-occt/cpp/local.h"

#include <cmath>

#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRep_Tool.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>


namespace occ {

namespace {

// The cross-section plane of a full round: across a straight run, or the half-plane of a
// turned one. `u`, `v` are its axes at `o`; `along` its normal.
struct Frame {
  bool turned = false;
  gp_Pnt o;
  gp_Vec u, v, along;
  gp_Vec radial(const gp_Pnt &p) const {
    gp_Vec d(o, p);
    d -= v * d.Dot(v);
    return d;
  }
};

// A face as a line of the cross-section: outward normal and offset.
struct Line {
  double nu, nv, h;
};

Line line_of(const Frame &fr, const TopoDS_Face &f) {
  const char *why = "A full round fillet needs flat faces that run in one direction, or faces turned about one axis";
  const GeomAbs_SurfaceType t = BRepAdaptor_Surface(f).GetType();
  if (t != GeomAbs_Plane && (!fr.turned || (t != GeomAbs_Cylinder && t != GeomAbs_Cone))) fail("refused", why);
  std::vector<Inside> in = inside_points(f, 1);
  // A disc's middle is on the axis, where no direction leads outwards.
  if (fr.turned && !in.empty() && fr.radial(in[0].p).Magnitude() < 1e-6) in = inside_points(f, 4);
  if (in.empty()) fail("refused", why);
  gp_Vec u = fr.u, w = fr.along;
  double pu;
  if (fr.turned) {
    u = fr.radial(in[0].p);
    pu = u.Magnitude();
    if (pu < 1e-9) fail("refused", why);
    u /= pu;
    w = fr.v.Crossed(u);
  } else {
    pu = gp_Vec(fr.o, in[0].p).Dot(u);
  }
  if (std::abs(in[0].normal.Dot(w)) > 1e-7) fail("refused", why);
  Line l;
  l.nu = in[0].normal.Dot(u);
  l.nv = in[0].normal.Dot(fr.v);
  // A face turned about another axis has another normal elsewhere.
  if (fr.turned)
    for (const Inside &x : inside_points(f, 3)) {
      gp_Vec r = fr.radial(x.p);
      const double pr = r.Magnitude();
      if (pr < 1e-9) continue;
      r /= pr;
      if (std::abs(x.normal.Dot(r) - l.nu) > 1e-7 || std::abs(x.normal.Dot(fr.v) - l.nv) > 1e-7) fail("refused", why);
    }
  l.h = l.nu * pu + l.nv * gp_Vec(fr.o, in[0].p).Dot(fr.v);
  return l;
}

// Position of `p` along the run: a length, or an angle from `ref`.
double station(const Frame &fr, const gp_Pnt &p) {
  if (!fr.turned) return gp_Vec(fr.o, p).Dot(fr.along);
  const gp_Vec r = fr.radial(p);
  const double a = std::atan2(r.Dot(fr.v.Crossed(fr.u)), r.Dot(fr.u));
  return a < 0 ? a + 2 * M_PI : a;
}

struct Piece {
  TopoDS_Shape solid;
  std::vector<TopoDS_Shape> round; // its faces on the rounding
};

// The two corners between a circle touching three lines and those lines, run from `s0` to
// `s1`. `concave`: they are to be filled, not cut away.
void corners(const Frame &fr, const Line &a, const Line &c, const Line &b, double s0, double s1, bool &concave,
             std::vector<Piece> &out) {
  // Centre x and signed radius r with n.x + r = h on each line; r < 0 in a groove.
  const gp_Mat m(a.nu, a.nv, 1, c.nu, c.nv, 1, b.nu, b.nv, 1);
  if (std::abs(m.Determinant()) < 1e-9) fail("refused", "The three faces leave no room for a rounding");
  gp_XYZ x(a.h, c.h, b.h);
  x.Multiply(m.Inverted());
  const double r = x.Z();
  if (std::abs(r) < 1e-6) fail("refused", "The three faces leave no room for a rounding");
  concave = r < 0;
  auto at = [&](double pu, double pv) -> gp_Pnt {
    if (fr.turned && pu < -1e-9) fail("refused", "The rounding would cross the axis");
    if (!fr.turned) return fr.o.Translated(fr.u * pu + fr.v * pv + fr.along * s0);
    const gp_Vec dir = fr.u * std::cos(s0) + fr.v.Crossed(fr.u) * std::sin(s0);
    return fr.o.Translated(dir * pu + fr.v * pv);
  };
  auto touch = [&](const Line &l) { return at(x.X() + l.nu * r, x.Y() + l.nv * r); };
  // Where a side meets the centre face, moved by `off` along its normal.
  auto corner = [&](const Line &side, double off) {
    const double det = side.nu * c.nv - side.nv * c.nu;
    if (std::abs(det) < 1e-9) fail("refused", "A side face must meet the center face at an angle");
    return at((side.h * c.nv - c.h * side.nv) / det + c.nu * off, (side.nu * c.h - c.nu * side.h) / det + c.nv * off);
  };
  auto line = [](const gp_Pnt &p, const gp_Pnt &q) { return BRepBuilderAPI_MakeEdge(p, q).Edge(); };
  auto sweep = [&](const gp_Pnt &from, const gp_Pnt &mid, const gp_Pnt &to, const std::vector<gp_Pnt> &round_by) {
    BRepBuilderAPI_MakeWire w(BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(from, mid, to).Value()).Edge());
    gp_Pnt last = to;
    for (const gp_Pnt &p : round_by) w.Add(line(last, p)), last = p;
    w.Add(line(last, from));
    if (!w.IsDone()) fail("failed", "the rounding's cross-section is not closed");
    BRepBuilderAPI_MakeFace face(w.Wire(), true);
    if (!face.IsDone()) fail("failed", "the rounding's cross-section is not flat");
    Piece p;
    if (fr.turned) p.solid = BRepPrimAPI_MakeRevol(face.Face(), gp_Ax1(fr.o, gp_Dir(fr.v)), s1 - s0).Shape();
    else p.solid = BRepPrimAPI_MakePrism(face.Face(), fr.along * (s1 - s0)).Shape();
    for (TopExp_Explorer ex(p.solid, TopAbs_FACE); ex.More(); ex.Next()) {
      bool on = true;
      for (const Inside &q : inside_points(TopoDS::Face(ex.Current()), 3)) {
        const double pu = fr.turned ? fr.radial(q.p).Magnitude() : gp_Vec(fr.o, q.p).Dot(fr.u);
        on = on && std::abs(std::hypot(pu - x.X(), gp_Vec(fr.o, q.p).Dot(fr.v) - x.Y()) - std::abs(r)) < 1e-6;
      }
      if (on) p.round.push_back(ex.Current());
    }
    if (volume(p.solid) < 0) p.solid.Reverse();
    out.push_back(std::move(p));
  };
  if (fr.turned) {
    // One piece, or the rounding would keep an edge at the top (OCCT doesn't join two torus
    // faces). It reaches a little past the centre face, where nothing is.
    const double off = 0.02 * r;
    sweep(touch(a), touch(c), touch(b), {corner(b, 0), corner(b, off), corner(a, off), corner(a, 0)});
    return;
  }
  for (const Line *side : {&a, &b}) {
    const double mu = side->nu + c.nu, mv = side->nv + c.nv, len = std::hypot(mu, mv);
    sweep(touch(*side), at(x.X() + mu / len * r, x.Y() + mv / len * r), touch(c), {corner(*side, 0)});
  }
}

// Straight or turned, from the edge `e` of the centre face.
Frame frame_of(const TopoDS_Face &center, const TopoDS_Edge &e) {
  Frame fr;
  BRepAdaptor_Curve c(e);
  if (c.GetType() == GeomAbs_Line) {
    fr.along = gp_Vec(c.Line().Direction());
    fr.o = c.Line().Location();
    fr.v = on_edge(e, center, 0.5).normal;
    fr.u = fr.v.Crossed(fr.along);
    return fr;
  }
  if (c.GetType() != GeomAbs_Circle) fail("refused", "A full round fillet follows straight and circular edges only");
  fr.turned = true;
  const gp_Ax2 ax = c.Circle().Position();
  fr.o = ax.Location();
  fr.v = gp_Vec(ax.Direction());
  fr.u = gp_Vec(ax.XDirection());
  fr.along = fr.v.Crossed(fr.u);
  return fr;
}

} // namespace

OpOut full_round(const Tol &tol, const Body &body, rust::Slice<const uint32_t> i1, rust::Slice<const uint32_t> ic,
                 rust::Slice<const uint32_t> i2) {
  const Faces side1 = face_list(body, i1), center = face_list(body, ic), side2 = face_list(body, i2);
  EdgeFaces ef = edge_faces(body.s);
  auto neighbour = [&](const TopoDS_Edge &e, const TopoDS_Shape &f) {
    for (const auto &g : faces_of(ef, e))
      if (!g.IsSame(f)) return TopoDS_Shape(g);
    return TopoDS_Shape();
  };
  std::vector<Piece> pieces;
  std::vector<size_t> piece_center;
  int sense = 0;
  for (size_t ci = 0; ci < center.size(); ++ci) {
    const TopoDS_Face &cf = TopoDS::Face(center[ci]);
    const std::vector<TopoDS_Edge> around = edges_of(cf);
    bool any = false;
    for (const auto &e1 : around) {
      const TopoDS_Shape f1 = neighbour(e1, cf);
      if (f1.IsNull() || !contains(side1, f1)) continue;
      const Frame fr = frame_of(cf, e1);
      const Line la = line_of(fr, TopoDS::Face(f1)), lc = line_of(fr, cf);
      const bool full = BRep_Tool::IsClosed(e1);
      auto range = [&](const TopoDS_Edge &e) {
        // Around an axis, measured on from the edge's first end so the range never wraps.
        BRepAdaptor_Curve c(e);
        const double s0 = station(fr, c.Value(c.FirstParameter())), s1 = station(fr, c.Value(c.LastParameter()));
        if (!fr.turned) return std::pair<double, double>(std::min(s0, s1), std::max(s0, s1));
        const double sm = station(fr, c.Value((c.FirstParameter() + c.LastParameter()) / 2));
        auto up = [](double from, double to) { return to < from - 1e-9 ? to + 2 * M_PI : to; };
        if (up(s0, sm) - s0 < up(s0, s1) - s0) return std::pair<double, double>(s0, up(s0, s1));
        return std::pair<double, double>(s1, up(s1, s0));
      };
      const std::pair<double, double> r1 = full ? std::pair<double, double>(0, 2 * M_PI) : range(e1);
      const double eps = fr.turned ? 1e-7 : 1e-6;
      // Its partner across the centre face, over the same run.
      TopoDS_Shape f2;
      double nearest = 1e300;
      for (const auto &e2 : around) {
        const TopoDS_Shape g = neighbour(e2, cf);
        if (g.IsNull() || !contains(side2, g) || BRep_Tool::IsClosed(e2) != full) continue;
        BRepAdaptor_Curve c(e2);
        double apart = 0;
        if (fr.turned) {
          if (c.GetType() != GeomAbs_Circle || !gp_Vec(c.Circle().Axis().Direction()).IsParallel(fr.v, 1e-7) ||
              fr.radial(c.Circle().Location()).Magnitude() > 1e-6)
            continue;
          apart = std::abs(c.Circle().Radius() - BRepAdaptor_Curve(e1).Circle().Radius());
        } else {
          if (c.GetType() != GeomAbs_Line || !gp_Vec(c.Line().Direction()).IsParallel(fr.along, 1e-7)) continue;
          apart = c.Line().Distance(fr.o);
        }
        if (!full) {
          std::pair<double, double> r2 = range(e2);
          const double turns = fr.turned ? 2 * M_PI * std::round((r1.first - r2.first) / (2 * M_PI)) : 0;
          r2.first += turns;
          r2.second += turns;
          if (std::abs(r1.first - r2.first) > eps || std::abs(r1.second - r2.second) > eps) continue;
        }
        if (apart >= nearest) continue;
        nearest = apart;
        f2 = g;
      }
      if (f2.IsNull())
        fail("refused", "Each side face must face one on the other side of the center face over the same length");
      const Line lb = line_of(fr, TopoDS::Face(f2));
      bool concave = false;
      const size_t before = pieces.size();
      corners(fr, la, lc, lb, r1.first, r1.second, concave, pieces);
      for (size_t k = before; k < pieces.size(); ++k) piece_center.push_back(ci);
      if (sense && sense != (concave ? 2 : 1)) fail("refused", "The rounding would be inside out along part of its length");
      sense = concave ? 2 : 1;
      any = true;
    }
    if (!any) fail("refused", "Each center face must lie between a face of side set 1 and one of side set 2");
  }
  // The ends: a run that stops square to a flat face is exact; at a slanted or curved end the
  // corners would be cut short or stick out.
  for (const auto &c : center)
    for (const auto &e : edges_of(c)) {
      const TopoDS_Shape g = neighbour(e, c);
      if (g.IsNull() || contains(side1, g) || contains(side2, g) || contains(center, g)) continue;
      bool square = BRepAdaptor_Surface(TopoDS::Face(g)).GetType() == GeomAbs_Plane;
      // Square: the end face holds the normal of the centre face and those of the sides.
      const gp_Vec n = on_edge(e, TopoDS::Face(g), 0.5).normal;
      for (double t : {0.05, 0.5, 0.95}) square = square && std::abs(n.Dot(on_edge(e, TopoDS::Face(c), t).normal)) < 1e-7;
      for (const auto &s : {side1, side2})
        for (const auto &f : s)
          for (const auto &x : edges_of(f)) {
            const TopoDS_Shape o = neighbour(x, f);
            if (!o.IsNull() && o.IsSame(g)) square = square && std::abs(n.Dot(on_edge(x, TopoDS::Face(f), 0.5).normal)) < 1e-7;
          }
      if (!square) fail("refused", "The center face must end square to its sides");
    }
  std::vector<TopoDS_Shape> tools;
  for (const auto &p : pieces) tools.push_back(p.solid);
  std::unique_ptr<BRepAlgoAPI_BooleanOperation> op;
  if (sense == 2) op = std::make_unique<BRepAlgoAPI_Fuse>();
  else op = std::make_unique<BRepAlgoAPI_Cut>();
  combine(*op, tol, body.s, tools, true);
  Hist h;
  record_body(*op, body, 0, h);
  ShapeMap result;
  TopExp::MapShapes(op->Shape(), TopAbs_FACE, result);
  auto alive = [&](const TopoDS_Shape &f) {
    for (const auto &g : images(*op, f))
      if (result.Contains(g)) return true;
    return false;
  };
  for (const auto &c : center)
    if (alive(c)) fail("refused", "The rounding does not replace the whole center face");
  for (const Faces *s : {&side1, &side2})
    for (const auto &f : *s)
      if (!alive(f)) fail("refused", "The rounding is larger than a side face");
  // Nothing but the picked faces and those at the ends may change.
  for (int i = 1; i <= body.faces.Extent(); ++i) {
    const TopoDS_Shape &f = body.faces(i);
    if (contains(center, f) || contains(side1, f) || contains(side2, f) || result.Contains(f)) continue;
    bool end = false;
    for (const auto &e : edges_of(f)) {
      const TopoDS_Shape g = neighbour(e, f);
      end = end || (!g.IsNull() && (contains(center, g) || contains(side1, g) || contains(side2, g)));
    }
    if (!end) fail("refused", "The rounding would run into another face of the part");
  }
  for (size_t k = 0; k < pieces.size(); ++k) {
    FateS &fate = h[body.faces.FindIndex(center[piece_center[k]]) - 1];
    for (const auto &f : pieces[k].round)
      for (const auto &g : images(*op, f)) fate.generated.push_back(g);
    fate.deleted = false;
  }
  return finish(tol, op->Shape(), std::move(h), 0);
}

} // namespace occ
