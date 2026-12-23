/**
 * The browser version's page (OVERHAUL_PLAN W1d, W1f): the native engine in the engine worker
 * (W1b) behind `invoke`, and a viewport:
 * - **WebGPU** (a hardware adapter): the render worker (`oc-render`, W1c) drawing into a canvas
 *   under the transparent UI, as the desktop app's swapchain lies under its webview; the engine
 *   worker sends the display meshes it makes straight to it (`RenderMesh::to_bytes`,
 *   transferred) on a channel of their own.
 * - **three.js** without WebGPU (or with a software adapter): the frozen three.js viewport
 *   draws the level-0 mesh every rebuild reply carries; parts only, assemblies greyed with
 *   `FALLBACK_NOTE` (owner decisions 2026-11-23 and 2026-12-18).
 * - **none** without WebGL either: the graphics area says so (`Shell`); the engine still runs.
 *
 * The web build (`npm run build:web`) always starts this page; the desktop app's UI build
 * never does (`src/main.tsx`).
 */
import { NO_GRAPHICS, useWebIpc } from "../native/tauri";
import { WebEngine } from "./index";
import { DEFAULT_MODULE, hasWebGl, startViewport, type RenderInfo, type WebRenderClient } from "./render";
import { Workspace, picker, setWorkspace } from "./workspace";

/** What the page runs on, for scripts and debugging (`window.opencadWeb`). */
export interface WebPage {
  /**
   * `webgpu`: `oc-render`; `three`: the three.js fallback, with the reason; `none`: no WebGPU
   * and no WebGL, nothing draws. The engine is the native one in every case.
   */
  viewport: { kind: "webgpu"; info: RenderInfo; adapter: string; startMs: number } | { kind: "three"; reason: string } | { kind: "none"; reason: string };
  engine: WebEngine;
  render: WebRenderClient | null;
  /** Assemblies are available (WebGPU); greyed with `FALLBACK_NOTE` otherwise. */
  assemblies: boolean;
  /** The files the engine sees as `/work` (W1e): a folder of the user's, or the browser's storage. */
  workspace: Workspace | null;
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
 * Starts the render worker (where WebGPU allows) and the engine worker and installs them at
 * the `invoke` seam. `engine`: the engine program (`oc-web.js`); `render`: the renderer module;
 * `hosts`: geometry host workers (default half the logical processors, as the desktop app,
 * W1e decision 1 with OCCT linked in; `?hosts=` for measurements).
 */
export async function startWebPage(engine: string, render = DEFAULT_MODULE, o: { hosts?: number } = {}): Promise<WebPage> {
  const t0 = performance.now();
  const canvas = viewCanvas();
  const mode = await startViewport(canvas, render);
  const client = mode.kind === "webgpu" ? mode.client : null;
  if (!client) canvas.remove();
  const fallbackInfo = client ? "" : hasWebGl() ? "three.js (WebGL)" : "none";
  // The workspace lives in the page (W1b decision 4): a restarted engine gets its files back.
  const workspace = await Workspace.open();
  const e = new WebEngine({
    moduleUrl: engine,
    // Without `oc-render` nothing sends `view_*`; `app_info` names the viewport.
    render: client
      ? (cmd, args, options) => client.command(cmd, args, options) ?? Promise.reject(`${cmd}: not a viewport command`)
      : (cmd) => (cmd === "app_info" ? Promise.resolve(fallbackInfo) : Promise.reject(`${cmd}: the browser draws with three.js (no WebGPU)`)),
    meshes: client?.engineChannel(),
    workspace,
    pickFile: (r) => picker.request(r),
    hosts: o.hosts,
  });
  workspace.attach(e);
  setWorkspace(workspace);
  useWebIpc(e, { view: !!client });
  if (client) return { viewport: { kind: "webgpu", info: client.info, adapter: client.adapter, startMs: performance.now() - t0 }, engine: e, render: client, workspace, assemblies: true };
  const reason = mode.kind === "three" ? mode.reason : "";
  if (fallbackInfo === "none") {
    console.warn(`${NO_GRAPHICS} (${reason})`);
    return { viewport: { kind: "none", reason: `${reason} No WebGL either.` }, engine: e, render: null, workspace, assemblies: false };
  }
  console.warn(`No WebGPU viewport (${reason}): three.js draws the native engine's meshes; assemblies need WebGPU.`);
  return { viewport: { kind: "three", reason }, engine: e, render: null, workspace, assemblies: false };
}
