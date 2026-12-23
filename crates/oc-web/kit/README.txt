OpenCAD browser version: relink kit for Open CASCADE Technology
================================================================

OpenCAD's browser version runs its geometry engine as one WebAssembly program, `oc-web.js` and
`oc_web.wasm` (served at engine/ on the site). Open CASCADE Technology (OCCT) 8.0.1 is linked
into that program statically. OCCT is licensed under the GNU Lesser General Public License 2.1
with the Open CASCADE Exception 1.0 (LICENSE_LGPL_21.txt and OCCT_LGPL_EXCEPTION.txt, served
beside this kit). As section 6(a) of that licence provides, this kit lets you link the engine
against a modified version of OCCT and use the result:

  obj/         the engine program's own object files (OpenCAD's code, compiled)
  lib/         the Rust libraries the program was linked from (OpenCAD's crates, their
               dependencies and Rust's standard library, compiled), without OCCT
  link.json    the link command, with OCCT's library folder as {OCCT_LIB} and the output
               folder as {OUT}; also the Emscripten and Rust versions used, and the SHA-256
               of the published program
  relink.mjs   runs that command
  serve.mjs    serves a relinked engine to the browser version from your computer
  build-occt-wasm.cmd
               OpenCAD's own build of OCCT for WebAssembly (Windows; step 1)

OCCT itself is not in this kit. Its source (occt-8.0.1-source.tar.gz) is served beside the kit;
the same archive is attached to each OpenCAD release on GitHub.


1. Build OCCT for WebAssembly

Install emsdk with the Emscripten release named in link.json ("emscripten", 7.0.1 for this
release) and activate it. Build OCCT (modified as you wish) as static archives with that
Emscripten (CMake with Emscripten's toolchain file, BUILD_LIBRARY_TYPE=Static, C++17), the
modules FoundationClasses, ModelingData, ModelingAlgorithms and DataExchange, these compiler
flags for C++ (C: the same without -include mutex):

  -O2 -DNDEBUG -fwasm-exceptions -UOCC_CONVERT_SIGNALS -include mutex

and no threads, no Tcl/Tk, FreeType, FreeImage, OpenGL, TBB, VTK, RapidJSON or Draco.
OpenCAD's own build of it is build-occt-wasm.cmd in this kit (crates/oc-kernel-occt/ in
OpenCAD's source; the two last flags work around build problems of OCCT 8.0.1 with this
Emscripten, see that file). The install's lib folder then holds libTKernel.a and the other libTK*.a archives.


2. Relink the engine

With Node.js 18 or later (emsdk includes one):

  node relink.mjs --occt <your OCCT install> --out relinked --emsdk <your emsdk folder>

This writes relinked/oc-web.js and relinked/oc_web.wasm. Linked against an unmodified OCCT
8.0.1 built as above, the result is the published program byte for byte, and relink.mjs says
so; with your OCCT it differs.


3. Use it

OpenCAD's page loads an engine from your own computer when its address names one:

  node serve.mjs relinked

serves the folder on http://127.0.0.1:8411 and prints the address to open, which is OpenCAD's
address with ?module= naming your oc-web.js. The page asks before it loads an engine from
anywhere but its own site, and accepts only an engine on this computer (localhost).

You may also serve all of OpenCAD's web files yourself with your two files in engine/.


The kit belongs to one release of the browser version (link.json, "version"); use the kit of
the release you are replacing the engine of.
