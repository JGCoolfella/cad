/**
 * The native desktop app (`crates/oc-app`, Tauri 2) hosts this UI in a transparent webview
 * over its wgpu viewport. These helpers detect it and call its commands through Tauri's
 * IPC (the internal entry point `@tauri-apps/api` wraps; no extra dependency).
 *
 * In the browser on the native engine (OVERHAUL_PLAN W1b) the same commands go to Web
 * Workers instead (`src/web/`, installed with [`useWebIpc`]): this is the one seam, and
 * everything that calls `invoke` runs unchanged.
 */
export interface TauriInternals {
  invoke<T>(cmd: string, args?: unknown, options?: { headers?: Record<string, string> }): Promise<T>;
}

/** The browser's engine and render workers, when the page runs the native engine. */
let web: TauriInternals | undefined;
/** The browser page draws with `oc-render` on WebGPU (false: the three.js fallback, W1f). */
let webView = false;

/**
 * Routes `invoke` to the browser's workers (`src/web/`) instead of Tauri's IPC. `view`: the
 * page draws with `oc-render` on WebGPU; without it the three.js viewport draws the engine's
 * level-0 meshes, parts only (W1 design point 4).
 */
export function useWebIpc(t: TauriInternals | undefined, o: { view?: boolean } = {}) {
  web = t;
  webView = !!t && o.view !== false;
}

function tauri(): TauriInternals | undefined {
  return (globalThis as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
}

function internals(): TauriInternals | undefined {
  return tauri() ?? web;
}

/** Running on the native engine: inside the native app (Tauri), or a browser page whose
 * commands go to the engine's Web Workers ([`useWebIpc`]); not the TypeScript engine. */
export function isNative(): boolean {
  return !!internals();
}

/** Inside the native desktop app (Tauri), not a browser page. */
export function isTauri(): boolean {
  return !!tauri();
}

/** The viewport is `oc-render` (`NativeView`): the native app, or a browser page on WebGPU.
 * False in the browser's three.js fallback, which runs the native engine all the same. */
export function hasNativeView(): boolean {
  return !!tauri() || (!!web && webView);
}

/**
 * Assemblies need the native engine and its renderer (instances drawn and picked on the GPU):
 * the native app, or the browser on WebGPU. Greyed elsewhere, with {@link assembliesNote}.
 */
export function assembliesAvailable(): boolean {
  return isNative() && hasNativeView();
}

/** The graphics area's message when nothing can draw (W1d decision 3). */
export const NO_GRAPHICS = "This browser cannot draw 3D graphics: it has no WebGPU and no WebGL.";

/** Shown where assemblies are greyed in the browser's three.js fallback. */
export const FALLBACK_NOTE = "Assemblies need WebGPU, which this browser does not offer. Parts work as usual.";

/** Why assemblies are greyed, for tooltips and messages. */
export function assembliesNote(): string {
  return isNative() ? FALLBACK_NOTE : "Assemblies need the OpenCAD desktop app or the browser version.";
}

/**
 * Commands sent and not yet answered, for the stuck-state dump of the native check runs
 * (`DUMP` in `crates/oc-app/src/smoke.rs` reads `globalThis.__opencadIpc`).
 */
const ipc = { pending: new Map<number, { cmd: string; t: number }>(), next: 1, sent: 0, done: 0 };
(globalThis as unknown as { __opencadIpc: typeof ipc }).__opencadIpc = ipc;

export function invoke<T>(cmd: string, args?: unknown, options?: { headers?: Record<string, string> }): Promise<T> {
  const t = internals();
  if (!t) return Promise.reject(new Error(`not in the native app (${cmd})`));
  const id = ipc.next++;
  ipc.sent++;
  ipc.pending.set(id, { cmd, t: performance.now() });
  return t.invoke<T>(cmd, args, options).finally(() => {
    ipc.pending.delete(id);
    ipc.done++;
  });
}
