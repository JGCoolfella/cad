/**
 * Edits made while a document is being saved (M1): the engine answers a save with the document
 * as it wrote it, which must not replace what was changed since. The engine is played here: it
 * answers when told to, with the references' paths rewritten as `asm_save` and `drw_save` do.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "./app";
import type { AssemblyDocument } from "../assembly/types";
import type { DrawingDocument } from "../drawing/types";

type Refs = { path: string; absPath?: string }[];
const calls: { cmd: string; args: Record<string, unknown>; answer: () => void }[] = [];
vi.mock("../native/tauri", async (original) => ({
  ...(await original<object>()),
  invoke: vi.fn(
    (cmd: string, args: Record<string, unknown>) =>
      new Promise((resolve) => {
        const doc = args.doc && JSON.parse(JSON.stringify(args.doc));
        for (const r of (doc?.components ?? doc?.models ?? []) as Refs) Object.assign(r, { path: `../parts/${r.path.split("/").pop()}`, absPath: `C:/parts/${r.path.split("/").pop()}` });
        calls.push({ cmd, args, answer: () => resolve(doc ? { doc } : null) });
      }),
  ),
}));
const { AssemblySession } = await import("../assembly/session");
const { DrawingSession } = await import("../drawing/session");
const { Documents, DocumentState, newPartDocument } = await import("./documents");

const tick = () => new Promise((r) => setTimeout(r, 0));
const I = { position: [0, 0, 0], rotation: [1, 0, 0, 0] };
const asmDoc = () =>
  ({
    format: "opencad-assembly", version: 2, name: "asm", units: "MMGS", mates: [],
    components: [{ id: "c1", kind: "part", path: "pin.ocpart", config: "Default" }],
    instances: [{ id: "i1", component: "c1", name: "pin<1>", fixed: true, transform: I }],
  }) as unknown as AssemblyDocument;
const drwDoc = () => ({ format: "opencad-drawing", version: 1, name: "drw", models: [{ id: "m1", kind: "part", path: "pin.ocpart", config: "Default" }], sheets: [{ id: "s1", name: "Sheet1", views: [] }] }) as unknown as DrawingDocument;

/** An open document around a session made by `make`, modified. */
function open<S>(make: (app: App) => S, field: "asm" | "drw") {
  const d = new DocumentState(newPartDocument(1));
  const docs = new Documents({ multiple: true, show: () => {}, refresh: () => {}, closed: () => {} }, d);
  const app = { documents: docs, kernel: { quality: 3 }, flash: (t: string, k?: string) => { if (k === "error") throw new Error(t); }, changed: () => {}, get dirty() { return d.dirty; }, set dirty(v: boolean) { d.dirty = v; } } as unknown as App;
  const s = Object.assign(make(app) as object, { overrides: docs.memory }) as S;
  (d as unknown as Record<string, unknown>)[field] = s;
  d.modified = true;
  return { d, docs, s };
}
beforeEach(() => void (calls.length = 0));

describe("an edit made during a save", () => {
  it("of an assembly is kept and unsaved, with the paths of the file as saved", async () => {
    const { d, s } = open((app) => new AssemblySession(app, asmDoc(), "C:/old/asm.ocasm"), "asm");
    const saving = s.save("C:/new/top.ocasm");
    await tick();
    s.doc.instances[0].name = "renamed";
    s.doc.components.push({ id: "c2", kind: "part", path: "C:/parts/plate.ocpart", absPath: "C:/parts/plate.ocpart", config: "Default" });
    calls[0].answer();
    expect(await saving).toBe(true);
    expect((calls[0].args.doc as AssemblyDocument).instances[0].name).toBe("pin<1>");
    expect(s.doc.instances[0].name).toBe("renamed");
    expect(s.doc.components.map((c) => c.path)).toEqual(["../parts/pin.ocpart", "C:/parts/plate.ocpart"]);
    expect([s.path, s.name, d.modified]).toEqual(["C:/new/top.ocasm", "top", true]);
    // Saved again without an edit: nothing left to save.
    const again = s.save("C:/new/top.ocasm");
    await tick();
    calls[1].answer();
    expect([await again, d.modified, s.doc.instances[0].name]).toEqual([true, false, "renamed"]);
  });

  it("of an assembly undone to another document object is kept too", async () => {
    const { d, s } = open((app) => new AssemblySession(app, asmDoc(), "C:/old/asm.ocasm"), "asm");
    const saving = s.save("C:/old/asm.ocasm");
    await tick();
    s.doc = { ...asmDoc(), instances: [] };
    calls[0].answer();
    await saving;
    expect([s.doc.instances.length, s.doc.components[0].path, d.modified]).toEqual([0, "../parts/pin.ocpart", true]);
  });

  it("of a drawing is kept and unsaved", async () => {
    const { d, s } = open((app) => new DrawingSession(app, drwDoc(), null), "drw");
    const saving = s.save("C:/new/sheet.ocdrw");
    await tick();
    s.doc.sheets[0].name = "Renamed";
    calls[0].answer();
    expect(await saving).toBe(true);
    expect([s.doc.sheets[0].name, s.doc.models[0].path, s.path, s.name, d.modified]).toEqual(["Renamed", "../parts/pin.ocpart", "C:/new/sheet.ocdrw", "sheet", true]);
    const again = s.save("C:/new/sheet.ocdrw");
    await tick();
    calls[1].answer();
    expect([await again, d.modified]).toEqual([true, false]);
  });

  it("of a component saved with its assembly stays in memory", async () => {
    const { docs, s } = open((app) => new AssemblySession(app, asmDoc(), "C:/old/asm.ocasm"), "asm");
    s.files = ["C:/parts/pin.ocpart", "C:/parts/plate.ocpart"];
    docs.write("C:/parts/pin.ocpart", "one");
    docs.write("C:/parts/plate.ocpart", "plate");
    const saving = s.save("C:/old/asm.ocasm");
    await tick();
    docs.write("C:/parts/pin.ocpart", "two");
    for (let k = 0; k < 3; k++) {
      calls[k].answer();
      await tick();
    }
    expect(await saving).toBe(true);
    expect(calls[0].args.text).toBe("one");
    expect({ ...docs.memory }).toEqual({ "C:/parts/pin.ocpart": "two" });
  });
});
