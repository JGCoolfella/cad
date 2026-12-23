import { describe, expect, it } from "vitest";
import { Workspace, enginePath, workspacePath, type WorkFile, type WorkspaceEngine } from "./workspace";
import { crc32, unzip, zip } from "./zip";

/** An in-memory `FileSystemDirectoryHandle` (the parts the workspace uses). */
class Dir {
  kind = "directory" as const;
  items = new Map<string, Dir | Fil>();
  constructor(public name: string) {}
  async getDirectoryHandle(n: string, o?: { create?: boolean }) {
    let d = this.items.get(n);
    if (!d && o?.create) this.items.set(n, (d = new Dir(n)));
    if (!(d instanceof Dir)) throw new DOMException(n, "NotFoundError");
    return d;
  }
  async getFileHandle(n: string, o?: { create?: boolean }) {
    let f = this.items.get(n);
    if (!f && o?.create) this.items.set(n, (f = new Fil(n)));
    if (!(f instanceof Fil)) throw new DOMException(n, "NotFoundError");
    return f;
  }
  async removeEntry(n: string) {
    if (!this.items.delete(n)) throw new DOMException(n, "NotFoundError");
  }
  async *entries() {
    yield* this.items.entries();
  }
}
let clock = 1000;
class Fil {
  kind = "file" as const;
  data = new Uint8Array(0);
  modified = clock++;
  constructor(public name: string) {}
  async getFile() {
    const f = new File([this.data as BlobPart], this.name, { lastModified: this.modified });
    return f;
  }
  async createWritable() {
    const chunks: Uint8Array[] = [];
    return {
      write: async (d: Uint8Array | string) => void chunks.push(typeof d === "string" ? new TextEncoder().encode(d) : d),
      close: async () => {
        this.data = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
        let o = 0;
        for (const c of chunks) (this.data.set(c, o), (o += c.length));
        this.modified = clock++;
      },
    };
  }
}

/** The engine's `/work` as the workspace fills it. */
class Engine implements WorkspaceEngine {
  work = new Map<string, string>();
  folders = new Set<string>();
  async mirror(files: WorkFile[]) {
    for (const f of files) {
      if (f.folder) this.folders.add(f.path);
      else this.work.set(f.path, new TextDecoder().decode(f.data));
    }
  }
  async unmirror(paths: string[], clear = false) {
    if (clear) this.work.clear();
    for (const p of paths) this.work.delete(p);
  }
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

async function setup() {
  const root = new Dir("root");
  const ws = new Workspace(root as unknown as FileSystemDirectoryHandle, "browser");
  await ws.write("parts/a.ocpart", enc("A"));
  await ws.write("parts/b.ocpart", enc("B"));
  await ws.write("asm.ocasm", enc("ASM"));
  await ws.write("notes.txt", enc("not for the engine"));
  await ws.write(".git/x.ocpart", enc("hidden"));
  const engine = new Engine();
  ws.attach(engine);
  await engine.mirror(await ws.load());
  return { root, ws, engine };
}

describe("workspace", () => {
  it("maps engine paths", () => {
    expect(enginePath("a/b.ocpart")).toBe("/work/a/b.ocpart");
    expect(workspacePath("/work/a/b.ocpart")).toBe("a/b.ocpart");
    expect(workspacePath("\\work\\a\\b.ocpart")).toBe("a/b.ocpart");
    expect(workspacePath("/work")).toBe("");
    expect(workspacePath("/tmp/x")).toBeNull();
  });

  it("gives the engine the files it reads, hidden folders left out", async () => {
    const { engine, ws } = await setup();
    expect([...engine.work.keys()].sort()).toEqual(["/work/asm.ocasm", "/work/parts/a.ocpart", "/work/parts/b.ocpart"]);
    expect((await ws.list("")).map((e) => e.name)).toEqual(["parts", "asm.ocasm", "notes.txt"]);
    // Folders too, empty ones included: Save As may write into them.
    await ws.mkdir("empty");
    expect([...engine.folders].sort()).toEqual(["/work/empty", "/work/parts"]);
  });

  it("writes what the engine wrote, renamed or removed", async () => {
    const { ws, root } = await setup();
    await ws.flush([{ path: "/work/out/new.ocasm", data: enc("NEW").buffer as ArrayBuffer }, { path: "/work/parts/b.ocpart" }, { path: "/work/out/missing.tmp" }, { path: "/tmp/elsewhere", data: enc("x").buffer as ArrayBuffer }]);
    expect(dec(await ws.read("out/new.ocasm"))).toBe("NEW");
    expect(await ws.exists("parts/b.ocpart")).toBe(false);
    expect(root.items.has("tmp")).toBe(false);
  });

  it("a write that fails fails the flush", async () => {
    const { ws, root } = await setup();
    (root.items.get("parts") as Dir).getFileHandle = async () => {
      throw new DOMException("denied", "NotAllowedError");
    };
    await expect(ws.flush([{ path: "/work/parts/c.ocpart", data: enc("C").buffer as ArrayBuffer }])).rejects.toThrow(/parts\/c\.ocpart was not written to the browser's storage: denied/);
  });

  it("brings the engine's copy up to date with changes from outside", async () => {
    const { ws, engine, root } = await setup();
    expect(await ws.sync()).toEqual({ written: 0, removed: 0 });
    const parts = root.items.get("parts") as Dir;
    const a = parts.items.get("a.ocpart") as Fil;
    const w = await a.createWritable();
    await w.write(enc("A2"));
    await w.close();
    parts.items.delete("b.ocpart");
    const c = await parts.getFileHandle("c.ocpart", { create: true });
    const wc = await c.createWritable();
    await wc.write(enc("C"));
    await wc.close();
    expect(await ws.sync()).toEqual({ written: 2, removed: 1 });
    expect(engine.work.get("/work/parts/a.ocpart")).toBe("A2");
    expect(engine.work.get("/work/parts/c.ocpart")).toBe("C");
    expect(engine.work.has("/work/parts/b.ocpart")).toBe(false);
    // What the engine wrote itself is not given back.
    await ws.flush([{ path: "/work/parts/d.ocpart", data: enc("D").buffer as ArrayBuffer }]);
    expect(await ws.sync()).toEqual({ written: 0, removed: 0 });
  });

  it("files imported keep their folders", async () => {
    const { ws, engine } = await setup();
    const f = new File(["P"], "p.ocpart");
    Object.defineProperty(f, "webkitRelativePath", { value: "proj/sub/p.ocpart" });
    await ws.importFiles([f, new File(["Q"], "q.ocpart")], "in");
    expect(dec(await ws.read("in/proj/sub/p.ocpart"))).toBe("P");
    expect(engine.work.get("/work/in/q.ocpart")).toBe("Q");
  });

  it("zips the workspace", async () => {
    const { ws } = await setup();
    const files = await unzip(await ws.zip());
    expect(Object.fromEntries(files.map((f) => [f.path, dec(f.data)]))).toEqual({ "parts/a.ocpart": "A", "parts/b.ocpart": "B", "asm.ocasm": "ASM", "notes.txt": "not for the engine" });
    const sub = await unzip(await ws.zip("parts"));
    expect(sub.map((f) => f.path)).toEqual(["a.ocpart", "b.ocpart"]);
  });
});

describe("zip", () => {
  it("CRC-32", () => {
    expect(crc32(enc("123456789"))).toBe(0xcbf43926);
  });

  it("round trip, deflated where it shrinks", async () => {
    const big = enc("x".repeat(10_000));
    const z = await zip([
      { path: "big.txt", data: big },
      { path: "é/small.bin", data: new Uint8Array([1, 2, 3]) },
      { path: "empty", data: new Uint8Array(0) },
    ]);
    expect(z.length).toBeLessThan(1000);
    const back = await unzip(z);
    expect(back.map((e) => e.path)).toEqual(["big.txt", "é/small.bin", "empty"]);
    expect(dec(back[0].data)).toBe("x".repeat(10_000));
    expect([...back[1].data]).toEqual([1, 2, 3]);
  });
});
