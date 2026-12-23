// `node scripts/web-check.mjs files` (npm run web:files): the browser's workspace and its file
// dialog (OVERHAUL_PLAN W1e), in the page on the native engine. The body of an async function:
// `a` is window.opencad, `cwd` the engine's `/work`, `wait` and `settle` come from the runner.
// The workspace (the browser's storage in the check's fresh profile) holds the corpus
// assemblies first (`corpus/assemblies/*`). Throws when a check fails.
//
// 1. The engine's `/work` is the workspace: the seeded files read back through the engine.
// 2. File > Open (Ctrl+O): the dialog lists the workspace; folders entered by double-click; a
//    part opened by path (`filePath` is the engine's path).
// 3. Save As: Create New Folder, a name without extension (`.ocpart` added), saved into the
//    workspace; again to the same name: Confirm Save As, No keeps the dialog; Cancel.
// 4. Save (Ctrl+S) to the same path, no dialog; the workspace has the new text.
// 5. An assembly opened through the dialog, Save As to another folder (its components found
//    there by path from the copy); Export STEP through the dialog. In the three.js fallback
//    (no WebGPU, e.g. headless Firefox, W1f) the assembly is refused with the note instead.
// 6. A file changed in the workspace from outside reaches the engine when the dialog opens.
// 7. Import Files (the dialog's input), and the zip of the workspace (the runner unzips it).
// 8. The engine worker restarted: `/work` has the workspace again (W1b decision 4).
// 9. A folder kept from an earlier visit (an OPFS folder stands in for the user's, whose
//    picker cannot be driven headless) opens as the workspace again. Without
//    `showDirectoryPicker` (Firefox): no Choose Folder in the dialog.
const inv = window.opencadInvoke;
const web = window.opencadWeb;
const ws = web.workspace;
const fails = [];
const out = {};
const check = (name, ok, detail) => {
  out[name] = ok ? true : detail ?? false;
  if (!ok) fails.push({ name, detail });
};
const text = (b) => new TextDecoder().decode(b);
const dlg = () => document.querySelector("[data-file-dialog]");
const until = async (f, n = 200) => {
  for (let i = 0; i < n; i++) {
    const r = f();
    if (r) return r;
    await wait(25);
  }
  return null;
};
const key = (k, o = {}) => document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o }));
const menu = async (top, item) => {
  const m = [...document.querySelectorAll(".menu")].find((x) => x.textContent.startsWith(top));
  m.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  await wait(50);
  const it = [...m.querySelectorAll(".dropdown *")].find((x) => x.children.length <= 2 && x.textContent.trim().startsWith(item));
  it.click();
  await wait(50);
};
// React reads the value through its own setter.
const type = (input, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const entry = (path) => document.querySelector(`[data-fd-entry="${path}"]`);
const dbl = (el) => el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
const listed = () => [...document.querySelectorAll("[data-fd-entry]")].map((e) => e.dataset.fdEntry);
const ok = () => document.querySelector("[data-fd-ok]").click();
const dialogGone = () => until(() => !dlg(), 400);

// ---------------------------------------------------------------- 1. the engine's /work
check("workspace: the browser's storage in a fresh profile", ws.kind === "browser", ws.kind);
const pinText = text(await ws.read("corpus/assemblies/pin.ocpart"));
check("/work: the engine reads the workspace's files", (await inv("app_read_text", { path: `${cwd}/corpus/assemblies/pin.ocpart` })) === pinText);

// ---------------------------------------------------------------- 2. File > Open
key("o", { ctrlKey: true });
check("open: Ctrl+O shows the dialog", (await until(dlg))?.dataset.fileDialog === "open");
await until(() => entry("corpus"));
check("open: the workspace's top folder listed", listed().includes("corpus"), listed());
dbl(entry("corpus"));
await until(() => entry("corpus/assemblies"));
dbl(entry("corpus/assemblies"));
await until(() => entry("corpus/assemblies/pin.ocpart"));
check("open: the folder's parts and assemblies listed", ["arm.ocpart", "bracket-pins.ocasm", "hinge.ocasm", "pin.ocpart", "plate.ocpart"].every((n) => listed().includes(`corpus/assemblies/${n}`)), listed());
check("open: other file types left out", !listed().some((p) => p.endsWith(".json")), listed());
entry("corpus/assemblies/pin.ocpart").click();
await wait(30);
check("open: a click names the file", document.querySelector("[data-fd-name]").value === "pin.ocpart");
ok();
await dialogGone();
await until(() => a.filePath, 200);
await settle();
check("open: the part opened by path", a.filePath === `${cwd}/corpus/assemblies/pin.ocpart` && a.doc.name === "pin", [a.filePath, a.doc.name]);
check("open: rebuilt on the native engine", (a.result?.mesh?.faces.length ?? 0) > 0, a.result?.mesh?.faces.length);

// ---------------------------------------------------------------- 3. Save As
await menu("File", "Save As");
check("save as: the dialog", (await until(dlg))?.dataset.fileDialog === "save");
check("save as: starts in the part's folder", document.querySelector("[data-fd-dir]")?.dataset.fdDir === "corpus/assemblies", document.querySelector("[data-fd-dir]")?.dataset.fdDir);
document.querySelector("[data-fd-newfolder]").click();
const nf = await until(() => document.querySelector("[data-fd-newfolder-name]"));
type(nf, "saved");
nf.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
await until(() => entry("corpus/assemblies/saved"));
check("save as: Create New Folder", await ws.isFolder("corpus/assemblies/saved"));
dbl(entry("corpus/assemblies/saved"));
await until(() => document.querySelector("[data-fd-dir]")?.dataset.fdDir === "corpus/assemblies/saved");
type(document.querySelector("[data-fd-name]"), "pin copy");
ok();
await dialogGone();
const copy = `${cwd}/corpus/assemblies/saved/pin copy.ocpart`;
await until(() => a.filePath === copy && !a.dirty, 200); // once the engine has written it
check("save as: the extension added, the path kept", a.filePath === copy && !a.dirty, [a.filePath, a.dirty]);
check("save as: written to the workspace", (await ws.exists("corpus/assemblies/saved/pin copy.ocpart")) && text(await ws.read("corpus/assemblies/saved/pin copy.ocpart")) === a.serialize());
// The same name again: Confirm Save As.
await menu("File", "Save As");
await until(dlg);
await until(() => entry("corpus/assemblies/saved/pin copy.ocpart"));
type(document.querySelector("[data-fd-name]"), "pin copy.ocpart");
ok();
const rep = await until(() => document.querySelector("[data-fd-replace]"));
check("save as: an existing file asks first", !!rep && rep.textContent.includes("already exists"));
document.querySelector("[data-fd-replace-no]").click();
await wait(50);
check("save as: No keeps the dialog", !!dlg() && !document.querySelector("[data-fd-replace]"));
document.querySelector("[data-fd-cancel]").click();
await dialogGone();
check("save as: Cancel leaves the path", a.filePath === copy);

// ---------------------------------------------------------------- 4. Save
a.checkpoint();
a.doc.name = "pin edited";
a.dirty = true;
a.changed();
key("s", { ctrlKey: true });
await until(() => !a.dirty, 200);
check("save: Ctrl+S writes the same path, no dialog", !dlg() && !a.dirty && JSON.parse(text(await ws.read("corpus/assemblies/saved/pin copy.ocpart"))).name === "pin edited");

// ---------------------------------------------------------------- 5. an assembly; Export
key("o", { ctrlKey: true });
await until(dlg);
type(document.querySelector("[data-fd-name]"), "/corpus/assemblies/hinge.ocasm");
ok();
await dialogGone();
if (!web.assemblies) {
  await wait(200);
  check("assembly: refused without WebGPU, with the note", !a.asm && /Assemblies need WebGPU/.test(a.message?.text ?? ""), a.message);
} else {
for (let i = 0; i < 400 && (!a.asm || a.asm.building || !a.asm.built); i++) await wait(50);
check("assembly: opened through the dialog", a.asm?.path === `${cwd}/corpus/assemblies/hinge.ocasm` && a.asm.built?.instances.length === 3, a.asm?.path);
await menu("File", "Save As");
await until(dlg);
type(document.querySelector("[data-fd-name]"), "/corpus/assemblies/saved/hinge copy");
ok();
await dialogGone();
// Saved once the engine has answered (after the dialog closed).
for (let i = 0; i < 200 && a.asm?.path !== `${cwd}/corpus/assemblies/saved/hinge copy.ocasm`; i++) await wait(50);
check("assembly: Save As by path", a.asm?.path === `${cwd}/corpus/assemblies/saved/hinge copy.ocasm` && (await ws.exists("corpus/assemblies/saved/hinge copy.ocasm")), a.asm?.path);
const reopened = await inv("asm_open", { path: `${cwd}/corpus/assemblies/saved/hinge copy.ocasm` });
check("assembly: the saved copy finds its components", reopened?.doc?.components?.length === 3, reopened?.doc?.components?.map((c) => c.file));
}
a.loadDocument(pinText, "pin.ocpart");
await settle();
await menu("File", "Export STEP");
await until(dlg);
check("export: the dialog offers STEP", document.querySelector("[data-fd-type]").selectedOptions[0].textContent.startsWith("STEP"));
type(document.querySelector("[data-fd-name]"), "/exports/pin");
ok();
const exportErr = await until(() => document.querySelector("[data-fd-error]")?.textContent, 20);
check("export: a missing folder is reported", !!exportErr && exportErr.includes("does not exist"), exportErr);
document.querySelector("[data-fd-cancel]").click();
await dialogGone();
await ws.mkdir("exports");
await menu("File", "Export STEP");
await until(dlg);
type(document.querySelector("[data-fd-name]"), "/exports/pin");
ok();
await dialogGone();
// The export is written once the engine has answered (after the dialog closed).
for (let i = 0; i < 200 && !(await ws.exists("exports/pin.step")); i++) await wait(25);
const step = (await ws.exists("exports/pin.step")) ? text(await ws.read("exports/pin.step")) : "";
check("export: STEP written to the workspace", step.startsWith("ISO-10303-21"), step.slice(0, 40));

// ---------------------------------------------------------------- 6. changed from outside
{
  const root = ws.root;
  const d = await (await root.getDirectoryHandle("corpus")).getDirectoryHandle("assemblies");
  const h = await d.getFileHandle("plate.ocpart");
  const doc = JSON.parse(await (await h.getFile()).text());
  doc.name = "plate changed outside";
  const w = await h.createWritable();
  await w.write(JSON.stringify(doc));
  await w.close();
  const before = JSON.parse(await inv("app_read_text", { path: `${cwd}/corpus/assemblies/plate.ocpart` })).name;
  key("o", { ctrlKey: true });
  await until(dlg);
  let after = before;
  for (let i = 0; i < 100 && after === before; i++) {
    await wait(25);
    after = JSON.parse(await inv("app_read_text", { path: `${cwd}/corpus/assemblies/plate.ocpart` })).name;
  }
  document.querySelector("[data-fd-cancel]").click();
  await dialogGone();
  check("sync: a file changed outside reaches the engine when the dialog opens", before !== "plate changed outside" && after === "plate changed outside", [before, after]);
}

// ---------------------------------------------------------------- 7. import; the zip
{
  key("o", { ctrlKey: true });
  await until(dlg);
  // The dialog opens in the folder of the last one: to the workspace's top.
  document.querySelector(".fd-crumb").click();
  await until(() => document.querySelector("[data-fd-dir]")?.dataset.fdDir === "" && entry("corpus"));
  const input = document.querySelector("[data-fd-import-input]");
  const dt = new DataTransfer();
  dt.items.add(new File([pinText], "imported pin.ocpart"));
  input.files = dt.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => entry("imported pin.ocpart"));
  check("import: the file is in the workspace and the list", !!entry("imported pin.ocpart"));
  // The list may show the file a moment before the engine has its copy.
  let got = null;
  for (let i = 0; i < 80 && got === null; i++) got = await inv("app_read_text", { path: `${cwd}/imported pin.ocpart` }).catch(() => (wait(25), null));
  check("import: the engine reads it", got === pinText);
  document.querySelector("[data-fd-cancel]").click();
  await dialogGone();
  const all = await ws.walk();
  const zip = await ws.zip();
  let s = "";
  for (let i = 0; i < zip.length; i += 0x8000) s += String.fromCharCode(...zip.subarray(i, i + 0x8000));
  const files = {};
  for (const e of all) {
    const b = await ws.read(e.path);
    let t = "";
    for (let i = 0; i < b.length; i += 0x8000) t += String.fromCharCode(...b.subarray(i, i + 0x8000));
    files[e.path] = btoa(t);
  }
  out.zip = { base64: btoa(s), files };
}

// ---------------------------------------------------------------- 8. the engine restarted
{
  const e = web.engine;
  const starts = e.starts;
  e.restart("the check restarts it");
  await e.ready();
  const back = await inv("app_read_text", { path: `${cwd}/corpus/assemblies/saved/pin copy.ocpart` }).catch((x) => String(x));
  check("restart: a new engine worker", e.starts === starts + 1, e.starts);
  check("restart: /work has the workspace again", JSON.parse(back).name === "pin edited", back.slice(0, 80));
  if (web.assemblies) {
    const asm = await inv("asm_open", { path: `${cwd}/corpus/assemblies/saved/hinge copy.ocasm` }).catch((x) => String(x));
    check("restart: an assembly saved before opens", asm?.doc?.components?.length === 3, String(asm).slice(0, 120));
  }
  out.mirror = e.mirrorStats;
  a.loadDocument(pinText, "pin.ocpart");
  await settle();
  check("restart: parts rebuild", !!a.result && a.kernelReady);
}

// ---------------------------------------------------------------- 9. a folder kept from an earlier visit
// A browser without `showDirectoryPicker` (Firefox, Safari; W1e decision 5, W1f) has the
// browser's storage only: the dialog offers no Choose Folder.
if (!ws.constructor.canChooseFolder()) {
  key("o", { ctrlKey: true });
  await until(dlg);
  check("no folder picker: the dialog offers no Choose Folder", ![...dlg().querySelectorAll("button")].some((b) => /Choose Folder/.test(b.textContent)) && ws.kind === "browser");
  document.querySelector("[data-fd-cancel]").click();
  await dialogGone();
} else {
  const Workspace = ws.constructor;
  const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle("a folder of the user's", { create: true });
  await new Promise((res, rej) => {
    const o = indexedDB.open("opencad-workspace", 1);
    o.onupgradeneeded = () => o.result.createObjectStore("handles");
    o.onerror = rej;
    o.onsuccess = () => {
      const tx = o.result.transaction("handles", "readwrite");
      tx.objectStore("handles").put(folder, "folder");
      tx.oncomplete = () => (o.result.close(), res());
    };
  });
  const again = await Workspace.open();
  check("kept folder: opened as the workspace on the next visit", again.kind === "folder" && again.root.name === "a folder of the user's", [again.kind, again.root.name]);
  await new Promise((res) => {
    const o = indexedDB.open("opencad-workspace", 1);
    o.onsuccess = () => {
      const tx = o.result.transaction("handles", "readwrite");
      tx.objectStore("handles").delete("folder");
      tx.oncomplete = () => (o.result.close(), res());
    };
  });
}

if (fails.length) throw new Error("files: " + JSON.stringify(fails) + " " + JSON.stringify({ ...out, zip: undefined }));
return { ok: true, checks: Object.keys(out).length, ...out };
