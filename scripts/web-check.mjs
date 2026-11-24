// The desktop app's check runs in the browser (OVERHAUL_PLAN W1d): the same `window.opencad`
// scenarios as `opencad --smoke`, `--corpus` and `--script=picking.js`, run in headless Edge
// or Chrome on WebGPU (the real GPU) against `vite preview` of the web build, on the native
// engine (`?engine=native`: the engine worker, its host workers and the render worker).
// Reports have the desktop app's shape (`SMOKE {...}`, also in `<screenshot>.log`), plus
// what the browser ran on; screenshots of the page as composited.
//
//   node scripts/web-check.mjs smoke      npm run web:smoke     the default scenario; then the
//                                                               same without WebGPU (no
//                                                               `navigator.gpu`; no adapter):
//                                                               the fallback must be reported
//   node scripts/web-check.mjs corpus     npm run web:corpus    every corpus part through the
//                                                               UI: must equal corpus/*.json
//   node scripts/web-check.mjs picking    npm run web:picking   crates/oc-app/scripts/picking.js
//   node scripts/web-check.mjs engine     npm run web:engine    W1b's src/web/check.ts in the
//                                                               browser (`WEB {...}`)
//   node scripts/web-check.mjs script --script=<file.js> [--out=<png>]   any scenario file
//
// Options: --no-build (reuse the engine program, the renderer module and the web build),
// --out=<png>. The OCCT form is the engine program's: OCCT as its side module (default when
// it is built), or linked in with OC_WASM_LINK=static (`scripts/wasm.mjs`). OC_BROWSER names
// the browser; OC_SMOKE_TIMEOUT the seconds a scenario may take (600, as the desktop app).
// Builds: `node scripts/wasm.mjs web` (target/web/<side|static>), `node scripts/web-render.mjs
// build` (target/web-render) and the web build with the checks' page into target/web-check.
// Exit code: 0 ok, 1 a failed check, 2 no report in time.
import { createReadStream, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HIDE_WEBGPU, NO_ADAPTER_FLAGS, WEBGPU_FLAGS, evaluate, launch, until } from "./browser.mjs";
import { buildWeb, env, webOut } from "./wasm.mjs";
import { build as buildRender } from "./web-render.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
const mode = argv[0];
const flag = (n) => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const noBuild = argv.includes("--no-build");
const checkDir = join(root, "target", "web-check");
const dist = join(checkDir, "dist");
const renderDir = join(root, "target", "web-render");
const timeoutMs = Number(process.env.OC_SMOKE_TIMEOUT ?? 600) * 1000;
/** The desktop app's window (`crates/oc-app/src/main.rs`), for comparable picks and frames. */
const SIZE = { width: 1440, height: 900 };
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

// ------------------------------------------------------------------ builds

async function builds() {
  const side = env({ node: false }).side;
  const engine = noBuild ? webOut(side) : buildWeb();
  if (!engine || !existsSync(join(engine, "oc-web.js"))) throw new Error(`no engine program in ${engine ?? webOut(side)} (node scripts/wasm.mjs web)`);
  if (!noBuild) buildRender();
  if (!existsSync(join(renderDir, "oc_web_render.js"))) throw new Error("no renderer module (node scripts/web-render.mjs build)");
  const { build } = await import("vite");
  if (!noBuild || !existsSync(join(dist, "index.html"))) {
    // The web build as `npm run build` makes it, with the checks' page beside it.
    await build({
      root,
      logLevel: "warn",
      build: { outDir: dist, emptyOutDir: true, rollupOptions: { input: { main: join(root, "index.html"), check: join(root, "src", "web", "harness", "check.html") } } },
    });
  }
  // The oracle comparison (src/web/oracle.ts) for this script.
  const esbuild = await import("esbuild");
  await esbuild.build({ entryPoints: [join(root, "src", "web", "oracle.ts")], outfile: join(checkDir, "oracle.mjs"), bundle: true, format: "esm", platform: "node", logLevel: "warning" });
  return { engine, form: existsSync(join(engine, "libocct.so")) ? "side module" : "static" };
}

// ------------------------------------------------------------------ the server

const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".so": "application/octet-stream", ".json": "application/json" };

/** Files of `dir` under the URL path `prefix` (the engine program and the renderer module,
 * which W1f puts into the web build itself). */
function files(prefix, dir) {
  const base = resolve(dir) + sep;
  return (req, res, next) => {
    const path = decodeURIComponent((req.url ?? "").split("?")[0]);
    if (!path.startsWith(prefix)) return next();
    const f = resolve(dir, path.slice(prefix.length));
    if (!f.startsWith(base) || !existsSync(f) || !statSync(f).isFile()) return next();
    res.setHeader("content-type", TYPES[extname(f)] ?? "application/octet-stream");
    res.setHeader("content-length", statSync(f).size);
    res.setHeader("cache-control", "no-cache");
    createReadStream(f).pipe(res);
  };
}

async function serve(engine) {
  const { preview } = await import("vite");
  const server = await preview({
    root,
    logLevel: "warn",
    build: { outDir: dist },
    preview: { port: 0, strictPort: false, host: "127.0.0.1" },
    plugins: [
      {
        name: "opencad-web-check",
        configurePreviewServer(s) {
          s.middlewares.use(files("/engine/", engine));
          s.middlewares.use(files("/web-render/", renderDir));
        },
      },
    ],
  });
  const port = server.httpServer.address().port;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.httpServer.close(r)) };
}

// ------------------------------------------------------------------ scenarios

/** `wait` and `settle` for the scenarios, as `WAIT` in crates/oc-app/src/smoke.rs. */
const WAIT = `const S = window.__smoke = { t0: performance.now(), beat: performance.now(), waits: 0, at: null, atT: 0, done: false };
  setInterval(() => { S.beat = performance.now(); }, 1000);
  const here = () => (new Error().stack || '').split('\\n').slice(3, 6).map((l) => l.trim()).join(' | ');
  const wait = (ms) => { S.waits++; S.at = here(); S.atT = performance.now(); return new Promise((r) => setTimeout(r, ms)); };
  const settle = async () => { for (let i = 0; i < 400 && (a.rebuilding || !a.kernelReady); i++) await wait(50); await wait(100); };`;

/** The scenario `body` wrapped as `wrap` in smoke.rs does; the report comes back as JSON.
 * `cwd`: the engine's working folder (`/work`, W1e mirrors the workspace there). */
function wrap(body) {
  return `(async () => { const a = window.opencad; const cwd = "/work"; ${WAIT}
  let report;
  try {
    if (window.opencadInvoke) for (let i = 0; i < 24; i++) { try { await window.opencadInvoke('app_info'); break; } catch (e) { S.viewportWaits = i + 1; } }
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const run = new AsyncFunction('a', 'cwd', 'wait', 'settle', ${JSON.stringify(body)});
    report = await run(a, cwd, wait, settle);
  } catch (e) { report = { exception: String(e && e.stack || e) }; }
  S.done = true;
  return JSON.stringify(report ?? null);
})()`;
}

/** What the page is doing when no report has come (as `DUMP` in smoke.rs). */
const DUMP = `(() => { const S = window.__smoke, a = window.opencad, v = window.opencadView, ipc = globalThis.__opencadIpc, now = performance.now();
  return JSON.stringify({ url: location.href, visibility: document.visibilityState,
    script: S ? { runningMs: Math.round(now - S.t0), sinceBeatMs: Math.round(now - S.beat), waits: S.waits, at: S.at, sinceWaitMs: Math.round(now - S.atT), done: S.done } : null,
    ipc: ipc ? { pending: [...ipc.pending.values()].map((p) => ({ cmd: p.cmd, ageMs: Math.round(now - p.t) })), sent: ipc.sent, done: ipc.done } : null,
    app: a ? { kernelReady: a.kernelReady, rebuilding: a.rebuilding, pm: a.pm ? a.pm.kind : null, sketch: !!a.sketch } : null,
    viewport: v && v.native ? { seq: v.native.seq, inFlight: v.native.inFlight } : null }); })()`;

/** What the page runs on: the viewport (WebGPU or the fallback), the engine program. */
const PAGE = `(async () => { const w = window.opencadWeb; const r = w && w.engine ? await w.engine.ready() : null;
  return JSON.stringify({ viewport: w ? w.viewport : null, engine: r && { ...r.identity, startMs: Math.round(r.startMs) }, size: [Math.round(innerWidth * devicePixelRatio), Math.round(innerHeight * devicePixelRatio)] }); })()`;

const scenario = (name) => readFileSync(join(root, "crates", "oc-app", "scripts", name), "utf8");

/** The corpus parts and their oracles, sorted by name (as `corpus_parts` in smoke.rs). */
function corpus() {
  const dir = join(root, "corpus");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".ocpart"))
    .map((f) => f.replace(/\.ocpart$/, ""))
    .sort()
    .map((name) => ({ name, doc: readFileSync(join(dir, `${name}.ocpart`), "utf8"), oracle: JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) }));
}

/**
 * Opens the app (`?engine=native`) in a fresh headless browser, runs `body` and returns its
 * report with the page's facts, the screenshot `out` and the console's last lines.
 */
async function runApp(base, { body, out, flags = WEBGPU_FLAGS, init = null }) {
  const t0 = Date.now();
  let report = {};
  let b;
  try {
    b = await launch({ flags, ...SIZE });
    const { s } = b;
    // The desktop app's graphics window: 1440 × 900 at scale 1 (headless Chromium's window
    // size includes room for browser chrome).
    await s("Emulation.setDeviceMetricsOverride", { ...SIZE, deviceScaleFactor: 1, mobile: false });
    if (init) await s("Page.addScriptToEvaluateOnNewDocument", { source: init });
    await s("Page.navigate", { url: `${base}/index.html?engine=native` });
    await until(s, "!!window.opencad", 120_000);
    const page = JSON.parse(await evaluate(s, PAGE, 120_000, "the page's engine"));
    let timedOut = false;
    try {
      report = JSON.parse(await evaluate(s, wrap(body), timeoutMs, "the scenario's report")) ?? {};
    } catch (e) {
      timedOut = /^timeout/.test(e.message);
      const stuck = await evaluate(s, DUMP, 15_000).then(JSON.parse, (x) => String(x));
      report = { exception: timedOut ? `no report within ${timeoutMs / 1000} s` : String(e?.stack ?? e), stuck };
    }
    report.timedOut = timedOut || undefined;
    report.page = page.viewport;
    report.engine = page.engine;
    report.viewport = page.size;
    report.engineStarts = await evaluate(s, "window.opencadWeb && window.opencadWeb.engine ? window.opencadWeb.engine.starts : 0");
    await new Promise((r) => setTimeout(r, 300));
    const shot = await s("Page.captureScreenshot", { format: "png" });
    writeFileSync(out, Buffer.from(shot.data, "base64"));
    report.screenshot = out;
    report.browser = b.version;
    report.flags = flags;
    const shown = b.logs.filter((l) => !l.includes("[vite]") && !l.includes("Download the React DevTools"));
    if (shown.length) report.console = shown.slice(-20);
  } catch (e) {
    report.exception = String(e?.stack ?? e);
  } finally {
    await b?.close();
  }
  report.seconds = Math.round((Date.now() - t0) / 100) / 10;
  return report;
}

/** Prints `SMOKE {...}` (or `tag`) and writes it next to the screenshot. */
function emit(report, png, tag = "SMOKE") {
  const line = `${tag} ${JSON.stringify(report)}`;
  console.log(line);
  writeFileSync(png.replace(/\.png$/, ".log"), `${line}\n`);
}

const onWebGpu = (r) => r.page?.kind === "webgpu" && !/swiftshader/i.test(r.page.adapter ?? "");
/** The smoke part: the 60 × 40 × 10 block with a Ø20 hole. */
const smokeBody = (r) => r.faces === 7 && Math.abs((r.volume ?? 0) - 20858.407) < 1e-3 && !(r.errors?.length > 0);

// ------------------------------------------------------------------ modes

async function main() {
  if (!["smoke", "corpus", "picking", "engine", "script"].includes(mode)) {
    console.error("usage: node scripts/web-check.mjs smoke|corpus|picking|engine|script [--script=<file.js>] [--out=<png>] [--no-build]");
    return 2;
  }
  const { engine, form } = await builds();
  const server = await serve(engine);
  const common = { app: version, occt: `8.0.1 ${form}`, form };
  try {
    if (mode === "smoke") {
      const out = resolve(flag("out") ?? "web-smoke.png");
      const r = { ...(await runApp(server.url, { body: scenario("smoke.js"), out })), ...common };
      const failures = [];
      if (!onWebGpu(r)) failures.push(`not on WebGPU: ${JSON.stringify(r.page)}`);
      if (!smokeBody(r)) failures.push(`the block: ${r.faces} faces, volume ${r.volume}`);
      // Without WebGPU: no `navigator.gpu`, and the API without an adapter (WebGL on
      // SwiftShader). The page must say so and still work (on the TypeScript engine and the
      // three.js viewport until W1f's fallback).
      const fallback = async (name, o) => {
        const x = await runApp(server.url, { body: scenario("smoke.js"), out: out.replace(/\.png$/, `-${name}.png`), ...o });
        if (x.page?.kind !== "three" || !x.page.reason) failures.push(`${name}: the fallback is not reported: ${JSON.stringify(x.page)}`);
        if (!smokeBody(x)) failures.push(`${name}: the block: ${x.faces} faces, volume ${x.volume}${x.exception ? `, ${x.exception}` : ""}`);
        return { page: x.page, faces: x.faces, volume: x.volume, rebuildMs: x.rebuildMs, exception: x.exception, screenshot: x.screenshot, seconds: x.seconds, console: x.console };
      };
      r.withoutWebGpu = await fallback("nowebgpu", { init: HIDE_WEBGPU });
      r.noAdapter = await fallback("noadapter", { flags: NO_ADAPTER_FLAGS });
      if (r.exception) failures.push(r.exception);
      r.failures = failures;
      emit(r, out);
      return r.timedOut ? 2 : failures.length ? 1 : 0;
    }
    if (mode === "corpus") {
      const out = resolve(flag("out") ?? "web-corpus.png");
      const parts = corpus();
      const body = `const parts = ${JSON.stringify(parts.map(({ name, doc }) => ({ name, doc })))};\n${scenario("corpus.js")}`;
      const r = { ...(await runApp(server.url, { body, out })), ...common };
      const { corpusDiffs } = await import(pathToFileURL(join(checkDir, "oracle.mjs")).href);
      if (!r.timedOut) r.corpusDiffs = corpusDiffs(parts, r.parts ?? []);
      if (r.parts) r.corpusMs = Math.round(r.parts.reduce((t, p) => t + (p.timeMs ?? 0), 0) * 10) / 10;
      const bad = r.timedOut || !!r.exception || r.corpusDiffs?.length > 0 || !onWebGpu(r);
      emit(r, out);
      return r.timedOut ? 2 : bad ? 1 : 0;
    }
    if (mode === "picking" || mode === "script") {
      const file = mode === "picking" ? join(root, "crates", "oc-app", "scripts", "picking.js") : flag("script");
      if (!file) throw new Error("--script=<file.js> needed");
      const name = mode === "picking" ? "picking" : file.replace(/^.*[\\/]/, "").replace(/\.js$/, "");
      const out = resolve(flag("out") ?? `web-${name}.png`);
      // As `--script=` in smoke.rs: the kernel waited for first.
      const body = `for (let i = 0; i < 80 && !a.kernelReady; i++) await wait(250);\n${readFileSync(file, "utf8")}`;
      const r = { ...(await runApp(server.url, { body, out })), ...common };
      emit(r, out);
      return r.timedOut ? 2 : r.exception || !onWebGpu(r) ? 1 : 0;
    }
    // engine: W1b's checks of the engine workers, in the browser.
    const out = resolve(flag("out") ?? "web-engine.png");
    const adir = join(root, "corpus", "assemblies");
    const input = {
      parts: corpus(),
      assemblies: readdirSync(adir)
        .filter((f) => f.endsWith(".ocasm"))
        .map((f) => f.replace(/\.ocasm$/, ""))
        .map((name) => ({ name, record: JSON.parse(readFileSync(join(adir, `${name}.json`), "utf8")) })),
      assemblyFiles: readdirSync(adir)
        .filter((f) => /\.(ocpart|ocasm)$/.test(f))
        .map((name) => ({ name, base64: readFileSync(join(adir, name)).toString("base64") })),
      hosts: Math.max(1, Math.floor(availableParallelism() / 2)),
      rounds: Number(flag("rounds") ?? 200),
    };
    const t0 = Date.now();
    let report;
    const b = await launch(SIZE);
    try {
      await b.s("Page.navigate", { url: `${server.url}/src/web/harness/check.html` });
      await until(b.s, "!!window.__webCheck");
      report = JSON.parse(await evaluate(b.s, `window.__webCheck(${JSON.stringify(input)}).then(JSON.stringify)`, timeoutMs, "the engine checks"));
      const shown = b.logs.filter((l) => !l.includes("[vite]"));
      if (shown.length) report.console = shown.slice(-20);
    } catch (e) {
      report = { failures: [`exception: ${e?.stack ?? e}`] };
    } finally {
      await b.close();
    }
    Object.assign(report, { totalS: Math.round((Date.now() - t0) / 100) / 10, browser: b.version, ...common });
    emit(report, out, "WEB");
    return report.failures.length ? 1 : 0;
  } finally {
    await server.close();
  }
}

process.exitCode = await main().catch((e) => {
  console.error(e?.stack ?? e);
  return 1;
});
