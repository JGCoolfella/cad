/// <reference lib="webworker" />
/**
 * The engine worker (OVERHAUL_PLAN W1b): the browser's engine thread. It loads the engine
 * program (`crates/oc-web`) and answers the page's `invoke` commands one at a time, with the
 * desktop app's replies (`oc_engine::request`).
 *
 * Several parts at once regenerate on geometry host workers ([`HostPool`]). The engine
 * program cannot wait for them inside a request (one thread, no shared memory), so a request
 * that needs them is deferred (`oc_engine::hosts`): this worker gets the wanted part jobs,
 * has the host workers regenerate them, hands the results over and runs the request again,
 * which then answers exactly as natively.
 */
import { DEFERRED, BYTES_REPLY, JSON_REPLY, load, own, type OcWeb } from "./module";
import { HostPool } from "./hosts";
import type { EngineIn, EngineOut, MeshOut, RequestStats } from "./protocol";
import { WORK, type WorkFile } from "./workspace";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: EngineOut, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

/** Deferrals of one request before its parts are left to the engine (never reached so far). */
const MAX_ROUNDS = 8;

let mod: OcWeb | null = null;
let pool: HostPool | null = null;
/** Where display meshes go (the render worker's port, W1d); without it they are dropped. */
let meshes: MessagePort | null = null;
/** Requests run one at a time, in arrival order. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Files of `/work` the engine wrote (true), removed or renamed away (false) since the last
 * reply (W1e): the page writes them to the workspace before it answers. Seen by wrapping the
 * file system's `close` (a file opened for writing), `rename` and `unlink`, which every write
 * of the engine goes through (Rust's `std::fs` on Emscripten's syscalls).
 */
const touched = new Map<string, boolean>();
/** Off while the page's own copies are written into `/work`. */
let tracking = true;

function track(FS: OcWeb["m"]["FS"]) {
  const abs = (p: string) => (p.startsWith("/") ? p : `${FS.cwd().replace(/\/$/, "")}/${p}`);
  const note = (p: string | undefined, exists: boolean) => {
    if (tracking && p) touched.set(abs(p), exists);
  };
  const { close, rename, unlink } = FS;
  FS.close = function (stream) {
    const r = close.call(this, stream);
    // O_WRONLY or O_RDWR.
    if (stream && (stream.flags & 3) !== 0) note(stream.path, true);
    return r;
  };
  FS.rename = function (from, to) {
    const r = rename.call(this, from, to);
    note(from, false);
    note(to, true);
    return r;
  };
  FS.unlink = function (path) {
    const r = unlink.call(this, path);
    note(path, false);
    return r;
  };
}

/** What the engine changed in `/work` since the last call, with the bytes of what it wrote. */
function takeFiles(): { files: WorkFile[]; transfer: ArrayBuffer[] } {
  const files: WorkFile[] = [];
  const transfer: ArrayBuffer[] = [];
  if (!touched.size || !mod) return { files, transfer };
  const FS = mod.m.FS;
  for (const [path, exists] of touched) {
    if (!path.startsWith(`${WORK}/`)) continue;
    if (!exists) {
      files.push({ path });
      continue;
    }
    try {
      if (FS.isDir(FS.stat(path).mode)) continue;
      const data = own(FS.readFile(path));
      files.push({ path, data });
      transfer.push(data);
    } catch {
      // Written, then renamed or removed in the same request: its last state is recorded.
    }
  }
  touched.clear();
  return { files, transfer };
}

async function start(m: Extract<EngineIn, { type: "start" }>) {
  const t0 = performance.now();
  mod = await load(m.moduleUrl);
  track(mod.m.FS);
  mod.startEngine(m.hosts, m.budgetMb);
  meshes = m.meshes ?? null;
  if (m.hosts > 0) pool = new HostPool({ moduleUrl: m.moduleUrl, size: m.hosts, faults: m.faults, timeoutMs: m.hostTimeoutMs, started: () => mod?.hostsStarted() });
  post({ type: "ready", identity: mod.identity(), startMs: performance.now() - t0 });
}

/** Runs one command to its end, regenerating deferred parts on the host workers. */
async function serve(cmd: string, args: unknown): Promise<{ kind: number; bytes: Uint8Array; stats: RequestStats }> {
  const m = mod!;
  const stats: RequestStats = { deferrals: 0, hostParts: 0, engineMs: 0, hostsMs: 0 };
  let alone = false;
  for (;;) {
    const t0 = performance.now();
    if (alone) m.setDefer(false);
    const r = m.request(cmd, args);
    if (alone) m.setDefer(true);
    stats.engineMs += performance.now() - t0;
    if (r.kind !== DEFERRED) {
      if (m.takeWarm()) pool?.warm();
      // The meshes the request made leave the engine (natively the renderer takes them).
      for (const x of m.takeMeshes()) {
        const bytes = own(x.bytes);
        meshes?.postMessage({ t: "mesh", handle: x.handle, bytes } satisfies MeshOut, [bytes]);
      }
      return { ...r, stats };
    }
    stats.deferrals++;
    const jobs = m.wanted();
    if (!pool || stats.deferrals > MAX_ROUNDS) {
      alone = true;
      continue;
    }
    const t1 = performance.now();
    const results = await pool.run(jobs);
    stats.hostsMs += performance.now() - t1;
    results.forEach((r, i) => {
      if (!r) return;
      stats.hostParts++;
      m.prepare(i, r.kind, r.payload);
    });
    // A part no host worker could take is regenerated by the engine (as natively).
    alone = results.some((r, i) => !r && jobs[i].length > 0);
  }
}

async function invoke(id: number, cmd: string, args: unknown) {
  try {
    const r = await serve(cmd, args);
    const buf = own(r.bytes);
    const { files, transfer } = takeFiles();
    const f = files.length ? { files } : {};
    if (r.kind === JSON_REPLY) post({ type: "reply", id, ok: true, json: buf, stats: r.stats, ...f }, [buf, ...transfer]);
    else if (r.kind === BYTES_REPLY) post({ type: "reply", id, ok: true, bytes: buf, stats: r.stats, ...f }, [buf, ...transfer]);
    else post({ type: "reply", id, ok: false, error: new TextDecoder().decode(r.bytes), ...f }, transfer);
  } catch (e) {
    if (!stopped(e)) {
      post({ type: "reply", id, ok: false, error: String((e as Error)?.message ?? e) });
      return;
    }
    // The engine program trapped, aborted or exited: what it held is gone.
    post({ type: "reply", id, ok: false, error: `the engine stopped: ${String((e as Error)?.message ?? e)}` });
    post({ type: "fatal", error: String((e as Error)?.stack ?? e) });
    pool?.stop();
    scope.close();
  }
}

/** Whether an exception means the engine program can no longer be used: a WebAssembly trap
 * (Emscripten's abort is one too) or Emscripten's exit. A JavaScript error of this worker's
 * own (a reply it could not hand over) leaves the program as it was. */
function stopped(e: unknown) {
  return e instanceof WebAssembly.RuntimeError || (e as { name?: string })?.name === "ExitStatus" || !mod;
}

/** The workspace's copy written into `/work`, or files removed from it (W1e). */
function mirror(m: Extract<EngineIn, { type: "mirror" }>) {
  const FS = mod!.m.FS;
  tracking = false;
  const failed: string[] = [];
  try {
    if (m.clear) removeTree(FS, WORK, false);
    for (const p of m.remove ?? []) {
      try {
        FS.unlink(p);
      } catch {
        // Not there.
      }
    }
    for (const f of m.files) {
      try {
        if (f.folder) {
          FS.mkdirTree(f.path);
          continue;
        }
        const dir = f.path.replace(/\/[^/]*$/, "");
        if (dir) FS.mkdirTree(dir);
        FS.writeFile(f.path, new Uint8Array(f.data!));
      } catch (e) {
        failed.push(`${f.path}: ${String((e as Error)?.message ?? e)}`);
      }
    }
  } finally {
    tracking = true;
  }
  if (failed.length) post({ type: "reply", id: m.id, ok: false, error: failed.join("; ") });
  else post({ type: "reply", id: m.id, ok: true, json: own(new TextEncoder().encode("null")) });
}

function removeTree(FS: OcWeb["m"]["FS"], dir: string, self: boolean) {
  for (const n of FS.readdir(dir)) {
    if (n === "." || n === "..") continue;
    const p = `${dir}/${n}`;
    if (FS.isDir(FS.stat(p).mode)) removeTree(FS, p, true);
    else FS.unlink(p);
  }
  if (self) FS.rmdir(dir);
}

function memory(id: number) {
  const json = { engineMb: mod ? mod.m.HEAPU8.length / 2 ** 20 : 0, hosts: pool?.memory() ?? [], hostsStarted: pool?.starts ?? 0 };
  const buf = own(new TextEncoder().encode(JSON.stringify(json)));
  post({ type: "reply", id, ok: true, json: buf }, [buf]);
}

function fs(m: Extract<EngineIn, { type: "fs" }>) {
  const FS = mod!.m.FS;
  try {
    let json: unknown = null;
    if (m.op === "write") {
      const dir = m.path.replace(/\/[^/]*$/, "");
      if (dir) FS.mkdirTree(dir);
      FS.writeFile(m.path, new Uint8Array(m.data!));
    } else if (m.op === "mkdir") FS.mkdirTree(m.path);
    else if (m.op === "list") json = FS.readdir(m.path).filter((n) => n !== "." && n !== "..");
    else {
      const b = own(FS.readFile(m.path));
      post({ type: "reply", id: m.id, ok: true, bytes: b }, [b]);
      return;
    }
    const buf = own(new TextEncoder().encode(JSON.stringify(json)));
    post({ type: "reply", id: m.id, ok: true, json: buf }, [buf]);
  } catch (e) {
    post({ type: "reply", id: m.id, ok: false, error: `${m.path}: ${String((e as Error)?.message ?? e)}` });
  }
}

scope.onmessage = (ev: MessageEvent<EngineIn>) => {
  const m = ev.data;
  if (m.type === "start") queue = queue.then(() => start(m)).catch((e) => post({ type: "fatal", error: `the engine did not start: ${String((e as Error)?.message ?? e)}` }));
  else if (m.type === "invoke") queue = queue.then(() => invoke(m.id, m.cmd, m.args));
  else if (m.type === "fs") queue = queue.then(() => fs(m));
  else if (m.type === "mirror") queue = queue.then(() => mirror(m));
  else if (m.type === "memory") queue = queue.then(() => memory(m.id));
};
