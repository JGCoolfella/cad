// Relinks OpenCAD's browser engine from this kit against an OCCT of your choice.
//
// OpenCAD's browser version links Open CASCADE Technology (OCCT, LGPL 2.1 with the Open
// CASCADE exception) statically into its engine program, `oc-web.js` and `oc_web.wasm`. This
// kit is what LGPL 2.1 section 6(a) asks for: the engine's own object files (`obj/`), the
// Rust libraries they were linked with (`lib/`), and the link command (`link.json`), so you
// can link the engine against a modified OCCT and use the result in place of the published one.
//
//   node relink.mjs --occt <OCCT install for WebAssembly> [--out <folder>] [--emsdk <emsdk folder>]
//
// Needs: Node.js 18 or later, and the Emscripten release named in link.json (emsdk; Emscripten
// brings its own runtime libraries, as it did for the published build). OCCT must be built for
// WebAssembly as static archives with the same Emscripten and the flags of OpenCAD's
// crates/oc-kernel-occt/build-occt-wasm.cmd (-fwasm-exceptions, no threads); `--occt` names the
// install folder (its `lib` folder holds libTK*.a). See README.txt.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const kit = dirname(fileURLToPath(import.meta.url));
const link = JSON.parse(readFileSync(join(kit, "link.json"), "utf8"));
const argv = process.argv.slice(2);
const opt = (n) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
};
const occtArg = opt("occt");
if (!occtArg) {
  console.error("usage: node relink.mjs --occt <OCCT install for WebAssembly> [--out <folder>] [--emsdk <emsdk folder>]");
  process.exit(2);
}
const occt = resolve(occtArg);
const lib = existsSync(join(occt, "lib", "libTKernel.a")) ? join(occt, "lib") : occt;
if (!existsSync(join(lib, "libTKernel.a"))) {
  console.error(`no libTKernel.a in ${occt} or ${join(occt, "lib")}: build OCCT for WebAssembly first (README.txt)`);
  process.exit(1);
}
const out = resolve(opt("out") ?? "relinked");
const win = process.platform === "win32";
const emsdk = opt("emsdk") ?? process.env.EMSDK;
const empp = emsdk ? join(emsdk, "upstream", "emscripten", win ? "em++.exe" : "em++") : win ? "em++.exe" : "em++";
if (emsdk && !existsSync(empp)) {
  console.error(`no ${empp}: is ${emsdk} an emsdk folder with Emscripten ${link.emscripten} activated?`);
  process.exit(1);
}

const v = spawnSync(empp, ["--version"], { encoding: "utf8", shell: false });
if (v.error) {
  console.error(`cannot run ${empp} (${v.error.message}): install emsdk ${link.emscripten} and pass --emsdk`);
  process.exit(1);
}
const version = /(\d+\.\d+\.\d+)/.exec(v.stdout ?? "")?.[1];
if (version !== link.emscripten) console.warn(`warning: Emscripten ${version ?? "?"}, the published build used ${link.emscripten}`);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const args = link.args.map((a) => a.replaceAll("{OCCT_LIB}", lib).replaceAll("{OUT}", out));
console.log(`linking ${link.program} against OCCT in ${lib} (${link.objects} object files, ${link.libraries} libraries)`);
const t = performance.now();
const r = spawnSync(empp, args, { cwd: kit, stdio: "inherit", shell: false });
if (r.error || r.status !== 0) {
  console.error(`the link failed${r.error ? `: ${r.error.message}` : ""}`);
  process.exit(1);
}
// The link names the program after its crate (`oc_web.js`); OpenCAD serves it as `oc-web.js`.
renameSync(join(out, "oc_web.js"), join(out, "oc-web.js"));
const sha = (f) => createHash("sha256").update(readFileSync(join(out, f))).digest("hex");
const same = Object.entries(link.published).every(([f, h]) => sha(f) === h);
console.log(`${out}: oc-web.js and oc_web.wasm in ${((performance.now() - t) / 1000).toFixed(1)} s`);
console.log(
  same
    ? "identical to the published program (same OCCT and Emscripten as the release)"
    : "differs from the published program (expected with another OCCT); serve oc-web.js and oc_web.wasm in its place (README.txt)",
);
