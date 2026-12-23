// The web build (OVERHAUL_PLAN W1f): the browser version on the native engine, as deployed to
// https://cad.greendealer.co.nz (`npm run deploy:web`).
//
//   node scripts/build-web.mjs [--no-build]      npm run build:web   →  dist-web/
//   npm run preview                                                  serves dist-web/
//
// - the React UI, `vite build --mode web`: the TypeScript engine (src/kernel/*, replicad and
//   its OCCT 7 WebAssembly) is not in it, the page always starts the native engine;
// - engine/: the engine program (`oc-web.js`, `oc_web.wasm`), OCCT linked in statically (owner
//   decision 2026-12-24), built by `node scripts/wasm.mjs web`;
// - web-render/: the renderer module (`oc-render` on WebGPU), `node scripts/web-render.mjs build`;
// - licenses/: OCCT's licence texts, the notices of everything in the build, OCCT's source
//   archive, the relink kit and its instructions (LGPL 2.1 section 6(a)), and a page listing them.
//
// The native app's embedded UI is `npm run build` (dist/), without any of these (W1c decision 1).
// `--no-build` reuses the engine program and the renderer module. OCCT_WASM_DIR and EMSDK_ROOT
// as `scripts/wasm.mjs`; OCCT_SOURCE_ARCHIVE the OCCT 8.0.1 source archive (default
// C:\occt\dl\occt-8.0.1.tar.gz, the one attached to every release).
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildWeb, kitName, webOut } from "./wasm.mjs";
import { build as buildRender } from "./web-render.mjs";
import { WEB_ROOTS, thirdPartyNotices } from "./third-party-notices.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const win = process.platform === "win32";
const occt = process.env.OCCT_WASM_DIR ?? (win ? "C:\\occt\\install-8.0.1-wasm" : `${process.env.HOME}/occt/install-8.0.1-wasm`);
const occtSource = process.env.OCCT_SOURCE_ARCHIVE ?? (win ? "C:\\occt\\dl\\occt-8.0.1.tar.gz" : `${process.env.HOME}/occt/occt-8.0.1.tar.gz`);
export const OCCT_SOURCE_NAME = "occt-8.0.1-source.tar.gz";
const renderDir = join(root, "target", "web-render");
const version = () => JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

/**
 * Builds the web build into `outDir` (default dist-web). `inputs`: more pages for Rollup (the
 * checks' page, `scripts/web-check.mjs`). Returns what went in, with sizes.
 */
export async function buildWebSite({ outDir = join(root, "dist-web"), inputs = {}, noBuild = false } = {}) {
  if (process.env.OC_WASM_LINK === "side") throw new Error("the web build ships OCCT linked in (owner decision 2026-12-24); unset OC_WASM_LINK");
  const engine = noBuild ? webOut(false) : buildWeb();
  if (!engine || !existsSync(join(engine, "oc-web.js"))) throw new Error(`no engine program in ${engine ?? webOut(false)} (node scripts/wasm.mjs web)`);
  const kit = join(engine, `${kitName()}.zip`);
  if (!existsSync(kit)) throw new Error(`no relink kit ${kit} (node scripts/wasm.mjs web)`);
  if (!noBuild) buildRender();
  if (!existsSync(join(renderDir, "oc_web_render.js"))) throw new Error("no renderer module (node scripts/web-render.mjs build)");
  for (const f of [occtSource, licence("LICENSE_LGPL_21.txt"), licence("OCCT_LGPL_EXCEPTION.txt")]) if (!existsSync(f)) throw new Error(`${f} missing`);

  const { build } = await import("vite");
  await build({
    root,
    mode: "web",
    logLevel: "warn",
    build: { outDir, emptyOutDir: true, rollupOptions: { input: { main: join(root, "index.html"), ...inputs } } },
  });

  // The TypeScript engine must not be in it (vite.config.ts, `noTypeScriptEngine`).
  const stray = readdirSync(join(outDir, "assets")).filter((f) => /^(replicad|kernel\.worker)/.test(f));
  if (stray.length) throw new Error(`the TypeScript engine is in the web build: ${stray.join(", ")}`);
  const put = (from, to) => {
    mkdirSync(join(outDir, to, ".."), { recursive: true });
    copyFileSync(from, join(outDir, to));
  };
  for (const f of ["oc-web.js", "oc_web.wasm"]) put(join(engine, f), `engine/${f}`);
  for (const f of ["oc_web_render.js", "oc_web_render_bg.wasm"]) put(join(renderDir, f), `web-render/${f}`);
  put(licence("LICENSE_LGPL_21.txt"), "licenses/LICENSE_LGPL_21.txt");
  put(licence("OCCT_LGPL_EXCEPTION.txt"), "licenses/OCCT_LGPL_EXCEPTION.txt");
  put(occtSource, `licenses/${OCCT_SOURCE_NAME}`);
  put(kit, `licenses/${kitName()}.zip`);
  put(join(root, "crates", "oc-web", "kit", "README.txt"), "licenses/RELINK.txt");
  const notices = thirdPartyNotices({ roots: WEB_ROOTS, product: "OpenCAD (browser version)", version: version(), extra: NOTICES_EXTRA() });
  if (notices.missing.length) throw new Error(`no licence text for: ${notices.missing.join(", ")}`);
  writeFileSync(join(outDir, "licenses", "THIRD_PARTY_NOTICES.txt"), notices.text);
  writeFileSync(join(outDir, "licenses", "index.html"), licensesPage(statSync(occtSource).size, statSync(kit).size));
  const size = (f) => statSync(join(outDir, f)).size;
  const out = { outDir, engine: { "oc-web.js": size("engine/oc-web.js"), "oc_web.wasm": size("engine/oc_web.wasm") }, crates: notices.crates.length, kit: size(`licenses/${kitName()}.zip`) };
  console.error(`build-web: ${outDir}: engine ${(out.engine["oc_web.wasm"] / 1e6).toFixed(1)} MB, notices for ${notices.crates.length} crates, relink kit ${(out.kit / 1e6).toFixed(1)} MB`);
  return out;
}

/** OCCT's licence texts, from the WebAssembly install. */
function licence(name) {
  return join(occt, "share", "doc", "opencascade", name);
}

const NOTICES_EXTRA = () => [
  `Open CASCADE Technology (OCCT) 8.0.1
--------------------------------------
Licence: GNU Lesser General Public License 2.1 with the Open CASCADE Exception 1.0
(LICENSE_LGPL_21.txt and OCCT_LGPL_EXCEPTION.txt in this folder).
OpenCAD uses OCCT unmodified. In the browser version OCCT is linked statically into the
engine program (engine/oc-web.js and engine/oc_web.wasm). As LGPL 2.1 section 6(a) provides,
the engine's object files and its link command are published with each release, so you can
link the engine against a modified OCCT: ${kitName()}.zip in this folder, instructions in
RELINK.txt.
Source: ${OCCT_SOURCE_NAME} in this folder, the upstream archive
https://github.com/Open-Cascade-SAS/OCCT/archive/refs/tags/V8.0.1.tar.gz.
Build configuration: crates/oc-kernel-occt/build-occt-wasm.cmd in OpenCAD's source
(FoundationClasses, ModelingData, ModelingAlgorithms and DataExchange; static archives for
WebAssembly, built with Emscripten 7.0.1).`,
  `Emscripten 7.0.1 runtime
------------------------
The engine program contains Emscripten's JavaScript runtime and libraries compiled into it:
Emscripten (MIT or University of Illinois/NCSA Open Source License), musl libc (MIT),
LLVM's libc++, libc++abi, libunwind and compiler-rt (Apache-2.0 WITH LLVM-exception), and
dlmalloc (CC0 1.0). Source: https://github.com/emscripten-core/emscripten/tree/7.0.1.
The Rust standard library (MIT OR Apache-2.0) is linked into both WebAssembly modules.`,
];

/** licenses/index.html: what the browser version contains and where its sources are. */
function licensesPage(sourceBytes, kitBytes) {
  const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OpenCAD browser version: licences</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#222}code{font-size:90%}li{margin:.3rem 0}</style>
</head>
<body>
<h1>OpenCAD browser version ${version()}: licences</h1>
<p>OpenCAD's geometry engine runs in your browser as a WebAssembly program. It uses
<a href="https://dev.opencascade.org/">Open CASCADE Technology</a> (OCCT) 8.0.1, licensed under
the GNU Lesser General Public License 2.1 with the Open CASCADE Exception 1.0, linked statically
into the engine program. Everything else OpenCAD's browser version contains is listed in the
notices.</p>
<ul>
<li><a href="LICENSE_LGPL_21.txt">LICENSE_LGPL_21.txt</a>: the GNU Lesser General Public License 2.1</li>
<li><a href="OCCT_LGPL_EXCEPTION.txt">OCCT_LGPL_EXCEPTION.txt</a>: the Open CASCADE Exception 1.0</li>
<li><a href="THIRD_PARTY_NOTICES.txt">THIRD_PARTY_NOTICES.txt</a>: every third-party component and its licence</li>
<li><a href="${OCCT_SOURCE_NAME}">${OCCT_SOURCE_NAME}</a> (${mb(sourceBytes)}): OCCT 8.0.1's source code</li>
<li><a href="${kitName()}.zip">${kitName()}.zip</a> (${mb(kitBytes)}): the relink kit, the engine's object files and link command, to link it against a modified OCCT</li>
<li><a href="RELINK.txt">RELINK.txt</a>: how to build OCCT for WebAssembly, relink the engine and use it in this page</li>
</ul>
</body>
</html>
`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await buildWebSite({ noBuild: process.argv.includes("--no-build") }).catch((e) => {
    console.error(e?.stack ?? e);
    process.exitCode = 1;
  });
}
