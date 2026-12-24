// `opencad --script=crates/oc-app/scripts/drawing.js` (npm run native:drawing; in the browser
// npm run web:drawing): a drawing of a part (OVERHAUL_PLAN H2a). The body of an async
// function: `a` is window.opencad, `cwd` the working folder (a checkout; `/work` in the
// browser), `wait` and `settle` come from smoke.rs. Throws when a check fails.
//
// 1. Open a copy of corpus/block-hole.ocpart (20 × 10 × 5 with a blind Ø4 hole), File > Make
//    Drawing from Part/Assembly set to insert Standard 3 View (Options > Drawings): the Sheet
//    Format/Size dialog, OK: exact hidden lines, the sheet drawn on the canvas.
// 2. The views: front, top below it and left to its right (first angle, ISO), aligned; their
//    boxes; the hole's hidden lines removed in the default style.
// 3. Drag the top view sideways (it stays under the front view) and the front view (the
//    others follow); undo.
// 4. Sheet Properties: third angle moves the projected views over.
// 5. Save, reopen: the same views and geometry, the part referred to by a relative path.
// 6. Delete a view and undo; New Drawing offers the open part in Model View, and Standard 3
//    View's PropertyManager inserts it. The rest of the views: drawing-views.js.
const inv = window.opencadInvoke;
const fails = [];
const out = {};
const check = (name, ok, detail) => {
  out[name] = ok ? true : detail ?? false;
  if (!ok) fails.push({ name, detail });
};
const el = (sel) => document.querySelector(sel);
const until = async (f, n = 400) => {
  for (let i = 0; i < n && !f(); i++) await wait(50);
  return !!f();
};
const near = (x, y, tol = 1e-6) => Math.abs(x - y) <= tol;
const menuItem = async (menu, label) => {
  const m = [...document.querySelectorAll(".menu")].find((x) => x.firstChild?.textContent === menu);
  m.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  await wait(150);
  // The item's text without its shortcut (Delete shows "Delete").
  const text = (x) => [...x.childNodes].filter((n) => !(n.classList && n.classList.contains("sc"))).map((n) => n.textContent).join("").trim();
  const it = [...document.querySelectorAll(".mi")].find((x) => text(x) === label);
  const enabled = !!it && !it.classList.contains("disabled");
  if (enabled) it.click();
  else window.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  await wait(150);
  return enabled;
};
const computed = () => until(() => a.drw && !a.drw.computing && a.drw.sheet().views.every((v) => a.drw.geometry.has(v.id)));
const views = () => a.drw.sheet().views;
const geo = (v) => a.drw.geometry.get(v.id);
const summary = (s) => s.sheet().views.map((v) => ({ name: v.name, n: s.geometry.get(v.id)?.n, bounds: s.geometry.get(v.id)?.bounds.map((x) => +x.toFixed(9)), at: v.at.map((x) => +x.toFixed(9)) }));

// ---------------------------------------------------------------- 1. Make Drawing from Part
const dir = `${cwd}/target/h2a`;
const partPath = `${dir}/parts/block-hole.ocpart`;
await inv("app_write_text", { path: partPath, text: await inv("app_read_text", { path: `${cwd}/corpus/block-hole.ocpart` }) });
a.loadDocument(await inv("app_read_text", { path: partPath }), "block-hole.ocpart");
a.filePath = partPath;
await until(() => !a.rebuilding && !a.needsRebuild);
await settle();
const makeDrawing = a.opt("drawings.makeDrawing");
a.setOpt("drawings.makeDrawing", "standard3");
check("menus: Make Drawing from Part/Assembly enabled", (await menuItem("File", "Make Drawing from Part/Assembly")) === true);
check("Sheet Format/Size dialog", await until(() => !!el('[data-sheet-dialog="new"]')));
const sizeShown = el("[data-sheet-size]")?.value;
el("[data-sheet-ok]").click();
check("Make Drawing: the drawing opens", await until(() => !!a.drw && views().length === 3), { drw: !!a.drw });
const t0 = performance.now();
await computed();
const s = a.drw;
out.computeMs = Math.round(performance.now() - t0);
check("default sheet: A3 ISO landscape, first angle, with its format", sizeShown === "A3 (ISO)" && s.sheet().size.width === 420 && s.sheet().projection === "first" && s.sheet().format === "iso", s.sheet());
check("no view errors", views().every((v) => !geo(v).error), views().map((v) => geo(v)?.error));
check("the canvas covers the graphics area", !!el("[data-sheet-view]") && el("[data-sheet-view]").getBoundingClientRect().width > 100);
check("the tree: drawing, sheet, format, three views with their part", [...document.querySelectorAll("[data-drw-row]")].map((r) => r.textContent.trim()).join("|") === `${s.name}|Annotations|Sheet1|Sheet Format1|Drawing View1|block-hole|Drawing View2|Drawing View3`, [...document.querySelectorAll("[data-drw-row]")].map((r) => r.textContent.trim()));
const cbtn = (label) => [...document.querySelectorAll(".cbtn")].find((b) => b.dataset.tip === label);
check(
  "View Layout tab: Standard 3 View and Model View enabled, Section View greyed",
  el(".cm-tab.on")?.textContent.trim() === "View Layout" && !!cbtn("Standard 3 View") && !cbtn("Standard 3 View").classList.contains("disabled") && !!cbtn("Model View") && !cbtn("Model View").classList.contains("disabled") && !!cbtn("Section View")?.classList.contains("disabled"),
  { tab: el(".cm-tab.on")?.textContent, buttons: [...document.querySelectorAll(".cbtn")].map((b) => `${b.dataset.tip}${b.classList.contains("disabled") ? " (disabled)" : ""}`) },
);
check("title: the drawing's name", a.docName() === s.name);

// ---------------------------------------------------------------- 2. the views
let [front, top, side] = views();
const fb = geo(front).bounds;
const tb = geo(top).bounds;
const sb = geo(side).bounds;
check("front view: 20 × 10", near(fb[2] - fb[0], 20) && near(fb[3] - fb[1], 10), fb);
check("top view: 20 × 5", near(tb[2] - tb[0], 20) && near(tb[3] - tb[1], 5), tb);
check("left view: 5 × 10", near(sb[2] - sb[0], 5) && near(sb[3] - sb[1], 10), sb);
check("first angle: top below, left to the right, aligned", near(front.at[0], top.at[0]) && top.at[1] < front.at[1] && near(front.at[1], side.at[1]) && side.at[0] > front.at[0], summary(s));
check("auto scale fits the sheet: 5:1 or larger", s.sheet().scale[0] / s.sheet().scale[1] >= 5, s.sheet().scale);
const visible = (v) => {
  const g = geo(v);
  let n = 0;
  for (let i = 0; i < g.n; i++) if (g.kind[i] & 4) n++;
  return n;
};
const hidden = (v) => geo(v).n - visible(v);
check("hidden lines computed (front: the hole's two lines and floor)", hidden(front) >= 2 && visible(front) >= 4, { visible: visible(front), hidden: hidden(front) });
const prims = s.prims();
check("hidden lines removed: no hidden pen in the default style", !prims.some((p) => p.pen === "hidden") && prims.filter((p) => p.view === top.id).length > 0);

// ---------------------------------------------------------------- 3. drag
const canvas = el("[data-sheet-view]");
const r = canvas.getBoundingClientRect();
const cam = s.camera ?? null;
const sheetToClient = (p) => {
  const c = cam ?? (() => {
    const { width, height } = s.sheet().size;
    const zoom = Math.min(r.width / (width * 1.08), r.height / (height * 1.08));
    return { cx: width / 2, cy: height / 2, zoom };
  })();
  return [r.left + r.width / 2 + (p[0] - c.cx) * c.zoom, r.top + r.height / 2 - (p[1] - c.cy) * c.zoom];
};
const ptr = (type, xy, buttons = 1) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: xy[0], clientY: xy[1], button: 0, buttons, pointerId: 1, pointerType: "mouse" }));
const drag = async (from, by) => {
  const p0 = sheetToClient(from);
  ptr("pointerdown", p0);
  for (let i = 1; i <= 5; i++) {
    ptr("pointermove", [p0[0] + (by[0] * i) / 5, p0[1] + (by[1] * i) / 5]);
    await wait(16);
  }
  ptr("pointerup", [p0[0] + by[0], p0[1] + by[1]], 0);
  await wait(50);
};
const before = views().map((v) => [...v.at]);
await drag(top.at, [60, 40]);
check("dragging the top view: selected, moves only up and down", s.selected.join() === top.id && near(top.at[0], before[1][0]) && top.at[1] < before[1][1], { at: top.at, before: before[1], sel: s.selected });
check("no recompute on a move", !s.computing);
await drag(front.at, [-30, -20]);
const dx = front.at[0] - before[0][0];
check("dragging the front view takes its projected views along", dx < 0 && near(side.at[0] - before[2][0], dx) && near(top.at[0] - before[1][0], dx), { front: front.at, side: side.at });
a.undo();
a.undo();
// Undo restores a copy of the document: the views are new objects.
[front, top, side] = views();
check("undo: back where they were", views().every((v, i) => near(v.at[0], before[i][0]) && near(v.at[1], before[i][1])), views().map((v) => v.at));

// ---------------------------------------------------------------- 4. Sheet Properties
s.select([]);
const sheetTab = [...document.querySelectorAll(".cm-tab")].find((t) => t.textContent.trim() === "Sheet Format");
sheetTab?.click();
await wait(100);
cbtn("Sheet Properties...")?.click();
check("Sheet Format tab: Sheet Properties", await until(() => !!el('[data-sheet-dialog="props"]')), { tab: !!sheetTab, button: !!cbtn("Sheet Properties...") });
el('[data-sheet-projection="third"]').click();
await wait(50);
el("[data-sheet-ok]").click();
await wait(100);
[front, top, side] = views();
check("third angle: the top view above, the side view (still the left view) on the left", top.side === "above" && top.at[1] > front.at[1] && side.side === "left" && side.at[0] < front.at[0], summary(s));
await computed();
check("same geometry after the change of projection", near(geo(top).bounds[2] - geo(top).bounds[0], 20) && near(geo(side).bounds[2] - geo(side).bounds[0], 5));
a.undo();
[front, top, side] = views();
check("undo: first angle again", s.sheet().projection === "first" && top.side === "below");

// ---------------------------------------------------------------- 5. save, reopen
const drwPath = `${dir}/block-hole.ocdrw`;
check("save", (await s.save(drwPath)) === true && !a.dirty);
const saved = summary(s);
const reopened = await a.openDrawingFile(drwPath);
await computed();
check("reopen: the same views, places and geometry", JSON.stringify(summary(reopened)) === JSON.stringify(saved), { saved, reopened: summary(reopened) });
check("reopen: the part by a relative path", reopened.doc.models[0]?.path === "parts/block-hole.ocpart", reopened.doc.models);
check("reopen: not modified, nothing to undo", !a.dirty && !a.canUndo());

// ---------------------------------------------------------------- 6. delete, New Drawing
const [f2] = views();
reopened.select([f2.id]);
a.changed();
check("Delete removes the view and the views projected from it", (await menuItem("Edit", "Delete")) && views().length === 0, views().length);
a.undo();
check("undo brings them back", views().length === 3 && a.drw.geometry.size >= 3);
a.loadDocument(await inv("app_read_text", { path: partPath }), "block-hole.ocpart");
a.filePath = partPath;
await until(() => !a.rebuilding && !a.needsRebuild);
check("a part again: no drawing", !a.drw);
await menuItem("File", "New Drawing");
await until(() => !!el('[data-sheet-dialog="new"]'));
el("[data-sheet-ok]").click();
check("New Drawing: Model View offers the open part", await until(() => !!el('[data-model-view-pm="model"]') && !!el('[data-model-file="block-hole.ocpart"]')), el("[data-model-files]")?.textContent);
el("[data-drw-cancel]").click();
a.drw.openStandard3([partPath]);
check("Standard 3 View PM: lists the part", await until(() => !!el("[data-std3-pm]") && !!el('[data-model-file="block-hole.ocpart"]')));
el("[data-drw-ok]").click();
check("Standard 3 View PM: OK inserts the three views", await until(() => a.drw && views().length === 3 && !a.drw.pm));
await computed();
check("Standard 3 View PM: computed", views().every((v) => geo(v) && !geo(v).error));
a.setOpt("drawings.makeDrawing", makeDrawing);
await settle();

if (fails.length) throw new Error("drawing: " + JSON.stringify(fails));
return { ok: true, checks: out, views: summary(a.drw) };
