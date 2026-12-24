// M5 audit, part 2: the new types, OCCT directly and constructions on top of it.
#include "common.h"
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepOffsetAPI_MakeOffsetShape.hxx>
#include <GeomFill_Trihedron.hxx>
static const double k = 1 - PI / 4;
static double rr(double a, double b, double R) { return a * b - (4 - PI) * R * R; }
static double rp(double a, double b, double R) { return 2 * (a + b) - 2 * (4 - PI) * R; }
static double ringv(double P, double c, double r) { return P * r * r * k - c * r * r * r * (5.0 / 3 - PI / 2); }
static double tub(double a, double b, double H, double R, double r) { return rr(a, b, R) * H - ringv(rp(a, b, R), PI, r); }
static S defeature(const S &s, std::vector<TopoDS_Face> f) { BRepAlgoAPI_Defeaturing d; d.SetShape(s); for (auto &x : f) d.AddFaceToRemove(x); d.Build(); if (!d.IsDone() || d.HasErrors() || d.HasWarnings()) die("defeaturing refused"); return d.Shape(); }
static TopoDS_Face topf(const S &s, double z) { return face(s, [&](const gp_Pnt &p) { return eq(p.Z(), z); }, GeomAbs_Plane); }
// ---- full round of three planes: the cutter outside the tangent cylinder or cone.
static gp_Pln pln(const TopoDS_Face &f) { BRepAdaptor_Surface a(f); if (a.GetType() != GeomAbs_Plane) die("not planar"); gp_Pln p = a.Plane(); gp_Dir n = p.Axis().Direction(); if (!p.Direct()) n.Reverse(); if (p.Direct() == false) n = p.Position().XDirection().Crossed(p.Position().YDirection()); if (f.Orientation() == TopAbs_REVERSED) n.Reverse(); return gp_Pln(p.Location(), n); }
static S full_round_planes(const S &s, TopoDS_Face a, TopoDS_Face c, TopoDS_Face b) {
  gp_Pln pa = pln(a), pb = pln(b), pc = pln(c); gp_Vec na(pa.Axis().Direction()), nb(pb.Axis().Direction()), nc(pc.Axis().Direction());
  // centre x: na.(x-a)=-r, nb.(x-b)=-r, nc.(x-c)=-r. Direction: perpendicular to na-nc and nb-nc.
  gp_Vec d = (na - nc).Crossed(nb - nc); if (d.Magnitude() < 1e-9) die("no axis"); d.Normalize();
  double lo = 1e9, hi = -1e9; Map vs = subs(c, TopAbs_VERTEX); gp_Pnt o = centre(c);
  for (int i = 1; i <= vs.Extent(); i++) { double t = gp_Vec(o, BRep_Tool::Pnt(TopoDS::Vertex(vs(i)))).Dot(d); lo = std::min(lo, t); hi = std::max(hi, t); }
  double m = (hi - lo) * 0.05 + 1; lo -= m; hi += m;
  auto at = [&](double t, gp_Pnt &x, double &r) { // solve in plane d.(x-o)=t
    gp_Mat M(na.X() - nc.X(), na.Y() - nc.Y(), na.Z() - nc.Z(), nb.X() - nc.X(), nb.Y() - nc.Y(), nb.Z() - nc.Z(), d.X(), d.Y(), d.Z());
    auto h = [](const gp_Pln &p, const gp_Vec &n) { return n.XYZ().Dot(p.Location().XYZ()); };
    gp_XYZ rhs(h(pa, na) - h(pc, nc), h(pb, nb) - h(pc, nc), d.XYZ().Dot(o.XYZ()) + t); gp_XYZ X = rhs; X.Multiply(M.Inverted()); x = gp_Pnt(X); r = h(pc, nc) - nc.XYZ().Dot(X); };
  auto sect = [&](double t) { gp_Pnt x; double r; at(t, x, r); if (r <= 0) die("radius"); // section wire through tangent points of the envelope (cone: slightly tilted) 
    return std::pair<gp_Pnt, double>(x, r); };
  auto A = sect(lo), B = sect(hi); double sinb = (B.second - A.second) / A.first.Distance(B.first); gp_Dir ax(d);
  // contact points: foot on each plane from the centre
  auto wire = [&](gp_Pnt x, double r) { gp_Pnt ta = x.Translated(na * r), tb = x.Translated(nb * r), tc = x.Translated(nc * r); // coplanar: all on the circle of the envelope cone
    double big = r; gp_Pnt oa = ta.Translated(nc * big * 2 + na * big), ob = tb.Translated(nc * big * 2 + nb * big); (void)sinb;
    gp_Pnt ta2 = ta.Translated(na * big), tb2 = tb.Translated(nb * big);
    // oa etc. must stay in the section plane: project along the axis
    gp_Pln sp(tc, gp_Dir(gp_Vec(ta, tc).Crossed(gp_Vec(tb, tc)))); auto pr = [&](gp_Pnt p) { gp_Vec v(sp.Location(), p); return p.Translated(gp_Vec(sp.Axis().Direction()) * -v.Dot(gp_Vec(sp.Axis().Direction()))); };
    BRepBuilderAPI_MakeWire w; w.Add(arc(ta, tc, tb)); w.Add(ln(tb, pr(tb2))); w.Add(ln(pr(tb2), pr(ob))); w.Add(ln(pr(ob), pr(oa))); w.Add(ln(pr(oa), pr(ta2))); w.Add(ln(pr(ta2), ta)); return w.Wire(); };
  S tool;
  if (std::abs(A.second - B.second) < 1e-9) tool = prism(BRepBuilderAPI_MakeFace(wire(A.first, A.second), true).Face(), gp_Vec(A.first, B.first));
  else { die("needs a cone tool"); }
  if (!BRepCheck_Analyzer(tool).IsValid()) die("tool invalid"); if (vol(tool) < 0) tool.Reverse();
  return cut(s, tool); }
// ---- ring wall: revolved cutter
static S full_round_ring(const S &s, double R1, double R2, double z) { double r = (R2 - R1) / 2, R = (R1 + R2) / 2; S f = wireface({arc({R1, 0, z - r}, {R, 0, z}, {R2, 0, z - r}), ln({R2, 0, z - r}, {R2 + r, 0, z - r}), ln({R2 + r, 0, z - r}, {R2 + r, 0, z + r}), ln({R2 + r, 0, z + r}, {R1 - r, 0, z + r}), ln({R1 - r, 0, z + r}, {R1 - r, 0, z - r}), ln({R1 - r, 0, z - r}, {R1, 0, z - r})}); return cut(s, BRepPrimAPI_MakeRevol(f, gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1))).Shape()); }
// ---- shells
struct FT { TopoDS_Face f; double t; };
static S shellm(const S &s, std::vector<TopoDS_Face> open, double t, std::vector<FT> sp, GeomAbs_JoinType j, bool inter) { BRepOffset_MakeOffset mk; mk.Initialize(s, t, 1e-3, BRepOffset_Skin, inter, false, j, false, false); for (auto &f : open) mk.AddFace(f); for (auto &x : sp) mk.SetOffsetOnFace(x.f, x.t); mk.MakeThickSolid(); if (!mk.IsDone()) die("offset error " + std::to_string(mk.Error())); return mk.Shape(); }
// cavity: per-face offsets in one go, open faces pushed out, then cut from the body
static S cavity(const S &s, std::vector<TopoDS_Face> open, double t, std::vector<FT> sp, GeomAbs_JoinType j, bool inter, double push) { BRepOffset_MakeOffset mk; mk.Initialize(s, t, 1e-3, BRepOffset_Skin, inter, false, j, false, false); for (auto &f : open) mk.SetOffsetOnFace(f, push); for (auto &x : sp) mk.SetOffsetOnFace(x.f, x.t); mk.MakeOffsetShape(); if (!mk.IsDone()) die("offset error " + std::to_string(mk.Error())); S c = mk.Shape(); if (c.ShapeType() != TopAbs_SOLID) { Map sh = subs(c, TopAbs_SHELL); if (sh.Extent() != 1) die("no single shell"); c = BRepBuilderAPI_MakeSolid(TopoDS::Shell(sh(1))).Shape(); } if (vol(c) < 0) c.Reverse(); if (!BRepCheck_Analyzer(c).IsValid()) die("cavity invalid"); return cut(s, c); }
static S simple(const S &s, std::vector<TopoDS_Face> open, double t) { (void)open; (void)t; return s; }
// uniform shell, then thicken single faces: fuse the prism of the inner face
static S thicken(const S &s, std::vector<TopoDS_Face> open, double t, std::vector<std::pair<P, gp_Vec>> extra) { S r = shellm(s, open, t, {}, GeomAbs_Arc, false); for (auto &e : extra) { TopoDS_Face f = face(r, e.first, GeomAbs_Plane); r = fuse(r, prism(f, e.second)); } return r; }
// ---- chamfers
static S vertex_cut(const S &s, gp_Pnt v, std::vector<gp_Pnt> q) { // tetrahedron grown outwards past the corner
  gp_Vec n = gp_Vec(q[0], q[1]).Crossed(gp_Vec(q[0], q[2])); if (n.Dot(gp_Vec(q[0], v)) < 0) n.Reverse(); n.Normalize(); double d = gp_Vec(q[0], v).Dot(n); double m = 0; for (auto &x : q) m = std::max(m, x.Distance(v)); gp_Pln p(q[0], gp_Dir(n)); (void)d;
  S f = BRepBuilderAPI_MakeFace(p, -m * 3, m * 3, -m * 3, m * 3).Face(); return cut(s, prism(f, n * (m * 3))); }
int main(int c, char **v) { std::string g = c > 1 ? v[1] : ""; auto on = [&](const char *x) { return g.empty() || g.find(x) != std::string::npos; };
  if (on("F")) { // full round
    S p = box(40, 10, 20); double V = 8000 - (50 - PI * 12.5) * 40; auto fc = [](const S &s, int ax, double at) { return face(s, [=](const gp_Pnt &q) { return eq(q.Coord(ax), at); }, GeomAbs_Plane); };
    for (double r : {5.0, 4.999999, 4.9999}) { char n[64]; snprintf(n, 64, "F01 plate w10, two fillets r%g", r); run(n, "direct", V, V, 6, [&] { return fillet(p, edges(p, [](const gp_Pnt &q) { return eq(q.Z(), 20) && eq(q.X(), 20); }), r); }); }
    run("F01 plate w10", "cutter", V, V, 6, [&] { return full_round_planes(p, fc(p, 2, 0), topf(p, 20), fc(p, 2, 10)); });
    { S t = prism(poly({{0,0,0},{0,20,0},{0,17,20},{0,3,20}}), {40,0,0}); double a = std::atan2(3, 20); double w = 14; double r = w / 2 * std::tan((PI / 2 + a) / 2); double seg = r * r * (PI / 2 - (a)) ; double L = w / 2; double rem = 2 * (L * r / 1 - 0) * 0.5 * 2 / 2; rem = 2 * (r * L - r * r * (PI / 2 - a) / 2); (void)seg; double Vt = (20 + 14) / 2.0 * 20 * 40 - rem * 40; run("F02 trapezoid section", "cutter", Vt, Vt, 6, [&] { auto sd = faces(t, [](const gp_Pnt &q) { return eq(q.X(), 20) && q.Z() > 5 && q.Z() < 19; }, GeomAbs_Plane); return full_round_planes(t, sd[0], topf(t, 20), sd[1]); }); }
    { S w = cut(cyl(0, 0, 0, 20, 15), cyl(0, 0, -1, 14, 20)); double r = 3, R = 17; double Vr = PI * (400 - 196) * 15 - 2 * PI * R * (6 * r - PI * r * r / 2); run("F03 ring wall", "direct", Vr, Vr, 4, [&] { return fillet(w, edges(w, [](const gp_Pnt &q) { return eq(q.Z(), 15); }), 3); }); run("F03 ring wall", "cutter", Vr, Vr, 4, [&] { return full_round_ring(w, 14, 20, 15); }); }
    { S b = fuse(box(40, 10, 20), boxat(-10, -10, 0, 10, 30, 40)); double Vb = vol(b) - (50 - PI * 12.5) * 40; run("F04 rib against a wall", "cutter", Vb, Vb, 0, [&] { return full_round_planes(b, face(b, [](const gp_Pnt &q) { return eq(q.Y(), 0) && q.X() > 0; }, GeomAbs_Plane), topf(b, 20), face(b, [](const gp_Pnt &q) { return eq(q.Y(), 10) && q.X() > 0; }, GeomAbs_Plane)); }); }
    { S b = cut(box(40, 30, 20), boxat(-1, 10, 8, 42, 10, 20)); double Vb = vol(b) + (50 - PI * 12.5) * 40; run("F05 groove floor (concave)", "direct", Vb, Vb, 0, [&] { return fillet(b, edges(b, [](const gp_Pnt &q) { return eq(q.Z(), 8) && eq(q.X(), 20); }), 5); }); }
  }
  if (on("G")) { // face fillet: remove what separates the two faces, then fillet the edge they meet in
    for (double r : {3.0, 5.0}) { S b = box(40, 30, 20); double V = 24000 - k * r * r * 40; char n[64]; auto sel = [](const gp_Pnt &q) { return eq(q.Z(), 20) && eq(q.Y(), 0); };
      snprintf(n, 64, "G01 across a 1 mm chamfer r%g", r); run(n, "defeature", V, V, 7, [&] { BRepFilletAPI_MakeChamfer m(b); m.Add(1, edges(b, sel)[0]); S x = m.Shape(); S d = defeature(x, {face(x, [](const gp_Pnt &q) { return q.Y() > 0.1 && q.Y() < 0.9 && q.Z() > 19; })}); return fillet(d, edges(d, sel), r); });
      snprintf(n, 64, "G02 across an r1 fillet r%g", r); run(n, "defeature", V, V, 7, [&] { S x = fillet(b, edges(b, sel), 1); S d = defeature(x, faces(x, [](const gp_Pnt &) { return true; }, GeomAbs_Cylinder)); return fillet(d, edges(d, sel), r); });
      snprintf(n, 64, "G03 across a 1x1 step r%g", r); run(n, "defeature", V, V, 7, [&] { S x = cut(b, boxat(-1, -1, 19, 42, 2, 2)); S d = defeature(x, {face(x, [](const gp_Pnt &q) { return eq(q.Y(), 1); }), face(x, [](const gp_Pnt &q) { return eq(q.Z(), 19); })}); return fillet(d, edges(d, sel), r); }); }
    { S b = fuse(box(40, 40, 10), cyl(20, 20, 10, 8, 10)); double r = 3, d0 = r * (10 - 3 * PI) / (3 * (4 - PI)); double V = 16000 + PI * 640 + 2 * PI * (8 + d0) * r * r * k; auto sel = [](const gp_Pnt &q) { return eq(q.Z(), 10) && std::abs(q.Distance(gp_Pnt(20, 20, 10)) - 8) < 1e-6; };
      run("G04 boss, across an r1 fillet r3", "defeature", V, V, 9, [&] { S x = fillet(b, edges(b, sel), 1); S d = defeature(x, faces(x, [](const gp_Pnt &) { return true; }, GeomAbs_Torus)); return fillet(d, edges(d, sel), r); }); }
  }
  if (on("B")) { // setback corner: shorten three fillets, fill the hole
    S b = box(30, 30, 30); auto E = edges(b, [](const gp_Pnt &p) { return eq(p.X(), 30) + eq(p.Y(), 30) + eq(p.Z(), 30) == 2; }); double lo = 27000 - 3 * k * 9 * 30, hi = 27000;
    for (int cont : {0, 1}) for (double sb : {5.0, 8.0}) { char n[64]; snprintf(n, 64, "B01 corner r3 setback %g G%d", sb, cont); run(n, "filling", lo, hi, 0, [&] {
      double r = 3, e = 30 - sb; gp_Pnt X[3][2]; // ends of the shortened fillets: on faces
      // fillet along z at (30,30): contacts (30,27,e) and (27,30,e); cyclic
      auto cyc = [](int i, double a, double b, double c) { double v[3]; v[i] = c; v[(i + 1) % 3] = a; v[(i + 2) % 3] = b; return gp_Pnt(v[0], v[1], v[2]); };
      std::vector<TopoDS_Edge> arcs(3); std::vector<S> faceSup(3), cylSup(3);
      for (int i = 0; i < 3; i++) { X[i][0] = cyc(i, 30, 30 - r, e); X[i][1] = cyc(i, 30 - r, 30, e); double m = 30 - r + r / std::sqrt(2.0); arcs[i] = arc(X[i][0], cyc(i, m, m, e), X[i][1]);
        gp_Pnt a = X[i][0], q = cyc(i, 30, 30 - r, 0), a2 = X[i][1], q2 = cyc(i, 30 - r, 30, 0); (void)a; (void)a2; cylSup[i] = wireface({arcs[i]}).IsNull() ? S() : S(); (void)q; (void)q2; }
      return S(); }); }
  }
  if (on("C")) { // chamfers
    S b = box(30, 30, 30); gp_Pnt V(30, 30, 30);
    for (auto t : std::vector<std::array<double, 3>>{{5, 5, 5}, {3, 6, 9}, {30, 5, 5}, {31, 5, 5}}) { char n[64]; snprintf(n, 64, "C01 vertex %g %g %g", t[0], t[1], t[2]); double x = 27000 - t[0] * t[1] * t[2] / 6; run(n, "halfspace", t[0] > 30 ? 0 : x, t[0] > 30 ? 0 : x, 7, [&] { return vertex_cut(b, V, {{30 - t[0], 30, 30}, {30, 30 - t[1], 30}, {30, 30, 30 - t[2]}}); }); }
    { S t = prism(poly({{0,0,0},{30,0,0},{10,20,0}}), {0,0,20}); double L1 = 30, L2 = std::hypot(20, 20); (void)L1; double d = 4; gp_Vec u(-1, 0, 0), w(-1 / std::sqrt(2.0), 1 / std::sqrt(2.0), 0); double vv = u.Crossed(w).Magnitude() * d * d * d / 6; double x = 6000 - vv; (void)L2; run("C02 vertex on a 45 deg wedge", "halfspace", x, x, 6, [&] { gp_Pnt q(30, 0, 20); return vertex_cut(t, q, {q.Translated(u * d), q.Translated(w * d), {30, 0, 16}}); }); }
    { S f = fillet(b, edges(b, [](const gp_Pnt &p) { return eq(p.X(), 30) && eq(p.Y(), 30); }), 3); run("C03 vertex fillets at the corner", "halfspace", 0, 0, 0, [&] { (void)f; die("no vertex: refuse"); return S(); }); }
    for (double ang : {60.0, 90.0, 120.0, 150.0}) { double a = ang * PI / 180, d = 2, leg = d / std::tan(a / 2); S w = prism(poly({{0,0,0},{20,0,0},{20 * std::cos(a), 20 * std::sin(a), 0}}), {0,0,25}); double x = vol(w) - leg * leg * std::sin(a) / 2 * 25; char n[64]; snprintf(n, 64, "C04 offset face 2, dihedral %g", ang); run(n, "equal leg", x, x, 6, [&] { BRepFilletAPI_MakeChamfer m(w); m.Add(leg, edges(w, [](const gp_Pnt &p) { return eq(p.X(), 0) && eq(p.Y(), 0) && eq(p.Z(), 12.5); })[0]); m.Build(); if (!m.IsDone()) die("not done"); return m.Shape(); }); }
    { double d = 2; S f = BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 20, 10, 10).Shape(); double a = PI * 3 / 4, leg = d / std::tan(a / 2); /* top rim, interior angle 135 */ double r1 = 10 - leg, dz = leg / std::sqrt(2.0), r2 = 10 + dz; double x = PI * 10 / 3 * (400 + 200 + 100) - (PI * dz / 3 * (100 + 10 * r2 + r2 * r2) - PI * dz / 3 * (r1 * r1 + r1 * r2 + r2 * r2)); run("C05 offset face 2, cone rim", "equal leg", x, x, 4, [&] { BRepFilletAPI_MakeChamfer m(f); m.Add(leg, edges(f, [](const gp_Pnt &p) { return eq(p.Z(), 10); })[0]); m.Build(); if (!m.IsDone()) die("not done"); return m.Shape(); }); }
    { S b2 = box(40, 30, 20); auto sel = [](const gp_Pnt &q) { return eq(q.Z(), 20) && eq(q.Y(), 0); }; double x = 24000 - 4.5 * 40; run("C06 face face 3 across an r1 fillet", "defeature", x, x, 7, [&] { S f = fillet(b2, edges(b2, sel), 1); S d = defeature(f, faces(f, [](const gp_Pnt &) { return true; }, GeomAbs_Cylinder)); BRepFilletAPI_MakeChamfer m(d); m.Add(3, edges(d, sel)[0]); m.Build(); if (!m.IsDone()) die("not done"); return m.Shape(); }); }
  }
  if (on("H")) { // multi-thickness shell
    using J = GeomAbs_JoinType; struct M { const char *n; J j; bool i; }; std::vector<M> ms = {{"arc", GeomAbs_Arc, false}, {"arc+inter", GeomAbs_Arc, true}, {"sharp", GeomAbs_Intersection, false}, {"sharp+inter", GeomAbs_Intersection, true}};
    auto both = [&](const char *id, double V, std::function<S()> mk, std::function<std::vector<TopoDS_Face>(const S &)> open, double t, std::function<std::vector<FT>(const S &)> sp) {
      for (auto &m : ms) { std::string a = std::string("thick ") + m.n, b = std::string("cavity ") + m.n; run(id, a.c_str(), V, V, 0, [&] { S s = mk(); return shellm(s, open(s), -t, sp(s), m.j, m.i); }); run(id, b.c_str(), V, V, 0, [&] { S s = mk(); return cavity(s, open(s), -t, sp(s), m.j, m.i, 1); }); } };
    auto T = [](const S &s) { return std::vector<TopoDS_Face>{topf(s, 20)}; }; auto bot = [](const S &s) { return topf(s, 0); }; auto X40 = [](const S &s) { return face(s, [](const gp_Pnt &q) { return eq(q.X(), 40); }, GeomAbs_Plane); };
    auto bx = [] { return box(40, 30, 20); };
    both("H01 box, floor 4", 24000 - 36.0 * 26 * 16, bx, T, 2, [&](const S &s) { return std::vector<FT>{{bot(s), -4}}; });
    both("H02 box, floor 4 wall 5", 24000 - 33.0 * 26 * 16, bx, T, 2, [&](const S &s) { return std::vector<FT>{{bot(s), -4}, {X40(s), -5}}; });
    auto vf = [] { S b = box(40, 30, 20); return fillet(b, edges(b, [](const gp_Pnt &p) { return eq(p.Z(), 10); }), 3); };
    both("H03 vert r3, floor 4", rr(40, 30, 3) * 20 - rr(36, 26, 1) * 16, vf, T, 2, [&](const S &s) { return std::vector<FT>{{bot(s), -4}}; });
    both("H04 vert r3, one tangent wall 1", 0, vf, T, 2, [&](const S &s) { return std::vector<FT>{{X40(s), -1}}; });
    both("H05 cup R10, floor 4", PI * 100 * 20 - PI * 64 * 16, [] { return cyl(0, 0, 0, 10, 20); }, T, 2, [&](const S &s) { return std::vector<FT>{{bot(s), -4}}; });
    auto L = [] { return prism(poly({{0,0,0},{30,0,0},{30,10,0},{10,10,0},{10,30,0},{0,30,0}}), {0,0,20}); };
    both("H06 L, floor 3", 10000 - 264.0 * 17, L, T, 2, [&](const S &s) { return std::vector<FT>{{bot(s), -3}}; });
    both("H07 L, inner wall 1", 10000 - (264.0 + 1 * 19) * 18, L, T, 2, [&](const S &s) { return std::vector<FT>{{face(s, [](const gp_Pnt &q) { return eq(q.Y(), 10); }), -1}}; });
    both("H08 through hole wall 3, floor 4", 24000 - PI * 500 - (36 * 26 - PI * 64) * 16, [] { return cut(box(40, 30, 20), cyl(20, 15, -1, 5, 30)); }, T, 2, [&](const S &s) { return std::vector<FT>{{bot(s), -4}, {faces(s, [](const gp_Pnt &) { return true; }, GeomAbs_Cylinder)[0], -3}}; });
    { // outward: outer dims grow; sharp corners
      for (auto &m : ms) { double Vo = 46.0 * 36 * 25 - 24000; std::string a = std::string("thick ") + m.n; run("H09 outward 3, floor 5", a.c_str(), Vo, Vo, 0, [&] { S s = box(40, 30, 20); return shellm(s, T(s), 3, {{bot(s), 5}}, m.j, m.i); }); } }
    { double in = tub(36, 26, 16, 1, 1); (void)in; auto ft = [vf] { S s = vf(); return fillet(s, {edges(s, [](const gp_Pnt &p) { return eq(p.Z(), 0) && eq(p.Y(), 0); })[0]}, 3); }; both("H10 vert+floor r3, floor 4 (tangent)", 0, ft, T, 2, [&](const S &s) { return std::vector<FT>{{bot(s), -4}}; }); }
    both("H11 two open sides, floor 4", 24000 - 38.0 * 26 * 16, bx, [&](const S &s) { return std::vector<TopoDS_Face>{topf(s, 20), X40(s)}; }, 2, [&](const S &s) { return std::vector<FT>{{bot(s), -4}}; });
  }
  int ok = 0; for (auto &r : rows) ok += r.ok; printf("%d of %d pass\n", ok, (int)rows.size());
}
