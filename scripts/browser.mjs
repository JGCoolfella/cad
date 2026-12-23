// Headless Edge or Chrome over the DevTools protocol, with Node's own WebSocket (no new
// dependency), for the browser checks (OVERHAUL_PLAN W1c `web-render.mjs`, W1d
// `web-check.mjs`).
//
// WebGPU in headless Chromium (W1d, settled 2026-11-24 on Edge 157.0.4341 and Chrome
// 157.0.8103, Windows 11, RTX 5070 Ti): `--headless=new` alone gives WebGPU on the real GPU
// (adapter "nvidia blackwell", both optional features the renderer uses), as a user's browser
// has it, so the checks pass no WebGPU flag (`WEBGPU_FLAGS`; W1c's `--enable-unsafe-webgpu`
// changes nothing here and switches on APIs users do not have). Switching WebGPU off:
// `--disable-webgpu` and `--disable-features=WebGPU` change nothing; `--disable-gpu
// --disable-software-rasterizer` (`NO_GPU_FLAGS`) leaves `navigator.gpu` without an adapter
// and no WebGL either; `--use-angle=swiftshader` (`NO_ADAPTER_FLAGS`) leaves `navigator.gpu` without an
// adapter and WebGL on SwiftShader (a machine whose GPU the browser will not use for WebGPU).
// A browser without the API at all is imitated by hiding `navigator.gpu` (`HIDE_WEBGPU`).
// `--disable-gpu` alone gave SwiftShader's CPU adapter (`isFallbackAdapter`) in Edge 157; Edge
// and Chrome 159 (2026-12-24) give no adapter there, nor with `--enable-unsafe-swiftshader`,
// `--use-webgpu-adapter=swiftshader` or `forceFallbackAdapter`, so a software adapter is
// imitated (`SOFTWARE_ADAPTER`).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The flags headless Chromium needs for WebGPU on the real GPU: none. */
export const WEBGPU_FLAGS = [];
/** `navigator.gpu` without an adapter, WebGL in software. */
export const NO_ADAPTER_FLAGS = ["--use-angle=swiftshader"];
/** No WebGPU adapter and no WebGL: nothing can draw. */
export const NO_GPU_FLAGS = ["--disable-gpu", "--disable-software-rasterizer"];
/** Run before the page's scripts: a browser without WebGPU (no `navigator.gpu`). */
export const HIDE_WEBGPU = "Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true });";
/** Run before the page's scripts: WebGPU's adapters are software ones (`isFallbackAdapter`). */
export const SOFTWARE_ADAPTER = `(() => { if (typeof GPU === 'undefined') return; const request = GPU.prototype.requestAdapter;
  GPU.prototype.requestAdapter = async function (o) { const a = await request.call(this, o); if (!a) return a;
    const info = new Proxy(a.info, { get: (t, k) => (k === 'isFallbackAdapter' ? true : Reflect.get(t, k)) });
    return new Proxy(a, { get: (t, k) => { if (k === 'info') return info; if (k === 'isFallbackAdapter') return true; const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v; } }); }; })();`;

/** Edge, then Chrome (`OC_BROWSER` names another). */
export function findBrowser() {
  const c = [
    process.env.OC_BROWSER,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  const b = c.find((p) => existsSync(p));
  if (!b) throw new Error("no Edge or Chrome found (OC_BROWSER)");
  return b;
}

/** A DevTools protocol connection: `send(method, params, sessionId)`, `on(listener)`. */
export async function devtools(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = () => fail(new Error(`DevTools: cannot connect to ${url}`));
  });
  let next = 1;
  const waiting = new Map();
  const listeners = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      const { ok, fail } = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) fail(new Error(JSON.stringify(m.error)));
      else ok(m.result);
    } else if (m.method) listeners.forEach((l) => l(m));
  };
  // The browser went away (a crash): nothing more will be answered.
  ws.onclose = () => {
    for (const { fail } of waiting.values()) fail(new Error("DevTools: the browser closed the connection"));
    waiting.clear();
  };
  return {
    send: (method, params = {}, sessionId) =>
      new Promise((ok, fail) => {
        const id = next++;
        waiting.set(id, { ok, fail });
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
    on: (l) => listeners.push(l),
    close: () => ws.close(),
  };
}

/**
 * The checks' page is the desktop app's window in front, alone: never hidden, never throttled.
 * W1e found headless Edge's fresh profile signed in to the Windows user's account by itself
 * and synced: the user's extensions installed and opened tabs in front of the check's (a
 * sync dialog, extensions' welcome pages, a sign-in page), so the page turned `hidden`
 * (animation frames stop, no frames reach the renderer, timers wake once a minute) and those
 * tabs' renderers counted in the memory. Hence no sync, no implicit sign-in, no extensions;
 * Chromium's Windows occlusion tracker off (it also hides windows, with the displays asleep);
 * and Puppeteer's default flags against background throttling.
 */
const UNTHROTTLED = [
  "--disable-sync",
  "--disable-extensions",
  "--disable-features=CalculateNativeWinOcclusion,msImplicitSignin,msEdgeSyncConsentFRE",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
];

/**
 * Starts a fresh headless browser (its own profile, removed by `close`) with `flags` and
 * attaches to its tab. `s(method, params)` talks to the tab; `logs` collects the console
 * of the tab and of its workers (warnings and errors, uncaught exceptions), `version` is
 * the browser's.
 */
export async function launch({ flags = [], width = 1280, height = 800, workers = true } = {}) {
  const profile = mkdtempSync(join(tmpdir(), "oc-web-check-"));
  const proc = spawn(findBrowser(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", `--window-size=${width},${height}`, ...UNTHROTTLED, ...flags, "about:blank"], { stdio: "ignore" });
  // Edge's `msedge.exe` starts the browser as a child and exits at once (W1e, Edge 157 on
  // Windows 11), so killing the spawned process killed nothing: every check left a whole
  // browser running (GPU process, renderers, workers), and a batch of checks ran the machine
  // out of memory. So: ask the browser to close, then end whatever still runs on the profile.
  const close = async (dt) => {
    try {
      await Promise.race([dt?.send("Browser.close"), new Promise((r) => setTimeout(r, 3000))]);
    } catch {
      // the connection closes as the browser goes
    }
    try {
      dt?.close();
    } catch {
      // already closed
    }
    proc.kill();
    if (process.platform === "win32") {
      const leaf = profile.split(/[\\/]/).pop();
      spawnSync("powershell", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${leaf}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { stdio: "ignore" });
    }
    await new Promise((r) => setTimeout(r, 500));
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // the browser may still hold its profile for a moment
    }
  };
  let dt;
  try {
    const portFile = join(profile, "DevToolsActivePort");
    for (let i = 0; i < 300 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
    const [dport, path] = readFileSync(portFile, "utf8").split(/\r?\n/);
    dt = await devtools(`ws://127.0.0.1:${dport}${path}`);
    const version = (await dt.send("Browser.getVersion")).product;
    const { targetInfos } = await dt.send("Target.getTargets");
    const tab = targetInfos.find((t) => t.type === "page");
    const { sessionId } = await dt.send("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
    const s = (m, p) => dt.send(m, p, sessionId);
    const logs = [];
    const kinds = new Map([[sessionId, "page"]]);
    const text = (a) => a.value ?? a.description ?? a.type;
    dt.on((m) => {
      const who = kinds.get(m.sessionId);
      if (!who) return;
      if (m.method === "Runtime.consoleAPICalled" && (who === "page" || m.params.type === "error" || m.params.type === "warning")) logs.push(`${who} ${m.params.type}: ${m.params.args.map(text).join(" ")}`);
      if (m.method === "Runtime.exceptionThrown") logs.push(`${who} exception: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`);
      // A worker the page started: its console too (engine, host and render workers).
      if (m.method === "Target.attachedToTarget") {
        const child = m.params.sessionId;
        kinds.set(child, m.params.targetInfo.type);
        dt.send("Runtime.enable", {}, child).catch(() => {});
        dt.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, child).catch(() => {});
      }
    });
    await s("Runtime.enable");
    await s("Page.enable");
    if (workers) await s("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    return { s, dt, logs, version, profile, close: () => close(dt) };
  } catch (e) {
    await close(dt);
    throw e;
  }
}

/** Evaluates `expression` in the tab (a promise is awaited) and returns its value. */
export async function evaluate(s, expression, timeoutMs = 120_000, what = expression.slice(0, 60)) {
  let timer;
  const r = await Promise.race([
    s("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
    new Promise((_, fail) => (timer = setTimeout(() => fail(new Error(`timeout after ${Math.round(timeoutMs / 1000)} s: ${what}`)), timeoutMs))),
  ]).finally(() => clearTimeout(timer));
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}

/** Polls `condition` (an expression) in the tab until it is true. */
export async function until(s, condition, timeoutMs = 120_000) {
  return evaluate(s, `new Promise((ok) => { const w = () => (${condition}) ? ok(true) : setTimeout(w, 100); w(); })`, timeoutMs, condition);
}
