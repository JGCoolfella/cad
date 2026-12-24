// `opencad --script=crates/oc-app/scripts/drawing-views.js` (npm run native:drawing-views; in
// the browser npm run web:drawing-views): views and sheets (OVERHAUL_PLAN H2b). The body of an
// async function as drawing.js's. Throws when a check fails.
//
// 1. Make Drawing from Part/Assembly: the View Palette with the part's nine views; drag the
//    front view onto the sheet; Projected View goes on: the top view below it, an isometric
//    view over a corner, Esc.
// 2. The Drawing View PropertyManager: display style, scale, tangent edges; the shortcut menu.
// 3. Sheets: Add Sheet, rename, Model View of an assembly on it, reorder, delete, undo.
// 4. Save and reopen: the views come from the file.
// 5. The part changes: its views follow when the window comes to the front, the assembly's
//    when a component changes; with automatic update off they are marked until Rebuild.
const inv = window.opencadInvoke;
const fails = [];
const out = {};
const check = (name, ok, detail) => {
  out[name] = ok ? true : detail ?? false;
  if (!ok) fails.push({ name, detail });
};
const el = (sel) => document.querySelector(sel);
const all = (sel) => [...document.querySelectorAll(sel)];
const until = async (f, n = 400) => {
  for (let i = 0; i < n && !f(); i++) await wait(50);
  return !!f();
};
const near = (x, y, tol = 1e-6) => Math.abs(x - y) <= tol;
const item = async (label) => {
  const text = (x) => [...x.childNodes].filter((n) => !(n.classList && n.classList.contains("sc"))).map((n) => n.textContent).join("").trim();
  const it = all(".mi").find((x) => text(x) === label);
  if (!it || it.classList.contains("disabled")) return false;
  it.click();
  await wait(150);
  return true;
};
const menuItem = async (menu, label) => {
  all(".menu").find((x) => x.firstChild?.textContent === menu).dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  await wait(150);
  return item(label);
};
const cbtn = (label) => all(".cbtn").find((b) => b.dataset.tip === label);
const computed = () => until(() => a.drw && !a.drw.computing && a.drw.sheet().views.every((v) => a.drw.geometry.has(v.id)), 1200);
const views = () => a.drw.sheet().views;
const geo = (v) => a.drw.geometry.get(v.id);
const size = (v) => [geo(v).bounds[2] - geo(v).bounds[0], geo(v).bounds[3] - geo(v).bounds[1]];
const ptr = (node, type, x, y, buttons = 1) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, buttons, pointerId: 1, pointerType: "mouse" }));
/** Where a sheet point is in the window. */
const client = (p) => {
  const r = el("[data-sheet-view]").getBoundingClientRect();
  const s = a.drw;
  const { width, height } = s.sheet().size;
  const zoom = Math.min(r.width / (width * 1.08), r.height / (height * 1.08));
  const c = s.camera ?? { cx: width / 2, cy: height / 2, zoom };
  return [r.left + r.width / 2 + (p[0] - c.cx) * c.zoom, r.top + r.height / 2 - (p[1] - c.cy) * c.zoom];
};
const hover = (p) => ptr(el("[data-sheet-view]"), "pointermove", ...client(p), 0);
/** Moves to a sheet point, waits until the view there is computed, and clicks. */
const placeAt = async (p) => {
  const n = views().length;
  hover(p);
  for (let i = 0; i < 400 && views().length === n; i++) {
    ptr(el("[data-sheet-view]"), "pointerdown", ...client(p));
    ptr(el("[data-sheet-view]"), "pointerup", ...client(p), 0);
    await wait(50);
  }
  return views().length === n + 1;
};
const key = (k) => window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
const setValue = (input, value) => {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(input, String(value));
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
};

// ---------------------------------------------------------------- 1. the View Palette
const dir = `${cwd}/target/h2b`;
const partPath = `${dir}/parts/block-hole.ocpart`;
const partText = await inv("app_read_text", { path: `${cwd}/corpus/block-hole.ocpart` });
/** The part with its block `depth` deep (5 in the corpus). */
const writePart = async (depth) => {
  const d = JSON.parse(partText);
  d.features.find((f) => f.type === "extrude").end1.depth = depth;
  await inv("app_write_text", { path: partPath, text: JSON.stringify(d) });
};
await writePart(5);
a.loadDocument(await inv("app_read_text", { path: partPath }), "block-hole.ocpart");
a.filePath = partPath;
await until(() => !a.rebuilding && !a.needsRebuild);
await settle();
check("Make Drawing from Part/Assembly", await menuItem("File", "Make Drawing from Part/Assembly"));
await until(() => !!el("[data-sheet-ok]"));
el("[data-sheet-ok]").click();
check("the View Palette opens with the part, the sheet empty", await until(() => el("[data-view-palette]")?.dataset.viewPalette === "block-hole.ocpart") && views().length === 0, el(".taskpane")?.textContent);
check("nine views in the palette", await until(() => all('[data-palette-view][data-ready="1"]').length === 9), all("[data-palette-view]").map((v) => `${v.dataset.paletteView}:${v.dataset.ready}`));
const s = a.drw;
// In a low window the palette scrolls to its last view and nothing sticks out (0.12.0's review).
{
  const shell = el(".shell"), pane = el(".tp-body");
  shell.style.height = "420px";
  await wait(80);
  pane.scrollTop = 1e6;
  const last = all("[data-palette-view]").at(-1).getBoundingClientRect().bottom, bottom = pane.getBoundingClientRect().bottom;
  check("in a low window the View Palette scrolls to its last view", pane.scrollTop > 0 && last <= bottom + 0.5 && shell.scrollHeight <= shell.clientHeight, { last, bottom, scrolled: pane.scrollTop, shell: [shell.scrollHeight, shell.clientHeight] });
  pane.scrollTop = 0;
  shell.style.height = "";
  await wait(80);
}
const drop = async (view, p) => {
  const t = el(`[data-palette-view="${view}"]`);
  const r = t.getBoundingClientRect();
  ptr(t, "pointerdown", r.left + 20, r.top + 20);
  ptr(t, "pointermove", ...client(p));
  await wait(30);
  ptr(t, "pointerup", ...client(p), 0);
  await wait(80);
};
await drop("front", [130, 200]);
const front = () => views().find((v) => v.name === "Drawing View1");
check("dropped: the front view where the pointer was, the sheet scaled to fit it", views().length === 1 && front().orientation === "front" && near(front().at[0], 130, 0.5) && near(front().at[1], 200, 0.5) && s.sheet().scale.join(":") === "10:1", { views: views(), scale: s.sheet().scale });
check("Projected View starts from it", !!el('[data-projected-pm="Drawing View1"]'), el(".pm")?.textContent);
check("a click below places the top view, aligned (first angle)", (await placeAt([150, 90])) && views()[1].side === "below" && near(views()[1].at[0], front().at[0]) && near(size(views()[1])[0], 20) && near(size(views()[1])[1], 5), views()[1]);
check("a click over a corner places an isometric view, not aligned", (await placeAt([320, 110])) && views()[2].side === "belowRight" && near(views()[2].at[0], 320, 0.5) && near(views()[2].at[1], 110, 0.5), views()[2]);
key("Escape");
await wait(80);
check("Esc ends Projected View, the views stay", !s.pm && views().length === 3 && !!el('[data-drw-row="$drawing"]'));

// ---------------------------------------------------------------- 2. the Drawing View PropertyManager
const click = async (p) => {
  ptr(el("[data-sheet-view]"), "pointerdown", ...client(p));
  ptr(el("[data-sheet-view]"), "pointerup", ...client(p), 0);
  await wait(80);
};
await click(front().at);
check("selecting a view opens its PropertyManager", el("[data-view-pm]")?.dataset.viewPm === "Drawing View1");
check("no hidden lines yet", !s.prims().some((p) => p.pen === "hidden"));
el('[data-view-style="hiddenLinesVisible"]').click();
await wait(80);
const dashed = (v) => s.prims().filter((p) => p.pen === "hidden" && p.view === v.id);
check("Hidden Lines Visible: the view, and the views projected from it", [0, 1].every((i) => s.styleOf(views()[i]).style === "hiddenLinesVisible"), views());
check("the top view dashes the two sides of the hole", dashed(views()[1]).length === 2, dashed(views()[1]));
// Everything hidden from the front (the back edges, the hole's far rim) lies exactly under an
// edge already drawn, and dashes on the outline would break it up (0.12.0's review).
check("the front view has hidden edges, all of them under visible ones: no dashes", [...geo(front()).kind].some((k) => !(k & 4)) && dashed(front()).length === 0, dashed(front()));
check("shaded styles are greyed", el('[data-view-style="shaded"]').disabled);
el('[data-scale-mode="custom"]').click();
await wait(50);
setValue(el("[data-view-scale]"), "5:1");
await wait(80);
const width = (v) => s.box(v.id)[2] - s.box(v.id)[0];
check("a custom scale, which the projected views follow", near(width(front()), 100) && near(width(views()[1]), 100), views().map(width));
await click(views()[1].at);
el('[data-scale-mode="sheet"]').click();
await wait(80);
check("a projected view with the sheet's scale", near(width(views()[1]), 200) && near(width(front()), 100));
a.undo();
a.undo();
a.undo();
check("undone: the sheet's scale", views().every((v) => !v.scale && !v.sheetScale) && near(width(front()), 200));
s.select([front().id]);
await wait(50);
const c = client(front().at);
el("[data-sheet-view]").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: c[0], clientY: c[1] }));
await wait(150);
check("the view's shortcut menu: Tangent Edge, Display Style, Alignment", ["Projected View", "Tangent Edge", "Display Style", "Alignment", "Delete"].every((t) => all(".ctx .mi").some((m) => m.textContent.includes(t))), all(".ctx .mi").map((m) => m.textContent));
key("Escape");
await wait(100);
s.setView([front().id], { orientation: "back" }, "Orientation");
await computed();
check("another orientation: the projected views turn with it", near(size(front())[0], 20) && s.dirOf(views()[1]).dir[1] === 1, s.dirOf(views()[1]));
a.undo();
await computed();

// ---------------------------------------------------------------- 3. sheets
el("[data-sheet-add]").click();
await wait(100);
check("Add Sheet: Sheet2, active and empty", s.sheet().name === "Sheet2" && views().length === 0 && el(".sheet-tabs .on")?.textContent === "Sheet2" && el(".statusbar").textContent.includes("Editing Sheet2"));
el('[data-sheet-tab="Sheet2"]').dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
await until(() => !!el("[data-sheet-rename]"));
setValue(el("[data-sheet-rename]"), "Assembly");
el("[data-sheet-rename]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
check("double-click renames it", await until(() => !!el('[data-sheet-tab="Assembly"]')), s.doc.sheets.map((x) => x.name));
// hinge.ocasm on copies of its parts.
const asmPath = `${dir}/hinge.ocasm`;
const hinge = (await inv("asm_open", { path: `${cwd}/corpus/assemblies/hinge.ocasm` })).doc;
for (const x of hinge.components) {
  const file = x.path.split("/").pop();
  await inv("app_write_text", { path: `${dir}/parts/${file}`, text: await inv("app_read_text", { path: `${cwd}/corpus/assemblies/${file}` }) });
  x.path = x.absPath = `${dir}/parts/${file}`;
}
await inv("asm_save", { doc: hinge, path: asmPath, from: null, quality: 3, overrides: {} });
cbtn("Model View").click();
check("Model View lists the drawing's part", await until(() => !!el('[data-model-view-pm="model"] [data-model-file="block-hole.ocpart"]')));
s.openModelView([...s.modelFiles(), asmPath]);
await until(() => !!el('[data-model-file="hinge.ocasm"]'));
el('[data-model-file="hinge.ocasm"]').click();
await wait(50);
el("[data-model-next]").click();
await until(() => !!el('[data-model-view-pm="view"]'));
el('[data-view-orientation="isometric"]').click();
await wait(50);
check("Model View of an assembly placed by a click", (await placeAt([200, 160])) && views()[0].orientation === "isometric" && s.modelOfView(views()[0]).kind === "assembly", views());
check("its pieces name their components", geo(views()[0]).n > 20 && s.models[s.modelOfView(views()[0]).id].items.length >= 2, s.models);
key("Escape");
await wait(50);
const tab = (n) => el(`[data-sheet-tab="${n}"]`);
{
  const from = tab("Assembly").getBoundingClientRect();
  const to = tab("Sheet1").getBoundingClientRect();
  ptr(tab("Assembly"), "pointerdown", from.left + 5, from.top + 5);
  ptr(tab("Assembly"), "pointermove", to.left + 3, to.top + 5);
  ptr(tab("Assembly"), "pointerup", to.left + 3, to.top + 5, 0);
  await wait(100);
}
check("dragging a tab reorders the sheets", s.doc.sheets.map((x) => x.name).join() === "Assembly,Sheet1", s.doc.sheets.map((x) => x.name));
tab("Assembly").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 300, clientY: 400 }));
await wait(150);
check("the tab's menu: Delete asks first", (await item("Delete")) && !!el("[data-delete-sheet-dialog]"));
el("[data-delete-sheet]")?.click();
await wait(100);
check("the sheet and its model are gone", s.doc.sheets.length === 1 && s.doc.models.length === 1 && s.sheet().name === "Sheet1");
a.undo();
check("undo brings the sheet back with its view", s.doc.sheets.length === 2 && s.doc.models.length === 2 && s.doc.sheets[0].views.length === 1);
await computed();

// ---------------------------------------------------------------- 4. save, reopen
const drwPath = `${dir}/views.ocdrw`;
check("save", (await s.save(drwPath)) === true && !a.dirty);
const t0 = performance.now();
const r = await a.openDrawingFile(drwPath);
await until(() => !r.computing && r.doc.sheets.every((sh) => sh.views.every((v) => r.geometry.has(v.id))));
out.reopenMs = Math.round(performance.now() - t0);
check("reopened: both sheets, their views and geometry", r.doc.sheets.map((x) => `${x.name}:${x.views.length}`).join() === "Assembly:1,Sheet1:3" && [...r.geometry.values()].every((g) => !g.error && g.n > 0), [...r.geometry.values()].map((g) => g.error));
check("models by relative paths", r.doc.models.map((m) => m.path).sort().join() === "hinge.ocasm,parts/block-hole.ocpart", r.doc.models);

// ---------------------------------------------------------------- 5. a changed model
r.activateSheet(r.doc.sheets[1].id);
await wait(50);
const topDepth = () => size(views()[1])[1];
check("before: the part is 5 deep", near(topDepth(), 5));
await writePart(8);
window.dispatchEvent(new Event("focus"));
check("the window comes to the front: the views follow the part (8 deep)", await until(() => near(topDepth(), 8)), topDepth());
const asmView = r.doc.sheets[0].views[0];
const before = r.geometry.get(asmView.id).key;
{
  const p = `${dir}/parts/arm.ocpart`;
  const d = JSON.parse(await inv("app_read_text", { path: p }));
  d.features.find((f) => f.type === "extrude").end1.depth += 3;
  await inv("app_write_text", { path: p, text: JSON.stringify(d) });
}
window.dispatchEvent(new Event("focus"));
check("a component changes: the assembly's view follows", await until(() => r.geometry.get(asmView.id).key !== before));
await until(() => !r.computing);
const auto = a.opt("drawings.perf.autoUpdate");
a.setOpt("drawings.perf.autoUpdate", false);
await writePart(6);
window.dispatchEvent(new Event("focus"));
check("automatic update off: the views stay, marked out of date", (await until(() => r.outdated(views()[0]))) && near(topDepth(), 8), topDepth());
// The View Palette has the changed part by now; the views still stay.
await wait(500);
window.dispatchEvent(new Event("focus"));
await wait(500);
check("... also once the View Palette shows the changed part", near(topDepth(), 8) && r.outdated(views()[0]), topDepth());
a.rebuildCommand(false);
check("Rebuild updates them", (await until(() => near(topDepth(), 6) && !r.outdated(views()[0]))), topDepth());
a.setOpt("drawings.perf.autoUpdate", auto);
check("not modified by the updates", !a.dirty);
await settle();

if (fails.length) throw new Error("drawing-views: " + JSON.stringify(fails));
return { ok: true, checks: out };
