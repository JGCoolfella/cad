import { createRoot } from "react-dom/client";
import { Shell } from "./ui/Shell";
import { App } from "./app/app";
import { isNative, invoke } from "./native/tauri";
import { setSketchSystemFactory } from "./sketch/solver";
import "./ui/styles.css";

async function start() {
  // The browser on the native engine (OVERHAUL_PLAN W1b–W1d; opt-in until W1f switches the
  // web build): `?engine=native`, the engine program from `?module=` (default
  // `engine/oc-web.js`), the renderer from `?render=` (default `web-render/oc_web_render.js`),
  // `?hosts=` geometry host workers (default half the logical processors).
  // Without WebGPU the page stays on the TypeScript engine and says why (`window.opencadWeb`).
  const q = new URLSearchParams(location.search);
  if (q.get("engine") === "native" && !isNative()) {
    const { startWebPage } = await import("./web/page");
    const hosts = q.get("hosts");
    const page = await startWebPage(new URL(q.get("module") ?? "engine/oc-web.js", document.baseURI).href, q.get("render") ?? undefined, { hosts: hosts === null ? undefined : Number(hosts) });
    (window as unknown as { opencadWeb: typeof page }).opencadWeb = page;
  }
  const native = isNative();
  if (native) {
    // The native app: the viewport is drawn under this (transparent) page, and sketches
    // are solved by the Rust solver compiled to WebAssembly (OVERHAUL_PLAN F2).
    document.documentElement.classList.add("native");
    const { loadSketchWasm, WasmSketchSystem } = await import("./sketch/wasmSolver");
    await loadSketchWasm();
    setSketchSystemFactory((sk, fixed) => new WasmSketchSystem(sk, fixed));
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
