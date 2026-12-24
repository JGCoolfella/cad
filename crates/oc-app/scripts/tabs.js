// `opencad --script=crates/oc-app/scripts/tabs.js` (npm run native:tabs; in the browser npm
// run web:tabs): document tabs (OVERHAUL_PLAN M1). The body of an async function: `a` is
// window.opencad, `cwd` the working folder (a checkout; `/work` in the browser), `wait` and
// `settle` come from smoke.rs. Throws when a check fails.
//
// 1. A part, an assembly and a drawing of the part, each in a tab; the strip; what a tab keeps
//    (camera, selection, undo, FeatureManager, open PropertyManager and sketch).
// 2. An edit of the part shows in the assembly and the drawing, and its undo again.
// 3. Open Part from the assembly shows the part's tab; the trail comes back with the component
//    selected; a component without a tab opens in one after the assembly's.
// 4. The switcher (Ctrl+Tab, Ctrl+`), its pictures; Ctrl+F6, Alt+number, dragging, the menu.
// 5. Closing with unsaved changes: Save Modified Documents with Cancel, Don't Save and Save;
//    Save All; Close All leaves a new part.
// 6. Times of a switch.
// 7. Edits made while a document is being saved stay, unsaved; closing with Save asks again.
const inv = window.opencadInvoke;
const desktop = !!window.__TAURI_INTERNALS__;
const fails = [];
const out = {};
const check = (name, ok, detail) => {
  out[name] = ok ? true : detail ?? false;
  if (!ok) fails.push({ name, detail });
};
const el = (sel) => document.querySelector(sel);
const all = (sel) => [...document.querySelectorAll(sel)];
const until = async (f, n = 400) => {
  for (let i = 0; i < n && !f(); i++) await wait(25);
  return !!f();
};
const near = (x, y, tol = 1e-6) => (Array.isArray(x) ? x.every((v, i) => Math.abs(v - y[i]) <= tol) : Math.abs(x - y) <= tol);
const docs = a.documents;
const view = window.opencadView;
const tabs = () => all(".doc-tab");
const labels = () => tabs().map((t) => t.dataset.docName).join();
const front = () => el(".doc-tab.on")?.dataset.docName;
const tab = (name) => tabs().find((t) => t.dataset.docName === name);
const mouse = (t, type, o = {}) => t.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...o }));
const press = (t, o = {}) => {
  const r = t.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, pointerId: 77, button: 0, clientX: r.left + 12, clientY: r.top + 8, ...o };
  t.dispatchEvent(new PointerEvent("pointerdown", at));
  return at;
};
const click = async (name) => {
  const t = tab(name);
  press(t);
  t.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 77 }));
  await wait(60);
};
const key = (type, k, o = {}) => window.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true, ...o }));
const idle = () => until(() => !a.rebuilding && !a.needsRebuild && !a.asm?.building && !(a.drw && (a.drw.computing || a.drw.pending)));
const listed = () => all("[data-save-doc]").map((x) => x.dataset.saveDoc).join();
const menuOf = async (name, label) => {
  mouse(tab(name), "contextmenu", { clientX: 300, clientY: 130 });
  await wait(80);
  const it = all(".ctx .mi").find((m) => m.textContent.trim() === label);
  const ok = !!it && !it.classList.contains("disabled");
  if (ok) mouse(it, "click");
  else window.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  await wait(80);
  return ok;
};
const makeDrawing = a.opt("drawings.makeDrawing");
try {
  // ---------------------------------------------------------------- 1. three tabs
  const dir = `${cwd}/target/m1`;
  const src = {};
  for (const f of ["plate.ocpart", "pin.ocpart"]) {
    src[f] = await inv("app_read_text", { path: `${cwd}/corpus/assemblies/${f}` });
    await inv("app_write_text", { path: `${dir}/${f}`, text: src[f] });
  }
  await a.openPath(`${cwd}/corpus/assemblies/bracket-pins.ocasm`);
  check("start: the untouched new part gives its tab up", docs.tabs.length === 1 && front() === "bracket-pins", labels());
  await idle();
  const asm = a.asm;
  check("save as: the assembly beside the parts", await asm.save(`${dir}/pins.ocasm`));
  // Its components are the copies in target/m1.
  for (const c of asm.doc.components) c.path = c.path.split("/").pop();
  for (const c of asm.doc.components) delete c.absPath;
  check("save", await asm.save(`${dir}/pins.ocasm`));
  a.closeDocuments([...docs.tabs]);
  await a.openPath(`${dir}/plate.ocpart`);
  await idle();
  await a.openPath(`${dir}/pins.ocasm`);
  await idle();
  const S = a.asm;
  const plateId = S.doc.instances.find((i) => S.componentFile(i.id)?.path.endsWith("plate.ocpart")).id;
  const pinId = S.doc.instances.find((i) => S.componentFile(i.id)?.path.endsWith("pin.ocpart")).id;
  check("open: the parts beside it", S.files.map((f) => f.toLowerCase()).filter((f) => f.startsWith(dir.toLowerCase())).length === 2, S.files);
  // Windows ignores case in a path; the browser's workspace has no file of that name.
  const capitals = await a.openPath(`${dir}/plate.ocpart`.toUpperCase().replace(".OCPART", ".ocpart"));
  check("open: the path in capitals is the same file on Windows only", capitals === desktop && docs.tabs.length === 2 && front() === (desktop ? "plate" : "pins"), { capitals, labels: labels(), front: front() });
  if (desktop) await click("pins");
  check("open: opening a file again shows its tab", (await a.openPath(`${dir}/plate.ocpart`)) && docs.tabs.length === 2 && front() === "plate", labels());
  // Make Drawing from Part, inserting Standard 3 View (the default is the View Palette, H2b).
  a.setOpt("drawings.makeDrawing", "standard3");
  mouse(all(".menu").find((m) => m.firstChild?.textContent === "File"), "mousedown");
  await wait(100);
  mouse(all(".mi").find((m) => m.textContent.trim() === "Make Drawing from Part/Assembly"), "click");
  await until(() => !!el('[data-sheet-dialog="new"]'));
  el("[data-sheet-ok]").click();
  await until(() => a.drw?.sheet().views.length === 3);
  await idle();
  const D = a.drw;
  const drwTab = front();
  check("strip: a tab each, the drawing shown", docs.tabs.length === 3 && labels() === `plate,pins,${drwTab}`, labels());
  check("strip: the drawing's tab names its model and is unsaved", tab(drwTab).querySelector(".doc-of")?.textContent === "plate" && !!tab(drwTab).querySelector(".doc-star"), tab(drwTab).textContent);
  check("strip: over the graphics area, not over it", el(".doc-tabs").getBoundingClientRect().bottom <= el(".graphics").getBoundingClientRect().top + 0.5);

  // What a tab keeps.
  await click("plate");
  check("switch: the part", front() === "plate" && !a.asm && !a.drw && a.doc.name === "plate" && !el("[data-sheet-view]"));
  view.orient("front");
  await until(() => !view.cam.animating);
  view.setDisplayStyle("wireframe");
  a.selection = [{ kind: "plane", id: "top" }];
  a.changed();
  const camera = JSON.stringify(view.cam.save());
  await click("pins");
  await wait(100);
  check("switch: the assembly, its own view and selection", a.asm === S && JSON.stringify(view.cam.save()) !== camera && view.displayStyle === "shadedEdges" && a.selection.length === 0);
  const camS = JSON.stringify(view.cam.save());
  await click("plate");
  check("switch: the part's view, style and selection are back", JSON.stringify(view.cam.save()) === camera && view.displayStyle === "wireframe" && a.selection[0]?.id === "top");
  view.setDisplayStyle("shadedEdges");
  a.selection = [];
  // An open sketch and PropertyManager wait in their tab.
  const sk = a.doc.features.find((f) => f.type === "sketch").id;
  a.editFeature?.(sk);
  await wait(200);
  const inSketch = a.sketch?.featureId === sk;
  const editor = a.editor;
  await click("pins");
  check("switch: no sketch in the assembly", !a.sketch && !a.editor && JSON.stringify(view.cam.save()) === camS);
  await click("plate");
  check("switch: the sketch is still open, with its editor", inSketch && a.sketch?.featureId === sk && a.editor === editor, { inSketch, now: a.sketch?.featureId });
  a.exitSketch(false);
  await idle();
  const ext = a.doc.features.find((f) => f.type === "extrude").id;
  a.editFeature?.(ext);
  await wait(200);
  const pm = a.pm;
  await click(drwTab);
  check("switch: no PropertyManager in the drawing", !a.pm && a.drw === D);
  await click("plate");
  check("switch: the PropertyManager is still open", !!pm && a.pm === pm && !!el(".leftpane .pm, .leftpane .pm-title, .leftpane [class^=pm]"));
  a.cancelPM();
  await idle();

  // ---------------------------------------------------------------- 2. an edit everywhere
  check("nothing changed so far", !docs.tabs[0].modified && !a.canUndo());
  const f2 = a.doc.features.find((f) => f.id === "f2");
  const depth = f2.end1.depth;
  const pinZ = S.built.instances.find((i) => i.id === pinId).transform.position[2];
  const drwBox = JSON.stringify([...D.geometry.values()].map((g) => g.bounds));
  a.checkpoint("Edit");
  f2.end1.depth = depth + 4;
  a.rebuild();
  await idle();
  check("edit: the part's tab shows it is modified", !!tab("plate").querySelector(".doc-star") && !tab("pins").querySelector(".doc-star"), tabs().map((t) => t.textContent));
  await click("pins");
  await idle();
  const moved = () => S.built.instances.find((i) => i.id === pinId).transform.position[2] - pinZ;
  check("edit: the assembly shows it, its mates follow", near(moved(), 4), moved());
  check("edit: from memory, the file is as it was", (await inv("app_read_text", { path: `${dir}/plate.ocpart` })) === src["plate.ocpart"] && !!el(".doc-tab.on .doc-star"));
  check("undo: the assembly has nothing of the part's to undo", !a.canUndo());
  await click(drwTab);
  await idle();
  check("edit: the drawing shows it", JSON.stringify([...D.geometry.values()].map((g) => g.bounds)) !== drwBox);
  const gen = S.built.gen;
  await click("pins");
  await wait(150);
  check("switch: nothing is rebuilt when nothing changed", S.built.gen === gen && !S.building);
  await click("plate");
  a.undo();
  await idle();
  check("undo: the part's own", a.doc.features.find((f) => f.id === "f2").end1.depth === depth && a.canRedo());
  await click("pins");
  await idle();
  check("undo: reaches the assembly", near(moved(), 0), moved());
  await click(drwTab);
  await idle();
  check("undo: reaches the drawing", JSON.stringify([...D.geometry.values()].map((g) => g.bounds)) === drwBox);
  // The drawing knows the other open documents (H2b): Model View offers them, and a view's
  // shortcut menu shows its model's tab.
  D.openModelView();
  await wait(60);
  const offered = all("[data-model-file]").map((x) => x.dataset.modelFile).join();
  check("Model View: the drawing's part, then the open assembly", offered === "plate.ocpart,pins.ocasm", offered);
  D.closePM();
  const v1 = D.sheet().views[0];
  D.select([v1.id]);
  await wait(60);
  const sheetView = el("[data-sheet-view]");
  const area = sheetView.getBoundingClientRect();
  const paper = D.sheet().size;
  const sheetCam = D.camera ?? { cx: paper.width / 2, cy: paper.height / 2, zoom: Math.min(area.width / (paper.width * 1.08), area.height / (paper.height * 1.08)) };
  mouse(sheetView, "contextmenu", { clientX: area.left + area.width / 2 + (v1.at[0] - sheetCam.cx) * sheetCam.zoom, clientY: area.top + area.height / 2 - (v1.at[1] - sheetCam.cy) * sheetCam.zoom });
  await wait(80);
  const openModel = all(".ctx .mi").find((m) => m.textContent.trim() === "Open Part/Assembly");
  if (openModel) mouse(openModel, "click");
  check("Open Part/Assembly: the tab of the view's part", !!openModel && (await until(() => front() === "plate")) && docs.tabs.length === 3, labels());
  // Measure and Mass Properties belong to the window: they show the document in front (H1b).
  a.clearSelection();
  a.measureOpen = true;
  a.massPropsOpen = true;
  a.select({ kind: "face", id: 0 });
  const measured = () => el("[data-measure-lines]")?.textContent ?? "";
  const mass = () => /Mass = [^\n]*/.exec(el("[data-mass-text]")?.textContent ?? "")?.[0];
  const titles = () => [".measure", "[data-mass-panel]"].map((s) => el(`${s} .floating-title`)?.textContent).join();
  const both = () => until(() => !!a.measure.reply?.items[0] && !!mass());
  await both();
  const ofPart = [titles(), measured(), mass()].join("|");
  check("evaluate: the part's", titles() === "Measure - plate,Mass Properties - plate" && measured().includes("Area"), ofPart);
  await click("pins");
  check("evaluate: another tab: its name, and nothing measured of the part's", titles() === "Measure - pins,Mass Properties - pins" && !a.measure.reply?.items.length && !measured().includes("Area"), [titles(), measured()]);
  a.select({ kind: "face", id: 0, body: S.occurrences().findIndex((o) => o.path[0] === pinId) });
  await both();
  check("evaluate: the assembly's", measured().includes("Area") && ![measured(), mass()].some((x) => ofPart.includes(x)), [measured(), mass(), ofPart]);
  await click(drwTab);
  check("evaluate: not over a drawing", a.measureOpen && !el(".measure") && !el("[data-mass-panel]"));
  await click("plate");
  await both();
  check("evaluate: the part's again, with its selection", a.selection.length === 1 && [titles(), measured(), mass()].join("|") === ofPart, [titles(), measured(), mass()]);
  a.measureOpen = false;
  a.massPropsOpen = false;
  for (const d of docs.tabs) d.selection = [];
  a.changed();

  // ---------------------------------------------------------------- 3. from the assembly
  await click("pins");
  await a.openComponent(plateId);
  check("Open Part: the part's own tab, not another", front() === "plate" && docs.tabs.length === 3 && a.canRedo(), labels());
  const inst = (id) => S.doc.instances.find((i) => i.id === id);
  check("trail: Assembly › component", el("[data-doc-trail]")?.textContent.replace(/\s+/g, " ").trim() === `pins›${inst(plateId).name}`, el("[data-doc-trail]")?.textContent);
  el('[data-doc-crumb="0"]').click();
  await wait(60);
  check("trail: back in the assembly with the component selected", a.asm === S && a.selection.length === 1 && a.selection[0].id === plateId, a.selection);
  check("menu: Open Component lists the assembly's parts", await (async () => {
    mouse(tab("pins"), "contextmenu", { clientX: 300, clientY: 130 });
    await wait(80);
    const names = all(".ctx .mi").map((m) => m.textContent.trim());
    const pin = all(".ctx .mi").filter((m) => m.textContent.trim() === "pin").pop();
    if (pin) mouse(pin, "click");
    return names.some((n) => n.startsWith("Open Component")) && !!pin;
  })());
  await until(() => front() === "pin");
  await idle();
  check("Open Component: a tab after its assembly's", labels() === `plate,pins,pin,${drwTab}` && tab("pin").classList.contains("child"), labels());
  check("Return to Assembly: the pin selected", a.returnToAssembly() && a.asm === S && a.selection[0]?.id === pinId, a.selection);
  // Edit Part stays in the assembly's tab, on the part's one document.
  await click("plate");
  a.checkpoint("Edit");
  a.doc.features.find((f) => f.id === "f2").end1.depth = depth + 1;
  a.rebuild();
  await idle();
  await click("pins");
  await idle();
  check("Edit Part: in the assembly's tab", (await a.editInContext(plateId)) && front() === "pins" && !a.asm && a.doc.features.find((f) => f.id === "f2").end1.depth === depth + 1 && a.asmStack.length === 1 && !!a.asmStack[0].context);
  await idle();
  check("Edit Part: with the part's undo history", a.canUndo());
  a.undo();
  await idle();
  a.returnToAssembly();
  await idle();
  check("Edit Part: undone in context, the assembly follows", a.asm === S && near(moved(), 0), moved());
  await click("plate");
  check("Edit Part: and so does the part's tab", a.doc.features.find((f) => f.id === "f2").end1.depth === depth && a.canRedo());

  // ---------------------------------------------------------------- 4. switching
  const ctrl = desktop ? ["Tab", "Tab"] : ["`", "Backquote"];
  await click("pins");
  await click("plate");
  key("keydown", ctrl[0], { code: ctrl[1], ctrlKey: true });
  await wait(80);
  const order = all("[data-switcher-item]").map((x) => x.dataset.switcherItem).join();
  check("switcher: most recently used first, the one before chosen", order.startsWith("plate,pins,") && el(".switcher-item.on")?.dataset.switcherItem === "pins", order);
  check("switcher: a picture of each tab that was left", all(".switcher-pic").length === 4 && all(".switcher-pic img").length === 4, all(".switcher-pic").map((p) => p.innerHTML.slice(0, 40)));
  const pictures = docs.tabs.map((t) => t.picture);
  check("switcher: pictures of different documents differ", new Set(pictures).size === 4);
  key("keydown", ctrl[0], { code: ctrl[1], ctrlKey: true });
  await wait(40);
  key("keyup", "Control");
  await wait(60);
  check("switcher: letting go shows the document", front() === order.split(",")[2] && !el("[data-switcher]"), front());
  key("keydown", ctrl[0], { code: ctrl[1], ctrlKey: true });
  key("keydown", "Escape", { ctrlKey: true });
  key("keyup", "Control");
  await wait(60);
  check("switcher: Esc stays", front() === order.split(",")[2] && !el("[data-switcher]"));
  await click("plate");
  key("keydown", "F6", { ctrlKey: true });
  await wait(40);
  const next = front();
  key("keydown", "F6", { ctrlKey: true, shiftKey: true });
  await wait(40);
  check("Ctrl+F6: the next tab, with Shift back", next === "pins" && front() === "plate", next);
  key("keydown", "2", { code: "Digit2", altKey: true });
  await wait(40);
  const byNumber = front();
  key("keydown", "1", { code: "Digit1", ctrlKey: true });
  await wait(40);
  check("Alt+2: the second tab; Ctrl+1 stays the front view", byNumber === "pins" && front() === "pins" && view.cam.viewName === "Front", { byNumber, view: view.cam.viewName });
  a.options.extra["tabs.numberKeys"] = "ctrl";
  key("keydown", "1", { code: "Digit1", ctrlKey: true });
  await wait(40);
  check("option: Ctrl+1 is the first tab", front() === "plate", front());
  delete a.options.extra["tabs.numberKeys"];
  // Dragging the drawing's tab to the front of the strip.
  const from = tab(drwTab);
  const at = press(from);
  const x0 = tabs()[0].getBoundingClientRect().left + 2;
  await wait(30);
  from.dispatchEvent(new PointerEvent("pointermove", { ...at, clientX: at.clientX - 20 }));
  await wait(30);
  from.dispatchEvent(new PointerEvent("pointermove", { ...at, clientX: x0 }));
  await wait(30);
  from.dispatchEvent(new PointerEvent("pointerup", at));
  await wait(60);
  check("drag: the tab moves", labels() === `${drwTab},plate,pins,pin`, labels());
  check("menu: Copy Path, and Show in Folder on the desktop", await (async () => {
    mouse(tab("pin"), "contextmenu", { clientX: 300, clientY: 130 });
    await wait(80);
    const it = (l) => all(".ctx .mi").find((m) => m.textContent.trim() === l);
    const ok = !it("Copy Path").classList.contains("disabled") && it("Show in Folder").classList.contains("disabled") === !desktop;
    window.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await wait(60);
    return ok;
  })());
  check("menu: Close acts on that tab, not on the one shown", front() === drwTab && (await menuOf("pin", "Close")) && !tab("pin") && front() === drwTab, labels());

  // ---------------------------------------------------------------- 5. closing
  await click("plate");
  await idle();
  const setDepth = async (d) => {
    a.checkpoint("Edit");
    a.doc.features.find((f) => f.id === "f2").end1.depth = d;
    a.rebuild();
    await idle();
  };
  await setDepth(depth + 2);
  mouse(tab("plate"), "auxclick", { button: 1 });
  await wait(80);
  check("close: the middle button asks for the modified part", listed() === "plate.ocpart", listed());
  el("[data-save-modified-cancel]").click();
  await wait(60);
  check("close: Cancel closes nothing", front() === "plate" && a.dirty && !el("[data-save-modified]"));
  await click("pins");
  await idle();
  check("before: the assembly has the edit", near(moved(), 2), moved());
  tab("plate").querySelector("[data-doc-close]").click();
  await until(() => !!el("[data-save-modified-dontsave]"));
  el("[data-save-modified-dontsave]").click();
  await wait(60);
  await idle();
  check("close: Don't Save gives the edit up in the assembly too", !tab("plate") && front() === "pins" && near(moved(), 0), { moved: moved(), labels: labels(), front: front(), gen: S.built.gen, clock: docs.clock, builtAt: docs.front.builtAt, memory: Object.keys(docs.memory), untabbed: docs.untabbed.map((d) => [d.title, d.modified]), files: S.files, message: a.message?.text });
  await a.openComponent(plateId);
  await idle();
  check("reopened from the file", a.doc.features.find((f) => f.id === "f2").end1.depth === depth && !docs.active.modified);
  await setDepth(depth + 3);
  await click("pins");
  await idle();
  // The window's close button: everything that is modified.
  const dirtyNames = docs.unsaved().map((u) => u.title).join();
  check("closing the window would ask about every document", dirtyNames === `${drwTab}.ocdrw,pins.ocasm,plate.ocpart`, dirtyNames);
  await D.save(`${dir}/plate.ocdrw`);
  check("the drawing's tab has its file's name", !!tab("plate") && labels().startsWith("plate,"), labels());
  mouse(all(".menu").find((m) => m.firstChild?.textContent === "File"), "mousedown");
  await wait(100);
  mouse(all(".mi").find((m) => m.textContent.trim() === "Save All"), "click");
  await until(() => !docs.modified);
  check("Save All: both files saved, nothing modified", !docs.modified && !all(".doc-star").length && JSON.parse(await inv("app_read_text", { path: `${dir}/plate.ocpart` })).features.find((f) => f.id === "f2").end1.depth === depth + 3);
  await wait(100);
  check("Save All: nothing to rebuild", !S.building && near(moved(), 3), moved());

  // ---------------------------------------------------------------- 6. times of a switch
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const times = [];
  for (let k = 0; k < 12; k++) {
    const t = docs.tabs[k % docs.tabs.length];
    const t0 = performance.now();
    a.showDocument(t);
    await frame();
    times.push(performance.now() - t0);
  }
  out.switchMs = times.map((x) => +x.toFixed(1));
  check("a switch takes less than 100 ms (median)", [...times].sort((x, y) => x - y)[6] < 100, out.switchMs);

  // Close All.
  await click("pins");
  mouse(all(".menu").find((m) => m.firstChild?.textContent === "Window"), "mousedown");
  await wait(100);
  check("Window menu: the open documents", all("[data-window-name]").map((x) => x.textContent).join() === labels(), all("[data-window-name]").map((x) => x.textContent).join());
  mouse(all(".mi").find((m) => m.textContent.trim() === "Close All"), "click");
  await until(() => docs.tabs.length === 1);
  await idle();
  check("Close All: a new part is left", docs.tabs.length === 1 && docs.front.untouched && !el("[data-save-modified]") && Object.keys(docs.memory).length === 0, labels());
  key("keydown", desktop ? "F4" : "w", desktop ? { ctrlKey: true } : { altKey: true });
  await wait(60);
  check("closing the last new part leaves a new part", docs.tabs.length === 1 && docs.front.untouched);

  // ---------------------------------------------------------------- 7. edits during a save
  const names = async () => (await inv("asm_open", { path: `${dir}/pins.ocasm` })).doc.instances.map((i) => i.name);
  await a.openPath(`${dir}/pins.ocasm`);
  await idle();
  const E = a.asm;
  const rename = (name) => {
    E.checkpoint("Rename");
    E.doc.instances[1].name = name;
    a.dirty = true;
  };
  rename("sent<1>");
  const saving = E.save(E.path);
  rename("during<1>");
  check("saving: the assembly was saved", await saving);
  check("saving: its edit made meanwhile is kept and unsaved", E.doc.instances[1].name === "during<1>" && a.dirty && (await names())[1] === "sent<1>", { name: E.doc.instances[1].name, dirty: a.dirty, file: await names() });
  check("saving: and saved the next time", (await E.save(E.path)) && !a.dirty && E.doc.instances[1].name === "during<1>" && (await names())[1] === "during<1>", { dirty: a.dirty, file: await names() });
  // A part closed with Save, edited while it is written.
  await a.openPath(`${dir}/plate.ocpart`);
  await idle();
  const written = async () => JSON.parse(await inv("app_read_text", { path: `${dir}/plate.ocpart` })).features.find((f) => f.id === "f2").end1.depth;
  await setDepth(depth + 4);
  tab("plate").querySelector("[data-doc-close]").click();
  await until(() => !!el("[data-save-modified-save]"));
  el("[data-save-modified-save]").click();
  a.doc.features.find((f) => f.id === "f2").end1.depth = depth + 5;
  await until(() => !el("[data-save-modified]"));
  const again = await until(() => !!el("[data-save-modified-save]"));
  check("closing with Save: an edit made meanwhile is asked about", again && !!tab("plate") && listed() === "plate.ocpart" && (await written()) === depth + 4, { again, listed: listed(), labels: labels(), file: await written() });
  el("[data-save-modified-save]")?.click();
  await until(() => !tab("plate"));
  await idle();
  // The assembly is modified, rightly: its pins moved with the plate.
  const height = E.built.instances.find((i) => i.id === pinId).transform.position[2] - pinZ;
  check("closing with Save: then saved and closed", !tab("plate") && docs.textOf(`${dir}/plate.ocpart`) === undefined && near(height, 5) && (await written()) === depth + 5, { labels: labels(), height, memory: Object.keys(docs.memory), file: await written() });
} catch (e) {
  fails.push({ name: "exception", detail: String(e?.stack ?? e) });
}
a.setOpt("drawings.makeDrawing", makeDrawing);
await settle();
if (fails.length) throw new Error("tabs: " + JSON.stringify(fails));
return { ok: true, checks: out };
