// Headless Firefox for the browser checks (OVERHAUL_PLAN W1f; `node scripts/web-check.mjs
// <mode> --browser=firefox`): Firefox has no Chrome DevTools protocol, so this drives it over
// WebDriver BiDi (Node's own WebSocket, no new dependency) and offers the same shape as
// `browser.mjs`' `launch` for the calls `web-check.mjs` makes: `s(method, params)` answers the
// handful of DevTools methods it uses (navigate, evaluate, preload scripts, viewport, screenshot).
// Firefox matters to the checks as a browser without `showDirectoryPicker` (W1e decision 5),
// and with its own WebGPU (or none, headless).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Firefox (`OC_FIREFOX` names another). */
export function findFirefox() {
  const c = [
    process.env.OC_FIREFOX,
    "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
    "C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe",
    "/usr/bin/firefox",
    "/Applications/Firefox.app/Contents/MacOS/firefox",
  ].filter(Boolean);
  const f = c.find((p) => existsSync(p));
  if (!f) throw new Error("no Firefox found (OC_FIREFOX)");
  return f;
}

/** A fresh profile: no first-run pages, telemetry, updates or default-browser question. */
const PREFS = {
  "browser.shell.checkDefaultBrowser": false,
  "browser.startup.homepage_override.mstone": "ignore",
  "browser.aboutwelcome.enabled": false,
  "datareporting.policy.dataSubmissionEnabled": false,
  "toolkit.telemetry.reporting.enabled": false,
  "app.update.disabledForTesting": true,
  "browser.tabs.warnOnClose": false,
};

/** BiDi's remote values as plain values (what DevTools' `returnByValue` gives). */
function value(v) {
  if (!v) return undefined;
  switch (v.type) {
    case "undefined":
      return undefined;
    case "null":
      return null;
    case "string":
    case "boolean":
      return v.value;
    case "number":
      return typeof v.value === "number" ? v.value : Number(v.value);
    case "array":
      return (v.value ?? []).map(value);
    case "object":
      return Object.fromEntries((v.value ?? []).map(([k, x]) => [typeof k === "string" ? k : value(k), value(x)]));
    default:
      return v.value;
  }
}

/** Starts headless Firefox on a fresh profile; `{ s, dt, logs, version, profile, close }` as `launch`. */
export async function launchFirefox({ width = 1280, height = 800 } = {}) {
  const profile = mkdtempSync(join(tmpdir(), "oc-web-check-ff-"));
  writeFileSync(join(profile, "user.js"), Object.entries(PREFS).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join("\n"));
  const proc = spawn(findFirefox(), ["-headless", "-no-remote", "-wait-for-browser", "-profile", profile, "--remote-debugging-port=0", "-width", String(width), "-height", String(height), "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  proc.stderr.on("data", (d) => (err += d));
  let ws;
  const close = async () => {
    try {
      await Promise.race([send("browser.close"), new Promise((r) => setTimeout(r, 3000))]);
    } catch {
      // the connection closes as the browser goes
    }
    try {
      ws?.close();
    } catch {
      // already closed
    }
    proc.kill();
    if (process.platform === "win32") {
      const leaf = profile.split(/[\\/]/).pop();
      spawnSync("powershell", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "Name='firefox.exe'" | Where-Object { $_.CommandLine -like '*${leaf}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { stdio: "ignore" });
    }
    await new Promise((r) => setTimeout(r, 500));
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // Firefox may still hold its profile for a moment
    }
  };
  let next = 1;
  const waiting = new Map();
  const listeners = [];
  function send(method, params = {}) {
    return new Promise((ok, fail) => {
      const id = next++;
      waiting.set(id, { ok, fail });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  try {
    // "WebDriver BiDi listening on ws://127.0.0.1:<port>" on stderr; the profile's
    // WebDriverBiDiServer.json says it too.
    let url = null;
    for (let i = 0; i < 300 && !url; i++) {
      const m = /WebDriver BiDi listening on (ws:\/\/[^\s]+)/.exec(err);
      if (m) url = m[1];
      else if (existsSync(join(profile, "WebDriverBiDiServer.json"))) {
        try {
          const j = JSON.parse(readFileSync(join(profile, "WebDriverBiDiServer.json"), "utf8"));
          url = `ws://${j.ws_host}:${j.ws_port}`;
        } catch {
          // being written
        }
      }
      if (!url) await new Promise((r) => setTimeout(r, 100));
    }
    if (!url) throw new Error(`Firefox: no WebDriver BiDi address (${err.slice(-400)})`);
    ws = new WebSocket(`${url.replace(/\/$/, "")}/session`);
    await new Promise((ok, fail) => {
      ws.onopen = ok;
      ws.onerror = () => fail(new Error(`BiDi: cannot connect to ${url}`));
    });
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && waiting.has(m.id)) {
        const { ok, fail } = waiting.get(m.id);
        waiting.delete(m.id);
        if (m.type === "error") fail(new Error(`${m.error}: ${m.message}`));
        else ok(m.result);
      } else if (m.method) listeners.forEach((l) => l(m));
    };
    ws.onclose = () => {
      for (const { fail } of waiting.values()) fail(new Error("BiDi: the browser closed the connection"));
      waiting.clear();
    };
    const session = await send("session.new", { capabilities: { alwaysMatch: { acceptInsecureCerts: true, unhandledPromptBehavior: { default: "accept" } } } });
    const version = `Firefox ${session.capabilities.browserVersion}`;
    const { contexts } = await send("browsingContext.getTree", {});
    const context = contexts[0].context;
    const logs = [];
    listeners.push((m) => {
      if (m.method !== "log.entryAdded") return;
      const p = m.params;
      const who = p.source?.realm && p.source?.context ? "page" : "worker";
      if (who === "page" || p.level === "error" || p.level === "warn") logs.push(`${who} ${p.level}: ${p.text}`);
    });
    await send("session.subscribe", { events: ["log.entryAdded"] });
    // The DevTools methods web-check.mjs uses, on BiDi.
    const s = async (method, p = {}) => {
      switch (method) {
        case "Emulation.setDeviceMetricsOverride":
          return send("browsingContext.setViewport", { context, viewport: { width: p.width, height: p.height }, devicePixelRatio: p.deviceScaleFactor ?? 1 });
        case "Page.addScriptToEvaluateOnNewDocument":
          return send("script.addPreloadScript", { functionDeclaration: `() => { ${p.source} }` });
        case "Page.navigate":
          return send("browsingContext.navigate", { context, url: p.url, wait: "none" });
        case "Page.bringToFront":
          return send("browsingContext.activate", { context });
        case "Page.captureScreenshot":
          return send("browsingContext.captureScreenshot", { context });
        case "Runtime.evaluate": {
          const r = await send("script.evaluate", { expression: p.expression, target: { context }, awaitPromise: !!p.awaitPromise, resultOwnership: "none" });
          if (r.type === "exception") return { exceptionDetails: { text: r.exceptionDetails?.text ?? "exception" } };
          return { result: { value: value(r.result) } };
        }
        default:
          throw new Error(`firefox.mjs: ${method} is not available on WebDriver BiDi here`);
      }
    };
    const dt = {
      send: async (method) => {
        if (method !== "Target.getTargets") throw new Error(`firefox.mjs: ${method}`);
        const { contexts: c } = await send("browsingContext.getTree", {});
        return { targetInfos: c.map((x) => ({ type: "page", url: x.url })) };
      },
    };
    return { s, dt, logs, version, profile, close };
  } catch (e) {
    await close();
    throw e;
  }
}
