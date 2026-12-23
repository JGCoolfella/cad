// The browser's renderer (OVERHAUL_PLAN W1c): `oc-web-render` built for
// `wasm32-unknown-unknown` (wgpu's WebGPU backend) and bound by wasm-bindgen, and a smoke run
// of the render worker in headless Edge or Chrome on the real GPU.
//
//   node scripts/web-render.mjs build    the module: target/web-render/oc_web_render{.js,_bg.wasm}
//   node scripts/web-render.mjs smoke    build, meshes, Vite, the harness page in headless
//                                         Chromium over the DevTools protocol: `SMOKE {...}`
//
// Needs `rustup target add wasm32-unknown-unknown` and wasm-bindgen-cli of the version in
// Cargo.lock (`cargo install wasm-bindgen-cli --version 0.2.130`). The module is then optimised
// by Binaryen's wasm-opt (W1c decision 2, W1f), the one in emsdk (EMSDK_ROOT, as
// `scripts/wasm.mjs`; OC_WASM_OPT names another, `OC_WASM_OPT=off` skips it). The smoke also builds the
// harness meshes natively (OCCT_DIR, as `cargo test`). CARGO_TARGET_DIR as usual; the module
// and meshes go to <repo>/target/web-render either way (Vite serves them from there).
// OC_BROWSER names the browser (default: Edge, then Chrome; `scripts/browser.mjs`). The app's
// own scenarios in the browser are `scripts/web-check.mjs` (W1d).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { HIDE_WEBGPU, WEBGPU_FLAGS, evaluate, launch, until } from "./browser.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "target", "web-render");
const targetDir = process.env.CARGO_TARGET_DIR ?? join(root, "target");
const BINDGEN = "0.2.130";
const cargoBin = join(process.env.USERPROFILE ?? process.env.HOME ?? "", ".cargo", "bin");
const env = { ...process.env, PATH: `${cargoBin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}` };

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", env, cwd: root, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status ?? r.error})`);
}

function sizes(file) {
  const b = readFileSync(file);
  const kb = (n) => Math.round(n / 1024);
  return { raw: kb(b.length), gzip: kb(gzipSync(b, { level: 9 }).length), brotli: kb(brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length) };
}

/** Binaryen's wasm-opt: OC_WASM_OPT, or emsdk's (`off` or none found: null). */
function wasmOpt() {
  if (process.env.OC_WASM_OPT === "off") return null;
  if (process.env.OC_WASM_OPT) return process.env.OC_WASM_OPT;
  const emsdk = process.env.EMSDK_ROOT ?? (process.platform === "win32" ? "C:\\occt\\emsdk" : `${process.env.HOME}/emsdk`);
  const f = join(emsdk, "upstream", "bin", process.platform === "win32" ? "wasm-opt.exe" : "wasm-opt");
  if (existsSync(f)) return f;
  console.warn(`web-render: no wasm-opt (${f}); the module is not optimised`);
  return null;
}

export function build() {
  const v = spawnSync("wasm-bindgen", ["--version"], { env, encoding: "utf8" }).stdout ?? "";
  if (!v.includes(BINDGEN)) throw new Error(`wasm-bindgen ${BINDGEN} needed (found: ${v.trim() || "none"}): cargo install wasm-bindgen-cli --version ${BINDGEN}`);
  const t0 = Date.now();
  run("cargo", ["build", "--release", "-p", "oc-web-render", "--target", "wasm32-unknown-unknown"]);
  mkdirSync(out, { recursive: true });
  const wasm = join(targetDir, "wasm32-unknown-unknown", "release", "oc_web_render.wasm");
  run("wasm-bindgen", ["--target", "web", "--no-typescript", "--out-dir", out, wasm]);
  const bg = join(out, "oc_web_render_bg.wasm");
  const bindgen = sizes(bg);
  const opt = wasmOpt();
  if (opt) {
    // -O3 (speed), as Emscripten's link optimises the engine program; the features are the
    // module's own (its target_features section).
    run(opt, ["-O3", bg, "-o", `${bg}.opt`]);
    renameSync(`${bg}.opt`, bg);
  }
  const report = { seconds: Math.round((Date.now() - t0) / 100) / 10, wasm: sizes(bg), ...(opt ? { beforeWasmOpt: bindgen } : { wasmOpt: "skipped" }), js: sizes(join(out, "oc_web_render.js")) };
  console.log(`web-render ${JSON.stringify(report)}`);
  return report;
}

/**
 * Opens `url` in a fresh headless browser with `flags`, waits for the harness' result and
 * runs `after(send)` (screenshots); returns the result with the console's last lines. `init`:
 * a script run before the page's own.
 */
async function session(url, flags, after, init) {
  const result = {};
  let b;
  try {
    b = await launch({ flags, workers: false });
    const { s, logs } = b;
    if (init) await s("Page.addScriptToEvaluateOnNewDocument", { source: init });
    await s("Page.navigate", { url });
    await until(s, "window.__webRenderResult");
    Object.assign(result, JSON.parse(await evaluate(s, "JSON.stringify(window.__webRenderResult)")));
    if (after) await after(s, result);
    const shown = logs.filter((l) => !l.includes("[vite]"));
    if (shown.length) result.console = shown.slice(-20);
  } catch (e) {
    result.ok = false;
    result.exception = String(e?.stack ?? e);
  } finally {
    await b?.close();
  }
  return result;
}

export async function smoke() {
  const report = { build: build() };
  run("cargo", ["run", "-q", "--release", "-p", "oc-web-render", "--example", "mesh_blobs", "--", out]);
  const { createServer } = await import("vite");
  const server = await createServer({ root, logLevel: "error", server: { port: 0, strictPort: false, hmr: false } });
  await server.listen();
  const page = `http://localhost:${server.httpServer.address().port}/src/web/harness/render.html`;
  try {
    const shoot = async (s, name) => {
      const shot = await s("Page.captureScreenshot", { format: "png" });
      const png = join(root, name);
      writeFileSync(png, Buffer.from(shot.data, "base64"));
      return png;
    };
    // WebGPU on the real GPU.
    Object.assign(
      report,
      await session(page, WEBGPU_FLAGS, async (s, r) => {
        r.screenshots = [await shoot(s, "web-render-smoke.png")];
        if (r.ok) {
          await s("Runtime.evaluate", { expression: "window.__webRenderShowPart()", awaitPromise: true });
          r.screenshots.push(await shoot(s, "web-render-smoke-part.png"));
        }
      }),
    );
    // A browser without WebGPU (no navigator.gpu; `browser.mjs` on switching it off).
    report.withoutWebGpu = await session(`${page}?fallback`, [], null, HIDE_WEBGPU);
  } finally {
    await server.close();
  }
  report.ok = !!report.ok && !!report.withoutWebGpu.ok;
  console.log(`SMOKE ${JSON.stringify(report)}`);
  return report.ok ? 0 : 1;
}

const main = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
const cmd = main ? process.argv[2] : null;
if (cmd === "build") build();
else if (cmd === "smoke") process.exitCode = await smoke();
else if (main) {
  console.error("usage: node scripts/web-render.mjs build|smoke");
  process.exitCode = 2;
}
