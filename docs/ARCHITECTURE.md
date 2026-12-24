# Architecture

OpenCAD is a clean-room, from-scratch parametric CAD application. It keeps the
SOLIDWORKS user experience (layout, commands, mouse and keyboard behaviour) but not
its internals. The goals that drive the design:

1. **Never block the UI.** All B-rep work happens in a worker; the UI thread only draws
   and handles input. A slow rebuild never freezes the window.
2. **Use the hardware.** GPU picking, render-on-demand, incremental rebuild caching,
   and (next) multi-threaded kernel ops.
3. **Data first.** The document is plain JSON. Geometry is always derived from it.
   Undo is a snapshot of that JSON, so it can't drift from the model.
4. **One definition per behaviour.** Commands, shortcuts, menus and toolbars all point
   at one command registry.
5. **Same code on Windows, other desktops and the web.**

## Runtime layout

```
┌──────────────────────── UI thread (browser / Electron renderer) ─────────────────────────┐
│ React UI (ui/*)          App controller (app/app.ts)        Viewport (render/*)          │
│  menus, CommandManager,  document, selection, undo,         three.js, GPU picking,       │
│  FeatureManager, PMs,    PropertyManager state, sketch      SOLIDWORKS navigation,       │
│  dialogs                 session                            2D overlay (sketch, triad)   │
│                                │                                  │                      │
│                       Sketch editor (sketch/editor.ts) ◄──────────┘                      │
│                       tools, inference, Smart Dimension, trim, drag                      │
│                                │                                                         │
│                       2D constraint solver (sketch/solver.ts)                            │
└────────────────────────────────┼─────────────────────────────────────────────────────────┘
                                 │ postMessage (feature list → meshes + topology)
┌────────────────────────────────▼──────────────── Kernel worker (kernel/*) ───────────────┐
│ OpenCascade (OCCT, WebAssembly) via replicad. Regenerates features in order, memoised   │
│ per (feature JSON + upstream key). Meshes faces/edges, emits topology signatures.       │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

That is the frozen Electron app's layout. The native desktop app and the browser run the Rust
engine instead (sections "Native desktop app" and "Engine on WebAssembly" below).

## Source map

| Path | Responsibility |
|---|---|
| `src/core/types.ts` | Document model (features, sketches, relations, dimensions) and kernel output types. |
| `src/core/math.ts` | 2D/3D vector helpers, standard plane frames (Front = XY, Top = XZ, Right = YZ, Y up). |
| `src/core/units.ts` | Unit systems, formatting, expression parsing for numeric boxes. |
| `src/app/documents.ts` | The open documents (M1): `DocumentState`, everything of one part, assembly or drawing; `Documents`, the tabs, their order, and the one version of every modified file. |
| `src/app/app.ts` | Application controller, over the active document: selection, undo/redo, rebuild orchestration, sketch session, PropertyManager state. |
| `src/app/settings.ts` | System Options with SOLIDWORKS defaults, persisted in localStorage. |
| `src/commands/commands.ts` | Command registry. Every menu item, button, shortcut and gesture runs a command from here. |
| `src/commands/keyboard.ts` | Default keymap and key dispatch (arrows, Esc, Enter = repeat). |
| `src/sketch/solver.ts` | Geometric constraint solver + DOF / defined-state analysis. |
| `src/sketch/inference.ts` | Snaps and inference lines. |
| `src/sketch/editor.ts` | Sketch tools, selection, constrained drag, Smart Dimension, trim, overlay drawing. |
| `src/sketch/model.ts` | Sketch helpers and closed-profile (region) extraction for features. |
| `src/kernel/engine.ts` | Feature regeneration with OCCT, memo cache, meshing, export, mass properties; `handle(req)` serves every kernel request. No worker or bundler imports, so it also runs under Node. |
| `src/kernel/kernel.worker.ts` | Initialises OCCT with the bundled WASM and relays messages to `engine.handle`. |
| `src/kernel/testing.ts` | Test-only: `loadKernel()` initialises OCCT under Node so vitest can run the engine (`engine.test.ts`). |
| `src/kernel/fixtures/*` | Test-only: corpus part builder and parts; `golden.test.ts` checks them against `corpus/` (documents + per-step metrics). Re-record with `UPDATE_GOLDEN=1`. |
| `src/kernel/client.ts` | Promise RPC to the worker, coalesces rebuild requests (latest wins). |
| `src/render/camera.ts` | Orthographic/perspective camera, trackball rotate, pan, zoom-to-pointer, roll, animated orientations. |
| `src/render/viewport.ts` | Scene sync, GPU ID-buffer picking, mouse handling, highlights, planes, triad. |
| `src/ui/*` | React components that mirror the SOLIDWORKS interface. |
| `src/native/*` | The native desktop app's side of the UI: Tauri IPC, kernel client, scene sender (inactive in the browser and Electron). |
| `src/web/*` | The browser on the native engine (W1; the web build's engine since W1f): `page.ts` starts both workers; `index.ts` is `invoke` there (`engine.worker.ts`, `host.worker.ts`); `render.ts` starts the render worker (`render.worker.ts`, `oc-web-render` on WebGPU) and answers the `view_*` commands, or reports the three.js fallback; `oracle.ts` the corpus oracle of the browser checks; `harness/` the render worker's and the engine checks' test pages. |
| `desktop/main.cjs` | Electron shell for Windows (and macOS/Linux): GPU flags, `app://` protocol, smoke test. |
| `crates/*` | Native engine (Rust, `docs/OVERHAUL_PLAN.md`), used by the native desktop app (`oc-app`, F2a) and the browser (`oc-web`, W1b, the web build's engine since W1f); the frozen Electron app still uses the TypeScript engine: `oc-doc` document model, `oc-sketch` solver, `oc-kernel` geometry kernel trait, `oc-kernel-occt` its OCCT 8.0.1 implementation (C++ shim in `cpp/`; needs `OCCT_DIR`), `oc-mesh` display meshes in the renderer's buffer layout, `oc-naming` persistent names of faces, edges and vertices and reference resolution, `oc-graph` feature DAG, regeneration cache and every feature type on the kernel trait, `oc-render` the wgpu viewport renderer, `oc-view` the viewport's frame logic without a window (frames, picks, meshes, shared by the app's render thread and the browser's render worker), `oc-web-render` that renderer on WebGPU in the browser (wasm-bindgen), `oc-mate` the assembly mate solver, `oc-asm` assembly building, `oc-host` geometry host processes, `oc-engine` the engine thread's jobs and replies without a shell, `oc-app` the native desktop app (Tauri) on all of them, `oc-web` the engine as an Emscripten program for the browser's workers (`src/web/`). |
| `src/app/dressup.ts`, `src/ui/DressupPM.tsx` | Fillet, Chamfer and Shell PropertyManagers (M5): the feature holds the references, one list per selection box; the highlighted items are looked up on the model shown (by persistent name), because a preview renumbers faces and edges. |
| `src/drawing/*` | Drawings (H2a): document types, view directions, the sheet format and title block, Standard 3 View's layout, the display list, the session (views, undo, files), the sheet canvas, the drawing's tree, the PropertyManagers (`DrawingPM.tsx`: Standard 3 View and the sheet dialog; `ViewPM.tsx`: Model, Projected and Drawing View), the View Palette, placing views (`insert.ts`) and the sheet tabs (H2b). |
| `src/assembly/*` | Assemblies in the native app (G1a–G1d): document types, the session (build, insert with a placement preview, drag, Move/Rotate Component, mates, undo, files, components edited from the assembly), SmartMates (`smart.ts`), Edit Part in context and in-context references (`context.ts`, `contextIds.ts`), the assembly FeatureManager (also the fly-out tree), the Mate PropertyManager and pop-up toolbar, the Move/Rotate Component and Interference Detection PropertyManagers. |

## Key designs

### Constraint solver (sketch/solver.ts)
- Unknowns: free point coordinates and circle radii. Fixed points (origin, Fix relation)
  are constants, not variables.
- Each relation and dimension adds one or more scalar residual equations. Residuals are
  chosen to be well conditioned (normalised cross/dot products, signed distances).
- **Solve:** damped, minimum-norm Gauss–Newton (`Δ = -Jᵀ (J Jᵀ + μI)⁻¹ r`) with a line
  search. Minimum norm means under-defined geometry moves as little as possible, so
  adding a dimension never sends unrelated geometry flying.
- **Drag:** the drag vector is projected onto the null space of the Jacobian and then
  re-solved, in several sub-steps. Constrained geometry slides along whatever freedom
  it has left (a fixed-length line swings around its anchor).
- **Analysis:** the row-normalised Jacobian is reduced to RREF, processing equations in
  creation order. Rows that vanish are redundant, so the newest conflicting relation is
  the one flagged. A parameter is *determined* when it is a pivot column whose RREF row
  has no free-column components. This gives per-point/per-entity black vs blue
  colouring, the DOF count and over-defined detection.
- **Native port:** `crates/oc-sketch` (Rust; WebAssembly binding in `src/sketch/wasmSolver.ts`
  with the same API) runs the same algorithm with exact (dual-number) Jacobians, per
  independent component, on sparse factorisations. Not used by the app yet (OVERHAUL_PLAN
  E2, switched over in F2).

### Profiles → faces
`extractProfiles` builds a half-edge graph of non-construction lines/arcs (circles are
loops on their own), prunes dangling chains, walks faces with angular ordering, keeps
the outer boundary of each connected component and nests boundaries even-odd
(outer → hole → island …). The worker turns each region into an OCCT face
(`makeFace` + `addHolesInFace` with ShapeFix orientation), orients it along the
extrusion direction, and builds prisms/revolutions.

### Topological references
Features that reference model topology (sketch on face, fillet edges) store a
geometric **signature** (surface/curve type, centre, normal, endpoints, size). After a
rebuild the worker re-finds the best match. This is robust for typical parametric edits.
Sketches refer to model vertices and edges the same way (`sketch/refs.ts`): each
reference owns fixed sketch geometry (flagged `ext`) that ordinary relations and
dimensions attach to. During the rebuild the engine re-finds the reference (a vertex as
the common end of its edges), moves that geometry and re-solves the sketch before later
features use it; the re-solved sketch is sent back and stored in the document.
This app still works that way. The native engine replaces it with persistent names
(next section); the document schema (version 2) already has room for them: an optional
`name` beside each signature, which this engine ignores (`src/core/migrate.ts` reads
version 1 and 2 files).

### Persistent names (crates/oc-naming, used by the native app)
- A reference must survive edits to the features before it. Face indices change with
  every rebuild and positions change with the model; what stays is where a face *came
  from*. A face's **name** is its set of **tags**, `"<featureId>/<role>[/<key>]"`:
  `f2/side/l3` (swept from sketch entity `l3` by feature `f2`), `f2/end/<loopKey>` (cap of
  a profile loop), `f5/fillet/<edgeKey>` (made from an edge), `f5/blend/<key>` (a face fillet
  or Face Face chamfer, from the faces on both sides), `f5/round/<key>` (a full round, from
  the center faces), `f7/i3/f4/side/l1`
  (instance 3 of pattern `f7`). Splitting a face keeps its tags on every piece; merging
  faces unions them. An **edge** is named by the two faces it lies between, a **vertex** by
  the faces around it. Keys are a fixed FNV-1a 64 hash of names or entity ids, never of
  indices, so names are the same on every run and with any thread count.
- **Propagation** (`oc_naming::track`): every kernel operation returns its history, and
  `oc-graph` calls the kernel only through `ops.rs`, which names the result at once: birth
  tags from the feature (profile segments, caps) or from the edge, vertex or face that
  generated the face; otherwise the tags of the input faces history maps to it; otherwise
  those of an input face on the same surface; otherwise `<fid>/new/<rank>`, a history gap
  (none in the corpus). An imported body has no history: `<fid>/import/<rank>`, ranked by
  geometry.
- **Resolution** (`oc_naming::resolve`, `oc-graph` `resolve.rs`): a stored reference is a
  name plus a geometric signature. Live entities sharing a tag with the name are the
  candidates; one is the answer, several (a split) are told apart by signature. With none,
  the one face of the same feature and role stands in if there is exactly one (the end cap
  of an extrusion whose profile was redrawn), and the reference is renamed; it must be
  within 25 % of its size of where it was (G1c), except caps of a feature that had a single
  region, which stand in wherever they are (G1d: SOLIDWORKS names caps by feature; G1e: the
  region count travels with the stored name as `#<n>` on the cap tag, `Tag::regions`, and a
  cap stored without one keeps the G1d rule). A stand-in ruled out for having moved is not
  taken back by position. Failing that,
  an entity at the same position (same plane for a planar face, same line for a straight
  edge) is accepted with the warning "re-attached by position"; otherwise the feature
  fails with "Missing reference". Features use only what a reference resolves to on the
  live body, never the stored signature's geometry. The part origin is its own kind of
  reference (`{ kind: "origin" }`), so a vertex reference is always model topology.
- **Legacy documents** (version 1, no names): loading turns a picked origin, which
  version 1 stored as a vertex at (0, 0, 0), into the origin kind. A reference without a
  name is found by signature, as this app does, and the rebuild reports the feature with
  the names written in (`Rebuild::heals`). The caller applies them with `oc_graph::apply_heals` inside
  `oc_doc::History::heal`: no undo step, and the document does not become dirty. The
  regeneration cache already holds the healed features, so the next rebuild is a cache hit.

### Native geometry kernel (crates/oc-kernel, used by the native app)
- `oc_kernel::Kernel` is the interface features and naming will use (OVERHAUL_PLAN E3). It
  names no kernel types: profiles and paths go in as plain curves, bodies come back as an
  opaque handle, and faces/edges/vertices are addressed by index in a deterministic,
  geometric order (`FaceId`, …). A Parasolid implementation must be able to satisfy it.
- Every operation returns the body plus its **history**: for every input face whether it
  was kept, modified, deleted, and which faces each edge, vertex, profile segment and cap
  generated. Persistent naming (E6) is built from it.
- Bodies are not `Send`: a kernel and its bodies stay on one thread. A body moves to another
  kernel instance as a native blob (`export_native` / `import_native`; OCCT `BinTools` with
  a header naming the format and OCCT version): the same entities in the same order and the
  same geometry. The bytes are not canonical (OCCT writes shared locations in memory order),
  so they are not a content hash. Kernels on several threads at once are independent; STEP
  translation, whose settings are process-global, is taken in turns (G3a). A geometry host
  turns OCCT's console messages off (`oc_kernel_occt::quiet_messages`); since G3d its
  standard output goes to `NUL` and the protocol has a pipe of its own, so a message that
  slips through changes nothing.
- Every result is validated (OCCT `BRepCheck_Analyzer` plus a positive volume per solid).
  An invalid result is healed only if healing keeps the face count, volume and area;
  otherwise the operation fails with `InvalidResult`. One tolerance policy
  (`oc_kernel::Tolerances`) holds every tolerance.
- **Mass properties (H1a):** `Kernel::mass_properties` integrates the B-rep exactly (OCCT
  `BRepGProp`, standard Gauss integration: volume, area, centroid and the inertia tensor at
  unit density); `mass_properties_within` is OCCT's adaptive integration with a relative
  error bound, which bounds only the volume's error (plan section 8, 2026-12-24) and is not
  used by the dialog. `oc_kernel::mass` combines them without the kernel: `Inertial` (mass,
  centre, tensor about the centre, `I_xy = −∫xy dm`) placed by a rigid motion (`R I Rᵀ`),
  combined (parallel axis theorem), seen from an output coordinate system (`Frame`),
  overridden; principal moments and axes by a Jacobi eigen-solver (ascending moments, each
  axis with its largest component positive). `products` gives SOLIDWORKS' positive notation.
  `oc_engine::mass` answers `engine_mass_props` and `asm_mass` with them (kg, mm, kg·mm²):
  densities (the material's, sent by name from the webview's library; else the
  document's `material.density`; else 1000 kg/m³), the document's `MassOverride`
  (`oc_doc`, part and assembly documents: canonical values plus what the dialog showed),
  Selected items and Include hidden for assemblies. The webview's `src/app/massProps.ts`
  turns the reply into the dialog's text (units, decimals, notation) and the Override
  dialog's entries into the canonical override (`src/ui/MassPropsDialog.tsx`,
  `MassPropsOptions.tsx`).
- **Measure (H1b):** `oc_engine::measure` answers `engine_measure` and `asm_measure`. Each
  item (`MeasureRef`: a face, edge or vertex of the part by its signature, one of an
  occurrence, a plane, axis or coordinate system, an entity of a sketch with the part of the
  sketch that defines it, or a point snapped on any of them) becomes a located entity: an
  exact body (sketch entities by `Kernel::curve`) or an unbounded plane or line (for a
  kernel distance, a `planar_face` or line large enough to hold the nearest point), placed in the world for an assembly. From there parts and
  assemblies are one path: values of each item, the pair (closed forms between centres,
  parallel circles and cylinders, else `Kernel::distance`), projection and totals, in mm and
  rad. The webview keeps the tool in `App.measure` (`src/app/measureTool.ts`): it turns the
  selection into references, asks again when the selection, an option or the model changes
  (one request at a time), and keeps the session's history; `src/app/measure.ts` makes the
  text (units, precision), `src/ui/MeasureDialog.tsx` shows it, `src/render/measureOverlay.ts`
  draws the callouts on the 2D overlay. The Electron app's frozen engine gives only a minimum
  distance: its client builds the same reply from the entities' signatures (`legacyReply`).
- **Blends and shells beyond OCCT's own (M5).** OCCT rounds and chamfers edges, and offsets a
  solid; the rest is built from those and from booleans with exact cutters, and checked:
  - `blend_faces` (face fillet, Face Face chamfer; `cpp/blend.cpp`): finds the narrowest chain
    of faces between the two sets, removes it (defeaturing) so the sets meet in edges, and
    fillets or chamfers those.
  - `full_round` (`cpp/round.cpp`): the cylinder or torus tangent to the three sets cuts the
    centre away (or fills up to it). `chamfer_vertex`: a half-space cut. `ChamferSize::OffsetFace`:
    OCCT's two-distance chamfer, with the distances measured from where the offset faces meet.
  - `shell` (`cpp/shell.cpp`): OCCT's thick solid, its walls meeting in sharp edges. Where the
    offset faces of an edge move apart OCCT extends them (the Intersection join); where that
    fails (most curved edges) the closed offset is built rounded, the rounding removed again
    and the openings cut through it. With no face to remove, the closed offset and the part
    are the two sides of the result. Where
    a wall is as thick as a fillet's radius the fillet is removed on the inside; where the
    opening runs into fillets, a closed offset plus the opening's prism is cut out. The walls
    are measured, and must face the right way, before the result is accepted.
  - A request outside what these cover is `KernelError::Refused` with a sentence for the user,
    which becomes the feature's error. `src/law.rs` gives OCCT a radius law with control points
    that does not overshoot them.
- `crates/oc-kernel-occt` implements it on OCCT 8.0.1 through a `cxx` bridge
  (`src/ffi.rs`) and a C++ shim (`cpp/`); OCCT is linked from the install named by
  `OCCT_DIR` (`build-occt.cmd`/`.sh`), statically for tests, shared for shipping
  (`docs/THIRD_PARTY.md`).

### Display meshes (crates/oc-mesh, used by the native app)
- `oc_mesh::build` meshes a body through the kernel at the Image Quality (the current
  viewer's formula, `Tolerances::display_mesh`) and at up to three coarser levels of
  detail (4× the chordal deviation each; a level is kept only if it has at most 3/5 of
  the previous level's triangles). The size in that formula is the union of the faces'
  boxes (`display_box`), not the exact box, which is slow on many fillets. OCCT meshes
  edges, then faces, in parallel, planar faces with Delabella (Watson's time explodes on a
  face with hundreds of holes) and the rest with Watson; if Delabella leaves a face empty
  the whole body is meshed again with Watson. `oc-mesh` packs faces and edges in parallel
  (rayon) into the renderer's buffers.
- Per level: a 20-byte vertex (`f32` position relative to the body's `f64` origin,
  octahedral `snorm16` normal, `u32` face index), a `u16` or `u32` triangle index buffer,
  and 32-byte edge segments (start, edge index, end) for screen-space wide lines; plus
  per-face vertex/index ranges and per-edge segment ranges for picking and highlighting.
  Seam and degenerate edges have no segments; vertices on full circles are flagged
  hidden. `RenderMesh::select_lod` picks a level from the screen size of a millimetre.
- Faces sharing an edge use bit-identical boundary points, the edge's polyline, so the
  mesh is closed without welding tolerances. Normals are the exact surface normals.
  Meshes depend only on the body and the options (the kernel discards OCCT's stored
  triangulations before and after meshing), so the bytes are the same run after run and
  with any thread count. `RenderMesh::to_bytes` is the blob the geometry host hands over.

### Native renderer (crates/oc-render, used by the native app)
- wgpu on D3D12, Vulkan or Metal. It draws a `Scene`, a plain description the app rebuilds
  from its state (display style, bodies by uploaded `MeshId`, planes, axes, points,
  coordinate systems, inactive sketches as world segments, origin, section plane, hover and
  selection), through a `Camera` that ports `camera.ts` in `f64`. Document-dependent
  visibility (which planes are shown, which sketches are consumed) stays with the caller.
- `oc-mesh` buffers are uploaded as they are into one geometry pool (`pool.rs`: shared
  vertex, 32-bit index, edge segment, segment distance and model vertex buffers; holes left
  by removed meshes are reclaimed by compaction). The 20-byte vertex feeds the face
  pipeline directly, edge segments are read from a storage buffer and expanded to
  screen-space quads. Adding the same mesh `Arc` again shares its upload (an assembly
  rebuilt with unchanged parts hands out new handles for the same meshes).
- GPU-driven drawing (G2, `gpu_scene.rs`, `cull.rs`, `draw.rs`): every body is an object in
  one storage buffer (placement relative to the camera target, colours, flags, the draw
  kinds it joins). Part bodies are grouped by mesh into draw slots, one per level of
  detail. Compute passes test each instance's placed box against the frustum, the section
  plane and a depth pyramid (Hi-Z), choose its level of detail, and write one list per draw
  kind and slot, in scene order, plus the instance counts of indirect draws; each pass then
  draws every slot with one `multi_draw_*_indirect`. Occlusion culling is two-phase: the
  large on-screen instances visible last frame are drawn into the depth buffer first, the
  pyramid is built from it, and only instances whose whole box is behind it are left out,
  so the image is the one without culling (tested by pixel in every display style). Hidden
  edges (HLV) and the section cap's stencil parity are culled by the frustum only; picks by
  the pick window's frustum. Previews and highlight volumes are drawn one by one.
  `Renderer::set_culling` turns parts off (one draw per body, as before G2, when the device
  lacks `INDIRECT_FIRST_INSTANCE`).
- Level of detail per body (`BodyItem::lod`): `Finest`, a fixed `Level`, or `Auto`, the
  coarsest level whose chordal deviation is under a number of pixels at the instance's
  nearest point. Picks run the same rule with the same camera, so they find what is drawn
  (`tests/lod.rs`). The app draws `Finest` at rest and `Auto` while the view moves (G2b).
- Face and edge highlights are one `u32` state per face and per edge, only for the bodies
  that have any, in one small storage buffer, so hover changes rewrite a few bytes.
- Positions reach the GPU relative to the camera target (`f64` subtraction first); depth is
  reversed into `Depth32FloatStencil8` (or 24-bit with stencil where that is missing), with
  the near and far planes fitted to the scene. Faces carry a depth bias so their edges win.
- Picking renders a 13×13 logical-pixel `Rg32Uint` ID window (kind and body slot, entity
  index) through a cropped projection and applies the current priority rules
  (`oc_render::pick`); `pick` waits, `pick_async` is polled on a later frame for hover.
  Select Other, the rotate-about point and Hole Wizard positions use a CPU ray cast over
  level 0 (`raycast_faces`); box selection projects level-0 edge segments (`box_edges`) of
  the bodies whose screen box meets the selection box.
- The 3D View Selector cube (`selector.rs`, a port of `viewSelector.ts`) is screen-space
  overlay geometry drawn over the model; its facets are picked on the CPU.
- Plain lines (edges, hidden edges, sketches, axes) are `Options::line_width` device px,
  1.5 by default (the weight of the Electron app's WebGL lines).
- The 2D canvas overlay (sketch editor, dimensions, measure, box, tooltips, view name)
  stays in the webview over the viewport (F2); the origin marker and the triad, drawn on
  that canvas today, are drawn by the renderer. Plane names arrive as images.

### Rebuild pipeline
- The worker keeps a cache keyed by a running hash of every feature's JSON. Editing
  feature *n* recomputes only *n…end*. Previews reuse the cache and are never stored.
- The client coalesces requests: while one rebuild runs, only the newest pending one
  is kept.
- Feature failures don't abort the rebuild. The failing feature reports an error, its
  input passes through unchanged, and later features continue.
- Every body a committed feature produces is checked with OCCT's `BRepCheck_Analyzer`
  (`checkResult` in `engine.ts`). OCCT occasionally returns an invalid solid without
  raising an error; such a feature fails instead, so a broken body never reaches later
  features, the screen or an export. There is no automatic repair: `ShapeFix_Solid`
  turned one such result into a valid-looking but wrong part. Previews are not checked
  (they must stay fast while dragging); the feature is checked when committed.

### Rendering and picking
- Rendering is on demand (dirty flag). An idle window does no GPU work.
- Body: one indexed mesh with per-vertex colour (face highlight = colour write to that
  face's vertex range, no material swaps). Edges: one `LineSegments`; highlighted
  edges are drawn on top as fat `LineSegments2`.
- Picking: a separate pick scene encodes `type<<20 | index` as colour. On hover only a
  13×13 px window around the cursor is rendered (`setViewOffset`) and read back.
  Priority vertex → edge → sketch → face → plane gives SOLIDWORKS-like pick tolerance
  and respects occlusion.
- Seam edges of periodic faces (cylinder seams) are hidden, as in Parasolid-based SOLIDWORKS.
- Lights are attached to the camera (SOLIDWORKS default lighting behaviour).

### Desktop
Electron 33 loads the built app from a privileged `app://` scheme with COOP/COEP headers,
so module workers, WebAssembly and SharedArrayBuffer behave as on the web. GPU switches
force the high-performance adapter and ignore the GPU blocklist. `npm run desktop`
builds and launches. `electron . --smoke=out.png` runs an end-to-end smoke test.

### Native desktop app (crates/oc-app, OVERHAUL_PLAN F2; the shipped Windows app since F3, 0.5.0)
- A Tauri 2 window whose client area is a wgpu swapchain (D3D12 on Windows; `OC_BACKEND`
  overrides) with the same React UI in a transparent WebView2 on top (P2). The UI detects
  the app (`src/native/tauri.ts`) and switches three things:
  - **Kernel:** `App.kernel` is `NativeKernelClient` (`src/native/engine.ts`) instead of the
    WebAssembly worker. The same requests (rebuild with preview, export, mass properties,
    measure, Convert Entities, clear cache) go over Tauri IPC to the engine thread, which
    owns OCCT 8 (`oc-kernel-occt`) and the `oc-graph` regenerator. A rebuild reply is binary
    (`pack.rs`: JSON header plus typed arrays): the `BodyMesh` the UI uses for picking,
    snapping and references is level 0 of the `oc-mesh` display mesh, with each face's and
    edge's signature and persistent name, vertex names, and the vertices SOLIDWORKS does not
    have (closed edges) marked hidden. The reply also carries heals (legacy references found
    by signature, written back by `App.applyHeals` without an undo step) and the references
    of failing features that no longer resolve (`missing`, shown as "Missing").
  - **Viewport:** `Viewport` keeps navigation and the 2D overlay in the webview, but makes
    no three.js scene and no WebGL context: the model and the View Selector are drawn, and
    picks answered, by `oc-render` (F2b). `NativeView`
    (`src/native/view.ts`) sends a scene description (bodies by mesh handle, planes with
    their name images, axes, points, coordinate systems, sketches, origin, section,
    hover/selection, display options), the camera (target, orientation, height,
    projection: the same fields as `oc_render::Camera`) and the graphics area's rectangle.
    A frame whose bodies equal the previous frame's sends `bodies: null` and the render
    thread keeps the previous list (G2: a 10 000-component assembly's bodies are 1.4 MB of
    JSON per frame otherwise).
    Frames also say whether the view is moving (`moving`: a navigation drag that has moved
    and is held, a view transition, or 200 ms after a wheel step or arrow key; `ViewMotion`
    in `src/native/motion.ts`) and carry Options > Performance > Level of detail (`lod`, 0
    to 20; 0 when it does not apply: a single-body part). While moving, `SceneDto::to`
    gives part bodies `LodChoice::Auto` (`moving_lod`: 0.5 to 16 px); the webview sends one
    more frame when the motion ends, at rest, so no coarse image stays on screen (G2b).
    `view_stats` reports the levels the last frame drew (native scripts).
    The render thread (`view.rs`, its frame logic in `oc-view`'s `View` since W1c) draws the
    newest frame with `oc-render` into a texture the size of the graphics area and copies it into the swapchain at that position. Meshes go
    from the engine to the renderer through a shared store by handle; the renderer drops
    handles the UI no longer holds. Plane names are rasterised in the webview (today's
    font) and uploaded once as images.
  - **Picking:** frames are numbered; `view_pick` asks the render thread (`oc-view`'s `pick.rs`) what
    is under a point with the scene of the newest frame sent (it waits for that frame if
    the pick overtook it on the IPC) and answers with the frame it used, so plane and
    feature indices map back through that frame's lists. Hover uses `pick_async` and is
    answered when the GPU is done; clicks wait. A pick can add the faces along the ray
    (first: rotate-about point, Hole Wizard; all: Select Other) or try the View Selector's
    facets first; `view_box` is box selection. Since `pick()` is synchronous at a dozen
    call sites (the sketch editor's snaps among them), pointer events go through a queue
    (`Viewport.dispatch`): each waits for the pick at its position, then the unchanged
    handler runs and `pick()` returns that answer. Events keep their order; consecutive
    moves are coalesced; navigation drags make no picks.
  - **Sketch solver:** `setSketchSystemFactory` selects `WasmSketchSystem` (`oc-sketch`
    compiled to WebAssembly) for every solve in the app.
- `cargo run -p oc-app` loads the Vite dev server; `--features custom-protocol` embeds the
  built UI (`npm run native`). `opencad --smoke[=out.png]`, `--script=<file.js>` and
  `--corpus` run end-to-end checks through `window.opencad` (`smoke.rs`); `--corpus` opens
  every corpus part and compares the final body with the oracle.
  - A check run uses a WebView2 profile of its own (`checks` in the app's local data
    folder) and clears the stored options on its first page load, so it starts from the
    defaults and leaves the owner's options alone. Its scenario starts once the viewport
    answers (the renderer compiles its shaders first: about 1.4 s, many seconds on a loaded
    machine).
  - **WebView2 processes (`webview_watch.rs`, every run).** The app watches WebView2's
    `ProcessFailed`. The browser process exiting (third-party hooks injected into every
    process can crash it in its first seconds: RivaTuner Statistics Server's
    `RTSSHooks64.dll`, section 8) leaves a transparent window with no UI and a dead page; the
    app starts itself again with the same arguments, at most twice in a row
    (`OC_WEBVIEW_RELAUNCHES`), then gives up with exit code 4. A check run hides its window,
    waits for the new run and exits with its code. A page's renderer exiting reloads the
    page. Crash dumps are in `<data folder>/EBWebView/Crashpad/reports`.
  - **Stuck-state dump.** A run with no report within `OC_SMOKE_TIMEOUT` seconds (600)
    exits with code 2 and `SMOKE {"exception": "no report within ...", "stuck": {...}}`,
    with both screenshots. `stuck.native` (`diag.rs`) has the commands the webview waits
    for and their ages, the engine's job, the render thread's phase and frames drawn, and
    the run's events (page loads, `app_ready`, the script's evaluation). `stuck.webview`
    (`smoke::DUMP`, evaluated in the page; "no answer within 15 s" means the page's
    JavaScript is not running) has the scenario's position (`script.at`, the stack of its
    last `wait`; the scenario's line is the `<anonymous>:N` line less `script.lineOffset`),
    a timer heartbeat, the app's pending invokes (`src/native/tauri.ts`), the app and
    viewport state, and the page's console errors and visibility changes from its start
    (`early`). A viewport query that times out names the render thread's phase.
- **Packaging (F3).** Release builds are GUI-subsystem programs (no console window); with
  `--smoke` they attach to the console they were started from and also write the
  `SMOKE {...}` line to `<screenshot>.log`. `npm run dist:native:win`
  (`scripts/dist-native.mjs`) builds the per-user NSIS installer with the Tauri CLI
  (`tauri build --no-bundle`, then `tauri bundle`) against a **shared** OCCT 8.0.1, in its
  own cargo target directory (`target/dist/cargo`). The embedded UI leaves out the
  TypeScript engine's OCCT WebAssembly. Next to `opencad.exe` it installs the OCCT DLLs the
  program imports (followed through their own imports, `scripts/native-pe.mjs`), the Visual
  C++ runtime DLLs (app-local), OCCT's licence texts and `THIRD_PARTY_NOTICES.txt`
  (`scripts/third-party-notices.mjs`, from the dependency graph).
  `npm run test:native:install` installs it into a temporary folder, runs `--smoke`,
  `--corpus` and the picking script on the installed program with a PATH holding only
  Windows' folders, and uninstalls.

### Assemblies (crates/oc-mate, crates/oc-asm; native app only, OVERHAUL_PLAN G1a–G1d)
- **Document** (`oc_doc::AssemblyDocument`, its own schema version line): components (a
  part or sub-assembly file, by path relative to the assembly plus the last absolute path),
  instances (an occurrence of a component with a placement, fixed or floating: SOLIDWORKS'
  (f)/(-) belong to occurrences) and mates. A mate reference is an occurrence path plus an
  entity: a face or edge by persistent name and signature (section "Persistent names"), a
  vertex, a standard or reference plane, axis or point, the origin, or the whole component
  (Lock). Each also stores its analytic geometry in part coordinates, which a lightweight
  build solves with.
- **File** (`.ocasm`, `oc_doc::container`): a zip with `document.json` (authoritative) and
  `cache/manifest.json` plus `cache/mesh/<hash>.ocm` (each distinct part's display mesh, by
  content hash of its canonical document, the image quality and a cache version) and, since
  G3c, `cache/brep/<hash>.ocb` (its body: the kernel's native blob, the faces' persistent
  names, the reference geometry and the feature errors). Written deterministically except the
  native blobs, which OCCT does not write canonically (owner decision 2026-11-20: saves may
  differ there); any zip tool reads it. Caches can always be deleted.
- **Building** (`oc_asm::Assembler`, on the engine thread, sharing the part regenerator):
  every component file is found (relative path, then absolute, then the assembly's folder,
  then search folders) and read; each distinct part is regenerated once by `oc-graph` and
  meshed once by `oc-mesh`, or, when its hash matches the cache, shown from the cached mesh
  without regenerating (lightweight; picking its geometry resolves it). The caches are
  trusted only from the engine build that wrote them (G3d): the manifest names it (the app's
  version and `Kernel::identity`, the kernel's name and version), and `set_cache` ignores
  caches of another build or of files saved before they named it, whose parts then
  regenerate. A resolved build of a freshly opened file reads each part's B-rep cache instead
  of regenerating it. **Parallel parts
  (G3a, `oc_asm::parallel`):** a build first reads every component (sub-assemblies too)
  without regenerating, to list the parts that need it; two or more are regenerated at once
  on worker threads, each with its own kernel and regenerator (a part's own feature chain
  stays serial), which return plain data: the body as the kernel's native blob
  (`Kernel::export_native`, OCCT `BinTools`) with its persistent names, the reference
  geometry, the errors and the display mesh. The engine thread reads each body back
  (`import_native`); entities, order and geometry are the same as if it had regenerated the
  part itself (tested). One part alone is regenerated on the engine thread, where its results
  stay in the regeneration cache that part windows share. Lightweight parts that evaluation
  needs are resolved the same way (`resolve_many`). Unchanged part files are neither parsed
  nor hashed again (memoised by their bytes).
- **Geometry hosts (G3b, `crates/oc-host`; plan section 1 "Kernel isolation"):** in the app
  the workers are processes: the app started again with `--geometry-host` (`oc_host::serve`),
  so the installer ships nothing new. A host reads jobs (the part document, Image Quality and
  naming rules) as binary frames on its standard input and answers (`oc_host::proto`) with
  the same plain data the worker threads return. On Windows (G3d, `oc_host::win`) it answers
  on an anonymous pipe made for it: the app duplicates the write end into the host and names
  it in the first frame, and the host's standard output goes to `NUL`, so nothing printed
  can break the protocol and no host holds another's pipe; every host is in a job object
  that kills on close, so hosts end with the app even when it is killed. Elsewhere the
  replies use standard output. Parts regenerate on half the logical processors by default
  (`oc_asm::parallel::default_workers`, G3d), threads or hosts. `oc_host::Pool` (an
  `oc_asm::parallel::Runner`) runs one part per host at a time, starts the hosts when an
  assembly whose parts are not all cached is opened (or at the first batch) and keeps them
  until they have been unused for 5 minutes (the engine thread checks every 30 s while idle).
  A host that crashes, exits, breaks the protocol or does not answer within the timeout
  (10 minutes) is killed and started again; only its part fails, with an error on the part
  ("The geometry kernel stopped while rebuilding this part. ..."), and that part is not
  regenerated in the app's own process, where the same crash would end the app. If no host
  can be started, the parts are regenerated in the app as before. One changed part (the usual
  edit), part documents and everything else the engine does still run on the engine thread in
  the app's process. `OC_GEOMETRY_HOSTS=0` uses threads instead (G3a), `OC_PART_WORKERS=1`
  neither. Mate references
  are found on regenerated parts by persistent name; one that no longer resolves is
  Missing; one found under a new name or with new geometry is written back without an undo
  step (as legacy feature references are). Instances are placements: `oc-render`'s
  `BodyItem::placement` draws one uploaded mesh at many transforms, and picking, ray casts
  and box selection apply it.
- **Out of core (G3c, `oc_asm::outofcore`):** resolving a lightweight part (a pick, Mass
  Properties, Interference Detection, a build after a configuration switch) reads its B-rep
  entry instead of regenerating it, also when its file is missing; an entry that does not
  read (another kernel version) is dropped and the part regenerated. `Assembler::body_budget`
  (the app: 2 GB, `OC_BODY_BUDGET_MB`) bounds the parts' bodies, estimated at 7× their native
  blobs: after each build and resolve the least recently used beyond it are dropped and their
  parts become lightweight again until needed. Display meshes are not evicted (the renderer
  holds them).
- **Mate solver** (`oc-mate`): each floating instance is a rigid body with six parameters,
  a translation and a rotation increment `(1, ω/2)/√(1+|ω|²/4)` on top of its pose, re-based
  after every step, so no angle convention and no gimbal lock exist. Mate equations are
  written once over `Real` (exact dual-number Jacobians); parallel directions are three
  rows `b − s·a` when solving (only the asked alignment is a solution) and the two
  components across `a` for rank analysis. The step, the analysis (RREF in mate order: DOF,
  fully defined bodies, redundant mates) and sparse factorisation are the sketch solver's.
  A mate that cannot be solved with those before it is set aside (mates are added one by
  one when the full solve fails), so the newest conflicting mate is the one reported.
  Since G3c the problem is split into connected groups of floating bodies (bodies joined by
  mates; fixed bodies and the assembly are shared constants) and each group is solved,
  analysed and dragged on its own (`oc_mate::solve`; `solve_together` is the whole-problem
  solver the tests compare with), so time grows with the number of groups, not its square.
- **Evaluate** (`oc_asm::evaluate`, G1c): occurrence bodies at their placements
  (`placed_body`; entities found on them by geometry, since the kernel may renumber a
  transformed body). Interference Detection pre-screens pairs by world bounding boxes and
  computes the exact B-rep common of each candidate pair with its volume; the common
  bodies are drawn with `BodyRole::Highlight`. Measure (`oc_engine::measure`, H1b) places each
  measured entity and then runs the same code as for a part (below). Mass Properties (`oc_engine::mass::assembly`, H1a) integrates each
  distinct part once, applies its density and its own override, places each occurrence's
  `Inertial` and combines the included ones exactly.
  Dragging moves within the null space of the mate Jacobian (an explicit basis from the
  same RREF), rotation weighted as a lever length so a free body translates and a hinged
  one turns. Placing (`oc_asm::place`: Move/Rotate Component by values, rotation and
  constrained drags) puts a body at a pose and solves with it held; if that leaves a mate
  unsolved it solves again with the body free, so the mates take it to the nearest pose
  they allow.
- **UI** (`src/assembly/*`): `App.asm` holds the open assembly; the CommandManager shows
  the Assembly tab, the left pane the assembly FeatureManager, the Mate PropertyManager or
  the Move/Rotate Component PropertyManager (with the tree as the fly-out FeatureManager,
  whose planes and origins can be picked). Graphics-area selections carry the occurrence
  index as `body`. **Build replies** (G3d, `asm::encode_build`, `src/assembly/buildReply.ts`)
  are binary in the packed layout of part rebuilds, and carry only what changed since the
  build the webview holds: each kept reply has a generation, the next request names it
  (`base`), and the engine, which keeps a record of what it sent (`asm::Sent`), sends the
  instances, occurrences and mates that differ, by index (components and parts whole: one
  per file, and every build hands out new mesh handles). Drag and placing replies update
  that record; placements the webview changes on its own (SmartMates, Insert Components'
  preview) make the next reply whole. The FeatureManager draws only the rows in view
  (`AssemblyTree.tsx`, rows laid out as data by `treeRows.ts`) and scrolls a row selected
  elsewhere into view (Options > FeatureManager > Scroll selected item into view). File > Open and Save in the native app use the native file dialog
  (`crates/oc-app/src/dialog.rs`), since assemblies refer to their parts by path.
- **Components edited from the assembly** (G1b, M1): Open Part / Open Assembly opens the
  component's document in a tab whose `parent` is the assembly's; Return to Assembly
  activates that. Unsaved edits travel as `AssemblySession.overrides` (file → document
  text; the open documents share one record, `Documents.memory`): every build and save sends them, and the engine reads them
  before the disk (`asm::Overlay`, a `Store`; a sub-assembly's document is put into its
  container so its caches still apply). Saving the assembly saves them first.
- **SmartMates** (G1d, `src/assembly/smart.ts`): an Alt-drag is an ordinary drag of the
  component (`asm_drag`) with the component drawn transparent and not pickable
  (`oc_render::BodyItem::pickable`), so picks during the drag see what is under it. Over a
  face, edge or vertex of another component the proposed mate (`proposeMate`, the Mate
  PropertyManager's defaults) is solved by a **probe build** (`asm_build` with
  `probe: true`: the engine's last build, which drags and placing use, is not replaced)
  from the drag's placements, and its placements are shown; off the target the drag's are
  shown again. Dropping commits the drag (one undo step) and opens the Mate
  PropertyManager with both references.
- **Edit Part in context** (G1d, `src/assembly/context.ts`): the part's document becomes the
  active one in the assembly's tab (`DocumentState.editing`: the part and its `context`: the
  instance, its occurrence path and placement; `App.asmStack` is derived from it and from
  the tabs' parents). The part is edited in its own
  coordinates; the camera is re-expressed in them on entry and back on return
  (`viewHooks.transformView`), so nothing moves on screen. `NativeView` adds the other
  occurrences as bodies from `CTX_BODY` (placed by `inverse(context) ∘ occurrence`), whose
  picks are selection items with that `body`; the viewport lets only plain selection
  (Sketch) and Convert Entities take them. **In-context references** are kept with the
  part (`PlaneRef` / `SketchRef` kind `external`): the referenced entity as a mate stores
  it (persistent name and signature in its own part's coordinates), where it came from
  (assembly file, its occurrence, this part's occurrence) and its geometry in the part's
  coordinates as last updated. `oc-graph` rebuilds from that stored geometry and reads no
  body for it, so the part rebuilds the same without the assembly. After each assembly
  build, parts flagged `external` in the reply are updated: each entity is re-found by
  name on its occurrence (`asm_ref`, `Assembler::occurrence_entity`), placed relative to
  the part, and the part becomes an unsaved component edit if anything moved, followed by
  another build (at most three rounds).
- **Mate animation** (G1d, `src/assembly/animate.ts`): previewing or adding a mate eases the
  moved instances' drawn placements to the solved ones (lerp and slerp); the build and the
  document are solved at once. `NativeView` sends `pickPlacement` while a body is drawn
  elsewhere, and `oc-app` picks against a scene with those placements
  (`SceneDto::pick_scene`).
- **Display** (G1d): `oc_render::BodyItem::style` draws a body in its own display style
  (Component Display, `oc_doc::Instance::display`; a real Wireframe for Isolate and
  Interference Detection's Non-interfering Components); `Instance::transparent` is Change
  Transparency.
- **Configurations and display states** (G1e; `oc_doc::config`, `src/core/configurations.ts`,
  `src/assembly/configurations.ts`): the document always holds the active configuration's
  values (features, or an assembly's instances and mates), so the regeneration and the UI
  read one plain document. A configuration stores only what is configured: suppression by
  id, values by `"<id>/<path>"` (a dotted path into that feature's or mate's JSON), a part's
  sketch solutions, an assembly's referenced configurations per instance and its linked
  display state; every configured key has an entry in every configuration. Activating one
  captures the active one's entries from the document, writes the target's and re-solves
  the sketches whose dimensions changed (a stored solution that still satisfies them is
  kept, so going back is bit for bit the same document). The part window does this in
  TypeScript (one undo step); `oc_graph::config::configured` does it in Rust for an
  assembly instance that references a non-active configuration of its part
  (`Instance::config`). `oc_asm` builds each (component, configuration) once: a part hash,
  regeneration and mesh per part and configuration, all cached in the container. The
  regenerator keeps each configuration's last results through eviction
  (`Regenerator::pin`, called by `engine_rebuild` with the active configuration). Display
  states hold every instance's look; the active one's looks live in the instances.

### Document tabs (OVERHAUL_PLAN M1; desktop app and browser)
- **A document** is a `DocumentState` (`src/app/documents.ts`). `App`'s document fields
  (`app.doc`, `app.asm`, `app.drw`, `app.selection`, `app.pm`, …; `DocumentFields`) are
  accessors onto the active one: the front tab's, or the part it edits in context. A new
  per-document field goes in `DocumentFields`; a field of the application stays in `App`.
  Measure (`App.measure`) and Mass Properties (`App.massPropsOpen`) belong to the window:
  they stay open and show the document in front. An answer keeps the document it is of, so
  another tab's is never shown; over a drawing they are hidden until H2c.
- **Work that outlives a switch** runs on `app.at(document)` (`app.here`: the one active
  now), a proxy of the app whose document fields are that document's; everything else reads
  and writes the app itself. Sessions hold it as their `app`, so an answer lands in the
  document that asked. On a document not shown, `viewHooks.fit` waits until it is, the other
  view hooks do nothing, and `flash` shows errors only, with the document's name.
- **One version of a file.** `Documents.memory` is path → text of every modified part and
  assembly; it is each assembly's and drawing's `overrides`. A document is put there when it
  is left (`publish`), and leaves on save or discard. Each file's last change has a number
  (`clock`, only for a text that differs); an assembly's build reply lists the files it read
  (`files`), so a tab is out of date when one of them changed after its build, and is
  rebuilt when shown. A document changed from elsewhere (an in-context reference) takes the
  text as an undoable step.
- **Giving an edit up.** A lightweight component's mates use the geometry stored in the
  document, which an edit's heal replaced. A component once built with another part than its
  file's cache has is therefore resolved for the rest of the session (`oc_asm::Cache::strayed`;
  by path for one inside a sub-assembly), and a sub-assembly read from memory entirely
  (`cache::EDITED`).
- **Saving** takes time, and the document can be edited meanwhile: `Documents.saved(file,
  text)` is told what was written and compares, and `afterSave` keeps such edits.
- **Openers.** `loadDocument`, `newDocument`, `importStep`, `openAssembly(session)` and
  `openDrawing(session)` replace the front tab's document unless given `{ tab: true }`;
  `openPath` is what the UI uses: a file already open has its tab shown.
- **Closing**: `Documents.unsavedIn(tabs)` is the list for Save Modified Documents;
  `UiHooks.closeTabs` / `closeWindow` / `saveAll` are the flows (`Shell.tsx`).
- **Engine sessions** (`oc-engine/src/engine.rs`): `asm_*` requests name a `session`
  (`AssemblySession.engine`); the engine keeps each one's `Assembler` cache, last build and
  record of what it sent. Parts' regeneration results are pinned under
  `<document>/<configuration>`, and the webview's rebuild queue is per document
  (`NativeKernelClient`). `engine_close` lets go of a closed document's.
- **Meshes.** A frame's `retain` lists every open document's, the shown one first and then by
  last use. All stay in main memory; on the GPU the ones not shown stay within 512 MB
  (`BACKGROUND_GPU_BYTES`, `OC_BACKGROUND_GPU_MB`), least recently shown dropped first, and
  are uploaded again when shown.
- **The view** (`Viewport.show`) keeps and restores the camera and display style and takes
  the switcher's picture of the last frame (`view_thumb`; the sheet's canvas for a drawing;
  the three.js canvas in the fallback). The next frame waits for that picture.
- `Documents.record()` is the open documents as plain JSON, for M2 to journal. The front
  tab's camera is current in it only after a switch; M2 should store the live one.

### Drawings (OVERHAUL_PLAN H2; the native engine, desktop app and browser)
- **Hidden lines** (`Kernel::hidden_lines`, `oc-kernel/src/hlr.rs`; `oc-kernel-occt/cpp/hlr.cpp`):
  OCCT's exact `HLRBRep_Algo` on the placed bodies for one view (origin, direction towards the
  viewer, sheet x). Each piece of the result has its class (sharp; smooth = a tangent edge;
  sewn = a seam; outline = a silhouette), visibility, the item and model edge (or, for a
  silhouette, face) it comes from, an exact line or arc in view coordinates where it is one,
  its length and a polyline. OCCT classifies smooth edges only when edge regularity is
  encoded, so each body is copied (topology only: bodies are shared between threads and never
  changed), `BRepLib::EncodeRegularity` runs on the copy, and the copy's edges and faces are
  mapped back to the original indices. `corpus/drawings/hlr.json` holds counts and lengths
  per class for the 17 corpus parts in four views (`cargo test -p oc-graph --test hlr`).
  One call grows with the square of the number of bodies, so an assembly is split (H2b,
  `oc_asm::hlr`): the view plane is cut into tiles, each kernel call computes at most 12
  occurrences with those that may hide them (`Kernel::hidden_lines_of`: `wanted` items, the
  rest only hiding), and worker threads take the calls (one thread in WebAssembly). The
  result does not depend on the number of threads and equals the single call's (tests:
  `crates/oc-asm/tests/hlr.rs`, golden `corpus/drawings/hlr-assemblies.json`; measurements:
  `cargo run --release -p oc-asm --example hlr`).
- **Document** (`oc_doc::DrawingDocument`, `.ocdrw`, its own schema line): models (an
  assembly `Component`), sheets (size, scale, type of projection, format) and views (model
  views with an orientation, projected views with a parent and a side). The engine's
  `drw_open`, `drw_views` and `drw_save` (`oc-engine/src/drawing.rs`) read and write it; a
  model is built as a one-instance assembly by the `Assembler`, so it is found, cached and
  regenerated as a component is, and saved relative to the drawing. The build has a file cache
  of its own (`swap_cache`): the assembly of the engine's session (M1) is not touched. `drw_views` takes the
  views' directions from the UI and answers with one packed reply (`OCR1`): per view the
  pieces' classes, sources, ends, curves and points in model millimetres. A piece's `item`
  indexes the model's `items` (instance paths) in an assembly.
- **View caches** (`oc-engine/src/drawing/cache.rs`, H2b): building a model records the files
  read and the places looked at in vain; the model's key hashes their canonical documents,
  the configuration and the engine build, a view's key adds its direction. Results are kept
  by key in memory (256 MB, least recently used first out) and written into the drawing
  (`cache/hlr/`), so `drw_views` answers without building anything while no file (or unsaved
  edit in `overrides`) changed. The UI sends the key it shows (`have`) and gets `same` back.
  Caches of another engine build are ignored, as an assembly's are.
- **UI** (`src/drawing/*`): `App.drw` holds the open drawing (`DrawingSession`: the document,
  the views' geometry, selection, undo). View directions are computed in the UI
  (`orient.ts`: the standard views and the views projected from them for first and third
  angle). `insert.ts` is the view being placed (Model View, the View Palette, Projected
  View): its pieces come through `DrawingSession.preview` and become the placed view's.
  `SheetView` calls `DrawingSession.refresh` when it appears (its tab comes to the front, M1)
  and when the window gets the focus; Rebuild calls it with `update`. New views are offered
  `DrawingSession.offered`: the drawing's files and the other open documents. Moving a view or changing the scale recomputes nothing: the HLR result is in model
  units and placed by the view's position and scale. `display.ts` turns the sheet into a
  display list (lines, arcs, polylines and text in sheet millimetres, with pens), which
  `SheetView.tsx` draws on a 2D canvas laid over the graphics area (the 3D viewport stays
  under it, unused); print, PDF and DXF (H2e) will come from the same list. Hidden lines are
  in it only where no visible line, and no other hidden one, lies on them (`overlap.ts`:
  lines and arcs as intervals on their common line or circle). The sheet format
  (`sheets.ts`) and Standard 3 View's layout (`layout.ts`) are plain functions with unit tests
  (`drawing.test.ts`). The browser routes `drw_*` to the engine worker like `asm_*`.

### Engine on WebAssembly (OVERHAUL_PLAN W1; the browser build)
- The browser build runs the native engine (plan section 6, "W1 design"; the default since W1f). W1a: the
  engine crates (`oc-doc`, `oc-sketch`, `oc-kernel`, `oc-kernel-occt`, `oc-naming`,
  `oc-mesh`, `oc-graph`, `oc-mate`, `oc-asm`) build for `wasm32-unknown-emscripten` with the
  pinned Emscripten (7.0.1), `cxx` and the C++ shim unchanged, and their tests run in
  WebAssembly under Node (`npm run test:wasm`, `scripts/wasm.mjs`). The renderer will be a
  separate `wasm32-unknown-unknown` module (wgpu's WebGPU backend needs wasm-bindgen).
- OCCT 8.0.1 is built for WebAssembly by `crates/oc-kernel-occt/build-occt-wasm.cmd`
  (static archives). Since W1f the engine links them **statically** (about 1.36× faster and
  half the download of the side module; owner decision, plan section 8 W1a) and ships a
  relink kit (W1f, below). `OC_WASM_LINK=side` instead links one Emscripten **side module**,
  `libocct.so` (`node scripts/wasm.mjs side`), that the engine program (an Emscripten main
  module, `-sMAIN_MODULE=2`) loads at start; both forms pass the same tests, the web build
  refuses the side form.
- Results agree with native ones to the oracle's six figures (the corpus), but not bit for
  bit: musl's `sin`/`cos` round differently from the Windows runtime's in the last place, and
  OCCT's mesher then picks other (equivalent) triangulations. Tests that compare files
  recorded natively compare by value and geometry in WebAssembly (`oc-asm` `tests/corpus.rs`).
- Exceptions are WebAssembly's own (`-fwasm-exceptions` for OCCT, the shim and the link),
  the model Rust's target uses, so `Standard_Failure` still reaches Rust as `Err`.
- No threads: Rust's standard library for this target has no atomics, and threads would need
  SharedArrayBuffer and cross-origin isolation. OCCT's pool and rayon run on the calling
  thread (`rayon` falls back by itself; `oc_asm::parallel::THREADS` is false, so an
  assembler without a `Runner` regenerates parts one by one). Parallelism in the browser
  comes from several workers (W1b, below). Tests about thread counts or processes are
  ignored on this target, with the reason.
- **The engine and geometry hosts as Web Workers (W1b).** `oc-app`'s engine thread is the
  Tauri-free crate `crates/oc-engine` (`engine.rs`, `asm.rs`, `pack.rs`, `bodymesh.rs`; the
  app keeps `engine`/`asm` as re-exports). `oc_engine::request` answers a command by name
  with the webview's arguments, as the Tauri commands do (`oc-app` checks both serve the
  same `COMMANDS`). `crates/oc-web` is one Emscripten program (an ES module, `oc-web.js` +
  `oc_web.wasm`, `node scripts/wasm.mjs web` into `target/web/<side|static>/`) with two
  roles: the **engine worker**'s request entry (`oc_request`) and a **geometry host
  worker**'s part job (`oc_host_job` = `oc_host::serve::answer`, the host process' code).
  Data crosses through two buffers the program owns (`oc_buffer` in, `oc_reply` out).
- `src/web/`: `WebEngine` (`index.ts`) is Tauri's `invoke` in the browser: `engine_*`,
  `asm_*` and the text file commands go to the engine worker (`engine.worker.ts`), `view_*`
  to the render worker (W1c), the window's commands to stand-ins (no native dialogs:
  `app_pick_file` is the app's own dialog over the workspace, W1e). `src/native/tauri.ts` is the one
  seam (`useWebIpc`): with it installed `isNative()` is true and `NativeKernelClient`,
  `NativeView` and the assembly session run unchanged. The web build always installs it
  (W1f); the desktop UI build in a browser (`npm run dev`) with `?engine=native`. Replies are the
  desktop app's: binary ones as transferred `ArrayBuffer`s, errors as their text.
- **Parallel parts on host workers.** The engine worker cannot block on other workers (one
  thread, no shared memory), and `oc_asm`'s `Runner` is called inside a request. So the
  runner (`oc_engine::hosts::Prepared`) **defers**: asked for parts not ready, it records
  them and unwinds the request (`resume_unwind(Deferred)`) before anything changed (the
  assembler calls its runner after its planning pass, `resolve_many` before resolving);
  the engine drops the job without clearing caches. The worker sends the wanted jobs
  (`oc_host::proto` payloads) to its `HostPool` (`hosts.ts`: half the logical processors,
  started on the first batch or when an assembly with parts to regenerate opens, stopped
  after 5 minutes idle), hands the replies over (`oc_prepare`) and runs the request again,
  which then answers exactly as natively. A host worker that traps, aborts or exits
  (WebAssembly `RuntimeError`, Emscripten's abort) closes itself; one that does not answer
  within 600 s is terminated; either way only its part fails, with the native pool's
  messages, and the slot's next part starts a new worker. One changed part (the usual edit)
  regenerates in the engine worker, as natively.
- **Display meshes** leave the engine worker after each request (`oc_take_meshes`,
  `RenderMesh::to_bytes`) to the mesh port `WebEngine` was given (the render worker's, W1c),
  or are dropped: natively the render thread takes them out of the `MeshStore`.
- **Files:** the engine's file system is Emscripten's in memory; the program starts in
  `/work`, the workspace's copy (W1e, below). Paths, `oc_asm::locate`, relative component
  paths and `.ocasm` containers work there as on disk. An engine worker that traps is
  started again (its open assembly and caches are lost, the request that stopped it is
  rejected; `/work` is given to it again from the workspace).
- Checks under Node (`npm run test:web-engine`, `scripts/web-engine.mjs`): the workers
  bundled with Vite's esbuild and run on `worker_threads` behind a small `Worker` shim
  (`scripts/web-worker-shim.mjs`); the scenario is `src/web/check.ts` (round trips, the
  corpus through `NativeKernelClient` against the oracle, the corpus assemblies, every
  corpus part on host workers and in the engine alone, faulty host workers).

### Renderer on WebGPU (OVERHAUL_PLAN W1c; the browser build)
- `oc-render` builds for `wasm32-unknown-unknown` with wgpu's WebGPU backend. The browser's
  GPU is never waited for: on that target the blocking calls (`Renderer::headless`,
  `pick`, `render_image`, `draw_stats`, `View::capture`) are compiled out; the device is
  made with `Renderer::on_adapter` (async), every pick (a click too) goes through
  `pick_async`, and draw counts through `draw_stats_async`. Optional WebGPU features
  (`indirect-first-instance`, `depth32float-stencil8`) are used when the adapter has them;
  without them bodies are drawn one by one and depth is 24-bit (the same image: `tests/web.rs`).
- `oc-view` holds what the desktop app's render thread and the browser's render worker share:
  `SceneDto` and `CameraDto` (the webview's frames), picks and box selections, and `View`
  (meshes synced into the renderer, queries waiting for their frame, the frame drawn into an
  off-screen target). Each caller owns its surface and presents: `oc-app`'s `view.rs` into
  the window's swapchain, `oc-web-render` into an `OffscreenCanvas`.
- `oc-web-render` (wasm-bindgen, `node scripts/web-render.mjs build`, then Binaryen's
  `wasm-opt -O3`; 639 KB, 200 KB with Brotli) runs in a module worker (`src/web/render.worker.ts`) that draws into a canvas
  covering the window under the transparent UI, as the native swapchain lies under the
  webview. `src/web/render.ts` answers `view_frame`, `view_add_label`, `view_pick`,
  `view_box`, `view_stats` and `app_info` with Tauri's shapes, so `NativeView` runs
  unchanged. Meshes come from the engine worker on a `MessageChannel` port
  (`RenderMesh::to_bytes`, transferred buffers) under the engine's handles; a frame that
  names a mesh still on its way is drawn again when it arrives (the two channels are not
  ordered). The worker ticks the module after its messages and again while the GPU owes
  answers, which WebGPU resolves from the event loop.
- Without usable WebGPU, `startViewport` reports the three.js fallback (W1f, below).
- `node scripts/web-render.mjs smoke` (`npm run web:render-smoke`) opens the harness
  (`src/web/harness/render.html`, served by Vite) in headless Edge or Chrome over the DevTools
  protocol: frames, picks, box selection, draw counts, a late mesh and 10 000 instances on the
  real GPU, then a run without `navigator.gpu` for the fallback; `SMOKE {...}` and
  `web-render-smoke*.png`. The app's own scenarios in the browser: below (W1d).

### The page on the native engine and the browser checks (OVERHAUL_PLAN W1d)
- The page (`src/main.tsx`, `src/web/page.ts`; `?engine=native` before W1f): the render worker starts first on a
  canvas covering the window under the transparent UI (`html.native`, as in the desktop
  app), then the engine worker, given the render worker's mesh port, so display meshes go
  from one worker to the other (`{t: "mesh", handle, bytes}`, `RenderMesh::to_bytes`,
  transferred) without the UI thread. `invoke` (the seam) sends `view_*` and `app_info` to
  `WebRenderClient.command`, everything else of the engine to the engine worker.
  `window.opencadWeb` says what the page runs on (`viewport.kind`: `webgpu`, or `three`
  with the reason) and `window.opencadInvoke` is `invoke` in both apps, for scripts.
  Without usable WebGPU the page keeps the native engine and draws with three.js (W1f, below).
- `scripts/web-check.mjs` (`npm run web:smoke`, `web:corpus`, `web:picking`, `web:engine`;
  `script --script=<file>`) runs the desktop app's check scenarios in headless Edge or
  Chrome: it builds the engine program (`scripts/wasm.mjs web`, either OCCT form), the
  renderer module and the web build with the checks' page (`src/web/harness/check.html`)
  into `target/web-check/dist`, serves them with `vite preview` (the engine program at
  `engine/`, the renderer at `web-render/`), and drives the page over the DevTools protocol
  with Node's own WebSocket (`scripts/browser.mjs`, shared with `web-render.mjs`). The
  scenarios are the desktop app's files (`crates/oc-app/scripts/smoke.js`, `corpus.js`,
  `picking.js`, any `--script`), wrapped as `smoke.rs` wraps them, in a 1440 × 900 page at
  scale 1 (the desktop window); reports `SMOKE {...}` (also in `<png>.log`) with the page's
  facts (viewport, adapter, engine program, browser, OCCT form) and a screenshot. The corpus
  report is compared with the oracle by `src/web/oracle.ts` (the rules of `check_corpus`).
  `web:smoke` also runs the fallbacks (W1f, below); `web:engine` runs W1b's `src/web/check.ts` in the browser (`WEB {...}`).
- **Headless WebGPU:** `--headless=new` alone gives WebGPU on the real GPU in Edge and
  Chrome 157 on Windows (no flag; `--enable-unsafe-webgpu` changes nothing and turns on APIs
  users lack). Off: `--disable-webgpu` and `--disable-features=WebGPU` do nothing;
  `--disable-gpu` gave SwiftShader's CPU adapter in 157, none in Edge and Chrome 159;
  `--use-angle=swiftshader` leaves `navigator.gpu` without an adapter and WebGL in software;
  `--disable-gpu --disable-software-rasterizer` removes WebGL too (`scripts/browser.mjs`).

### Files, assemblies and configurations in the browser (OVERHAUL_PLAN W1e)
- **The workspace** (`src/web/workspace.ts`) is the browser's disk: a folder of the user's
  (`showDirectoryPicker`, read and write; the handle kept in IndexedDB, its permission asked
  again by a click on the next visit) or the browser's own storage (OPFS, a `workspace`
  folder there, with files imported and a file or a zip downloaded, `zip.ts`). Both are a
  `FileSystemDirectoryHandle`, one code path. It lives in the page (W1b decision 4).
- **The engine's copy.** The engine worker's `/work` gets every folder and every file the
  engine reads (`.ocpart`, `.ocasm`, STEP) before its first request, after each restart, and
  when the workspace changes (`WebEngine` holds requests until the copy is in). The worker
  wraps Emscripten's `FS.close` (a file opened for writing), `FS.rename` and `FS.unlink` to see
  what a request wrote, renamed or removed under `/work` (every write of Rust's `std::fs` goes
  through them); the reply carries those files and `WebEngine` writes them to the workspace
  **before it answers the request**, so a save has saved when it says so, and a write the
  workspace refuses fails the request. Files changed in the folder by another program are
  given to the engine again when the file dialog opens (`Workspace.sync`, by size and date).
- **Open / Save As by path.** `app_pick_file` (the native app's Windows dialog) is answered in
  the browser by `src/ui/FileDialog.tsx` over the workspace, with an engine path
  (`/work/...`), so `Shell`'s native code paths (Open, Save, Save As, Insert Components,
  Export, Save Modified Documents) run unchanged: the desktop app's commands by path, on the
  engine's copy, written back to the workspace. The dialog also holds the browser's own
  commands: Choose Folder…, Reopen <folder>, Use Browser Storage, Import Files…, Import
  Folder…, Download.
- **Assemblies and configurations** needed nothing of their own: `asm_*` requests, deferred
  parts on host workers (W1b), meshes to the render worker (W1d) and files by path are the
  desktop app's. The desktop app's `assembly.js`, `configurations.js`, `lod.js` and `scale.js`
  run in the browser unchanged (`npm run web:assembly` … `web:scale`; `cwd` is `/work`, the
  workspace filled first with the checkout's corpus assemblies or the scale assembly).
  `app_process_stats` answers in the browser with the page's heap and every worker's
  WebAssembly memory (`WebEngine.memory()`; Chromium allows 4 GB per worker).
  `npm run web:files` checks the workspace and the dialog (`src/web/harness/files.js`).

### The web build (OVERHAUL_PLAN W1f)
- `npm run build:web` (`scripts/build-web.mjs`) builds the engine program
  (`scripts/wasm.mjs web`, OCCT linked statically), the renderer (`scripts/web-render.mjs`)
  and `vite build --mode web` into `dist-web/`: `engine/`, `web-render/`, `assets/` and
  `licenses/` (OCCT's licence texts, the notices, the OCCT source archive, the relink kit,
  an index linked from Help > About). `src/main.tsx` checks `import.meta.env.MODE === "web"`:
  the web build always starts the page on the native engine. `vite.config.ts` resolves
  `src/kernel/client|engine|kernel.worker` to an empty module in that mode (Vite emits worker
  bundles before tree-shaking, so a dead import would still ship the worker and replicad's
  WebAssembly); `build-web.mjs` fails if any of it is in `assets/`. The default build
  (`dist/`) keeps the TypeScript engine for the Electron app.
- **Relink kit (LGPL 2.1 section 6(a)).** On emscripten `oc-kernel-occt` links OCCT's
  archives `static:-bundle`, so they stay out of its rlib. The release build captures the
  program's link from rustc (`--print link-args -C save-temps`); `makeKit` copies the object
  files and rlibs it names, writes the command with OCCT's folder and the output as
  placeholders (`link.json`, with the published files' SHA-256) and adds `relink.mjs`,
  `serve.mjs` and `README.txt` (`crates/oc-web/kit/`), zipped deterministically
  (`scripts/zip.mjs`). Relinking against the same OCCT gives the published program byte for
  byte (`npm run web:relink`, which then runs the corpus on it under Node and in the
  browser). The page takes another engine with `?module=<url>` only from localhost, after
  `window.confirm`.
- **Viewports.** WebGPU with a hardware adapter: `oc-render` in the render worker. No
  `navigator.gpu`, no adapter, or a software (fallback) adapter (`webGpuUnusable`,
  `src/web/render.ts`): the frozen three.js viewport inside the page on the native engine's
  level-0 `BodyMesh` (`NativeKernelClient`), parts only; assemblies are greyed with
  `FALLBACK_NOTE` (`assembliesAvailable()` in `src/native/tauri.ts`: the native engine and a
  native view). Neither WebGPU nor WebGL: the page shows `NO_GRAPHICS` where the viewport
  would be; documents still open, regenerate and save. `web:smoke` checks all four (a
  software adapter is imitated by an init script: Edge and Chrome 159 give none headless).
- **Host workers:** half the logical processors (`hosts.ts`), `?hosts=` to change it.
- **Deployment** (`scripts/deploy-web.sh`): `assets/` immutable for a year, the engine,
  renderer and `index.html` revalidated (`no-cache`), `licenses/` for a day.
  `engine/oc_web.wasm` (23 MB) is uploaded Brotli-compressed with `Content-Encoding: br`
  (5.1 MB), because CloudFront compresses nothing over 10 MB.

### Electron app (frozen since F3)
The Electron shell and the TypeScript engine get bug fixes only; new modelling goes into the
Rust crates. They stay buildable (`npm run desktop`, `electron . --smoke`) and the browser
build keeps using the TypeScript engine until W1.

## Modules (extensibility)
The command registry is the seam for modules. A module contributes commands (id,
label, icon, run), CommandManager tabs and PropertyManagers, and (for kernel features) a
feature type plus its worker implementation. Simulation, rendering, CAM and the like
will be separate modules that plug in through the same registry and feature pipeline.

## Performance roadmap
- Multi-threaded OCCT build (`replicad-opencascadejs/multi`) for parallel booleans and
  meshing. The Electron shell already sends the cross-origin-isolation headers it needs.
- Several kernel workers: one for interactive previews, one for full rebuilds and
  exports.
- Native app: done in G2 (GPU culling, indirect draws, Hi-Z, LOD selection; section
  "Native renderer"); coarser levels while the view moves in G2b. The browser build keeps the three.js viewport until W1.
- Sparse Jacobians and graph decomposition in the solver for very large sketches.
