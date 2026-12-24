// Hidden-line removal for drawing views (OVERHAUL_PLAN H2): OCCT's exact HLRBRep_Algo.
//
// The result edges are classified as HLRBRep_HLRToShape classifies them (sharp, smooth =
// Rg1, sewn = RgN, outlines; the same passes over the algorithm's data structure), but
// instead of anonymous compounds every piece keeps where it came from: the data structure's
// edge maps back through HLRTopoBRep_Data::NewSOldS to the original model edge (an edge split
// by an outline vertex) or, for a silhouette, to the face it lies on. Those are found in the
// body's own enumeration, the indices the Rust side names by persistent name.
#include "internal.h"

#include <BRepAdaptor_Curve.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepLib.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <GCPnts_TangentialDeflection.hxx>
#include <HLRAlgo_EdgeIterator.hxx>
#include <HLRAlgo_Projector.hxx>
#include <HLRBRep.hxx>
#include <HLRBRep_Algo.hxx>
#include <HLRBRep_Data.hxx>
#include <HLRBRep_EdgeData.hxx>
#include <HLRBRep_FaceData.hxx>
#include <HLRBRep_FaceIterator.hxx>
#include <HLRBRep_ShapeBounds.hxx>
#include <HLRTopoBRep_OutLiner.hxx>
#include <NCollection_DataMap.hxx>
#include <TopLoc_Location.hxx>
#include <gp_Ax2.hxx>
#include <gp_Circ.hxx>
#include <gp_Trsf.hxx>

#include <cmath>

namespace occ {
namespace {

const double PI = 3.14159265358979323846;

enum Cls : uint8_t { Sharp = 0, Smooth = 1, Sewn = 2, Outline = 3 };

// One visible or hidden interval of a data-structure edge (1-based index `ie`).
struct Piece {
  uint8_t cls;
  bool visible;
  int ie;
  double sta, end;
};

// HLRBRep_HLRToShape::InternalCompound (whole data structure), DrawFace and DrawEdge for one
// type and visibility, recording pieces. `typ`: 2 outlines, 3 smooth, 4 sewn, 5 sharp.
void collect(HLRBRep_Data &DS, int typ, bool visible, uint8_t cls, std::vector<Piece> &out) {
  const int ne = DS.NbEdges(), nf = DS.NbFaces();
  NCollection_Array1<HLRBRep_EdgeData> &ED = DS.EDataArray();
  for (int ie = 1; ie <= ne; ++ie) {
    HLRBRep_EdgeData &ed = ED.ChangeValue(ie);
    if (ed.Selected() && !ed.Vertical()) {
      ed.Used(false);
      ed.HideCount(0);
    } else {
      ed.Used(true);
    }
  }
  auto draw = [&](bool inFace, HLRBRep_EdgeData &ed, int ie) {
    bool todraw;
    if (inFace)
      todraw = true;
    else if (typ == 3)
      todraw = ed.Rg1Line() && !ed.RgNLine();
    else if (typ == 4)
      todraw = ed.RgNLine();
    else
      todraw = !ed.Rg1Line();
    if (!todraw) return;
    HLRAlgo_EdgeIterator it;
    double sta, end;
    float ts, te;
    if (visible) {
      for (it.InitVisible(ed.Status()); it.MoreVisible(); it.NextVisible()) {
        it.Visible(sta, ts, end, te);
        out.push_back({cls, true, ie, sta, end});
      }
    } else {
      for (it.InitHidden(ed.Status()); it.MoreHidden(); it.NextHidden()) {
        it.Hidden(sta, ts, end, te);
        out.push_back({cls, false, ie, sta, end});
      }
    }
  };
  for (int iface = 1; iface <= nf; ++iface) {
    HLRBRep_FaceIterator itf;
    for (itf.InitEdge(DS.FDataArray().ChangeValue(iface)); itf.MoreEdge(); itf.NextEdge()) {
      const int ie = itf.Edge();
      HLRBRep_EdgeData &edf = ED.ChangeValue(ie);
      if (edf.Used()) continue;
      bool todraw;
      if (typ == 2)
        todraw = itf.Internal();
      else if (typ == 3)
        todraw = edf.Rg1Line() && !edf.RgNLine() && !itf.OutLine();
      else if (typ == 4)
        todraw = edf.RgNLine() && !itf.OutLine();
      else
        todraw = !itf.IsoLine() && !itf.Internal() && (!edf.Rg1Line() || itf.OutLine());
      if (todraw) {
        draw(true, edf, ie);
        edf.Used(true);
      } else if ((typ > 4 || typ == 2) && edf.Rg1Line() && !itf.OutLine()) {
        const int hc = edf.HideCount();
        if (hc > 0)
          edf.Used(true);
        else
          edf.HideCount(hc + 1); // to try with another face
      } else {
        edf.Used(true);
      }
    }
  }
  if (typ >= 3) {
    for (int ie = 1; ie <= ne; ++ie) {
      HLRBRep_EdgeData &ed = ED.ChangeValue(ie);
      if (!ed.Used()) {
        draw(false, ed, ie);
        ed.Used(true);
      }
    }
  }
}

double angle_of(const gp_Pnt &p, const gp_Pnt &c) { return std::atan2(p.Y() - c.Y(), p.X() - c.X()); }

// The 2D edge of a piece as a polyline, its length and its exact curve where it is a line or
// a circular arc.
bool shape_piece(const TopoDS_Edge &e, double deflection, double angular, HlrEdgeOut &o) {
  BRepAdaptor_Curve c(e);
  const double u0 = c.FirstParameter(), u1 = c.LastParameter();
  if (!(u1 > u0)) return false;
  o.length = GCPnts_AbscissaPoint::Length(c);
  if (!(o.length > 0.0)) return false;
  const gp_Pnt a = c.Value(u0), b = c.Value(u1);
  switch (c.GetType()) {
  case GeomAbs_Line:
    o.curve = 0;
    o.params = {a.X(), a.Y(), b.X(), b.Y()};
    o.points = {a.X(), a.Y(), b.X(), b.Y()};
    return true;
  case GeomAbs_Circle: {
    const gp_Circ circ = c.Circle();
    const gp_Pnt ctr = circ.Location();
    const gp_Pnt m = c.Value(0.5 * (u0 + u1));
    const double r = circ.Radius();
    double s = angle_of(a, ctr), t = angle_of(b, ctr);
    const double full = 2.0 * PI;
    const bool closed = a.Distance(b) <= 1e-9 * std::max(1.0, r);
    if (closed) {
      t = s + full;
    } else {
      // Counter-clockwise from s to t must pass through the middle; otherwise the arc runs
      // the other way round, from t to s.
      auto ccw = [&](double from, double to) { return std::fmod(to - from + 4.0 * full, full); };
      if (ccw(s, angle_of(m, ctr)) > ccw(s, t)) std::swap(s, t);
      t = s + ccw(s, t);
    }
    o.curve = 1;
    o.params = {ctr.X(), ctr.Y(), r, s, t};
    break;
  }
  default:
    o.curve = 2;
    break;
  }
  GCPnts_TangentialDeflection d(c, u0, u1, angular, deflection, 2);
  o.points.reserve(2 * static_cast<size_t>(d.NbPoints()));
  for (int i = 1; i <= d.NbPoints(); ++i) {
    const gp_Pnt p = d.Value(i);
    o.points.push_back(p.X());
    o.points.push_back(p.Y());
  }
  return o.points.size() >= 4;
}

} // namespace

HlrOut hidden_lines(const BodyList &bodies, rust::Slice<const double> placements, rust::Slice<const double> view,
                    double deflection, double angular) {
  if (view.size() < 9) fail("input", "a view needs nine numbers");
  if (placements.size() < 12 * bodies.items.size()) fail("input", "every body needs a placement");
  HlrOut out;
  if (bodies.items.empty()) return out;

  occ::handle<HLRBRep_Algo> algo = new HLRBRep_Algo();
  std::vector<TopLoc_Location> locs;
  // HLR tells tangent edges (smooth) and seams (sewn) from sharp ones by the continuity
  // recorded on each edge, which fillets record but booleans, revolves and imports don't:
  // encode it, on a copy of the topology (bodies are shared between threads and never
  // change), and map the copy's edges and faces back to the body's indices.
  using IndexOf = NCollection_DataMap<TopoDS_Shape, int, TopTools_ShapeMapHasher>;
  std::vector<IndexOf> edge_of(bodies.items.size()), face_of(bodies.items.size());
  for (size_t i = 0; i < bodies.items.size(); ++i) {
    const double *m = placements.data() + 12 * i;
    gp_Trsf t;
    t.SetValues(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11]);
    const TopLoc_Location loc(t);
    locs.push_back(loc);
    const Body &b = bodies.items[i];
    BRepBuilderAPI_Copy copy(b.s, false, false);
    const TopoDS_Shape c = copy.Shape();
    for (int k = 1; k <= b.edges.Extent(); ++k) edge_of[i].Bind(copy.ModifiedShape(b.edges(k)), k - 1);
    for (int k = 1; k <= b.faces.Extent(); ++k) face_of[i].Bind(copy.ModifiedShape(b.faces(k)), k - 1);
    BRepLib::EncodeRegularity(c, 1e-4);
    algo->Add(loc.IsIdentity() ? c : c.Moved(loc));
  }
  const gp_Ax2 cs(pnt(view, 0), dir(view, 3, "view direction"), dir(view, 6, "view x direction"));
  algo->Projector(HLRAlgo_Projector(cs));
  algo->Update();
  algo->Hide();

  occ::handle<HLRBRep_Data> DS = algo->DataStructure();
  if (DS.IsNull()) return out;

  // Item of each data-structure edge.
  std::vector<int> item_of(static_cast<size_t>(DS->NbEdges()) + 1, -1);
  for (int i = 1; i <= algo->NbShapes(); ++i) {
    int v1, v2, e1, e2, f1, f2;
    algo->ShapeBounds(i).Bounds(v1, v2, e1, e2, f1, f2);
    for (int ie = e1; ie <= e2 && ie < static_cast<int>(item_of.size()); ++ie) item_of[ie] = i - 1;
  }

  std::vector<Piece> pieces;
  collect(*DS, 5, true, Sharp, pieces);
  collect(*DS, 5, false, Sharp, pieces);
  collect(*DS, 3, true, Smooth, pieces);
  collect(*DS, 3, false, Smooth, pieces);
  collect(*DS, 4, true, Sewn, pieces);
  collect(*DS, 4, false, Sewn, pieces);
  collect(*DS, 2, true, Outline, pieces);
  collect(*DS, 2, false, Outline, pieces);

  const NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher> &edges = DS->EdgeMap();
  DS->Projector().Scaled(true);
  for (const Piece &p : pieces) {
    TopoDS_Edge e = HLRBRep::MakeEdge(DS->EDataArray().Value(p.ie).Geometry(), p.sta, p.end);
    if (e.IsNull()) continue;
    HlrEdgeOut o;
    o.cls = p.cls;
    o.visible = p.visible;
    o.src = 0;
    o.index = 0;
    o.length = 0.0;
    o.curve = 2;
    const int item = item_of[p.ie];
    o.item = static_cast<uint32_t>(std::max(item, 0));
    try {
      if (!shape_piece(e, deflection, angular, o)) continue;
    } catch (const Standard_Failure &) {
      continue; // a degenerate piece (a point): nothing to draw
    }
    if (item >= 0 && p.ie <= edges.Extent()) {
      const occ::handle<HLRTopoBRep_OutLiner> &ol = algo->ShapeBounds(item + 1).Shape();
      TopoDS_Shape orig = ol->DataStructure().NewSOldS(edges(p.ie));
      const TopLoc_Location &loc = locs[static_cast<size_t>(item)];
      if (!loc.IsIdentity()) orig.Location(loc.Inverted() * orig.Location());
      const int *k = nullptr;
      if (orig.ShapeType() == TopAbs_EDGE) {
        k = edge_of[static_cast<size_t>(item)].Seek(orig);
        if (k) o.src = 1;
      } else if (orig.ShapeType() == TopAbs_FACE) {
        k = face_of[static_cast<size_t>(item)].Seek(orig);
        if (k) o.src = 2;
      }
      if (k) o.index = static_cast<uint32_t>(*k);
    }
    out.edges.push_back(std::move(o));
  }
  DS->Projector().Scaled(false);
  return out;
}

} // namespace occ
