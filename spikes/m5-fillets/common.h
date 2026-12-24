// Shared helpers of the M5 audit (throwaway; the verdict is in OVERHAUL_PLAN section 8).
#pragma once
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepGProp.hxx>
#include <BRepOffsetAPI_MakeFilling.hxx>
#include <BRepOffsetAPI_MakeThickSolid.hxx>
#include <BRepOffset_MakeOffset.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCone.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepPrimAPI_MakeSphere.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <GProp_GProps.hxx>
#include <GeomAbs_SurfaceType.hxx>
#include <GeomAPI_IntSS.hxx>
#include <ShapeAnalysis_ShapeTolerance.hxx>
#include <Standard_Failure.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_ShapeMapHasher.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Solid.hxx>
#include <OSD.hxx>
#include <Standard_ErrorHandler.hxx>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <functional>
#include <map>
#include <string>
#include <vector>
using S = TopoDS_Shape;
using Map = NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher>;
const double PI = 3.14159265358979323846;
struct Err { std::string m; };
[[noreturn]] inline void die(const std::string &m) { throw Err{m}; }
inline Map subs(const S &s, TopAbs_ShapeEnum t) { Map m; TopExp::MapShapes(s, t, m); return m; }
inline double vol(const S &s) { GProp_GProps g; BRepGProp::VolumeProperties(s, g); return g.Mass(); }
inline gp_Pnt centre(const S &f) { GProp_GProps g; BRepGProp::SurfaceProperties(f, g); return g.CentreOfMass(); }
inline gp_Pnt mid(const S &e) { BRepAdaptor_Curve c(TopoDS::Edge(e)); return c.Value((c.FirstParameter() + c.LastParameter()) / 2); }
inline bool eq(double a, double b) { return std::abs(a - b) < 1e-6; }
using P = std::function<bool(const gp_Pnt &)>;
inline std::vector<TopoDS_Edge> edges(const S &s, P p, bool line = false) {
  std::vector<TopoDS_Edge> o; Map m = subs(s, TopAbs_EDGE);
  for (int i = 1; i <= m.Extent(); i++) { auto e = TopoDS::Edge(m(i)); if (BRep_Tool::Degenerated(e)) continue;
    if (line && BRepAdaptor_Curve(e).GetType() != GeomAbs_Line) continue; if (p(mid(e))) o.push_back(e); }
  return o; }
inline std::vector<TopoDS_Face> faces(const S &s, P p, int type = -1) {
  std::vector<TopoDS_Face> o; Map m = subs(s, TopAbs_FACE);
  for (int i = 1; i <= m.Extent(); i++) { auto f = TopoDS::Face(m(i)); if (type >= 0 && BRepAdaptor_Surface(f).GetType() != type) continue; if (p(centre(f))) o.push_back(f); }
  return o; }
inline TopoDS_Face face(const S &s, P p, int type = -1) { auto f = faces(s, p, type); if (f.size() != 1) die("test: " + std::to_string(f.size()) + " faces match"); return f[0]; }
inline TopoDS_Face poly(std::vector<gp_Pnt> v) { BRepBuilderAPI_MakePolygon m; for (auto &p : v) m.Add(p); m.Close(); return BRepBuilderAPI_MakeFace(m.Wire()).Face(); }
inline S prism(const S &f, gp_Vec v) { return BRepPrimAPI_MakePrism(f, v).Shape(); }
inline S box(double x, double y, double z) { return prism(poly({{0,0,0},{x,0,0},{x,y,0},{0,y,0}}), {0,0,z}); }
inline S boxat(double x0, double y0, double z0, double x, double y, double z) { return prism(poly({{x0,y0,z0},{x0+x,y0,z0},{x0+x,y0+y,z0},{x0,y0+y,z0}}), {0,0,z}); }
inline S cyl(double x, double y, double z, double r, double h) { return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x,y,z), gp_Dir(0,0,1)), r, h).Shape(); }
template <class T> S boolop(const S &a, const S &b) { T op(a, b); op.Build(); if (!op.IsDone() || op.HasErrors()) die("boolean failed"); op.SimplifyResult(true, true, 1e-3); return op.Shape(); }
inline S cut(const S &a, const S &b) { return boolop<BRepAlgoAPI_Cut>(a, b); }
inline S fuse(const S &a, const S &b) { return boolop<BRepAlgoAPI_Fuse>(a, b); }
inline S common(const S &a, const S &b) { return boolop<BRepAlgoAPI_Common>(a, b); }
struct ER { TopoDS_Edge e; double r1, r2; };
inline S fillet(const S &s, std::vector<ER> l) { BRepFilletAPI_MakeFillet mk(s, ChFi3d_Rational);
  for (auto &x : l) { if (x.r1 == x.r2) mk.Add(x.r1, x.e); else mk.Add(x.r1, x.r2, x.e); }
  mk.Build(); if (!mk.IsDone()) die("fillet not done, " + std::to_string(mk.NbFaultyContours()) + " faulty contours"); return mk.Shape(); }
inline S fillet(const S &s, const std::vector<TopoDS_Edge> &l, double r) { if (l.empty()) die("test: no edges"); std::vector<ER> v; for (auto &e : l) v.push_back({e, r, r}); return fillet(s, v); }
inline S wireface(std::vector<TopoDS_Edge> es) { BRepBuilderAPI_MakeWire w; for (auto &e : es) w.Add(e); if (!w.IsDone()) die("wire"); return BRepBuilderAPI_MakeFace(w.Wire(), true).Face(); }
inline TopoDS_Edge ln(gp_Pnt a, gp_Pnt b) { return BRepBuilderAPI_MakeEdge(a, b).Edge(); }
inline TopoDS_Edge arc(gp_Pnt a, gp_Pnt m, gp_Pnt b) { return BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(a, m, b).Value()).Edge(); }
// Stadium outline: straight part 2*h along x, end radius r, centred on (0,0), at z.
inline S stadium(double h, double r, double z) { return wireface({ln({-h,-r,z},{h,-r,z}), arc({h,-r,z},{h+r,0,z},{h,r,z}), ln({h,r,z},{-h,r,z}), arc({-h,r,z},{-h-r,0,z},{-h,-r,z})}); }

struct Row { std::string id, method; bool ok; };
inline std::vector<Row> rows;
// lo == hi: exact volume (relative bar 1e-6, or `bar`); otherwise bounds. nf: expected faces, 0 = any.
inline void run(const char *id, const char *method, double lo, double hi, int nf, std::function<S()> f, double bar = 1e-6) {
  auto t0 = std::chrono::steady_clock::now(); std::string verdict, det; bool pass = false; char buf[256];
  static bool sig = (OSD::SetSignal(OSD_SignalMode_Set, false), true); (void)sig;
  try {
    OCC_CATCH_SIGNALS
    S s = f(); double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    if (s.IsNull()) die("null shape");
    bool valid = BRepCheck_Analyzer(s, true).IsValid(); double v = vol(s); int n = subs(s, TopAbs_FACE).Extent(), so = subs(s, TopAbs_SOLID).Extent();
    ShapeAnalysis_ShapeTolerance ta; double tol = ta.Tolerance(s, 1);
    bool vr = lo == hi ? std::abs(v - lo) <= bar * std::abs(lo) : v >= lo && v <= hi;
    pass = valid && so == 1 && vr && v > 0 && (nf == 0 || n == nf);
    verdict = !valid ? "INVALID" : pass ? "ok" : (vr ? "WRONG faces" : "WRONG volume");
    snprintf(buf, 256, "v=%.6f want=%s rel=%.1e faces=%d%s solids=%d tol=%.1e %.1f ms", v, lo == hi ? std::to_string(lo).c_str() : (std::to_string(lo) + ".." + std::to_string(hi)).c_str(), lo == hi ? (v - lo) / lo : 0, n, nf && nf != n ? ("(" + std::to_string(nf) + ")").c_str() : "", so, tol, ms);
    det = buf;
  } catch (Err &e) { verdict = "error"; det = e.m; }
  catch (Standard_Failure &e) { verdict = "error"; det = std::string(e.ExceptionType()) + " " + e.what(); }
  catch (std::exception &e) { verdict = "error"; det = e.what(); }
  printf("%-34s %-12s %-13s %s\n", id, method, verdict.c_str(), det.c_str()); fflush(stdout);
  rows.push_back({id, method, pass});
}
