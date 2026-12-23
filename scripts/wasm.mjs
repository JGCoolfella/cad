// The engine crates on WebAssembly (OVERHAUL_PLAN W1a): runs cargo for the
// `wasm32-unknown-emscripten` target with the pinned Emscripten, and builds OCCT's side module.
//
//   node scripts/wasm.mjs test [cargo test args]   engine crates' tests in WebAssembly, on Node
//   node scripts/wasm.mjs side                     OCCT's side module (lib/libocct.so)
//   node scripts/wasm.mjs cargo <args>             any cargo command with the toolchain set up
//   node scripts/wasm.mjs web [--debug]            the browser's engine program (oc-web, W1b) into
//                                                  target/web/<static|side>/ (OC_WEB_OUT overrides),
//                                                  and with the static form its relink kit (W1f)
//
// Environment: EMSDK_ROOT (default C:\occt\emsdk, Emscripten 7.0.1 activated), OCCT_WASM_DIR
// (default C:\occt\install-8.0.1-wasm, built by crates/oc-kernel-occt/build-occt-wasm.cmd),
// CARGO_TARGET_DIR as usual. OCCT's archives are linked into each program (the form the
// browser ships, owner decision 2026-12-24); OC_WASM_LINK=side links OCCT's side module
// `libocct.so` instead (W1a's dynamic form, to compare).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, delimiter } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zipFolder } from "./zip.mjs";

export const TARGET = "wasm32-unknown-emscripten";
export const EMSCRIPTEN = "7.0.1";
/** The engine crates (W1a): everything the engine thread and the geometry hosts use, no shell. */
export const CRATES = ["oc-doc", "oc-sketch", "oc-kernel", "oc-kernel-occt", "oc-naming", "oc-mesh", "oc-graph", "oc-mate", "oc-asm", "oc-engine"];

const win = process.platform === "win32";
const emsdk = process.env.EMSDK_ROOT ?? (win ? "C:\\occt\\emsdk" : `${process.env.HOME}/emsdk`);
const occt = process.env.OCCT_WASM_DIR ?? (win ? "C:\\occt\\install-8.0.1-wasm" : `${process.env.HOME}/occt/install-8.0.1-wasm`);
const em = join(emsdk, "upstream", "emscripten");
const exe = (n) => join(em, win ? `${n}.exe` : n);

/** Link flags of every engine program (tests, the engine and host workers). */
export function linkFlags({ side, node }) {
  const f = [
    "-fwasm-exceptions", // OCCT and the shim throw; Rust's target uses WebAssembly exceptions
    "-sDEFAULT_TO_CXX", // libc++ for the shim and OCCT
    "-sALLOW_MEMORY_GROWTH=1",
    "-sMAXIMUM_MEMORY=4GB",
    "-sSTACK_SIZE=8MB", // OCCT recurses deeply (booleans, healing); Emscripten's default is 64 KB
  ];
  if (side) f.push("-sMAIN_MODULE=2"); // loads OCCT's side module at start
  if (node) f.push("-sNODERAWFS=1"); // tests read the corpus from the real file system
  return f;
}

/** The OCCT form: `static` (archives linked in; the default and the browser's) or `side`. */
export function form() {
  const f = process.env.OC_WASM_LINK ?? "static";
  if (f !== "static" && f !== "side") throw new Error(`OC_WASM_LINK=${f}: static or side`);
  return f;
}

export function env({ node = true } = {}) {
  if (!existsSync(exe("emcc"))) throw new Error(`no Emscripten under ${emsdk} (install emsdk ${EMSCRIPTEN}: see crates/oc-kernel-occt/build-occt-wasm.cmd)`);
  const side = form() === "side";
  if (side && !existsSync(join(occt, "lib", "libocct.so"))) throw new Error(`OC_WASM_LINK=side, but ${join(occt, "lib")} has no libocct.so (node scripts/wasm.mjs side)`);
  const t = TARGET.toUpperCase().replaceAll("-", "_");
  const u = TARGET.replaceAll("-", "_");
  const paths = [em, join(process.env.USERPROFILE ?? process.env.HOME ?? "", ".cargo", "bin")].filter(Boolean);
  const e = {
    ...process.env,
    PATH: [...paths, process.env.PATH].join(delimiter),
    EMSDK: emsdk.replaceAll("\\", "/"),
    OCCT_DIR: occt,
    // Read by oc-kernel-occt's build script, which must agree with the link flags here.
    OC_WASM_LINK: side ? "side" : "static",
    [`CC_${u}`]: exe("emcc"),
    [`CXX_${u}`]: exe("em++"),
    [`AR_${u}`]: exe("emar"),
    [`CXXFLAGS_${u}`]: "-fwasm-exceptions",
    [`CARGO_TARGET_${t}_LINKER`]: exe("em++"),
    [`CARGO_TARGET_${t}_RUSTFLAGS`]: linkFlags({ side, node }).map((a) => `-Clink-arg=${a}`).join(" "),
    // Puts OCCT's side module next to each program before running it under Node.
    [`CARGO_TARGET_${t}_RUNNER`]: `node ${fileURLToPath(new URL("wasm-runner.mjs", import.meta.url))}`,
  };
  if (side) e.OC_WASM_SIDE = join(occt, "lib", "libocct.so");
  return { env: e, side };
}

function run(cmd, args, e) {
  const r = spawnSync(cmd, args, { stdio: "inherit", env: e, shell: false });
  if (r.error) throw r.error;
  return r.status ?? 1;
}

/**
 * Emscripten writes CommonJS programs (`.js`); the repository's `package.json` says
 * `"type": "module"`, which Node would apply to a target folder inside it.
 */
function commonJsTargetDir() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const dir = join(process.env.CARGO_TARGET_DIR ?? join(root, "target"), TARGET);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{ "type": "commonjs" }\n');
}

function cargo(args, opts) {
  commonJsTargetDir();
  const { env: e, side } = env(opts);
  console.error(`wasm: ${TARGET}, OCCT ${side ? "side module" : "static archives"} from ${occt}`);
  return run("cargo", args, e);
}

const root = fileURLToPath(new URL("..", import.meta.url));

/** Where `web` puts the browser's engine program for one OCCT form. */
export function webOut(side) {
  return process.env.OC_WEB_OUT ?? join(root, "target", "web", side ? "side" : "static");
}

/**
 * Builds `oc-web` (release unless `debug`) and copies the program (`oc-web.js`, an ES module,
 * and `oc_web.wasm`) and, for the side-module form, OCCT's `libocct.so` into `webOut`. With the
 * static form (the browser's) a release build also leaves the relink kit there
 * (`opencad-web-relink-kit-<version>.zip`, [`makeKit`]). Returns the folder, or null when the
 * build failed.
 *
 * The web program carries no debug information: rustc's `--profiling-funcs` (function names,
 * about 2.3 MB) is for development builds, and the kit's libraries are smaller without it.
 */
export function buildWeb({ debug = false } = {}) {
  commonJsTargetDir();
  const { env: e, side } = env({ node: false });
  if (!debug) e.CARGO_PROFILE_RELEASE_DEBUG = "false";
  console.error(`wasm: oc-web, OCCT ${side ? "side module" : "static archives"} from ${occt}`);
  const profile = debug ? "debug" : "release";
  const from = join(process.env.CARGO_TARGET_DIR ?? join(root, "target"), TARGET, profile);
  const kit = !side && !debug;
  // The kit needs the link command and the program's own objects: `--print link-args` prints
  // the command when the program is linked (kept beside it, since a fresh build prints
  // nothing) and `-C save-temps` keeps the objects.
  const args = ["rustc", "--target", TARGET, "-p", "oc-web", "--bin", "oc-web", ...(debug ? [] : ["--release"])];
  if (kit) args.push("--", "--print", "link-args", "-C", "save-temps");
  const r = spawnSync("cargo", args, { stdio: ["ignore", "pipe", "inherit"], env: e, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.error) throw r.error;
  if (r.status !== 0) return null;
  const saved = join(from, "oc-web.link-args.json");
  const line = (r.stdout ?? "").split(/\r?\n/).find((l) => /em\+\+(\.exe)?"/.test(l));
  if (kit && line) writeFileSync(saved, JSON.stringify(parseCommand(line), null, 1));
  const out = webOut(side);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const f of ["oc-web.js", "oc_web.wasm"]) copyFileSync(join(from, f), join(out, f));
  if (side) copyFileSync(e.OC_WASM_SIDE, join(out, "libocct.so"));
  const mb = (f) => (statSync(join(out, f)).size / 1e6).toFixed(1);
  console.error(`wasm: ${out}: oc-web.js ${mb("oc-web.js")} MB, oc_web.wasm ${mb("oc_web.wasm")} MB${side ? `, libocct.so ${mb("libocct.so")} MB` : ""}`);
  if (kit) {
    if (!existsSync(saved)) throw new Error(`no link command for the relink kit (${saved}): touch crates/oc-web/src/main.rs and build again`);
    makeKit(JSON.parse(readFileSync(saved, "utf8")), out);
  }
  return out;
}

/** A command line as rustc prints it (`--print link-args`): each argument quoted. */
export function parseCommand(line) {
  return [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
}

const sha256 = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const version = () => JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
export const kitName = (v = version()) => `opencad-web-relink-kit-${v}`;

/**
 * The relink kit (W1f; LGPL 2.1 section 6(a)): the engine program's object files and the Rust
 * libraries it was linked from, and its link command with OCCT's archives and the output left
 * as placeholders, so a user can link the engine against a modified OCCT. `cmd` is the link
 * command rustc ran (em++ and its arguments); the kit goes to `<out>/<kitName>.zip`, unpacked
 * in `<out>/kit/` for the relink check (`scripts/web-relink.mjs`).
 *
 * Every file the command names is copied, except OCCT's archives (named by `-l TK…` and found
 * through `{OCCT_LIB}`) and Emscripten's own libraries (`-l stdc++`, the runtime em++ adds).
 * Dropped: rustc's `-B` (its own linker shim, unused by em++), the search paths of build
 * scripts (their archives are inside the rlibs) and the output, which becomes `{OUT}`.
 */
export function makeKit(cmd, out) {
  const dir = join(out, "kit");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "obj"), { recursive: true });
  mkdirSync(join(dir, "lib"), { recursive: true });
  const occtLib = join(occt, "lib").toLowerCase();
  const args = [];
  let objects = 0;
  let libraries = 0;
  const rest = cmd.slice(1);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "-L") {
      const p = rest[++i];
      if (p.toLowerCase() === occtLib) args.push("-L", "{OCCT_LIB}");
      continue;
    }
    if (a === "-o") {
      args.push("-o", "{OUT}/oc_web.js");
      i++;
      continue;
    }
    if (a.startsWith("-B")) continue;
    if (/\.(o|rlib|a)$/i.test(a) && existsSync(a)) {
      const obj = /\.o$/i.test(a);
      const name = `${obj ? "obj" : "lib"}/${basename(a)}`;
      if (existsSync(join(dir, name))) throw new Error(`relink kit: two inputs named ${name}`);
      copyFileSync(a, join(dir, name));
      args.push(name);
      if (obj) objects++;
      else libraries++;
      continue;
    }
    if (/[\\/]/.test(a) && !a.startsWith("-s") && !a.startsWith("--")) throw new Error(`relink kit: unexpected path in the link command: ${a}`);
    args.push(a);
  }
  if (!args.includes("{OCCT_LIB}")) throw new Error("relink kit: the link command names no OCCT library folder (static OCCT expected)");
  if (!objects) throw new Error("relink kit: no object files of the program (was -C save-temps passed?)");
  const program = { "oc-web.js": sha256(join(out, "oc-web.js")), "oc_web.wasm": sha256(join(out, "oc_web.wasm")) };
  const rustc = spawnSync("rustc", ["--version"], { encoding: "utf8" }).stdout?.trim();
  const link = { program: "oc-web", version: version(), emscripten: EMSCRIPTEN, occt: "8.0.1", rustc, objects, libraries, args, published: program };
  writeFileSync(join(dir, "link.json"), JSON.stringify(link, null, 1) + "\n");
  for (const f of ["relink.mjs", "serve.mjs", "README.txt"]) copyFileSync(join(root, "crates", "oc-web", "kit", f), join(dir, f));
  // OpenCAD's own OCCT build for WebAssembly, the flags the README names.
  copyFileSync(join(root, "crates", "oc-kernel-occt", "build-occt-wasm.cmd"), join(dir, "build-occt-wasm.cmd"));
  const zip = join(out, `${kitName()}.zip`);
  const bytes = zipFolder(dir, zip, kitName());
  console.error(`wasm: relink kit ${zip}: ${objects} objects, ${libraries} libraries, ${(bytes / 1e6).toFixed(1)} MB`);
  return zip;
}

const main = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
const [cmd, ...rest] = main ? process.argv.slice(2) : [];
if (cmd === "test") {
  const packages = rest.some((a) => a === "-p" || a.startsWith("--package")) ? [] : CRATES.flatMap((c) => ["-p", c]);
  process.exit(cargo(["test", "--target", TARGET, ...packages, ...rest]));
} else if (cmd === "cargo") {
  process.exit(cargo(rest));
} else if (cmd === "web") {
  process.exit(buildWeb({ debug: rest.includes("--debug") }) ? 0 : 1);
} else if (cmd === "side") {
  const { buildSide } = await import("./build-occt-side.mjs");
  process.exit(buildSide({ emsdk, occt, exe, env: env().env }));
} else if (cmd) {
  console.error(`unknown command ${cmd}`);
  process.exit(2);
}
