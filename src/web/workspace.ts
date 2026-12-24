/**
 * The browser's workspace (OVERHAUL_PLAN W1e, W1 design point 5): the files the native
 * engine sees as `/work`. Assemblies refer to their parts by path, so the browser needs a
 * folder with paths, not the single-file pickers of today's web build.
 *
 * The workspace is a folder the user chose (the File System Access API's
 * `showDirectoryPicker`, read and write; Chromium keeps the handle, and the permission is
 * asked again by a click on the next visit) or, where there is none or before one is chosen,
 * the browser's private file system (OPFS, a folder of its own there), with files imported
 * and downloaded (one file, or the whole workspace as a zip). Both are a
 * `FileSystemDirectoryHandle`, so everything else is one code path.
 *
 * The workspace lives in the page, not in the engine worker (W1b decision 4): the engine
 * worker gets a copy of the files it reads (`.ocpart`, `.ocasm`, STEP) in its in-memory
 * `/work` when it starts (again after a restart), and the files it writes there are written
 * to the workspace before the request that wrote them is answered (`flush`). Files changed in
 * the folder from outside (the desktop app on the same folder) reach the engine when the
 * browser's file dialog opens (`sync`).
 */

/** The engine's working folder, the workspace's mirror (`crates/oc-web`'s `WORK`). */
export const WORK = "/work";

/** The files the engine is given: what it opens (parts, assemblies, STEP). */
export const MIRRORED = /\.(ocpart|ocasm|ocdrw|step|stp)$/i;

/** Folders never walked: hidden ones (`.git`) and package trees. */
const SKIPPED = (name: string) => name.startsWith(".") || name === "node_modules";

/** A file for the engine's `/work`, or one the engine wrote there (`data` absent: removed),
 * or a folder (`folder`: the engine saves into folders that hold no file yet). */
export interface WorkFile {
  /** The engine's path, `/work/...`. */
  path: string;
  data?: ArrayBuffer;
  folder?: boolean;
}

/** What the workspace needs of the engine (`WebEngine`). */
export interface WorkspaceEngine {
  /** Writes files into `/work` (the engine does not report them back as changes). */
  mirror(files: WorkFile[]): Promise<unknown>;
  /** Removes files from `/work` (`clear`: everything in it). */
  unmirror(paths: string[], clear?: boolean): Promise<unknown>;
}

export interface Entry {
  /** The path in the workspace, `/`-separated, no leading `/`. */
  path: string;
  name: string;
  folder: boolean;
  size: number;
  modified: number;
}

/** The engine's path of a workspace path, and back (null: not in the workspace). */
export const enginePath = (rel: string) => `${WORK}/${rel.replace(/^\/+/, "")}`.replace(/\/+$/, "");
export function workspacePath(path: string): string | null {
  const p = path.replace(/\\/g, "/").replace(/\/+/g, "/");
  if (p === WORK) return "";
  return p.startsWith(`${WORK}/`) ? p.slice(WORK.length + 1) : null;
}

/** `a/b/c.txt` → `["a/b", "c.txt"]`. */
const split = (rel: string): [string, string] => {
  const i = rel.lastIndexOf("/");
  return i < 0 ? ["", rel] : [rel.slice(0, i), rel.slice(i + 1)];
};

// ------------------------------------------------------------------ the folder handle kept

type Perm = { mode: "readwrite" };
type Permissions = { queryPermission?(p: Perm): Promise<PermissionState>; requestPermission?(p: Perm): Promise<PermissionState> };
type PickerWindow = Window & { showDirectoryPicker?: (o?: object) => Promise<FileSystemDirectoryHandle> };

const DB = "opencad-workspace";
const STORE = "handles";

function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(undefined);
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => resolve(undefined);
    open.onsuccess = () => {
      try {
        const tx = open.result.transaction(STORE, mode);
        const r = run(tx.objectStore(STORE));
        r.onsuccess = () => resolve(r.result as T);
        r.onerror = () => resolve(undefined);
        tx.oncomplete = () => open.result.close();
      } catch {
        resolve(undefined);
      }
    };
  });
}

/** The folder chosen last (kept between visits), or null. */
export const keptFolder = () => idb<FileSystemDirectoryHandle>("readonly", (s) => s.get("folder")).then((h) => h ?? null);
const keepFolder = (h: FileSystemDirectoryHandle | null) => idb("readwrite", (s) => (h ? s.put(h, "folder") : s.delete("folder")));

/** The browser's private file system: the workspace's folder in it. */
async function browserStorage(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("workspace", { create: true });
}

// ------------------------------------------------------------------ the workspace

export type WorkspaceKind = "folder" | "browser";

export class Workspace {
  /** What the engine was given: workspace path → `size:modified` of the file then. */
  private stamps = new Map<string, string>();
  private engine: WorkspaceEngine | null = null;
  /** One change at a time (flushes, syncs, switches). */
  private lock: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>();
  /** A folder chosen on an earlier visit whose permission must be asked again (with a click). */
  pending: FileSystemDirectoryHandle | null = null;
  private persisted = false;

  constructor(
    public root: FileSystemDirectoryHandle,
    public kind: WorkspaceKind,
  ) {}

  /** The folder chosen last if the browser still allows it, else the browser's storage. */
  static async open(): Promise<Workspace> {
    const kept = await keptFolder().catch(() => null);
    if (kept) {
      const p = await (kept as unknown as Permissions).queryPermission?.({ mode: "readwrite" }).catch(() => "denied" as PermissionState);
      if (p === "granted") return new Workspace(kept, "folder");
    }
    const w = new Workspace(await browserStorage(), "browser");
    w.pending = kept;
    return w;
  }

  /** Whether this browser lets the page use a folder of the user's (Chromium). */
  static canChooseFolder() {
    return typeof window !== "undefined" && typeof (window as PickerWindow).showDirectoryPicker === "function";
  }

  get name() {
    return this.kind === "browser" ? "Browser storage" : this.root.name;
  }

  /** Called when the workspace or its files change (the file dialog redraws). */
  subscribe(f: () => void) {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  }

  private changed() {
    for (const f of this.listeners) f();
  }

  private serial<T>(f: () => Promise<T>): Promise<T> {
    const r = this.lock.then(f, f);
    this.lock = r.catch(() => {});
    return r;
  }

  // ---------------------------------------------------------------- handles

  private async dir(rel: string, create = false): Promise<FileSystemDirectoryHandle> {
    let d = this.root;
    for (const part of rel.split("/").filter(Boolean)) d = await d.getDirectoryHandle(part, { create });
    return d;
  }

  private async file(rel: string, create = false): Promise<FileSystemFileHandle> {
    const [dir, name] = split(rel);
    return (await this.dir(dir, create)).getFileHandle(name, { create });
  }

  /** The folders and files in `dir` (one level), folders first, by name. */
  async list(dir = ""): Promise<Entry[]> {
    const d = await this.dir(dir);
    const out: Entry[] = [];
    for await (const [name, h] of (d as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
      const path = dir ? `${dir}/${name}` : name;
      if (h.kind === "directory") {
        if (!SKIPPED(name)) out.push({ path, name, folder: true, size: 0, modified: 0 });
      } else {
        const f = await (h as FileSystemFileHandle).getFile();
        out.push({ path, name, folder: false, size: f.size, modified: f.lastModified });
      }
    }
    return out.sort((p, q) => (p.folder === q.folder ? p.name.localeCompare(q.name, undefined, { numeric: true, sensitivity: "base" }) : p.folder ? -1 : 1));
  }

  /** Every file below `dir` (hidden folders and package trees left out); `folders`: the
   * folders too, each before its files. */
  async walk(dir = "", folders = false): Promise<Entry[]> {
    const out: Entry[] = [];
    for (const e of await this.list(dir)) {
      if (e.folder) {
        if (folders) out.push(e);
        out.push(...(await this.walk(e.path, folders)));
      } else out.push(e);
    }
    return out;
  }

  async exists(rel: string) {
    try {
      await this.file(rel);
      return true;
    } catch {
      return false;
    }
  }

  async isFolder(rel: string) {
    try {
      await this.dir(rel);
      return true;
    } catch {
      return false;
    }
  }

  async read(rel: string): Promise<Uint8Array> {
    return new Uint8Array(await (await (await this.file(rel)).getFile()).arrayBuffer());
  }

  /** Writes a file of the workspace (its folders made) and gives it to the engine. */
  write(rel: string, data: Uint8Array | ArrayBuffer) {
    return this.serial(async () => {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      await this.put(rel, bytes);
      if (this.engine && MIRRORED.test(rel)) {
        await this.engine.mirror([{ path: enginePath(rel), data: bytes.slice().buffer as ArrayBuffer }]);
        await this.stamp(rel);
      }
      this.changed();
    });
  }

  private async put(rel: string, bytes: Uint8Array) {
    if (this.kind === "browser" && !this.persisted) {
      // Ask the browser to keep its storage (Chromium decides by itself, without a prompt).
      this.persisted = true;
      void navigator.storage?.persist?.().catch(() => {});
    }
    const w = await (await this.file(rel, true)).createWritable();
    await w.write(bytes as unknown as FileSystemWriteChunkType);
    await w.close();
  }

  private async stamp(rel: string) {
    try {
      const f = await (await this.file(rel)).getFile();
      this.stamps.set(rel, `${f.size}:${f.lastModified}`);
    } catch {
      this.stamps.delete(rel);
    }
  }

  /** Makes a folder of the workspace (and the engine's copy: Save As may write into it). */
  mkdir(rel: string) {
    return this.serial(async () => {
      await this.dir(rel, true);
      if (this.engine) await this.engine.mirror([{ path: enginePath(rel), folder: true }]);
      this.changed();
    });
  }

  /** Removes a file of the workspace, and the engine's copy. */
  remove(rel: string) {
    return this.serial(async () => {
      await this.drop(rel);
      if (this.engine && this.stamps.has(rel)) await this.engine.unmirror([enginePath(rel)]);
      this.stamps.delete(rel);
      this.changed();
    });
  }

  private async drop(rel: string) {
    const [dir, name] = split(rel);
    try {
      await (await this.dir(dir)).removeEntry(name);
    } catch (e) {
      if ((e as DOMException)?.name !== "NotFoundError") throw e;
    }
  }

  // ---------------------------------------------------------------- the engine's copy

  /** Gives the engine its copy of the workspace now (`attach`), and after every restart (`load`). */
  attach(engine: WorkspaceEngine) {
    this.engine = engine;
  }

  /** Every file the engine reads, for its `/work` (at its start, or after a restart). */
  load(): Promise<WorkFile[]> {
    return this.serial(async () => {
      this.stamps.clear();
      const out: WorkFile[] = [];
      for (const e of await this.walk("", true)) {
        if (e.folder) {
          out.push({ path: enginePath(e.path), folder: true });
          continue;
        }
        if (!MIRRORED.test(e.name)) continue;
        try {
          const f = await (await this.file(e.path)).getFile();
          out.push({ path: enginePath(e.path), data: await f.arrayBuffer() });
          this.stamps.set(e.path, `${f.size}:${f.lastModified}`);
        } catch {
          // Gone or unreadable since the walk: left out.
        }
      }
      return out;
    });
  }

  /**
   * Files the engine wrote, removed or renamed in `/work` (one request's), written to the
   * workspace. Throws when one could not be written (the request that wrote it fails: a save
   * must not say it saved).
   */
  flush(files: WorkFile[]) {
    return this.serial(async () => {
      for (const f of files) {
        const rel = workspacePath(f.path);
        if (rel === null || rel === "") continue;
        try {
          if (f.folder) await this.dir(rel, true);
          else if (f.data) {
            await this.put(rel, new Uint8Array(f.data));
            if (MIRRORED.test(rel)) await this.stamp(rel);
          } else {
            await this.drop(rel);
            this.stamps.delete(rel);
          }
        } catch (e) {
          throw new Error(`${rel} was not written to ${this.kind === "browser" ? "the browser's storage" : `the folder ${this.root.name}`}: ${(e as Error)?.message ?? e}`);
        }
      }
      if (files.length) this.changed();
    });
  }

  /**
   * Brings the engine's copy up to date with the workspace: files changed or added from
   * outside are given to it again, files removed are removed. Returns what moved.
   */
  sync(): Promise<{ written: number; removed: number }> {
    return this.serial(async () => {
      if (!this.engine) return { written: 0, removed: 0 };
      const seen = new Set<string>();
      const give: WorkFile[] = [];
      for (const e of await this.walk("", true)) {
        if (e.folder) {
          // Folders are cheap: all of them, so the engine can save into new ones.
          give.push({ path: enginePath(e.path), folder: true });
          continue;
        }
        if (!MIRRORED.test(e.name)) continue;
        seen.add(e.path);
        const s = `${e.size}:${e.modified}`;
        if (this.stamps.get(e.path) === s) continue;
        try {
          give.push({ path: enginePath(e.path), data: await (await (await this.file(e.path)).getFile()).arrayBuffer() });
          this.stamps.set(e.path, s);
        } catch {
          // Gone since the walk.
        }
      }
      const gone = [...this.stamps.keys()].filter((p) => !seen.has(p));
      if (give.length) await this.engine.mirror(give);
      if (gone.length) await this.engine.unmirror(gone.map(enginePath));
      gone.forEach((p) => this.stamps.delete(p));
      return { written: give.filter((f) => !f.folder).length, removed: gone.length };
    });
  }

  /** Makes `root` the workspace: the engine's `/work` emptied and given its files. */
  private async switchTo(root: FileSystemDirectoryHandle, kind: WorkspaceKind) {
    this.root = root;
    this.kind = kind;
    this.pending = null;
    if (this.engine) {
      await this.engine.unmirror([], true);
      const files = await this.load();
      if (files.length) await this.engine.mirror(files);
    }
    this.changed();
  }

  /** Asks the user for a folder (File System Access API) and makes it the workspace. False: cancelled. */
  async chooseFolder(): Promise<boolean> {
    const pick = (window as PickerWindow).showDirectoryPicker;
    if (!pick) return false;
    let h: FileSystemDirectoryHandle;
    try {
      h = await pick.call(window, { id: "opencad-workspace", mode: "readwrite" });
    } catch (e) {
      if ((e as DOMException)?.name === "AbortError") return false;
      throw e;
    }
    await keepFolder(h);
    await this.serial(() => this.switchTo(h, "folder"));
    return true;
  }

  /** The folder of an earlier visit again, once the user allows it (needs a click). */
  async reconnect(): Promise<boolean> {
    const h = this.pending;
    if (!h) return false;
    const p = await (h as unknown as Permissions).requestPermission?.({ mode: "readwrite" });
    if (p !== "granted") return false;
    await this.serial(() => this.switchTo(h, "folder"));
    return true;
  }

  /** Back to the browser's own storage (the folder is forgotten). */
  async useBrowserStorage() {
    await keepFolder(null);
    const root = await browserStorage();
    await this.serial(() => this.switchTo(root, "browser"));
  }

  /** Copies files (from `<input type=file>`, a folder's keeping their relative paths) into `dir`. */
  async importFiles(files: ArrayLike<File>, dir = "") {
    for (const f of Array.from(files)) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      await this.write(dir ? `${dir}/${rel}` : rel, new Uint8Array(await f.arrayBuffer()));
    }
  }

  /** The zip of every file below `dir` (paths relative to it). */
  async zip(dir = ""): Promise<Uint8Array> {
    const { zip } = await import("./zip");
    const entries = [];
    for (const e of await this.walk(dir)) entries.push({ path: dir ? e.path.slice(dir.length + 1) : e.path, data: await this.read(e.path), modified: new Date(e.modified) });
    return zip(entries);
  }

  /** Downloads one file, or (a folder, `""` the whole workspace) a zip of it. */
  async download(rel = "") {
    const folder = rel === "" || (await this.isFolder(rel));
    const name = folder ? `${rel ? split(rel)[1] : this.kind === "browser" ? "OpenCAD workspace" : this.root.name}.zip` : split(rel)[1];
    const data = folder ? await this.zip(rel) : await this.read(rel);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data as BlobPart]));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }
}

// ------------------------------------------------------------------ the file dialog's requests

/** `app_pick_file`'s arguments (the native dialog's, `crates/oc-app/src/dialog.rs`). */
export interface PickRequest {
  save: boolean;
  kinds: string[];
  name: string | null;
}

type Pick = PickRequest & { done: (path: string | null) => void };

/**
 * The browser's Open and Save As dialog requests: `app_pick_file` asks here, the UI's dialog
 * host (`src/ui/FileDialog.tsx`) answers with an engine path (`/work/...`) or null.
 */
class Picker {
  current: Pick | null = null;
  private listeners = new Set<() => void>();

  subscribe(f: () => void) {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  }

  request(r: PickRequest): Promise<string | null> {
    // One dialog at a time, as the native one is modal.
    this.current?.done(null);
    return new Promise((resolve) => {
      const p: Pick = {
        ...r,
        done: (path) => {
          if (this.current === p) this.current = null;
          resolve(path);
          this.listeners.forEach((f) => f());
        },
      };
      this.current = p;
      this.listeners.forEach((f) => f());
    });
  }
}

export const picker = new Picker();

/** The page's workspace, once the native engine runs (`src/web/page.ts`). */
let current: Workspace | null = null;
export const setWorkspace = (w: Workspace | null) => (current = w);
export const workspace = () => current;
