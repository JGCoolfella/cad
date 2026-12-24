import { describe, expect, it, vi } from "vitest";
import type { App, SelItem } from "./app";
import type { DocumentState } from "./documents";
import type { MeasureOptions, MeasureRef, MeasureReply } from "./measure";
import { MeasureTool } from "./measureTool";

vi.mock("../native/tauri", () => ({ isNative: () => true, isTauri: () => false, invoke: () => Promise.reject(new Error("no engine")), assembliesAvailable: () => true, assembliesNote: () => "", convertFileSrc: (x: string) => x }));

/** A window with tabs of parts, one in front, each with a box's edges to select. */
function tabsOf(...names: string[]) {
  const tabs = names.map((name, i) => ({ id: i + 1, name, selection: [] as SelItem[], result: { mesh: { edges: [0, 1].map((k) => ({ sig: { name, k } })), faces: [], vertices: [] } } }));
  const asked: { refs: MeasureRef[]; options: MeasureOptions; answer: (r: MeasureReply) => void }[] = [];
  const app = {
    tab: tabs[0],
    documents: { tabs, untabbed: [] },
    asm: null,
    drw: null as unknown,
    pm: null,
    doc: { units: "MMGS", features: [] },
    opt: () => undefined,
    docProp: () => undefined,
    changed() {},
    viewHooks: {},
    activeFeatures: () => [],
    docName: () => app.tab.name,
    get selection() { return app.tab.selection; },
    set selection(s: SelItem[]) { app.tab.selection = s; },
    get result() { return app.tab.result; },
    kernel: { measure: (_: unknown, refs: MeasureRef[], options: MeasureOptions) => new Promise<MeasureReply>((answer) => asked.push({ refs, options, answer })) },
  };
  const tool = new MeasureTool(app as unknown as App);
  return { app, tabs: tabs as unknown as (DocumentState & typeof tabs)[number][], tool, asked };
}

const edge = (length: number): MeasureReply => ({ items: [{ kind: "edge", length, anchor: [0, 0, 0] }], pair: null, distance: null, totals: {} });
const answered = () => new Promise((r) => setTimeout(r));

describe("Measure with several documents open (M1, H1b)", () => {
  it("measures in the document in front, and never shows another one's values", async () => {
    const { app, tabs, tool, asked } = tabsOf("plate", "pin");
    tabs[0].selection = [{ kind: "edge", id: 0 }];
    tool.start();
    asked[0].answer(edge(10));
    await answered();
    expect(tool.lines().map((l) => l.value)).toContain("10.00mm");
    expect(tool.measured).toHaveLength(1);
    // Another tab comes to the front: at once nothing of the first, then its own selection.
    app.tab = tabs[1];
    tabs[1].selection = [{ kind: "edge", id: 1 }];
    expect([tool.reply, tool.measured, tool.lines(), tool.callouts()]).toEqual([null, [], [], []]);
    tool.update();
    expect(asked[1].refs).toEqual([{ kind: "edge", sig: { name: "pin", k: 1 } }]);
    asked[1].answer(edge(25));
    await answered();
    expect(tool.lines().map((l) => l.value)).toContain("25.00mm");
    app.tab = tabs[0];
    expect(tool.reply).toBeNull();
    tool.update();
    asked[2].answer(edge(10));
    await answered();
    expect(tool.lines().map((l) => l.value)).toContain("10.00mm");
    expect(tool.history.map((h) => h.document)).toEqual(["plate", "pin", "plate"]);
  });

  it("an answer that comes after the switch belongs to the document that asked", async () => {
    const { app, tabs, tool, asked } = tabsOf("plate", "pin");
    tabs[0].selection = [{ kind: "edge", id: 0 }];
    tool.start();
    app.tab = tabs[1];
    asked[0].answer(edge(10));
    await answered();
    expect(tool.reply).toBeNull();
    expect(tool.history.map((h) => h.document)).toEqual(["plate"]);
  });

  it("closed, it leaves whole sketches selected in every tab", () => {
    const { app, tabs, tool } = tabsOf("plate", "pin");
    tool.start();
    tabs[0].selection = [{ kind: "feature", id: "f1", sub: "e1" }, { kind: "feature", id: "f1", sub: "e2" }];
    app.tab = tabs[1];
    tool.stop();
    expect(tabs[0].selection).toEqual([{ kind: "feature", id: "f1" }]);
  });
});
