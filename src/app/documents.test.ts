import { describe, expect, it } from "vitest";
import { Documents, DocumentState, newPartDocument } from "./documents";
import type { AssemblySession } from "../assembly/session";
import type { DrawingSession } from "../drawing/session";

let n = 0;
const part = (path: string | null = null, feature = false) => {
  const d = new DocumentState(newPartDocument(++n));
  d.filePath = path;
  if (feature) d.doc.features.push({ id: "f1", type: "refplane", name: "Plane1", base: { kind: "std", plane: "front" }, offset: 1, flip: false } as never);
  return d;
};
/** An assembly at `path` whose last build read `files`. */
const assembly = (path: string | null, files: string[], docs?: Documents) => {
  const d = part();
  const memory = () => docs?.memory ?? {};
  d.asm = { name: "asm", path, files, placing: null, doc: { instances: [{ id: "i1" }, { id: "i2" }], mates: [] }, unsaved: () => Object.keys(memory()).filter((f) => files.includes(f)) } as unknown as AssemblySession;
  return d;
};
const drawing = (path: string | null, model: string) => {
  const d = part();
  d.drw = { name: "drw", path, doc: { models: [{ id: "m1", path: model }], sheets: [] }, models: {}, sheetId: "s1", camera: null } as unknown as DrawingSession;
  return d;
};
const open = (first = part(), multiple = true) => {
  const log: string[] = [];
  const docs = new Documents({ multiple, show: (a, b) => log.push(`show ${a?.id ?? "-"}>${b.id}`), refresh: (d) => log.push(`refresh ${d.id}`), closed: (d) => log.push(`closed ${d.id}`) }, first);
  return { docs, log };
};
const edit = (d: DocumentState, name: string) => {
  d.history.push(d.doc, "Edit");
  d.doc = { ...d.doc, name };
  d.modified = true;
};

describe("Documents: files", () => {
  it("tells names apart by case where the file system does (the browser's workspace), not on Windows", () => {
    const { docs } = open(part("C:/Work/Pin.ocpart", true));
    expect(docs.find("c:\\work\\pin.ocpart")).toBe(docs.front);
    const web = open(part("/work/Pin.ocpart", true)).docs;
    expect(web.find("/work/Pin.ocpart")).toBe(web.front);
    expect(web.find("/work/pin.ocpart")).toBeUndefined();
  });

  it("an edit made while the file was being written is still unsaved", () => {
    const d = part("C:/a.ocpart", true);
    const { docs } = open(d);
    edit(d, "one");
    const text = d.text();
    edit(d, "two");
    docs.saved("C:/a.ocpart", text);
    expect(d.modified).toBe(true);
    docs.saved("C:/a.ocpart", d.text());
    expect(d.modified).toBe(false);
  });
});

describe("Documents: tabs", () => {
  it("replaces the untouched new part, and opens the next ones in tabs of their own", () => {
    const { docs, log } = open();
    const first = docs.front;
    const a = part("C:/a.ocpart", true);
    docs.add(a);
    expect(docs.tabs).toEqual([a]);
    expect(log).toContain(`closed ${first.id}`);
    const b = part("C:/b.ocpart", true);
    docs.add(b);
    expect(docs.tabs).toEqual([a, b]);
    expect(docs.front).toBe(b);
    expect(docs.recent).toEqual([b, a]);
  });

  it("keeps a new part that was edited, sketched in or undone", () => {
    const d = part();
    expect(d.untouched).toBe(true);
    edit(d, "x");
    expect(d.untouched).toBe(false);
    const e = part();
    e.sketch = {} as never;
    expect(e.untouched).toBe(false);
  });

  it("has one document at a time in the Electron app", () => {
    const { docs } = open(part("a.ocpart", true), false);
    const b = part("b.ocpart", true);
    docs.add(b);
    expect(docs.tabs).toEqual([b]);
  });

  it("groups the documents opened from an assembly after it, and comes back to it on close", () => {
    const { docs } = open(assembly("C:/w/a.ocasm", ["C:/w/p.ocpart", "C:/w/q.ocpart"]));
    const asm = docs.front;
    const other = part("C:/other.ocpart", true);
    docs.add(other);
    docs.activate(asm);
    const p = part("C:/w/p.ocpart", true);
    docs.add(p, { doc: asm, instance: "i1" });
    docs.activate(asm);
    const q = part("C:/w/q.ocpart", true);
    docs.add(q, { doc: asm, instance: "i2" });
    expect(docs.tabs).toEqual([asm, p, q, other]);
    expect(docs.parentOf(q)).toEqual({ doc: asm, instance: "i2" });
    docs.activate(other);
    docs.activate(q);
    docs.close([q], part);
    expect(docs.front).toBe(asm);
    docs.close([asm], part);
    expect(docs.parentOf(p)).toBeNull();
  });

  it("does not make two documents each other's parent", () => {
    const { docs } = open(assembly("a.ocasm", ["b.ocasm"]));
    const a = docs.front;
    const b = assembly("b.ocasm", ["a.ocasm"]);
    docs.add(b, { doc: a, instance: "i1" });
    docs.adopt(a, { doc: b, instance: "i1" });
    expect(a.parent).toBeNull();
  });

  it("moves tabs", () => {
    const { docs } = open(part("a.ocpart", true));
    const a = docs.front;
    const [b, c] = [part("b.ocpart", true), part("c.ocpart", true)];
    docs.add(b);
    docs.add(c);
    docs.move(a, 2);
    expect(docs.tabs).toEqual([b, a, c]);
    docs.move(c, 0);
    expect(docs.tabs).toEqual([c, b, a]);
    docs.move(c, 3);
    expect(docs.tabs).toEqual([b, a, c]);
    expect(docs.front).toBe(c);
  });

  it("shows the tab used last when the one shown closes, and a new part after the last", () => {
    const { docs } = open(part("a.ocpart", true));
    const a = docs.front;
    const [b, c] = [part("b.ocpart", true), part("c.ocpart", true)];
    docs.add(b);
    docs.add(c);
    docs.activate(a);
    docs.close([a], part);
    expect(docs.front).toBe(c);
    docs.close([...docs.tabs], part);
    expect(docs.tabs).toHaveLength(1);
    expect(docs.front.untouched).toBe(true);
  });
});

describe("Documents: one version in memory", () => {
  it("finds a file however it is written", () => {
    const { docs } = open(part("C:/W/Plate.ocpart", true));
    expect(docs.find("c:\\w\\plate.ocpart")).toBe(docs.front);
  });

  it("an edit reaches the tabs that show the file, once, when they are shown", () => {
    const { docs, log } = open(part("C:/w/p.ocpart", true));
    const p = docs.front;
    const asm = assembly("C:/w/a.ocasm", ["C:/w/p.ocpart"], docs);
    docs.add(asm);
    const drw = drawing("C:/w/d.ocdrw", "C:/w/p.ocpart");
    docs.add(drw);
    const bystander = assembly("C:/w/b.ocasm", ["C:/w/q.ocpart"], docs);
    docs.add(bystander);
    docs.activate(p);
    log.length = 0;
    edit(p, "changed");
    docs.activate(asm);
    expect(JSON.parse(docs.textOf("c:/W/P.ocpart")!).name).toBe("changed");
    expect(asm.dirty).toBe(true);
    expect(asm.modified).toBe(false);
    expect(log).toContain(`refresh ${asm.id}`);
    asm.builtAt = docs.clock; // built
    docs.activate(drw);
    expect(log).toContain(`refresh ${drw.id}`);
    drw.builtAt = docs.clock;
    docs.activate(bystander);
    expect(log).not.toContain(`refresh ${bystander.id}`);
    log.length = 0;
    // Nothing changed since: no work on a switch.
    for (const d of [p, asm, drw, p]) docs.activate(d);
    expect(log.filter((l) => l.startsWith("refresh"))).toEqual([]);
  });

  it("a drawing of an assembly follows changes of its parts", () => {
    const { docs } = open(part("C:/w/p.ocpart", true));
    const p = docs.front;
    const drw = drawing("C:/w/d.ocdrw", "C:/w/a.ocasm");
    docs.add(drw);
    expect(docs.stale(drw)).toBe(false);
    docs.activate(p);
    edit(p, "changed");
    docs.leave();
    expect(docs.stale(drw)).toBe(true);
  });

  it("undo is per document", () => {
    const { docs } = open(part("a.ocpart", true));
    const a = docs.front;
    edit(a, "a2");
    const b = part("b.ocpart", true);
    docs.add(b);
    edit(b, "b2");
    expect(b.history.undo(b.doc)).toBeTruthy();
    expect(b.history.canUndo).toBe(false);
    expect(a.history.canUndo).toBe(true);
  });

  it("a file changed by another document is an undoable step in its own tab", () => {
    const { docs, log } = open(part("C:/w/p.ocpart", true));
    const p = docs.front;
    docs.add(assembly("C:/w/a.ocasm", ["C:/w/p.ocpart"], docs));
    docs.write("C:/w/p.ocpart", JSON.stringify({ ...p.doc, name: "moved" }));
    expect(p.doc.name).toBe("moved");
    expect(p.modified).toBe(true);
    expect(p.history.canUndo).toBe(true);
    docs.activate(p);
    expect(log).toContain(`refresh ${p.id}`);
  });

  it("saving leaves nothing in memory and rebuilds nothing", () => {
    const { docs } = open(part("C:/w/p.ocpart", true));
    const p = docs.front;
    const asm = assembly("C:/w/a.ocasm", ["C:/w/p.ocpart"], docs);
    docs.add(asm);
    docs.activate(p);
    edit(p, "x");
    docs.activate(asm);
    asm.builtAt = docs.clock;
    docs.saved("C:/w/p.ocpart", docs.textOf("C:/w/p.ocpart")!);
    expect(docs.memory).toEqual({});
    expect(p.modified).toBe(false);
    expect(docs.stale(asm)).toBe(false);
  });
});

describe("Documents: closing", () => {
  const setup = () => {
    const { docs, log } = open(part("C:/w/p.ocpart", true));
    const p = docs.front;
    const asm = assembly("C:/w/a.ocasm", ["C:/w/p.ocpart", "C:/w/q.ocpart"], docs);
    docs.add(asm);
    docs.activate(p);
    edit(p, "x");
    docs.activate(asm);
    asm.builtAt = docs.clock;
    return { docs, log, p, asm };
  };

  it("asks about the modified tabs closed, and about edits nothing left open shows", () => {
    const { docs, p, asm } = setup();
    expect(docs.unsavedIn([p]).map((u) => u.title)).toEqual(["p.ocpart"]);
    // The part keeps its own tab: nothing is lost with the assembly.
    expect(docs.unsavedIn([asm])).toEqual([]);
    asm.modified = true;
    // Edited in the assembly only, without a tab.
    docs.write("C:/w/q.ocpart", JSON.stringify(newPartDocument(9)));
    expect(docs.unsavedIn([asm]).map((u) => u.title)).toEqual(["a.ocasm", "q.ocpart"]);
    expect(docs.unsaved().map((u) => u.title)).toEqual(["p.ocpart", "a.ocasm", "q.ocpart"]);
    expect(docs.modified).toBe(true);
  });

  it("Don't Save gives the edit up everywhere", () => {
    const { docs, p, asm } = setup();
    docs.close([p], part);
    expect(docs.memory).toEqual({});
    expect(docs.stale(asm)).toBe(true);
    expect(docs.modified).toBe(false);
  });

  it("can keep the edit in memory for the assembly instead, with its undo history", () => {
    const { docs, p, asm } = setup();
    expect(docs.unsavedIn([p], true)).toEqual([]);
    docs.close([p], part, true);
    expect(docs.tabs).toEqual([asm]);
    expect(Object.keys(docs.memory)).toEqual(["C:/w/p.ocpart"]);
    expect(docs.find("C:/w/p.ocpart")).toBe(p);
    docs.add(p, { doc: asm, instance: "i1" });
    expect(docs.tabs).toEqual([asm, p]);
    expect(docs.untabbed).toEqual([]);
    expect(p.history.canUndo).toBe(true);
  });

  it("a part edited in context stays while its tab closes, and goes with the assembly", () => {
    const { docs, log, p, asm } = setup();
    asm.editing = { part: p, file: "C:/w/p.ocpart", context: {} as never };
    expect(docs.active).toBe(p);
    expect(docs.tabOf(p)).toBe(asm);
    expect(docs.unsavedIn([p])).toEqual([]);
    docs.close([p], part);
    expect(docs.active).toBe(p);
    expect(p.closed).toBe(false);
    expect(docs.unsavedIn([asm]).map((u) => u.title)).toEqual(["p.ocpart"]);
    docs.close([asm], part);
    expect(p.closed).toBe(true);
    expect(log).toContain(`closed ${p.id}`);
    expect(docs.memory).toEqual({});
  });

  it("records the open documents as plain JSON", () => {
    const { docs, p } = setup();
    const r = JSON.parse(JSON.stringify(docs.record()));
    expect(r.tabs.map((t: { name: string; kind: string; modified: boolean }) => [t.kind, t.modified])).toEqual([["part", true], ["assembly", false]]);
    expect(JSON.parse(r.tabs[0].text).name).toBe("x");
    expect(r.front).not.toBe(p.id);
  });
});
