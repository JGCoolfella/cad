// M5 audit, part 3: second round. Setback corner, thick shells over small fillets, varying
// legs, control points, multi radius, face fillet limits.
#include "common.h"
#include <Geom_Surface.hxx>
#include <Geom_BezierCurve.hxx>
#include <GeomLProp_SLProps.hxx>
#include <BRepOffsetAPI_MakeOffsetShape.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
static const double k = 1 - PI / 4;
static double rr(double a, double b, double R) { return a * b - (4 - PI) * R * R; }
static double rp(double a, double b, double R) { return 2 * (a + b) - 2 * (4 - PI) * R; }
static double ringv(double P, double c, double r) { return P * r * r * k - c * r * r * r * (5.0 / 3 - PI / 2); }
static double tub(double a, double b, double H, double R, double r) { return rr(a, b, R) * H - ringv(rp(a, b, R), PI, r); }
static S defeature(const S &s, std::vector<TopoDS_Face> f) { if (f.empty()) return s; BRepAlgoAPI_Defeaturing d; d.SetShape(s); for (auto &x : f) d.AddFaceToRemove(x); d.Build(); if (!d.IsDone() || d.HasErrors() || d.HasWarnings()) die("defeaturing refused"); return d.Shape(); }
static TopoDS_Face topf(const S &s, double z) { return face(s, [&](const gp_Pnt &p) { return eq(p.Z(), z); }, GeomAbs_Plane); }
static S thick(const S &s, std::vector<TopoDS_Face> open, double t, GeomAbs_JoinType j) { BRepOffset_MakeOffset mk; mk.Initialize(s, t, 1e-3, BRepOffset_Skin, false, false, j, false, false); for (auto &f : open) mk.AddFace(f); mk.MakeThickSolid(); if (!mk.IsDone()) die("offset error " + std::to_string(mk.Error())); return mk.Shape(); }
static S vert(const S &b, double H, double r) { return fillet(b, edges(b, [&](const gp_Pnt &p) { return eq(p.Z(), H / 2); }, true), r); }
// convex fillets (cylinder, torus, sphere) whose radius the thickness reaches
static std::vector<TopoDS_Face> small(const S &s, double t) { std::vector<TopoDS_Face> o; Map m = subs(s, TopAbs_FACE); for (int i = 1; i <= m.Extent(); i++) { auto f = TopoDS::Face(m(i)); BRepAdaptor_Surface a(f); double r = 1e9; if (a.GetType() == GeomAbs_Cylinder) r = a.Cylinder().Radius(); else if (a.GetType() == GeomAbs_Torus) r = a.Torus().MinorRadius(); else if (a.GetType() == GeomAbs_Sphere) r = a.Sphere().Radius(); if (r <= t + 1e-7) o.push_back(f); } return o; }
static S thickover(const S &s, double z, double t) { S d = defeature(s, small(s, t)); return common(s, thick(d, {topf(d, z)}, -t, GeomAbs_Intersection)); }
int main(int c, char **v) { std::string g = c > 1 ? v[1] : ""; auto on = [&](const char *x) { return g.empty() || g.find(x) != std::string::npos; };
  if (on("S")) {
    for (double R : {2.0, 3.0}) for (double t : {R, 1.001 * R, 1.2 * R, 2 * R}) { char n[64]; double V = rr(40, 30, R) * 20 - (40 - 2 * t) * (30 - 2 * t) * (20 - t); snprintf(n, 64, "S01 vert R%g, shell %g", R, t); run(n, "defeature", V, V, 0, [&] { return thickover(vert(box(40, 30, 20), 20, R), 20, t); });
      V = tub(40, 30, 20, R, R) - (40 - 2 * t) * (30 - 2 * t) * (20 - t); snprintf(n, 64, "S02 vert+floor R%g, shell %g", R, t); run(n, "defeature", V, V, 0, [&] { S s = vert(box(40, 30, 20), 20, R); s = fillet(s, {edges(s, [](const gp_Pnt &p) { return eq(p.Z(), 0) && eq(p.Y(), 0); })[0]}, R); return thickover(s, 20, t); }); }
    for (double t : {2.0, 3.0, 4.9, 5.0, 6.0}) { char n[64]; snprintf(n, 64, "S03 vert R5 floor r2, shell %g", t); double V = tub(40, 30, 20, 5, 2) - (t < 5 ? rr(40 - 2 * t, 30 - 2 * t, 5 - t) : (40 - 2 * t) * (30 - 2 * t)) * (20 - t); run(n, "defeature", V, V, 0, [&] { S s = vert(box(40, 30, 20), 20, 5); s = fillet(s, {edges(s, [](const gp_Pnt &p) { return eq(p.Z(), 0) && eq(p.Y(), 0); })[0]}, 2); return thickover(s, 20, t); }); }
    for (double t : {1.0, 2.0, 3.0}) { char n[64]; snprintf(n, 64, "S04 all edges r2, open top, shell %g", t); double V = tub(40, 30, 20, 2, 2) - ringv(rp(40, 30, 2), PI, 2); double in = t < 2 ? 0 : (40 - 2 * t) * (30 - 2 * t) * (20 - t); run(n, "defeature", V - in, V - in, 0, [&] { S s = box(40, 30, 20); s = fillet(s, edges(s, [](const gp_Pnt &) { return true; }), 2); return thickover(s, 20, t); }); }
  }
  if (on("B")) { // setback corner by an n-sided patch; edges and supports taken from the fillets and faces
    for (int cont : {0, 1}) for (double sb : {4.0, 6.0, 9.0}) { char n[64]; double r = 3; snprintf(n, 64, "B01 corner r3 setback %g G%d", sb, cont); run(n, "filling", 27000 - 3 * k * 9 * 30 - 27, 27000 - 3 * k * 9 * (30 - sb), 0, [&] {
      double e = 30 - sb, D = 30, m = D - r + r / std::sqrt(2.0); auto cyc = [](int i, double a, double b, double z) { double q[3]; q[i] = z; q[(i + 1) % 3] = a; q[(i + 2) % 3] = b; return gp_Pnt(q[0], q[1], q[2]); };
      std::vector<TopoDS_Face> F; std::vector<TopoDS_Edge> A(3); std::vector<TopoDS_Face> C(3); gp_Pnt X[3][2];
      for (int i = 0; i < 3; i++) { X[i][0] = cyc(i, D, D - r, e); X[i][1] = cyc(i, D - r, D, e); A[i] = arc(X[i][0], cyc(i, m, m, e), X[i][1]); C[i] = TopoDS::Face(BRepPrimAPI_MakePrism(A[i], gp_Vec(cyc(i, 0, 0, -e).XYZ())).Shape()); }
      // face x_i = D: bounded by fillet lines, cut across the corner by a blend curve tangent to both
      std::vector<TopoDS_Edge> W(3); std::vector<TopoDS_Face> Pl(3);
      for (int i = 0; i < 3; i++) { int j = (i + 1) % 3, l = (i + 2) % 3; // on plane x_i = D: fillet along axis l has contact at (x_i=D, x_j=D-r, x_l=e): X[l] with (l+1)%3==i -> index 0; fillet along j: (j+2)%3==i -> index 1
        gp_Pnt p = X[l][0], q = X[j][1]; gp_Pnt corner; { double z[3]; z[i] = D; z[j] = D - r; z[l] = D - r; corner = gp_Pnt(z[0], z[1], z[2]); }
        NCollection_Array1<gp_Pnt> po(1, 4); po(1) = p; po(2) = p.Translated(gp_Vec(p, corner) * 0.6); po(3) = q.Translated(gp_Vec(q, corner) * 0.6); po(4) = q; W[i] = BRepBuilderAPI_MakeEdge(new Geom_BezierCurve(po)).Edge();
        double z[3]; z[i] = D; z[j] = 0; z[l] = 0; gp_Pnt o(z[0], z[1], z[2]); z[j] = D - r; gp_Pnt a(z[0], z[1], z[2]); z[j] = 0; z[l] = D - r; gp_Pnt b(z[0], z[1], z[2]);
        BRepBuilderAPI_MakeWire w; w.Add(ln(o, a)); w.Add(ln(a, p)); w.Add(W[i]); w.Add(ln(q, b)); w.Add(ln(b, o)); gp_Vec nn; { double y[3] = {0, 0, 0}; y[i] = 1; nn = gp_Vec(y[0], y[1], y[2]); } Pl[i] = BRepBuilderAPI_MakeFace(gp_Pln(o, gp_Dir(nn)), w.Wire()).Face(); }
      BRepOffsetAPI_MakeFilling fill(3, 15, 4, false, 1e-5, 1e-4, 0.01, 0.1, 8, 9); GeomAbs_Shape ct = cont ? GeomAbs_G1 : GeomAbs_C0; for (int i = 0; i < 3; i++) { if (cont) { fill.Add(A[i], C[i], ct); fill.Add(W[i], Pl[i], ct); } else { fill.Add(A[i], ct); fill.Add(W[i], ct); } } fill.Build(); if (!fill.IsDone()) die("filling not done"); printf("   G0 err %.1e  G1 err %.1e rad\n", fill.G0Error(), fill.G1Error());
      BRepBuilderAPI_Sewing sew(1e-3); sew.Add(fill.Shape()); for (int i = 0; i < 3; i++) { sew.Add(C[i]); sew.Add(Pl[i]); }
      { S base = box(D, D, D); auto E3 = edges(base, [&](const gp_Pnt &p) { return eq(p.X(), D) + eq(p.Y(), D) + eq(p.Z(), D) == 2; }); S f = fillet(base, E3, r); for (auto &x : faces(f, [](const gp_Pnt &p) { return eq(p.X(), 0) || eq(p.Y(), 0) || eq(p.Z(), 0); }, GeomAbs_Plane)) sew.Add(x); }
      sew.Perform(); Map sh = subs(sew.SewedShape(), TopAbs_SHELL); if (sh.Extent() != 1 || sew.NbFreeEdges() > 0) die("sewing left " + std::to_string(sew.NbFreeEdges()) + " free edges"); S so = BRepBuilderAPI_MakeSolid(TopoDS::Shell(sh(1))).Shape(); if (vol(so) < 0) so.Reverse(); return so; }); }
  }
  if (on("D")) { // offset face chamfer where a leg is curved: a flat on a shaft
    S s = common(cyl(0, 0, 0, 10, 30), boxat(-20, -20, -1, 40, 26, 40)); double d = 1; // flat y=6; edge at x=8
    double yc = 6 - d, xc = std::sqrt(81 - yc * yc); gp_Pnt p(8, 6, 0), f1(xc, 6, 0), f2(xc * 10 / 9, yc * 10 / 9, 0); double l1 = p.Distance(f1), l2 = p.Distance(f2);
    double tri = std::abs(gp_Vec(p, f1).Crossed(gp_Vec(p, f2)).Z()) / 2, th = 2 * std::asin(l2 / 20), seg = 50 * (th - std::sin(th)); double V = vol(s) - 30 * (tri + seg);
    run("D01 flat on a shaft, offset 1", "two legs", V, V, 5, [&] { TopoDS_Edge e = edges(s, [](const gp_Pnt &q) { return eq(q.X(), 8) && eq(q.Y(), 6); })[0]; TopoDS_Face fl = face(s, [](const gp_Pnt &q) { return eq(q.Y(), 6); }, GeomAbs_Plane); BRepFilletAPI_MakeChamfer m(s); m.Add(l1, l2, e, fl); m.Build(); if (!m.IsDone()) die("not done"); return m.Shape(); });
  }
  if (on("V")) { // control points and multi radius
    S b = box(40, 30, 20); auto e = edges(b, [](const gp_Pnt &q) { return eq(q.Z(), 20) && eq(q.Y(), 0); })[0];
    auto area = [](std::vector<std::pair<double, double>> pts) { double a = 0; for (size_t i = 1; i < pts.size(); i++) { double h = pts[i].first - pts[i - 1].first, x = pts[i - 1].second, y = pts[i].second; a += h * (x * x + x * y + y * y) / 3; } return a; };
    struct Q { const char *n; std::vector<std::pair<double, double>> p; }; for (auto &q : std::vector<Q>{{"V01 linear 2-5", {{0, 2}, {1, 5}}}, {"V02 points 2,5,2", {{0, 2}, {.5, 5}, {1, 2}}}, {"V03 points 2,2,6,3", {{0, 2}, {.25, 2}, {.75, 6}, {1, 3}}}, {"V04 points 3,3,3", {{0, 3}, {.5, 3}, {1, 3}}}}) {
      double V = 24000 - k * 40 * area(q.p); run(q.n, "UandR", V, V, 7, [&] { BRepFilletAPI_MakeFillet m(b, ChFi3d_Rational); NCollection_Array1<gp_Pnt2d> u(1, (int)q.p.size()); for (size_t i = 0; i < q.p.size(); i++) u((int)i + 1) = gp_Pnt2d(q.p[i].first, q.p[i].second); m.Add(u, e); m.Build(); if (!m.IsDone()) die("not done"); return m.Shape(); }, 5e-3); }
    { S s = prism(stadium(20, 8, 0), {0, 0, 10}); run("V05 points on a tangent chain", "UandR", 8000, 9000, 10, [&] { BRepFilletAPI_MakeFillet m(s, ChFi3d_Rational); NCollection_Array1<gp_Pnt2d> u(1, 3); u(1) = {0, 2}; u(2) = {.5, 4}; u(3) = {1, 2}; m.Add(u, edges(s, [](const gp_Pnt &p) { return eq(p.Z(), 10) && eq(p.Y(), -8); })[0]); m.Build(); if (!m.IsDone()) die("not done"); return m.Shape(); }); }
  }
  int ok = 0; for (auto &r : rows) ok += r.ok; printf("%d of %d pass\n", ok, (int)rows.size());
}
