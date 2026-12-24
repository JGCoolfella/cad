/**
 * The native engine in the browser (OVERHAUL_PLAN W1b): the page's side. `invoke` takes the
 * commands the desktop app's Tauri commands take, with the same arguments and replies, and
 * routes them: `engine_*`, `asm_*` and the text file commands to the **engine worker**
 * (`engine.worker.ts`, with its geometry host workers), `view_*` to the **render worker**
 * (W1c), the window's own commands to small stand-ins here. `src/native/tauri.ts` is the one
 * seam: once installed there (`useWebIpc`), `NativeKernelClient`, `NativeView` and the
 * assembly session run unchanged.
 *
 * An engine worker that traps or aborts is started again; what it held (the open assembly,
 * the regeneration cache) is gone, and the request that stopped it is rejected. The next
 * rebuild sends the whole document again, as every request does. Its files are not lost:
 * they live in the page's workspace (W1e, `workspace.ts`), which gives every engine worker its
 * copy in `/work` before its first request, and gets back what a request wrote there before
 * that request is answered.
 */
import type { EngineIn, EngineOut, Identity, RequestStats, WorkerMemory } from "./protocol";
import type { PickRequest, WorkFile } from "./workspace";

/** The workspace as the engine sees it (`Workspace` in `workspace.ts`). */
export interface WorkspaceLink {
  /** Every file for a new engine worker's `/work`. */
  load(): Promise<WorkFile[]>;
  /** What a request wrote in `/work`, written to the workspace (throws: the request fails). */
  flush(files: WorkFile[]): Promise<void>;
}

export interface WebEngineOptions {
  /** The engine program, `oc-web.js` (with `oc_web.wasm` and, as a side module, OCCT's `libocct.so` beside it). */
  moduleUrl: string;
  /** Geometry host workers (default: half the logical processors, as the desktop app). 0: none. */
  hosts?: number;
  /** Estimated memory for the parts' bodies in the engine worker, MB (default 1024; 0: no limit). */
  budgetMb?: number;
  /** Test faults in host workers (`oc_host::serve::FAULTS`). */
  faults?: boolean;
  /** How long a host worker may take for one part (default 600 s, as the desktop app). */
  hostTimeoutMs?: number;
  /** Where the engine worker sends the display meshes it makes (`MeshOut`, the render
   * worker's port, W1c). Without it they are dropped once the request is answered. Given to
   * the first engine worker only (a port moves once). */
  meshes?: MessagePort;
  /** The render worker's `invoke` for `view_*` commands (W1c). */
  render?: (cmd: string, args?: unknown, options?: { headers?: Record<string, string> }) => Promise<unknown>;
  /** The page's workspace (W1e): mirrored into every engine worker's `/work`, and written back. */
  workspace?: WorkspaceLink;
  /** The browser's Open / Save As dialog over the workspace (`app_pick_file`, W1e): an engine path or null. */
  pickFile?: (r: PickRequest) => Promise<string | null>;
}

/** What the engine worker serves (`oc_engine::request::COMMANDS`). */
export function isEngineCommand(cmd: string) {
  return cmd.startsWith("engine_") || cmd.startsWith("asm_") || cmd.startsWith("drw_") || cmd === "app_read_text" || cmd === "app_write_text";
}

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void };

export class WebEngine {
  private worker!: Worker;
  private next = 1;
  private pending = new Map<number, Pending>();
  private started!: Promise<{ identity: Identity; startMs: number }>;
  /** Requests wait, in order, while a new engine worker is given its copy of the workspace. */
  private holding = false;
  private held: (() => void)[] = [];
  /** The last engine worker's copy of the workspace: files and bytes, the time to read them
   * from the workspace, and until the engine had them (its start included). */
  mirrorStats = { files: 0, bytes: 0, readMs: 0, ms: 0 };
  /** Engine workers started (restarts after a trap included). */
  starts = 0;
  /** The last request's statistics (deferrals, host parts, times). */
  lastStats: RequestStats | null = null;

  constructor(readonly o: WebEngineOptions) {
    this.start();
  }

  private start() {
    const w = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
    this.worker = w;
    this.starts++;
    this.started = new Promise((resolve, reject) => {
      const first = (ev: MessageEvent<EngineOut>) => {
        if (ev.data.type === "ready") resolve(ev.data);
        else if (ev.data.type === "fatal") reject(new Error(ev.data.error));
      };
      w.addEventListener("message", first, { once: true });
    });
    this.started.catch(() => {});
    w.addEventListener("message", (ev: MessageEvent<EngineOut>) => this.onMessage(w, ev.data));
    w.addEventListener("error", (ev) => this.lost(w, (ev as ErrorEvent).message ?? "the engine worker failed"));
    const hosts = this.o.hosts ?? Math.max(1, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 2) / 2));
    const meshes = this.starts === 1 ? this.o.meshes : undefined;
    w.postMessage({ type: "start", moduleUrl: this.o.moduleUrl, hosts, budgetMb: this.o.budgetMb ?? 1024, faults: this.o.faults, hostTimeoutMs: this.o.hostTimeoutMs, meshes } satisfies EngineIn, meshes ? [meshes] : []);
    // The workspace's files before the first request (the worker answers messages in order).
    const ws = this.o.workspace;
    if (ws) {
      const t0 = performance.now();
      this.holding = true;
      ws.load()
        .then((files) => {
          if (w !== this.worker) return;
          const stats = (this.mirrorStats = { files: files.filter((f) => !f.folder).length, bytes: files.reduce((n, f) => n + (f.data?.byteLength ?? 0), 0), readMs: performance.now() - t0, ms: 0 });
          // The worker answers in order: requests sent after this message see the files.
          this.post({ type: "mirror", id: this.next++, files }, files.flatMap((f) => (f.data ? [f.data] : []))).then(
            () => (stats.ms = performance.now() - t0),
            (e) => console.error("the workspace was not given to the engine:", e),
          );
        })
        .catch((e) => console.error("the workspace was not read for the engine:", e))
        .finally(() => {
          if (w !== this.worker) return;
          this.holding = false;
          const held = this.held;
          this.held = [];
          held.forEach((f) => f());
        });
    }
  }

  /** The engine program's identity and start time, once started. */
  ready() {
    return this.started;
  }

  private onMessage(w: Worker, m: EngineOut) {
    if (m.type === "reply") {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      const answer = () => {
        if (!m.ok) return p.reject(m.error);
        if (m.stats) this.lastStats = m.stats;
        if (m.bytes) p.resolve(m.bytes);
        else p.resolve(JSON.parse(new TextDecoder().decode(m.json!)));
      };
      // What the request wrote reaches the workspace before the request is answered (a save
      // has saved when it says so); a write that fails fails the request.
      if (m.files?.length && this.o.workspace) {
        this.o.workspace.flush(m.files).then(answer, (e) => p.reject(String((e as Error)?.message ?? e)));
      } else answer();
    } else if (m.type === "fatal") this.lost(w, m.error);
  }

  /** The engine worker stopped: its pending requests fail, and another engine starts. */
  private lost(w: Worker, why: string) {
    if (w !== this.worker) return;
    w.terminate();
    for (const p of this.pending.values()) p.reject(`the engine stopped: ${why}`);
    this.pending.clear();
    this.start();
  }

  private post(m: EngineIn, transfer: Transferable[] = []) {
    return new Promise<unknown>((resolve, reject) => {
      this.pending.set((m as { id: number }).id, { resolve, reject });
      this.worker.postMessage(m, transfer);
    });
  }

  /** Sends `m` now, or once the engine worker has its copy of the workspace. */
  private send(m: EngineIn, transfer: Transferable[] = []) {
    if (!this.holding) return this.post(m, transfer);
    return new Promise<unknown>((ok, fail) => this.held.push(() => void this.post(m, transfer).then(ok, fail)));
  }

  /** A command of the engine (`isEngineCommand`), as Tauri's `invoke` answers it. */
  request(cmd: string, args?: unknown) {
    return this.send({ type: "invoke", id: this.next++, cmd, args: args ?? null });
  }

  /** The engine's file system (`/work`, the workspace's copy): write a file (a test hook:
   * written there only, not to the workspace). */
  writeFile(path: string, data: Uint8Array) {
    const copy = data.slice().buffer;
    return this.send({ type: "fs", id: this.next++, op: "write", path, data: copy }, [copy]);
  }

  /** The workspace's files written into `/work` (not reported back as changes). Sent at
   * once, not held behind the start's copy: the workspace calls it while it holds its own
   * lock, which that copy waits for (and the copy, read later, has the file anyway). */
  mirror(files: WorkFile[]) {
    return this.post({ type: "mirror", id: this.next++, files }, files.flatMap((f) => (f.data ? [f.data] : [])));
  }

  /** Files removed from `/work` (`clear`: everything in it). */
  unmirror(paths: string[], clear = false) {
    return this.post({ type: "mirror", id: this.next++, files: [], remove: paths, clear });
  }

  /** The engine worker's and its host workers' memory (W1e measurements). */
  memory() {
    return this.send({ type: "memory", id: this.next++ }) as Promise<WorkerMemory>;
  }

  /** Stops the engine worker and starts another, as after a trap (tests: the workspace comes back). */
  restart(why = "restarted") {
    this.lost(this.worker, why);
  }

  readFile(path: string) {
    return this.send({ type: "fs", id: this.next++, op: "read", path }) as Promise<ArrayBuffer>;
  }

  list(path: string) {
    return this.send({ type: "fs", id: this.next++, op: "list", path }) as Promise<string[]>;
  }

  stop() {
    this.worker.terminate();
  }

  /**
   * The desktop app's `app_process_stats` in the browser: the page's JavaScript heap and
   * every worker's WebAssembly memory (MB), the engine worker's and the host workers' apart.
   * WebAssembly memory never shrinks, so it is also each worker's peak.
   */
  private async processStats() {
    const heap = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0;
    const m = await this.memory().catch(() => null);
    const hostsMb = m ? m.hosts.reduce((n, h) => n + h.mb, 0) : 0;
    const hostsPeakMb = m ? m.hosts.reduce((n, h) => n + h.peakMb, 0) : 0;
    const pageMb = heap / 2 ** 20;
    const engineMb = m?.engineMb ?? 0;
    return {
      workingSetMb: pageMb + engineMb + hostsMb,
      peakMb: pageMb + engineMb + hostsPeakMb,
      threads: 0,
      cpus: globalThis.navigator?.hardwareConcurrency ?? 0,
      hosts: m ? m.hosts.filter((h) => h.mb > 0).length : 0,
      hostsWorkingSetMb: hostsMb,
      hostsPeakMb,
      // The browser's own: per worker.
      pageHeapMb: pageMb,
      engineMb,
      hostWorkersMb: m?.hosts ?? [],
      hostsStarted: m?.hostsStarted ?? 0,
    };
  }

  /**
   * Tauri's `invoke` in the browser: engine commands to the engine worker, `view_*` to the
   * render worker, the window's commands answered here. Rejections are the error text, as
   * Tauri's are.
   */
  invoke = <T>(cmd: string, args?: unknown, options?: { headers?: Record<string, string> }): Promise<T> => {
    if (isEngineCommand(cmd)) return this.request(cmd, args) as Promise<T>;
    if (cmd.startsWith("view_") || cmd === "app_info") {
      if (this.o.render) return this.o.render(cmd, args, options) as Promise<T>;
      return Promise.reject(`${cmd}: no viewport in the browser yet (W1c)`);
    }
    switch (cmd) {
      case "app_ready":
      case "app_close":
        return Promise.resolve(null as T);
      case "app_doc":
        if (typeof document !== "undefined") document.title = (args as { title: string }).title;
        return Promise.resolve(null as T);
      // No native file dialogs in the browser: the workspace's own (W1e).
      case "app_pick_file":
        return (this.o.pickFile?.(args as PickRequest) ?? Promise.resolve(null)) as Promise<T>;
      case "app_process_stats":
        return this.processStats() as Promise<T>;
      default:
        return Promise.reject(`${cmd}: not available in the browser`);
    }
  };
}
