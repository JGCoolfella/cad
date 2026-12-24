#pragma once
// Local geometry around edges and faces, shared by the face blends, chamfers and shells.
#include "oc-kernel-occt/cpp/internal.h"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_BooleanOperation.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <gp_Ax1.hxx>

namespace occ {

using EdgeFaces = ShapeListMap;
using Faces = std::vector<TopoDS_Shape>;

// Edges of `s` with the faces they bound.
EdgeFaces edge_faces(const TopoDS_Shape &s);
// The faces on both sides of `e`; one entry for a seam or a free edge.
std::vector<TopoDS_Face> faces_of(const EdgeFaces &ef, const TopoDS_Shape &e);

// Point, unit tangent and the outward unit normal of `f` at parameter `t` (0..1) of `e`.
struct OnEdge {
  gp_Pnt p;
  gp_Vec tangent; // zero where the curve has none
  gp_Vec normal;
};
OnEdge on_edge(const TopoDS_Edge &e, const TopoDS_Face &f, double t);

// The two faces of `e` continue each other smoothly (normals within 0.5 degrees along it).
bool smooth(const TopoDS_Edge &e, const TopoDS_Face &a, const TopoDS_Face &b);
// Material on less than half the turn around the edge.
bool convex(const TopoDS_Edge &e, const TopoDS_Face &a, const TopoDS_Face &b);

// A point inside the face with its outward unit normal.
struct Inside {
  gp_Pnt p;
  gp_Vec normal;
};
std::vector<Inside> inside_points(const TopoDS_Face &f, int per_side);

double volume(const TopoDS_Shape &s);

// Whether `list` holds the very same sub-shape (orientation aside).
bool contains(const std::vector<TopoDS_Shape> &list, const TopoDS_Shape &s);
// What `op` made of `s`: nothing if deleted, its modifications, or `s` itself.
std::vector<TopoDS_Shape> images(BRepBuilderAPI_MakeShape &op, const TopoDS_Shape &s);

// Faces of the body by index.
Faces face_list(const Body &b, rust::Slice<const uint32_t> ids);
// The edges of a face, without those of no length (the poles of a sphere).
std::vector<TopoDS_Edge> edges_of(const TopoDS_Shape &f);
// Run a boolean of `a` with `tools`; `simplify` joins faces and edges that continue each other.
void combine(BRepAlgoAPI_BooleanOperation &op, const Tol &tol, const TopoDS_Shape &a,
             const std::vector<TopoDS_Shape> &tools, bool simplify);

// Start an Offset Face chamfer (distance `d`) on the tangent chain of `e`.
void add_offset_face(BRepFilletAPI_MakeChamfer &mk, const EdgeFaces &ef, const TopoDS_Edge &e, double d);

} // namespace occ
