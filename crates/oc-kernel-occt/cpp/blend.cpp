// Blends OCCT has no algorithm for, built on the ones it does well (measured in M5,
// OVERHAUL_PLAN section 8): fillets and chamfers between face sets, and corner chamfers.
// Anything outside what they build exactly is refused with the reason.
#include "oc-kernel-occt/cpp/local.h"

#include <cmath>

#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepGProp.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <GProp_GProps.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <gp_Pln.hxx>
#include <set>


namespace occ {

namespace {

// ------------------------------------------------------------------ between face sets

// Outward normal of the surface of the set nearest `p`.
gp_Vec nearest_normal(const gp_Pnt &p, const Faces &set) {
  double best = 1e300;
  gp_Vec n(0, 0, 0);
  for (const auto &s : set) {
    const TopoDS_Face &f = TopoDS::Face(s);
    GeomAPI_ProjectPointOnSurf q(p, BRep_Tool::Surface(f));
    if (!q.NbPoints() || q.LowerDistance() >= best) continue;
    best = q.LowerDistance();
    double u, v;
    q.LowerDistanceParameters(u, v);
    gp_Pnt x;
    gp_Vec du, dv;
    BRepAdaptor_Surface(f, false).D1(u, v, x, du, dv);
    n = du.Crossed(dv);
    if (n.Magnitude() > 1e-14) n.Normalize();
    if (f.Orientation() == TopAbs_REVERSED) n.Reverse();
  }
  return n;
}

// The faces that keep sets `a` and `b` apart: those crossed by the shortest walk from one to
// the other over edges running along the blend, with their smooth continuations.
Faces between(const Body &body, const EdgeFaces &ef, const Faces &a, const Faces &b) {
  // 1: along the line where the two surfaces meet; -1: across it; 0: neither.
  auto along = [&](const TopoDS_Edge &e, const TopoDS_Face &f) {
    const OnEdge x = on_edge(e, f, 0.5);
    const gp_Vec d = nearest_normal(x.p, a).Crossed(nearest_normal(x.p, b));
    if (d.Magnitude() < 1e-6) return 0;
    const double c = std::abs(d.Normalized().Dot(x.tangent));
    return c > 0.7 ? 1 : c < 0.3 ? -1 : 0;
  };
  const int n = body.faces.Extent();
  auto id = [&](const TopoDS_Shape &f) { return body.faces.FindIndex(f); };
  // How wide a face is across the blend: its area over its longest edge along it.
  std::vector<double> width(n + 1, -1);
  auto crossing = [&](int f) {
    if (width[f] >= 0) return width[f];
    double longest = 0;
    for (const auto &e : edges_of(body.faces(f)))
      if (along(e, TopoDS::Face(body.faces(f))) == 1) longest = std::max(longest, GCPnts_AbscissaPoint::Length(BRepAdaptor_Curve(e)));
    GProp_GProps g;
    BRepGProp::SurfaceProperties(body.faces(f), g);
    return width[f] = longest > 0 ? g.Mass() / longest : 1e300;
  };
  Faces gap;
  // The narrowest way from one face of a set to the other set, moving freely within its own.
  auto walk = [&](const TopoDS_Shape &start, const Faces &own, const Faces &to) {
    std::vector<double> dist(n + 1, 1e300);
    std::vector<int> back(n + 1, 0);
    std::set<std::pair<double, int>> queue{{dist[id(start)] = 0, id(start)}};
    while (!queue.empty()) {
      const int here = queue.begin()->second;
      queue.erase(queue.begin());
      const TopoDS_Shape &f = body.faces(here);
      if (contains(to, f)) {
        for (int k = back[here]; k; k = back[k])
          if (!contains(own, body.faces(k)) && !contains(gap, body.faces(k))) gap.push_back(body.faces(k));
        return true;
      }
      for (const auto &e : edges_of(f))
        for (const auto &g : faces_of(ef, e)) {
          const int next = id(g);
          const bool mine = contains(own, g);
          if (next == here || (!mine && along(e, TopoDS::Face(f)) != 1)) continue;
          const double d = dist[here] + (mine || contains(to, g) ? 0 : crossing(next));
          if (d >= dist[next]) continue;
          queue.erase({dist[next], next});
          dist[next] = d;
          back[next] = here;
          queue.insert({d, next});
        }
    }
    return false;
  };
  bool reached = false;
  for (const auto &f : a) reached |= walk(f, a, b);
  for (const auto &f : b) reached |= walk(f, b, a);
  if (!reached) fail("refused", "Nothing leads from one face set to the other; choose faces that a rolling ball can touch together");
  // A chamfer or fillet strip goes on round smooth corners beyond the picked faces.
  for (size_t k = 0; k < gap.size(); ++k)
    for (const auto &e : edges_of(gap[k]))
      for (const auto &g : faces_of(ef, e))
        if (!contains(gap, g) && !contains(a, g) && !contains(b, g) && smooth(e, TopoDS::Face(gap[k]), g) &&
            along(e, g) == -1)
          gap.push_back(g);
  return gap;
}

} // namespace

OpOut blend_faces(const Tol &tol, const Body &body, rust::Slice<const uint32_t> ia, rust::Slice<const uint32_t> ib,
                  bool chamfer, rust::Slice<const double> v) {
  const Faces a = face_list(body, ia), b = face_list(body, ib);
  EdgeFaces ef = edge_faces(body.s);
  auto shared = [](const EdgeFaces &map, const Faces &x, const Faces &y) {
    std::vector<TopoDS_Edge> out;
    for (int i = 1; i <= map.Extent(); ++i) {
      std::vector<TopoDS_Face> two = faces_of(map, map.FindKey(i));
      if (two.size() == 2 && ((contains(x, two[0]) && contains(y, two[1])) || (contains(x, two[1]) && contains(y, two[0]))))
        out.push_back(TopoDS::Edge(map.FindKey(i)));
    }
    return out;
  };
  Hist h;
  record_same(body, 0, h);
  TopoDS_Shape base = body.s;
  std::vector<TopoDS_Edge> edges = shared(ef, a, b);
  // Where each face of `base` comes from in the body.
  std::vector<Faces> image(body.faces.Extent());
  for (int i = 1; i <= body.faces.Extent(); ++i) image[i - 1] = {body.faces(i)};
  const bool bridged = edges.empty();
  if (bridged) {
    const Faces gap = between(body, ef, a, b);
    BRepAlgoAPI_Defeaturing plain;
    plain.SetShape(body.s);
    for (const auto &f : gap) plain.AddFaceToRemove(f);
    plain.SetRunParallel(tol.parallel);
    plain.Build();
    if (gap.empty() || !plain.IsDone() || plain.HasErrors() || plain.HasWarnings())
      fail("refused", "The two face sets do not meet when the faces between them are left out");
    base = plain.Shape();
    compose(h, plain);
    for (int i = 1; i <= body.faces.Extent(); ++i) image[i - 1] = images(plain, body.faces(i));
    auto moved = [&](const Faces &set) {
      Faces out;
      for (const auto &f : set)
        for (const auto &g : image[body.faces.FindIndex(f) - 1]) out.push_back(g);
      return out;
    };
    ef = edge_faces(base);
    edges = shared(ef, moved(a), moved(b));
    if (edges.empty()) fail("refused", "The two face sets do not meet when the faces between them are left out");
  }
  std::unique_ptr<BRepFilletAPI_MakeFillet> round;
  std::unique_ptr<BRepFilletAPI_MakeChamfer> bevel;
  BRepFilletAPI_LocalOperation *mk;
  if (chamfer) mk = (bevel = std::make_unique<BRepFilletAPI_MakeChamfer>(base)).get();
  else mk = (round = std::make_unique<BRepFilletAPI_MakeFillet>(base, ChFi3d_Rational)).get();
  bool all_convex = true, all_concave = true;
  for (const auto &e : edges) {
    std::vector<TopoDS_Face> two = faces_of(ef, e);
    (convex(e, two[0], two[1]) ? all_concave : all_convex) = false;
    if (mk->Contour(e)) continue;
    if (round) {
      round->Add(v[0], e);
      continue;
    }
    bool first = false;
    for (const auto &f : a)
      first |= contains(image[body.faces.FindIndex(f) - 1], two[0]);
    bevel->Add(v[0], v[1], e, first ? two[0] : two[1]);
  }
  mk->Build();
  if (!mk->IsDone()) fail("failed", chamfer ? "the chamfer could not be built" : "the fillet could not be built");
  compose(h, *mk);
  // The blend face comes from the two faces of its edge.
  for (int c = 1; c <= mk->NbContours(); ++c)
    for (int j = 1; j <= mk->NbEdges(c); ++j) {
      const TopoDS_Edge &e = mk->Edge(c, j);
      for (const auto &f : faces_of(ef, e))
        for (size_t i = 0; i < image.size(); ++i) {
          if (!contains(image[i], f)) continue;
          for (ShapeList::Iterator it(mk->Generated(e)); it.More(); it.Next())
            if (it.Value().ShapeType() == TopAbs_FACE) h[i].generated.push_back(it.Value());
        }
    }
  if (bridged) {
    // Leaving the faces out filled a convex gap (or emptied a concave one); the blend must
    // take all of that away again, or it is too small to touch both sets.
    if (!all_convex && !all_concave) fail("refused", "The faces between the two sets must all lie outwards or all inwards");
    BRepAlgoAPI_Cut extra;
    const TopoDS_Shape &more = all_convex ? mk->Shape() : body.s, &less = all_convex ? body.s : mk->Shape();
    combine(extra, tol, more, {less}, false);
    if (volume(extra.Shape()) > 1e-9 * volume(body.s))
      fail("refused", chamfer ? "The distances are too small to reach both face sets" : "The radius is too small to reach both face sets");
  }
  return finish(tol, mk->Shape(), std::move(h), 0);
}

// ------------------------------------------------------------------ corner chamfer

OpOut chamfer_vertex(const Tol &tol, const Body &body, uint32_t vertex, rust::Slice<const uint32_t> edges,
                     rust::Slice<const double> distances) {
  if (vertex >= static_cast<uint32_t>(body.vertices.Extent())) fail("input", "the vertex does not exist");
  const TopoDS_Vertex v = TopoDS::Vertex(body.vertices(static_cast<int>(vertex) + 1));
  const gp_Pnt corner = BRep_Tool::Pnt(v);
  EdgeFaces ef = edge_faces(body.s);
  int at = 0;
  for (int i = 1; i <= ef.Extent(); ++i) {
    const TopoDS_Edge &e = TopoDS::Edge(ef.FindKey(i));
    ShapeMap ends;
    TopExp::MapShapes(e, TopAbs_VERTEX, ends);
    if (!ends.Contains(v)) continue;
    ++at;
    std::vector<TopoDS_Face> two = faces_of(ef, e);
    if (two.size() != 2 || smooth(e, two[0], two[1]) || !convex(e, two[0], two[1]))
      fail("refused", "A vertex chamfer needs a corner where three outward edges meet");
  }
  if (at != 3 || edges.size() != 3 || distances.size() != 3)
    fail("refused", "A vertex chamfer needs a corner where three outward edges meet");
  std::vector<gp_Pnt> q;
  for (size_t i = 0; i < 3; ++i) {
    const TopoDS_Edge &e = edge_at(body, edges[i]);
    TopoDS_Vertex a, b;
    TopExp::Vertices(e, a, b);
    if (a.IsSame(b) || !(a.IsSame(v) || b.IsSame(v))) fail("input", "an edge does not start at the vertex");
    BRepAdaptor_Curve c(e);
    const double len = GCPnts_AbscissaPoint::Length(c);
    if (distances[i] > len + tol.confusion) fail("refused", "A distance is longer than its edge");
    const bool fwd = a.IsSame(v);
    const double p0 = fwd ? BRep_Tool::Parameter(a, e) : BRep_Tool::Parameter(b, e);
    const bool up = std::abs(p0 - c.FirstParameter()) < std::abs(p0 - c.LastParameter());
    GCPnts_AbscissaPoint pt(c, up ? distances[i] : -distances[i], p0);
    if (!pt.IsDone()) fail("failed", "a point on an edge could not be found");
    q.push_back(c.Value(pt.Parameter()));
  }
  gp_Vec n = gp_Vec(q[0], q[1]).Crossed(gp_Vec(q[0], q[2]));
  if (n.Magnitude() < 1e-12) fail("refused", "The three points of the chamfer lie on one line");
  n.Normalize();
  if (n.Dot(gp_Vec(q[0], corner)) < 0) n.Reverse();
  Bnd_Box box;
  BRepBndLib::Add(body.s, box);
  const double big = 2 * std::sqrt(box.SquareExtent());
  const TopoDS_Face plane = BRepBuilderAPI_MakeFace(gp_Pln(q[0], gp_Dir(n)), -big, big, -big, big).Face();
  const TopoDS_Shape half = BRepPrimAPI_MakePrism(plane, n * big).Shape();
  // Other parts of the body may reach beyond the plane: cut off only the piece at the corner.
  BRepAlgoAPI_Common over;
  combine(over, tol, body.s, {half}, false);
  TopoDS_Shape piece;
  for (TopExp_Explorer ex(over.Shape(), TopAbs_SOLID); ex.More(); ex.Next())
    for (TopExp_Explorer vx(ex.Current(), TopAbs_VERTEX); vx.More() && piece.IsNull(); vx.Next())
      if (BRep_Tool::Pnt(TopoDS::Vertex(vx.Current())).Distance(corner) < 1e-6) piece = ex.Current();
  if (piece.IsNull()) fail("failed", "the corner could not be cut off");
  // The piece is the corner alone if its flat cut has the three points as its corners.
  std::vector<TopoDS_Shape> cutters;
  for (TopExp_Explorer ex(piece, TopAbs_FACE); ex.More(); ex.Next()) {
    const TopoDS_Face &f = TopoDS::Face(ex.Current());
    std::vector<Inside> in = inside_points(f, 1);
    if (BRepAdaptor_Surface(f).GetType() != GeomAbs_Plane || in.empty()) continue;
    if (std::abs(gp_Vec(q[0], in[0].p).Dot(n)) > 1e-6 || std::abs(std::abs(in[0].normal.Dot(n)) - 1) > 1e-9) continue;
    int found = 0, all = 0;
    ShapeMap vs;
    TopExp::MapShapes(f, TopAbs_VERTEX, vs);
    for (int i = 1; i <= vs.Extent(); ++i, ++all)
      for (const auto &x : q)
        if (BRep_Tool::Pnt(TopoDS::Vertex(vs(i))).Distance(x) < 1e-5) ++found;
    if (found != 3 || all != 3) fail("refused", "The chamfer would cut more than the corner");
    cutters.push_back(f);
  }
  if (cutters.size() != 1) fail("refused", "The chamfer would cut more than the corner");
  BRepAlgoAPI_Cut op;
  combine(op, tol, body.s, {piece}, true);
  Hist h;
  record_body(op, body, 0, h);
  FateS fate;
  fate.src = SrcVertex;
  fate.a = vertex;
  for (const auto &g : images(op, cutters[0])) fate.generated.push_back(g);
  h.push_back(std::move(fate));
  return finish(tol, op.Shape(), std::move(h), 0);
}

} // namespace occ
