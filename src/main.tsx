import { createRoot } from "react-dom/client";
import { Shell } from "./ui/Shell";
import { App, setKernelFactory } from "./app/app";
import { hasNativeView, isNative, invoke } from "./native/tauri";
import { setSketchSystemFactory } from "./sketch/solver";
// The frozen TypeScript engine, for the Electron app. In the web build vite.config.ts resolves
// this import to an empty module (`KernelClient` undefined), so none of it is in the bundle.
import { KernelClient } from "./kernel/client";
import "./ui/styles.css";

/**
 * The web build (`vite build --mode web`, `npm run build:web`, OVERHAUL_PLAN W1f): the browser
 * version always runs the native engine, and the TypeScript engine (src/kernel/*, replicad and
 * its OCCT 7 WebAssembly) is not in it: `WEB` is a constant, so the bundler drops the branch
 * that imports it. The desktop apps' UI build (`npm run build`) keeps it for the Electron app,
 * which stays on it (frozen).
 */
const WEB = import.meta.env.MODE === "web";

/**
 * The engine program: `engine/oc-web.js` beside the page, or `?module=` (a relinked engine, the
 * relink kit's README; measurements). Another engine runs with the page's access to the
 * workspace, so it is taken only from this computer (localhost) and only after asking.
 */
function engineModule(q: URLSearchParams): string {
  const own = new URL("engine/oc-web.js", document.baseURI).href;
  const m = q.get("module");
  if (!m) return own;
  let u: URL;
  try {
    u = new URL(m, document.baseURI);
  } catch {
    return own;
  }
  if (u.href === own) return own;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) {
    console.warn(`?module=${m}: an engine is loaded from this computer (localhost) only; using the site's own`);
    return own;
  }
  const ok = window.confirm(`Load the geometry engine from ${u.href}?\n\nDo this only for an engine you built yourself (the relink kit). It can read and change the files in your workspace.`);
  return ok ? u.href : own;
}

async function start() {
  // The browser on the native engine (OVERHAUL_PLAN W1): always in the web build; in the desktop
  // UI build opened in a browser (`npm run dev`) with `?engine=native`. `?render=` the renderer
  // (default `web-render/oc_web_render.js`), `?hosts=` geometry host workers (default half the
  // logical processors).
  const q = new URLSearchParams(location.search);
  if ((WEB || q.get("engine") === "native") && !isNative()) {
    const { startWebPage } = await import("./web/page");
    const hosts = q.get("hosts");
    const page = await startWebPage(engineModule(q), q.get("render") ?? undefined, { hosts: hosts === null ? undefined : Number(hosts) });
    (window as unknown as { opencadWeb: typeof page }).opencadWeb = page;
  }
  const native = isNative();
  // The GPU viewport is drawn under this (transparent) page: the desktop app's swapchain, or
  // the browser's render worker canvas. The three.js fallback draws inside the page.
  if (hasNativeView()) document.documentElement.classList.add("native");
  if (native) {
    // The native engine (the desktop app, or the browser's engine worker): sketches are solved
    // by the Rust solver compiled to WebAssembly (OVERHAUL_PLAN F2).
    const { loadSketchWasm, WasmSketchSystem } = await import("./sketch/wasmSolver");
    await loadSketchWasm();
    setSketchSystemFactory((sk, fixed) => new WasmSketchSystem(sk, fixed));
  } else if (!WEB) {
    // The Electron app (and the dev server without `?engine=native`): the frozen TypeScript
    // engine, OCCT 7 in a WebAssembly worker. No await on this path before `window.opencad` is
    // set: Electron's smoke test reads it as soon as the page has loaded.
    setKernelFactory(() => new KernelClient());
  }
  const app = new App();
  (window as unknown as { opencad: App }).opencad = app;
  if (native) {
    // Debugging and the check scripts (`crates/oc-app/scripts/*.js`): the assembly session,
    // and `invoke` in either app (the desktop app's Tauri IPC or the browser's workers).
    const asm = await import("./assembly/session");
    (window as unknown as { opencadAsm: typeof asm }).opencadAsm = asm;
    (window as unknown as { opencadInvoke: typeof invoke }).opencadInvoke = invoke;
  }
  createRoot(document.getElementById("root")!).render(<Shell app={app} />);
  if (native) invoke("app_ready").catch((e) => console.error("app_ready", e));
}

start();
