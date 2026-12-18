/**
 * The page on the native engine (OVERHAUL_PLAN W1d; opt-in with `?engine=native` until W1f):
 * the render worker (`oc-render` on WebGPU, W1c) drawing into a canvas under the transparent
 * UI, as the desktop app's swapchain lies under its webview, and the engine worker (W1b)
 * behind `invoke`, which sends the display meshes it makes straight to the render worker
 * (`RenderMesh::to_bytes`, transferred) on a channel of their own.
 *
 * Without WebGPU the page says why ({@link WebPage.viewport}, `window.opencadWeb`) and stays
 * on today's web build (the TypeScript engine and the three.js viewport); W1f replaces that
 * with the three.js viewport drawing the native engine's level-0 meshes, parts only (owner
 * decision 2026-11-23).
 */
import { useWebIpc } from "../native/tauri";
import { WebEngine } from "./index";
import { DEFAULT_MODULE, startViewport, type RenderInfo, type WebRenderClient } from "./render";

/** What the page runs on, for scripts and debugging (`window.opencadWeb`). */
export interface WebPage {
  /** `webgpu`: the native engine and `oc-render`; `three`: the fallback, with its reason. */
  viewport: { kind: "webgpu"; info: RenderInfo; adapter: string; startMs: number } | { kind: "three"; reason: string };
  engine: WebEngine | null;
  render: WebRenderClient | null;
}

/** The canvas the render worker draws into: the whole window, under the UI. */
function viewCanvas() {
  const c = document.createElement("canvas");
  c.className = "webgpu-view";
  c.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;z-index:-1;display:block";
  document.body.prepend(c);
  return c;
}

/**
 * Starts the render worker and the engine worker and installs them at the `invoke` seam.
 * `engine`: the engine program (`oc-web.js`); `render`: the renderer module.
 */
export async function startWebPage(engine: string, render = DEFAULT_MODULE): Promise<WebPage> {
  const t0 = performance.now();
  const canvas = viewCanvas();
  const mode = await startViewport(canvas, render);
  if (mode.kind !== "webgpu") {
    canvas.remove();
    console.warn(`No WebGPU viewport (${mode.reason}): the page runs on the TypeScript engine.`);
    return { viewport: { kind: "three", reason: mode.reason }, engine: null, render: null };
  }
  const client = mode.client;
  const e = new WebEngine({
    moduleUrl: engine,
    render: (cmd, args, options) => client.command(cmd, args, options) ?? Promise.reject(`${cmd}: not a viewport command`),
    meshes: client.engineChannel(),
  });
  useWebIpc(e);
  return { viewport: { kind: "webgpu", info: client.info, adapter: client.adapter, startMs: performance.now() - t0 }, engine: e, render: client };
}
