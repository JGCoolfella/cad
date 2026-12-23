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
//   node scripts/web-check.mjs assembly   npm run web:assembly  crates/oc-app/scripts/assembly.js
//   node scripts/web-check.mjs configurations                   configurations.js
//                                         npm run web:configurations
//   node scripts/web-check.mjs lod        npm run web:lod       lod.js
//   node scripts/web-check.mjs scale      npm run web:scale     scale.js: the generated
//                                                               10 000-component assembly (made
//                                                               first in target/scale, natively,
//                                                               as `npm run native:scale` does)
//   node scripts/web-check.mjs files      npm run web:files     the browser's own: the workspace,
//                                                               Open / Save / Save As by path in
//                                                               its file dialog, import, the zip
//                                                               download, an engine restart
//                                                               (src/web/harness/files.js)
//   node scripts/web-check.mjs script --script=<file.js> [--out=<png>]   any scenario file
//
// The scenarios' `cwd` is the engine's `/work`, the page's workspace (W1e): the browser's own
// storage (OPFS) in the fresh profile of each run, filled first with the files the scenario
// reads from the checkout (the corpus assemblies, the scale assembly), as the desktop app's
// checks read them from the checkout.
//
// Options: --no-build (reuse the engine program, the renderer module and the web build),
// --out=<png>, --hosts=<n> (geometry host workers; default half the logical processors). The OCCT form is the engine program's: OCCT as its side module (default when
// it is built), or linked in with OC_WASM_LINK=static (`scripts/wasm.mjs`). OC_BROWSER names
// the browser; OC_SMOKE_TIMEOUT the seconds a scenario may take (600, as the desktop app).
// Builds: `node scripts/wasm.mjs web` (target/web/<side|static>), `node scripts/web-render.mjs
// build` (target/web-render) and the web build with the checks' page into target/web-check.
// Exit code: 0 ok, 1 a failed check, 2 no report in time.
import { createReadStream, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { spawnSync } from "node:child_process";
import { inflateRawSync } from "node:zlib";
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
          // The checkout's files the scenarios read, for the workspace (`seed`).
          s.middlewares.use(files("/seed/corpus/", join(root, "corpus")));
          s.middlewares.use(files("/seed/target/scale/", join(root, "target", "scale")));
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
 * The browser's processes' memory (Windows; W1e measurements): working set and private bytes
 * per process type (`renderer`, which runs the page and all its workers, `gpu-process`, the
 * browser itself, ...), MB. Workers' compiled code and JavaScript heaps are in the renderer's
 * figures, not in their WebAssembly memory.
 */
function browserMemory(profile) {
  if (process.platform !== "win32") return null;
  const ps = `Get-CimInstance Win32_Process -Filter "Name='msedge.exe' or Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${profile.replace(/'/g, "''")}*' } | ForEach-Object { $t = if ($_.CommandLine -match '--type=([a-z-]+)') { $matches[1] } else { 'browser' }; "$t $($_.WorkingSetSize) $($_.PrivatePageCount)" }`;
  const r = spawnSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8" });
  const out = {};
  for (const line of (r.stdout ?? "").split(/\r?\n/).filter(Boolean)) {
    const [t, ws, priv] = line.trim().split(" ");
    const o = (out[t] ??= { n: 0, workingSetMb: 0, privateMb: 0, each: [] });
    o.n++;
    o.workingSetMb = Math.round(o.workingSetMb + Number(ws) / 2 ** 20);
    o.privateMb = Math.round(o.privateMb + Number(priv) / 2 ** 20);
    o.each.push(Math.round(Number(priv) / 2 ** 20));
  }
  // The largest renderer is the page's (its workers run in it); the others are the browser's own.
  for (const o of Object.values(out)) o.each.sort((p, q) => q - p);
  return out;
}

/** The workspace filled with `paths` (relative to the checkout, served under `/seed/`),
 * through the page's workspace as a user's import would, before the scenario. */
const SEED = (paths) => `(async () => { const w = window.opencadWeb && window.opencadWeb.workspace; if (!w) return JSON.stringify({ error: 'no workspace' });
  const t0 = performance.now(); let bytes = 0;
  await w.mkdir('target'); // the checkout's build folder, where the desktop scenarios save
  for (const p of ${JSON.stringify(paths)}) { const r = await fetch('/seed/' + p); if (!r.ok) throw new Error(p + ': ' + r.status); const b = new Uint8Array(await r.arrayBuffer()); bytes += b.length; await w.write(p, b); }
  return JSON.stringify({ files: ${paths.length}, bytes, ms: Math.round(performance.now() - t0), kind: w.kind }); })()`;

/** Files of the checkout below `dir` (relative paths, `/`-separated). */
const listed = (dir, keep = () => true) =>
  readdirSync(join(root, dir))
    .filter((f) => keep(f) && statSync(join(root, dir, f)).isFile())
    .map((f) => `${dir}/${f}`);

/** What `scale.js` reads: the generated assembly and its 100 parts (`target/scale`). */
function scaleFiles() {
  const dir = join(root, "target", "scale");
  if (!existsSync(join(dir, "scale-10000.ocasm"))) {
    console.error("making the scale assembly: cargo run -p oc-asm --release --example scale -- target/scale");
    const r = spawnSync("cargo", ["run", "-p", "oc-asm", "--release", "--example", "scale", "--", "target/scale"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
    if (r.status !== 0) throw new Error("the scale assembly was not made");
  }
  return listed("target/scale", (f) => /^scale-(10000|p\d+)\.oc(asm|part)$/.test(f));
}

/** The entries of a zip archive (stored or deflated), to check the workspace's download. */
function unzip(b) {
  let end = b.length - 22;
  while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--;
  const n = b.readUInt16LE(end + 10);
  let o = b.readUInt32LE(end + 16);
  const out = {};
  for (let i = 0; i < n; i++) {
    const method = b.readUInt16LE(o + 10);
    const size = b.readUInt32LE(o + 20);
    const nameLen = b.readUInt16LE(o + 28);
    const skip = b.readUInt16LE(o + 30) + b.readUInt16LE(o + 32);
    const at = b.readUInt32LE(o + 42);
    const name = b.subarray(o + 46, o + 46 + nameLen).toString("utf8");
    const start = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28);
    const body = b.subarray(start, start + size);
    out[name] = method === 8 ? inflateRawSync(body) : Buffer.from(body);
    o += 46 + nameLen + skip;
  }
  return out;
}

/**
 * Opens the app (`?engine=native`) in a fresh headless browser, runs `body` and returns its
 * report with the page's facts, the screenshot `out` and the console's last lines. `seed`:
 * files of the checkout put into the workspace first.
 */
async function runApp(base, { body, out, flags = WEBGPU_FLAGS, init = null, seed = null }) {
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
    // `--hosts=<n>`: geometry host workers (measurements; default half the logical processors).
    await s("Page.navigate", { url: `${base}/index.html?engine=native${flag("hosts") ? `&hosts=${flag("hosts")}` : ""}` });
    await until(s, "!!window.opencad", 120_000);
    // Our tab in front (a tab the browser opens of its own leaves ours hidden: no frames).
    await s("Page.bringToFront");
    const page = JSON.parse(await evaluate(s, PAGE, 120_000, "the page's engine"));
    if (seed?.length) report.seed = JSON.parse(await evaluate(s, SEED(seed), 300_000, "the workspace's files"));
    let timedOut = false;
    try {
      report = { ...(JSON.parse(await evaluate(s, wrap(body), timeoutMs, "the scenario's report")) ?? {}), ...(report.seed ? { seed: report.seed } : {}) };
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
    // A hidden page draws nothing (browser.mjs' flags keep it visible): said in the report.
    report.visibility = await evaluate(s, "document.visibilityState");
    report.pages = (await b.dt.send("Target.getTargets")).targetInfos.filter((t) => t.type === "page").map((t) => t.url.slice(0, 60));
    report.processes = browserMemory(b.profile);
    report.workspace = JSON.parse(await evaluate(s, "JSON.stringify(window.opencadWeb && window.opencadWeb.workspace ? { kind: window.opencadWeb.workspace.kind, mirror: window.opencadWeb.engine.mirrorStats } : null)"));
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

const assemblyFiles = () => listed("corpus/assemblies", (f) => /\.oc(part|asm)$/.test(f));
const script = (n) => join(root, "crates", "oc-app", "scripts", n);

/** The desktop app's scenarios run as they are, and the browser's own (W1e). `seed`: what the
 * workspace holds first; `check`: failures read from the report beyond the scenario's own. */
const SCENARIOS = {
  assembly: { file: script("assembly.js"), seed: assemblyFiles },
  configurations: { file: script("configurations.js") },
  lod: { file: script("lod.js"), seed: assemblyFiles },
  scale: { file: script("scale.js"), seed: scaleFiles },
  files: {
    file: join(root, "src", "web", "harness", "files.js"),
    seed: assemblyFiles,
    // The workspace's zip, as downloaded: every file there, the same bytes.
    check: (r) => {
      if (!r.zip) return r.exception ? [] : ["no zip in the report"];
      const got = unzip(Buffer.from(r.zip.base64, "base64"));
      const bad = [];
      for (const [name, sha] of Object.entries(r.zip.files)) {
        if (!got[name]) bad.push(`zip: ${name} missing`);
        else if (got[name].toString("base64") !== sha) bad.push(`zip: ${name} differs`);
      }
      if (Object.keys(got).length !== Object.keys(r.zip.files).length) bad.push(`zip: ${Object.keys(got).length} entries, the workspace has ${Object.keys(r.zip.files).length}`);
      r.zip = { bytes: Buffer.from(r.zip.base64, "base64").length, entries: Object.keys(got).length };
      return bad;
    },
  },
};

async function main() {
  if (!["smoke", "corpus", "picking", "engine", "script", ...Object.keys(SCENARIOS)].includes(mode)) {
    console.error(`usage: node scripts/web-check.mjs smoke|corpus|picking|engine|${Object.keys(SCENARIOS).join("|")}|script [--script=<file.js>] [--out=<png>] [--no-build]`);
    return 2;
  }
  // Made before the builds, natively (a failure says so before minutes of building).
  const seeds = SCENARIOS[mode]?.seed?.() ?? null;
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
    if (mode === "picking" || mode === "script" || SCENARIOS[mode]) {
      const file = mode === "picking" ? join(root, "crates", "oc-app", "scripts", "picking.js") : SCENARIOS[mode] ? SCENARIOS[mode].file : flag("script");
      if (!file) throw new Error("--script=<file.js> needed");
      const name = mode === "picking" ? "picking" : file.replace(/^.*[\\/]/, "").replace(/\.js$/, "");
      const out = resolve(flag("out") ?? `web-${name}.png`);
      // As `--script=` in smoke.rs: the kernel waited for first.
      const body = `for (let i = 0; i < 80 && !a.kernelReady; i++) await wait(250);\n${readFileSync(file, "utf8")}`;
      const r = { ...(await runApp(server.url, { body, out, seed: seeds })), ...common };
      const failures = SCENARIOS[mode]?.check?.(r) ?? [];
      if (failures.length) r.failures = failures;
      emit(r, out);
      return r.timedOut ? 2 : r.exception || failures.length || !onWebGpu(r) ? 1 : 0;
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
