// `opencad --script=crates/oc-app/scripts/massprops.js` (npm run native:massprops; in the
// browser npm run web:massprops): Evaluate > Mass Properties (OVERHAUL_PLAN H1a) through the
// dialog, its Options and Override Mass Properties dialogs, undo, save and reopen, and an
// assembly's (Selected items, its own override). The body of an async function: `a` is
// window.opencad, `cwd` the checkout, `wait` and `settle` come from smoke.rs. Throws when a
// check fails.
//
// Part: a 60 × 40 × 10 block on the Front plane, 1000 kg/m³ (no material): 24 g, centre
// (30, 20, 5), Lxx = 24 (40² + 10²) / 12 = 3400 g·mm², Lyy = 7400, Lzz = 10400.
const A = window.opencadAsm;
const inv = window.opencadInvoke;
const fails = [];
const out = {};
const check = (name, ok, detail) => {
  out[name] = ok ? true : detail ?? false;
  if (!ok) fails.push({ name, detail });
};
const el = (sel) => document.querySelector(sel);
const until = async (f, n = 200) => {
  for (let i = 0; i < n && !f(); i++) await wait(50);
  return !!f();
};
const setValue = (input, value) => {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(input, String(value));
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
};
const click = async (sel) => {
  const e = el(sel);
  if (!e) return false;
  e.click();
  await wait(100);
  return true;
};
const rebuilt = async () => {
  await wait(80);
  await until(() => !a.rebuilding && !a.needsRebuild);
  await settle();
};
const built = async () => {
  for (let i = 0; i < 400 && (!a.asm || a.asm.building || !a.asm.built); i++) await wait(50);
  await wait(200);
  return a.asm.built;
};
const cmdBtn = (label) => [...document.querySelectorAll("button.cbtn")].find((x) => x.dataset.tip === label && !x.classList.contains("disabled"));
const text = () => el("[data-mass-text]")?.textContent ?? "";
/** Opens Evaluate > Mass Properties and waits for its text. */
const openDialog = async () => {
  [...document.querySelectorAll(".cm-tab")].find((t) => t.textContent === "Evaluate")?.click();
  await wait(100);
  cmdBtn("Mass Properties")?.click();
  return until(() => text().includes("Mass ="));
};
const closeDialog = async () => {
  el("[data-mass-panel] .floating-head button[title=Close]")?.click();
  await until(() => !el("[data-mass-panel]"));
};
const stale = () => !!el("[data-mass-stale]");
/** Waits for the text to change from `before` and to hold `want`. */
const textWith = async (want, before = "") => {
  await until(() => text() !== before && text().includes(want));
  return text();
};
// System options the scenario changes, put back at the end (they are kept between runs).
const keys = ["massProps.custom", "massProps.mass", "massProps.decimals", "massProps.notation", "massProps.length", "massProps.volume"];
const saved = Object.fromEntries(keys.map((k) => [k, a.opt(k)]));

try {
  // ---------------------------------------------------------------- the part
  a.newDocument();
  await wait(200);
  a.select({ kind: "plane", id: "front" });
  a.startSketch();
  await wait(300);
  {
    const sk = a.sketch.data;
    const P = (id, x, y) => (sk.points[id] = { id, x, y });
    P("b", 60, 0); P("c", 60, 40); P("d", 0, 40);
    [["l1", "origin", "b"], ["l2", "b", "c"], ["l3", "c", "d"], ["l4", "d", "origin"]].forEach(([id, p1, p2]) => (sk.entities[id] = { id, type: "line", p1, p2 }));
  }
  a.resolveSketch();
  a.startExtrude(false);
  await wait(1200);
  a.pm.feature.end1.depth = 10;
  a.schedulePreview?.();
  await wait(400);
  a.acceptPM();
  await rebuilt();
  a.setOpt("massProps.custom", false);
  a.setOpt("massProps.notation", "positive");

  check("part: the dialog opens with the block's values", await openDialog(), text());
  let t = text();
  check("part: header", t.startsWith("Mass properties of ") && t.includes("Configuration: Default") && t.includes("Coordinate system: -- default --"), t.slice(0, 120));
  check("part: mass, volume, area", t.includes("Mass = 24.00 grams") && t.includes("Volume = 24000.00 cubic millimeters") && t.includes("Surface area = 6800.00 square millimeters"), t);
  check("part: centre of mass", t.includes("Center of mass: ( millimeters )\n\tX = 30.00\n\tY = 20.00\n\tZ = 5.00"), t);
  check("part: principal moments ascending", /Ix = \(1\.00, 0\.00, 0\.00\)\s+Px = 3400\.00/.test(t) && /Iz = \(0\.00, 0\.00, 1\.00\)\s+Pz = 10400\.00/.test(t), t);
  check("part: tensor at the centre", t.includes("Lxx = 3400.00\tLxy = 0.00\tLxz = 0.00") && t.includes("Lzz = 10400.00"), t);
  // At the origin, positive notation: Ixx = 3400 + 24 (20² + 5²), Ixy = +24 · 30 · 20.
  check("part: tensor at the origin, positive notation", t.includes("(Using positive tensor notation.)\n\tIxx = 13600.00\tIxy = 14400.00\tIxz = 3600.00"), t);
  check("part: greyed options shown", !!el(".massprops input[disabled]") && [...document.querySelectorAll(".massprops label.disabled")].some((l) => l.textContent.includes("Create Center of Mass feature")));

  // Options: custom units (kilograms, 4 decimals), negative tensor notation.
  await click("[data-mass-options]");
  check("options: the dialog opens", await until(() => !!el("[data-mass-custom]")));
  el("[data-mass-custom]").click();
  await wait(50);
  setValue(el("[data-mass-unit]"), "kg");
  setValue(el("[data-mass-decimals]"), 4);
  el("[data-mass-negative]").click();
  await wait(50);
  el("[data-mass-options-ok]").click();
  t = await textWith("kilograms", t);
  check("options: kilograms, four decimals", t.includes("Mass = 0.0240 kilograms") && t.includes("Center of mass: ( millimeters )\n\tX = 30.0000"), t);
  check("options: negative tensor notation", t.includes("(Using negative tensor notation.)\n\tIxx = 13.6000\tIxy = -14.4000"), t);
  check("options: kept as system options", a.opt("massProps.custom") === true && a.opt("massProps.mass") === "kg" && a.opt("massProps.notation") === "negative");
  a.setOpt("massProps.custom", false);
  a.setOpt("massProps.notation", "positive");
  check("part: another setting is not a change of the model", !stale());
  await click("[data-mass-recalc]");
  t = await textWith("grams", t);

  // Override Mass Properties: a mass of 48 g doubles the moments of inertia.
  await click("[data-mass-override]");
  check("override: the dialog opens", await until(() => !!el("[data-override-mass]")));
  el("[data-override-mass]").click();
  await wait(50);
  setValue(el("[data-override-mass-value]"), 48);
  await wait(50);
  el("[data-override-ok]").click();
  t = await textWith("(user-overridden)", t);
  check("override: the mass and the moments", t.includes("Mass = 48.00 grams (user-overridden)") && t.includes("Lxx = 6800.00") && t.includes("Volume = 24000.00"), t);
  check("override: in the document, undoable", Math.abs((a.doc.massOverride?.mass ?? 0) - 0.048) < 1e-12 && a.canUndo(), a.doc.massOverride);
  // Moments that break the triangle inequality are refused.
  await click("[data-mass-override]");
  await until(() => !!el("[data-override-inertia]"));
  check("override: shown again as entered", el("[data-override-mass]").checked && el("[data-override-mass-value]").value === "48", el("[data-override-mass-value]")?.value);
  el("[data-override-inertia]").click();
  await wait(50);
  setValue(el("[data-override-p-2]"), 1e6);
  await wait(50);
  el("[data-override-ok]").click();
  await wait(100);
  check("override: moments out of the triangle refused", (el("[data-override-error]")?.textContent ?? "").includes("must be greater than or equal to"), el("[data-override-error]")?.textContent);
  el(".mp-override")?.closest(".modal")?.querySelector(".modal-head button")?.click();
  await wait(100);
  // Saved and reopened with the document.
  const file = `${cwd}/target/h1a/override.ocpart`;
  await inv("app_write_text", { path: file, text: a.serialize() });
  const reread = JSON.parse(await inv("app_read_text", { path: file }));
  check("override: saved", Math.abs(reread.massOverride?.mass - 0.048) < 1e-12, reread.massOverride);
  await closeDialog();
  a.undo();
  await wait(100);
  check("override: undo removes it", !a.doc.massOverride, a.doc.massOverride);
  a.loadDocument(JSON.stringify(reread), "override");
  await rebuilt();
  await openDialog();
  t = text();
  check("override: reopened, still overridden", t.includes("Mass = 48.00 grams (user-overridden)"), t);
  // Modeless (H1b): it stays open while the part is edited; the values are marked out of
  // date until Recalculate.
  check("modeless: up to date when opened, no modal window", !stale() && !el(".modal-bg"));
  const block = a.doc.features.find((f) => f.type === "extrude");
  a.checkpoint("Depth");
  block.end1.depth = 20;
  a.markDirty?.(block.id);
  await a.rebuild();
  await rebuilt();
  check("modeless: an edit marks the values out of date, unchanged", await until(stale, 40) && text() === t && !!el("[data-mass-text].stale"), text().slice(0, 200));
  await click("[data-mass-recalc]");
  t = await textWith("Volume = 48000.00", t);
  check("modeless: Recalculate", t.includes("Volume = 48000.00 cubic millimeters") && !stale(), t.slice(0, 300));
  await closeDialog();
  a.dirty = false;

  // ---------------------------------------------------------------- an assembly
  a.openAssembly(await A.openAssembly(a, `${cwd}/corpus/assemblies/bracket-pins.ocasm`));
  await built();
  const parts = {};
  for (const n of ["plate", "pin"]) {
    const d = JSON.parse(await inv("app_read_text", { path: `${cwd}/corpus/assemblies/${n}.ocpart` }));
    parts[n] = await inv("engine_mass_props", { features: d.features });
  }
  const total = parts.plate.mass + 2 * parts.pin.mass;
  check("assembly: the dialog opens", await openDialog(), text());
  t = text();
  check("assembly: three components, the parts' masses", !!el("[data-mass-asm]")?.textContent.includes("3 components") && t.includes(`Mass = ${(total * 1000).toFixed(2)} grams`), { t: t.slice(0, 400), total });
  // Selected items: one pin, selected while the panel is open.
  check("assembly: up to date", !stale());
  a.select({ kind: "feature", id: "i2" });
  await wait(100);
  check("assembly: the list follows the selection; the values wait for Recalculate", stale() && text() === t && !!el("[data-mass-selected]")?.textContent.includes("pin"), el("[data-mass-selected]")?.textContent);
  await click("[data-mass-recalc]");
  t = await textWith("selected components", t);
  check("assembly: selected items", t.includes("Mass properties of selected components") && t.includes(`Mass = ${(parts.pin.mass * 1000).toFixed(2)} grams`) && !!el("[data-mass-selected]")?.textContent.includes("pin"), t.slice(0, 300));
  check("assembly: no override for selected components", !!el("[data-mass-override]")?.disabled);
  el("[data-mass-selected] .btn")?.click();
  await wait(100);
  check("assembly: removing it deselects it", !a.selection.length && stale());
  await click("[data-mass-recalc]");
  t = await textWith("Mass =", t);
  check("assembly: removing it gives the whole assembly", !t.includes("selected components") && !!el("[data-mass-asm]")?.textContent.includes("3 components"), t.slice(0, 200));
  // The assembly's own override.
  await click("[data-mass-override]");
  await until(() => !!el("[data-override-mass]"));
  el("[data-override-mass]").click();
  await wait(50);
  setValue(el("[data-override-mass-value]"), 1000);
  el("[data-override-ok]").click();
  t = await textWith("(user-overridden)", t);
  check("assembly: its override", t.includes("Mass = 1000.00 grams (user-overridden)") && Math.abs(a.asm.doc.massOverride?.mass - 1) < 1e-12, t.slice(0, 300));
  await closeDialog();
  a.undo();
  check("assembly: undo removes it", !a.asm.doc.massOverride);
  a.dirty = false;
} catch (e) {
  check("no exception", false, String(e.stack));
} finally {
  for (const k of keys) a.setOpt(k, saved[k]);
}

if (fails.length) throw new Error("massprops: " + JSON.stringify(fails));
return { ok: true, checks: out };
