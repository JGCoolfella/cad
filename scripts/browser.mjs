// Headless Edge or Chrome over the DevTools protocol, with Node's own WebSocket (no new
// dependency), for the browser checks (OVERHAUL_PLAN W1c `web-render.mjs`, W1d
// `web-check.mjs`).
//
// WebGPU in headless Chromium (W1d, settled 2026-11-24 on Edge 157.0.4341 and Chrome
// 157.0.8103, Windows 11, RTX 5070 Ti): `--headless=new` alone gives WebGPU on the real GPU
// (adapter "nvidia blackwell", both optional features the renderer uses), as a user's browser
// has it, so the checks pass no WebGPU flag (`WEBGPU_FLAGS`; W1c's `--enable-unsafe-webgpu`
// changes nothing here and switches on APIs users do not have). Switching WebGPU off:
// `--disable-webgpu` and `--disable-features=WebGPU` change nothing; `--disable-gpu` alone
// gives SwiftShader's CPU adapter (`isFallbackAdapter`); `--disable-gpu
// --disable-software-rasterizer` leaves `navigator.gpu` without an adapter but WebGL goes
// too; `--use-angle=swiftshader` (`NO_ADAPTER_FLAGS`) leaves `navigator.gpu` without an
// adapter and WebGL on SwiftShader (a machine whose GPU the browser will not use for WebGPU).
// A browser without the API at all is imitated by hiding `navigator.gpu` (`HIDE_WEBGPU`).
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The flags headless Chromium needs for WebGPU on the real GPU: none. */
export const WEBGPU_FLAGS = [];
/** `navigator.gpu` without an adapter, WebGL in software. */
export const NO_ADAPTER_FLAGS = ["--use-angle=swiftshader"];
/** Run before the page's scripts: a browser without WebGPU (no `navigator.gpu`). */
export const HIDE_WEBGPU = "Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true });";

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
 * Starts a fresh headless browser (its own profile, removed by `close`) with `flags` and
 * attaches to its tab. `s(method, params)` talks to the tab; `logs` collects the console
 * of the tab and of its workers (warnings and errors, uncaught exceptions), `version` is
 * the browser's.
 */
export async function launch({ flags = [], width = 1280, height = 800, workers = true } = {}) {
  const profile = mkdtempSync(join(tmpdir(), "oc-web-check-"));
  const proc = spawn(findBrowser(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", `--window-size=${width},${height}`, ...flags, "about:blank"], { stdio: "ignore" });
  const close = async (dt) => {
    try {
      dt?.close();
    } catch {
      // already closed
    }
    proc.kill();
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
    return { s, dt, logs, version, close: () => close(dt) };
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
