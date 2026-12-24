// `opencad --script=crates/oc-app/scripts/measure.js` (npm run native:measure; in the browser
// npm run web:measure): Evaluate > Measure (OVERHAUL_PLAN H1b) by picks in the graphics area
// and the dialog's own buttons: arc conditions, Point-to-Point, projection, units, XYZ
// Relative To, history, sketch entities and planes, following edits, and an assembly. The
// body of an async function: `a` is window.opencad, `cwd` the checkout, `wait` and `settle`
// come from smoke.rs. Throws when a check fails.
//
// Part: a 60 × 40 × 10 block on the Front plane with holes Ø6 at (15, 20) and Ø10 at (45, 20).
const A = window.opencadAsm;
const v = window.opencadView;
const V3 = v.cam.target.constructor;
const m = a.measure;
const fails = [];
const out = {};
const check = (name, ok, detail) => {
  out[name] = ok ? true : detail ?? false;
  if (!ok) fails.push({ name, detail });
};
const el = (sel) => document.querySelector(sel);
const until = async (f, n = 100) => {
  for (let i = 0; i < n && !f(); i++) await wait(50);
  return !!f();
};
const setValue = async (sel, value) => {
  const input = el(sel);
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(input, String(value));
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  await wait(50);
};
const rebuilt = async () => {
  await wait(80);
  await until(() => !a.rebuilding && !a.needsRebuild, 200);
  await settle();
};
const S = (p) => v.cam.project(new V3(...p));
const ev = (type, [sx, sy], o = {}) => {
  const r = v.overlay.getBoundingClientRect();
  v.overlay.dispatchEvent(new PointerEvent(type, { clientX: r.left + sx, clientY: r.top + sy, bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true, button: o.button ?? 0, buttons: o.buttons ?? 0 }));
};
/** A click at a model point, or at a point of the graphics area ([x, y]). */
const clickAt = async (p, button = 0) => {
  const at = p.length === 3 ? S(p) : p;
  ev("pointermove", at);
  await v.settled();
  ev("pointerdown", at, { button, buttons: [1, 4, 2][button] });
  await v.settled();
  ev("pointerup", at, { button });
  await v.settled();
  await wait(60);
};
const press = async (sel) => {
  const e = el(sel);
  if (!e) throw new Error(`nothing at ${sel}`);
  e.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  e.click();
  await wait(60);
};
const choose = async (drop, id) => {
  await press(`[data-measure-drop=${drop}] button`);
  await press(`.mdrop-list [data-cmd="${id}"]`);
};
const key = async (k) => {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  await wait(80);
};
const text = () => [...(el("[data-measure-lines]")?.children ?? [])].map((x) => x.textContent).join(" | ");
const items = () => document.querySelectorAll("[data-measure-items] .mp-item").length;
/** Waits until the dialog holds every one of `want`. */
const shows = async (name, ...want) => check(name, await until(() => want.every((w) => text().includes(w))), { want, text: text(), items: el("[data-measure-items]")?.textContent, sel: a.selection });
const clear = async () => {
  a.clearSelection();
  await until(() => !m.reply);
};
const keys = ["arc", "first", "second", "custom", "length", "scientific", "fractions", "denominator", "decimals", "dual", "dualLength", "dualDecimals", "angle", "angleDecimals", "trailingZeros", "signedDeltas", "obtuseAngle", "xyz", "callouts", "pointToPoint", "pin", "fontSize"].map((k) => `measure.${k}`);
const saved = Object.fromEntries(keys.map((k) => [k, a.opt(k)]));
const rim1 = [15 - 3 * Math.SQRT1_2, 20 - 3 * Math.SQRT1_2, 10], rim2 = [45 + 5 * Math.SQRT1_2, 20 + 5 * Math.SQRT1_2, 10];
const front = [30, 8, 10];

try {
  for (const k of keys) a.setOpt(k, undefined);
  a.newDocument();
  await wait(200);
  a.select({ kind: "plane", id: "front" });
  a.startSketch();
  await wait(300);
  {
    const sk = a.sketch.data;
    const P = (id, x, y) => (sk.points[id] = { id, x, y });
    P("b", 60, 0); P("c", 60, 40); P("d", 0, 40); P("c1", 15, 20); P("c2", 45, 20);
    [["l1", "origin", "b"], ["l2", "b", "c"], ["l3", "c", "d"], ["l4", "d", "origin"]].forEach(([id, p1, p2]) => (sk.entities[id] = { id, type: "line", p1, p2 }));
    sk.entities.k1 = { id: "k1", type: "circle", c: "c1", r: 3 };
    sk.entities.k2 = { id: "k2", type: "circle", c: "c2", r: 5 };
  }
  a.resolveSketch();
  a.startExtrude(false);
  await wait(1200);
  a.acceptPM();
  await rebuilt();
  a.viewHooks.orient("isometric");
  await wait(900);
  a.clearSelection();

  // -------------------------------------------------------------- one item
  [...document.querySelectorAll(".cm-tab")].find((t) => t.textContent === "Evaluate")?.click();
  await wait(100);
  [...document.querySelectorAll("button.cbtn")].find((x) => x.dataset.tip === "Measure")?.click();
  await wait(100);
  check("opens", a.measureOpen && !!el(".measure"));
  await clickAt(front);
  await shows("face: area and perimeter with its holes", `Area: ${(2400 - Math.PI * 34).toFixed(2)}mm^2`, `Perimeter: ${(200 + 16 * Math.PI).toFixed(2)}mm`);
  check("face: a callout at the face", m.callouts().length === 1 && m.callouts()[0].lines[0].startsWith("Area: "), m.callouts());
  await clickAt(front);
  check("clicking an item again removes it", (await until(() => !m.reply)) && items() === 0, a.selection);
  await clickAt(rim1);
  await shows("circle", "Diameter: 6.00mm", "Center: 15.00, 20.00, 10.00", `Length: ${(6 * Math.PI).toFixed(2)}mm`);

  // -------------------------------------------------------------- arc conditions
  await clickAt(rim2);
  await shows("circles: centre to centre", "Center Distance: 30.00mm", "Delta X: 30.00mm", "Delta Y: 0.00mm", `Total Length: ${(16 * Math.PI).toFixed(2)}mm`);
  await choose("arc", "measure.minimum");
  await shows("circles: minimum", "Minimum Distance: 22.00mm");
  await choose("arc", "measure.maximum");
  await shows("circles: maximum", "Maximum Distance: 38.00mm");
  await choose("arc", "measure.custom");
  await setValue("[data-measure-arc=second]", "maximum");
  await shows("circles: custom, centre and maximum", "Custom Distance: 35.00mm");
  await choose("arc", "measure.centerToCenter");
  await shows("circles: centre to centre again", "Center Distance: 30.00mm");
  check("history: a measurement per change", m.history.length >= 6, m.history);
  // Blank space clears.
  await clickAt([12, v.overlay.clientHeight - 12]);
  check("a click on blank space clears", (await until(() => !m.reply)) && !a.selection.length, a.selection);

  // -------------------------------------------------------------- planes, projection
  await clickAt(front);
  a.select({ kind: "plane", id: "front" }, "toggle");
  await shows("a face and a parallel plane", "Normal Distance: 10.00mm", "Angle: 0.00°");
  await clear();
  await clickAt(front);
  await clickAt([60, 30, 5]);
  await shows("perpendicular faces", "Distance: 0.00mm", "Angle: 90.00°");
  await clear();
  a.select({ kind: "origin" }, "toggle");
  await clickAt([60, 40, 10]);
  await shows("the origin and a corner", `Distance: ${Math.hypot(60, 40, 10).toFixed(2)}mm`, "Delta Z: 10.00mm");
  check("dX, dY, dZ in the graphics area", m.deltas().length === 3 && m.deltas()[2].text === "dZ: 10.00mm", m.deltas());
  await press('[data-cmd="measure.xyz"]');
  check("Show XYZ Measurements off", m.deltas().length === 0);
  await choose("project", "measure.projFace");
  check("projected on: asks for a face", text().includes("Select a planar face"), text());
  await clickAt(front);
  await shows("projected on the front face", `Projection: ${Math.hypot(60, 40).toFixed(2)}mm`, "Normal: 10.00mm");
  check("projected on: the measured items stay", items() === 2 && !!el(".measure-note")?.textContent.includes("Face"));
  await choose("project", "measure.projScreen");
  await until(() => m.reply?.pair?.projected && Math.abs(m.reply.pair.projected.normal - 10) > 1);
  const pr = m.reply?.pair?.projected;
  const d = v.cam.viewDir().toArray();
  check("projected on the screen", !!pr && Math.abs(pr.normal - Math.abs(60 * d[0] + 40 * d[1] + 10 * d[2])) < 1e-6 && Math.abs(Math.hypot(pr.distance, pr.normal) - Math.hypot(60, 40, 10)) < 1e-6, pr);
  await choose("project", "measure.projNone");

  // -------------------------------------------------------------- units
  await press('[data-cmd="measure.units"]');
  check("units: the dialog opens", !!el("[data-measure-units]"));
  await press("[data-measure-unit=custom]");
  await setValue("[data-measure-unit=length]", "in");
  await setValue("[data-measure-unit=decimals]", 4);
  await press("[data-measure-unit=dual]");
  await setValue("[data-measure-unit=dualLength]", "um");
  await setValue("[data-measure-unit=dualDecimals]", 0);
  await press("[data-measure-units-ok]");
  await shows("units: inches with microns", "Delta Z: 0.3937in [10000µm]");
  a.setOpt("measure.custom", false);
  await shows("units: the document's again", "Delta Z: 10.00mm");

  // -------------------------------------------------------------- Point-to-Point
  await press('[data-cmd="measure.pointToPoint"]');
  await clickAt([45, 25.1, 10]);
  await clickAt([30.4, 40, 10]);
  await until(() => !!m.reply?.pair);
  const pp = m.reply?.items;
  check("point to point: quadrant and midpoint", pp?.[0]?.snap === "quadrant" && pp?.[1]?.snap === "midpoint" && Math.abs(m.reply.pair.distance - Math.hypot(15, 15)) < 1e-6, m.reply);
  check("point to point: arc conditions greyed", !(await (async () => { await press("[data-measure-drop=arc] button"); const on = !!el('.mdrop-list [data-cmd="measure.minimum"]:not(.disabled)'); await press("[data-measure-drop=arc] button"); return on; })()));
  await clickAt([20, 30, 10]);
  await until(() => m.reply?.items.length === 1);
  check("point to point: a third point begins again", items() === 1 && Math.hypot(m.reply.items[0].point[0] - 20, m.reply.items[0].point[1] - 30, m.reply.items[0].point[2] - 10) < 0.05, m.reply);
  await press('[data-cmd="measure.pointToPoint"]');

  // -------------------------------------------------------------- an edit while it is open
  await clear();
  await clickAt(rim1);
  a.select({ kind: "plane", id: "front" }, "toggle");
  await until(() => m.reply?.pair);
  const block = a.doc.features.find((f) => f.type === "extrude");
  const before = m.reply?.pair?.distance;
  a.checkpoint("Depth");
  block.end1.depth = 25;
  a.markDirty(block.id);
  await a.rebuild();
  await rebuilt();
  check("follows an edit of the part", (await until(() => Math.abs((m.reply?.pair?.distance ?? 0) - 25) < 1e-9)) && Math.abs(before - 10) < 1e-9, { before, now: m.reply?.pair });
  a.undo();
  await rebuilt();

  // -------------------------------------------------------------- XYZ Relative To
  a.checkpoint("Coordinate system");
  a.doc.features.push({ id: "cs1", type: "coordsys", name: "Coordinate System1", origin: { kind: "vertex", p: [60, 40, 10] }, xAxis: null, yAxis: null });
  await a.rebuild();
  await rebuilt();
  await clear();
  a.select({ kind: "origin" }, "toggle");
  await shows("the origin", "X: 0.00mm", "Y: 0.00mm");
  await press("[data-measure-drop=origin] button");
  [...document.querySelectorAll(".mdrop-list .mi")].find((x) => x.textContent.includes("Coordinate System1"))?.click();
  await shows("XYZ relative to a coordinate system", "X: -60.00mm", "Y: -40.00mm", "Z: -10.00mm");
  m.relativeTo = null;
  a.changed();

  // -------------------------------------------------------------- sketch entities
  await clear();
  a.select({ kind: "plane", id: "front" }); // measured too, then cleared
  await clear();
  a.selection = [{ kind: "plane", id: "front" }];
  a.startSketch();
  await wait(400);
  {
    const sk = a.sketch.data;
    sk.points.p = { id: "p", x: 75, y: 0 };
    sk.points.q = { id: "q", x: 75, y: 30 };
    sk.points.r = { id: "r", x: 85, y: 30 };
    sk.entities.s1 = { id: "s1", type: "line", p1: "p", p2: "q" };
    sk.entities.s2 = { id: "s2", type: "line", p1: "q", p2: "r" };
  }
  a.resolveSketch();
  await a.editor?.setTool(null);
  a.viewHooks.orient("isometric");
  await wait(900);
  await clear();
  await clickAt([75, 11, 0]);
  await shows("open sketch: a line", "Length: 30.00mm");
  await clickAt([80, 30, 0]);
  await shows("open sketch: two lines", "Angle: 90.00°", "Total Length: 40.00mm");
  await clear();
  const sid = a.sketch.featureId;
  a.exitSketch();
  await rebuilt();
  await clear();
  await clickAt([75, 11, 0]);
  await shows("closed sketch: its line", "Length: 30.00mm");
  check("closed sketch: one entity of it", a.selection.length === 1 && a.selection[0].id === sid && a.selection[0].sub === "s1", a.selection);
  await clickAt(rim1);
  await shows("closed sketch: its line and a circle", "Center Distance: ");

  // -------------------------------------------------------------- the dialog
  await clickAt(front, 2);
  const menu = [...document.querySelectorAll(".ctx-menu .mi")];
  check("context menu: Select, Clear Selections, History", ["Select", "Clear Selections", "Measurement History"].every((x) => menu.some((i) => i.textContent.trim() === x)), menu.map((i) => i.textContent));
  check("context menu: the items stay", a.selection.length === 2, a.selection);
  menu.find((i) => i.textContent.trim() === "Select")?.click();
  await wait(60);
  const kept = text();
  await clickAt(front);
  check("Select: picks without measuring", a.measureOpen && !m.active && a.selection.length === 1 && a.selection[0].kind === "face" && text().startsWith(kept.split(" | ")[0]), { sel: a.selection, text: text() });
  el(".measure-body").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  await shows("a click in the dialog measures again", "Area: ");
  await press('[data-cmd="measure.history"]');
  check("history: the session's measurements", (el("[data-measure-history]")?.textContent ?? "").includes("Custom Distance: 35.00mm"), el("[data-measure-history]")?.textContent);
  await key("Escape");
  check("Esc closes the history only", !el("[data-measure-history]") && a.measureOpen);
  await press('[data-cmd="measure.pin"]');
  await key("Escape");
  check("Esc: pinned, it stays", a.measureOpen);
  await press('[data-cmd="measure.pin"]');
  await key("Escape");
  check("Esc closes it", !a.measureOpen && !el(".measure") && !m.reply);
  a.dirty = false;

  // -------------------------------------------------------------- an assembly: the same
  a.openAssembly(await A.openAssembly(a, `${cwd}/corpus/assemblies/bracket-pins.ocasm`));
  for (let i = 0; i < 400 && (!a.asm || a.asm.building || !a.asm.built); i++) await wait(50);
  await wait(200);
  a.viewHooks.orient("isometric");
  await wait(900);
  const world = (id, p) => {
    const t = a.asm.built.instances.find((i) => i.id === id).transform;
    const q = new v.cam.quat.constructor(t.rotation[1], t.rotation[2], t.rotation[3], t.rotation[0]);
    const w = new V3(...p).applyQuaternion(q);
    return [w.x + t.position[0], w.y + t.position[1], w.z + t.position[2]];
  };
  const c2 = world("i2", [0, 0, 3]), c3 = world("i3", [0, 0, 3]);
  const apart = Math.hypot(c2[0] - c3[0], c2[1] - c3[1], c2[2] - c3[2]);
  a.measureOpen = true;
  a.changed();
  await wait(100);
  // The rims of the two heads, at their far left as seen.
  const rim = (c) => { let best = null; for (let i = 0; i < 72; i++) { const p = [c[0] + 5 * Math.cos((i * Math.PI) / 36), c[1] + 5 * Math.sin((i * Math.PI) / 36), c[2]]; const s = S(p); if (!best || s[1] < best.s[1]) best = { p, s }; } return best.p; };
  await clickAt(rim(c2));
  await clickAt(rim(c3));
  await shows("assembly: two pins' rims", `Center Distance: ${apart.toFixed(2)}mm`);
  check("assembly: the items name their component", (el("[data-measure-items]")?.textContent ?? "").includes("Edge<1>@pin"), el("[data-measure-items]")?.textContent);
  await choose("arc", "measure.minimum");
  await shows("assembly: minimum", `Minimum Distance: ${(apart - 10).toFixed(2)}mm`);
  await choose("arc", "measure.maximum");
  await shows("assembly: maximum", `Maximum Distance: ${(apart + 10).toFixed(2)}mm`);
  await choose("arc", "measure.centerToCenter");
  await clear();
  a.select({ kind: "feature", id: "$plane:front" }, "toggle");
  a.select({ kind: "feature", id: "i1/$plane:front" }, "toggle");
  await shows("assembly: planes from the FeatureManager", "Normal Distance: ", "Angle: 0.00°");
  await clear();
  await clickAt(rim(c2));
  await clickAt(rim(c3));
  await shows("assembly: again for the picture", "Center Distance: ");
} catch (e) {
  check("no exception", false, String(e.stack));
} finally {
  for (const k of keys) a.setOpt(k, saved[k]);
  a.dirty = false;
}
await wait(200);

if (fails.length) throw new Error("measure: " + JSON.stringify(fails));
return { ok: true, checks: out };
