// `opencad --script=crates/oc-app/scripts/fillets.js` (npm run native:fillets; in the browser
// npm run web:fillets): the Fillet, Chamfer and Shell PropertyManagers (OVERHAUL_PLAN M5),
// driven by the mouse in the graphics area and by their own controls: type buttons, a
// selection box per face set, multi radius, control points, vertex, Offset Face and Face
// Face chamfers, wall thicknesses, closed and outward shells, errors, editing, undo, and a change upstream. The body of
// an async function: `a` is window.opencad, `wait` and `settle` come from smoke.rs. Throws
// when a check fails.
//
// Part: a 60 × 40 × 10 block with a Ø20 hole at (30, 20), from the Front Plane towards +Z,
// seen isometric (front z = 10, right x = 60 and top y = 40 are visible).
const BLOCK = 24000 - Math.PI * 1000;
/** What rounding a right-angled edge with radius 1 removes per unit of length. */
const ROUND = 1 - Math.PI / 4;

const v = window.opencadView;
const V3 = v.cam.target.constructor;
const fails = [];
const out = {};
const check = (name, ok, detail) => {
  out[name] = ok ? true : detail ?? false;
  if (!ok) fails.push({ name, detail });
};
const el = (sel) => document.querySelector(sel);
const until = async (f, n = 200) => {
  for (let i = 0; i < n && !f(); i++) await wait(25);
  return !!f();
};
const S = (p) => v.cam.project(new V3(...p));
const ev = (type, [sx, sy], buttons = 0) => {
  const r = v.overlay.getBoundingClientRect();
  v.overlay.dispatchEvent(new PointerEvent(type, { clientX: r.left + sx, clientY: r.top + sy, bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons }));
};
/** The feature of the last preview built, to wait for the one of the feature as it is now. */
let shown = null;
{
  const rebuild = a.kernel.rebuild.bind(a.kernel);
  a.kernel.rebuild = async (features, preview, ...more) => {
    const of = preview && JSON.stringify(preview);
    try {
      return await rebuild(features, preview, ...more);
    } finally {
      if (of) shown = of;
    }
  };
}
const previewed = async (change) => {
  await change();
  await until(() => shown === JSON.stringify(a.pm?.feature));
  await wait(60);
  await v.settled();
};
/** A click on the model at a point of the part, as the mouse makes it; waits for the preview. */
const click = (p, preview = true) => {
  const go = async () => {
    const at = S(p);
    ev("pointermove", at);
    await v.settled();
    ev("pointerdown", at, 1);
    ev("pointerup", at);
    await v.settled();
  };
  return preview ? previewed(go) : go();
};
const press = (sel) => previewed(() => el(sel).click());
const type = (sel) => press(`.pm-types [data-type="${sel}"]`);
/** Types into the value box with this label and applies it with Enter. */
const value = (label, x) =>
  previewed(async () => {
    const input = [...document.querySelectorAll(".pm .numfield")].find((n) => n.title === label)?.querySelector("input");
    if (!input) throw new Error(`no value box "${label}": ${[...document.querySelectorAll(".pm .numfield")].map((n) => n.title)}`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, String(x));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(20);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
const box = async (field) => {
  el(`[data-box="${field}"]`).click();
  await wait(30);
};
const items = (field) => [...document.querySelectorAll(`[data-box="${field}"] .sel-item`)].map((x) => x.firstElementChild.textContent);
const error = () => a.previewResult?.statuses.find((s) => s.id === a.pm?.feature.id)?.error;
const rebuilt = async () => {
  await wait(60);
  await until(() => !a.rebuilding && !a.needsRebuild);
  await settle();
};
const volume = async () => (await a.kernel.massProps(a.activeFeatures()))?.volume ?? NaN;
const near = (x, want, tol = 1e-6) => Math.abs(x - want) <= tol * Math.abs(want);
const run = async (id) => {
  const [label, start] = { "feat.fillet": ["Fillet", "startFillet"], "feat.chamfer": ["Chamfer", "startChamfer"], "feat.shell": ["Shell", "startShell"] }[id];
  [...document.querySelectorAll(".cm-tab")].find((t) => t.textContent === "Features")?.click();
  await wait(50);
  const button = [...document.querySelectorAll("button.cbtn")].find((x) => x.dataset.tip === label && !x.classList.contains("disabled"));
  // Chamfer is in the Fillet button's flyout.
  button ? button.click() : a[start]();
  await until(() => !!el(".pm .sel-box"));
  await wait(100);
};
/** OK, then the part's volume against a closed form, and that it has no error. */
const accept = async (name, want, tol) => {
  const err = error();
  a.acceptPM();
  await until(() => !a.pm, 20);
  check(`${name}: OK closes it`, !a.pm && !err, err ?? a.message);
  if (a.pm) return a.cancelPM();
  await rebuilt();
  const got = await volume();
  check(`${name}: the volume`, near(got, want, tol), { got, want });
  check(`${name}: no errors`, !a.result.statuses.some((s) => s.error || s.warning), a.result.statuses);
};
const undo = async () => {
  a.undo();
  await rebuilt();
};
const orient = async (view) => {
  a.viewHooks.orient(view);
  await wait(900);
};

// ---------------------------------------------------------------- the part
a.newDocument();
await wait(200);
a.select({ kind: "plane", id: "front" });
a.startSketch();
await wait(300);
{
  const sk = a.sketch.data;
  const P = (id, x, y) => (sk.points[id] = { id, x, y });
  P("b", 60, 0); P("c", 60, 40); P("d", 0, 40); P("cc", 30, 20);
  [["l1", "origin", "b"], ["l2", "b", "c"], ["l3", "c", "d"], ["l4", "d", "origin"]].forEach(([id, p1, p2]) => (sk.entities[id] = { id, type: "line", p1, p2 }));
  sk.entities.k = { id: "k", type: "circle", c: "cc", r: 10 };
}
a.resolveSketch();
a.startExtrude(false);
await wait(1000);
a.acceptPM();
await rebuilt();
await orient("isometric");
check("part", near(await volume(), BLOCK), await volume());

// ---------------------------------------------------------------- constant and multi radius
await run("feat.fillet");
check("fillet: four types, constant first", [...document.querySelectorAll(".pm-types .tbtn")].map((b) => b.title).join() === "Constant Size Fillet,Variable Size Fillet,Face Fillet,Full Round Fillet" && !!el('.pm-types [data-type="constant"].on') && ![...document.querySelectorAll(".pm-types .tbtn")].some((b) => b.disabled));
await value("Radius", 5);
check("fillet: says what to select", /^Select edges or faces/.test(a.message?.text ?? "") && a.message.kind === "info", a.message);
await click([60, 40, 5]); // the corner edge between top and right
check("fillet: the first edge", items("items").join() === "Edge<1>" && !error(), { items: items("items"), e: error(), m: a.message });
check("fillet: the preview is shown", a.previewResult?.mesh?.faces.some((f) => f.owner === a.pm.feature.id));
// Picked on the preview, where faces and edges have other numbers.
await click([0, 40, 5]);
check("fillet: the second edge, picked on the preview", items("items").join() === "Edge<1>,Edge<2>" && a.pm.feature.edges.every((e) => Math.abs(e.length - 10) < 1e-6 && Math.abs(e.mid[1] - 40) < 1e-6), a.pm.feature.edges);
await press("[data-multi-radius]");
document.querySelectorAll('[data-box="items"] .sel-item')[1].click();
await wait(50);
await value("Radius", 3);
check("multi radius: each item has its own", JSON.stringify(a.pm.feature.radii) === "[5,3]" && a.pm.feature.radius === 5, a.pm.feature);
await accept("multi radius", BLOCK - ROUND * (25 + 9) * 10);
check("multi radius: dimensions", a.doc.features.at(-1).radii?.[1] === 3);

// Edit: the boxes hold what was picked; Delete takes the current item out.
const multi = a.doc.features.at(-1).id;
a.editFeature(multi);
await previewed(() => (shown = null)); // opened again: the same feature, another preview
check("edit: the items are back", items("items").join() === "Edge<1>,Edge<2>" && !!el("[data-multi-radius]").checked, items("items"));
document.querySelectorAll('[data-box="items"] .sel-item')[0].click();
await wait(50);
await previewed(() => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })));
check("edit: Delete removes the current item and its radius", items("items").join() === "Edge<1>" && JSON.stringify(a.pm.feature.radii) === "[3]", a.pm.feature.radii);
await accept("multi radius with one item left", BLOCK - ROUND * 9 * 10);
await undo();
await undo();
check("undo: the part again", near(await volume(), BLOCK));

// ---------------------------------------------------------------- variable size, control points
await run("feat.fillet");
await type("variable");
await click([30, 40, 10]); // top front edge, 60 long
const radii = () => [...document.querySelectorAll('[data-box="radii"] .sel-item')].map((x) => x.textContent);
check("variable: V1 and V2 of the edge", radii().length === 2 && /V1/.test(radii()[0]) && /V2/.test(radii()[1]), radii());
document.querySelector('[data-radius="0.start"]').click();
await wait(30);
await value("Radius", 2);
document.querySelector('[data-radius="0.end"]').click();
await wait(30);
await value("Radius", 2);
check("variable: end radii are the feature's own dimensions", a.pm.feature.radius === 2 && a.pm.feature.radius2 === 2 && !a.pm.feature.variable, a.pm.feature);
{
  const n = [...document.querySelectorAll(".pm .numfield")].find((x) => x.title.startsWith("Number of Instances")).querySelector("input");
  await previewed(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(n, "1");
    n.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
check("variable: a control point at the middle", /P1, 50%/.test(radii()[1] ?? ""), radii());
document.querySelector('[data-radius="0.p0"]').click();
await wait(30);
await value("Radius", 5);
check("variable: its radius is the edge's", JSON.stringify(a.pm.feature.variable) === '[{"start":2,"end":2,"points":[[0.5,5]]}]' && !error(), { v: a.pm.feature.variable, e: error() });
// Eased from 2 to 5 to 2: the mean of r² is 4 + 2·2·3/2 + 9·13/35.
await accept("variable with a control point", BLOCK - ROUND * (4 + 6 + (9 * 13) / 35) * 60, 1.5e-4);
await undo();

// ---------------------------------------------------------------- face fillet
await run("feat.fillet");
await type("face");
check("face fillet: two boxes, the first active", items("set1").length === 0 && !!el('[data-box="set1"].active') && !!el('[data-box="set2"]') && !el('[data-box="items"]'));
await value("Radius", 4);
await click([10, 30, 10]); // front
check("face fillet: asks for the second set", /Face Set 2/.test(a.message?.text ?? "") && a.message.kind === "info", a.message);
await box("set2");
await click([60, 20, 5]); // right
check("face fillet: both sets", items("set1").join() === "Face<1>" && items("set2").join() === "Face<1>" && !error(), { e: error(), m: a.message });
check("face fillet: the previewed face", a.previewResult.mesh.faces.filter((f) => f.owner === a.pm.feature.id).length === 1);
await accept("face fillet", BLOCK - ROUND * 16 * 40);
// Upstream: the block 50 high instead of 40 (the top line moves). The fillet follows.
{
  const sk = a.doc.features.find((f) => f.type === "sketch");
  a.checkpoint("Edit");
  sk.sketch.points.c.y = sk.sketch.points.d.y = 50;
  a.markDirty(sk.id);
  await a.rebuild();
  await rebuilt();
  const got = await volume(), want = 30000 - Math.PI * 1000 - ROUND * 16 * 50;
  check("face fillet: follows a change upstream", near(got, want) && !a.result.statuses.some((s) => s.error || s.warning), { got, want });
}
await undo();
await undo();

// ---------------------------------------------------------------- full round
await run("feat.fillet");
await type("fullRound");
check("full round: three boxes and no radius", ["set1", "center", "set2"].every((b) => !!el(`[data-box="${b}"]`)) && !document.querySelector(".pm .numfield"));
await click([10, 30, 10]); // front
await box("center");
await click([30, 40, 5]); // top
await box("set2");
await orient("back");
await click([10, 30, 0]);
check("full round: three sets", items("set1").length + items("center").length + items("set2").length === 3 && !error(), { e: error(), m: a.message, f: a.pm.feature });
await orient("isometric");
await accept("full round", BLOCK - 60 * (50 - (Math.PI * 25) / 2));
await undo();
// Faces that cannot be rounded: the reason, and OK does not close the PropertyManager.
await run("feat.fillet");
await type("fullRound");
await click([10, 30, 10]);
await box("center");
await click([30, 40, 5]);
await box("set2");
await click([60, 20, 5]); // right: not opposite the front face
{
  const e = error();
  a.acceptPM();
  await wait(100);
  check("full round: an impossible one says why and stays open", !!e && !!a.pm && a.message?.kind === "error", { e, m: a.message });
  a.cancelPM();
  await rebuilt();
  check("cancel: the part is unchanged", near(await volume(), BLOCK) && a.doc.features.length === 2);
}

// ---------------------------------------------------------------- chamfers
await run("feat.chamfer");
check("chamfer: five types", [...document.querySelectorAll(".pm-types .tbtn")].map((b) => b.title).join() === "Angle Distance,Distance Distance,Vertex,Offset Face,Face Face");
await type("vertex");
await click([60, 40, 10]);
check("vertex chamfer: the vertex", items("vertex").join() === "Vertex<1>", { m: a.message, f: a.pm.feature });
await press("[data-equal]");
await value("Distance 1", 3);
await value("Distance 2", 4);
await value("Distance 3", 5);
check("vertex chamfer: builds", !error(), error());
await accept("vertex chamfer", BLOCK - (3 * 4 * 5) / 6);
{
  // Distance 1 is where the callout puts it: a corner of the new face.
  const f = a.doc.features.at(-1);
  a.editFeature(f.id);
  await previewed(() => (shown = null)); // opened again: the same feature, another preview
  const own = a.previewResult.mesh.vertices.filter((p) => Math.hypot(p[0] - 60, p[1] - 40, p[2] - 10) < 5.001 && p.filter((x, i) => Math.abs(x - [60, 40, 10][i]) < 1e-6).length === 2);
  const lengths = own.map((p) => +Math.hypot(p[0] - 60, p[1] - 40, p[2] - 10).toFixed(6)).sort();
  check("vertex chamfer: cuts the three edges at the distances", JSON.stringify(lengths) === "[3,4,5]", own);
  out.vertexCorners = own;
  a.cancelPM();
  await rebuilt();
}
await undo();
await run("feat.chamfer");
await type("offsetFace");
await value("Offset Distance", 3);
await click([30, 40, 10]);
await accept("offset face chamfer", BLOCK - (9 / 2) * 60);
await undo();
await run("feat.chamfer");
await type("faceFace");
await click([10, 30, 10]); // front
await box("set2");
await click([60, 20, 5]); // right
await previewed(() => {
  const s = el('[data-choice="Chamfer Method"]');
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "asymmetric");
  s.dispatchEvent(new Event("change", { bubbles: true }));
});
await value("Distance 1", 3);
await value("Distance 2", 5);
await accept("face face chamfer", BLOCK - (15 / 2) * 40);
{
  // 3 on Face Set 1 (the front, along X) and 5 on Face Set 2 (the right side, along Z).
  const at = (x, y, z) => a.result.mesh.vertices.some((p) => Math.hypot(p[0] - x, p[1] - y, p[2] - z) < 1e-6);
  check("face face chamfer: each distance on its own set", at(57, 40, 10) && at(60, 40, 5));
}
await undo();
await run("feat.chamfer");
await value("Distance", 2);
await click([30, 40, 10]);
await accept("angle distance chamfer, as before", BLOCK - 2 * 60);
await undo();

// ---------------------------------------------------------------- box selection
await run("feat.fillet");
await value("Radius", 1);
await click([30, 40, 10]);
{
  const at = [0, 60].flatMap((x) => [0, 40].flatMap((y) => [0, 10].map((z) => S([x, y, z]))));
  const [xs, ys] = [at.map((p) => p[0]), at.map((p) => p[1])];
  const [from, to] = [[Math.min(...xs) - 15, Math.min(...ys) - 15], [Math.max(...xs) + 15, Math.max(...ys) + 15]];
  await previewed(async () => {
    ev("pointerdown", from, 1);
    ev("pointermove", [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2], 1);
    await v.settled();
    ev("pointermove", to, 1);
    await v.settled();
    ev("pointerup", to);
    await v.settled();
    await wait(200);
  });
  const mids = a.pm.feature.edges.map((e) => e.mid.map((x) => +x.toFixed(3)).join());
  check("box selection adds the other edges and keeps the first", mids.length === 14 && new Set(mids).size === 14 && mids[0] === "30,40,10", mids);
}
a.cancelPM();
await rebuilt();

// ---------------------------------------------------------------- shell
// No face to remove: a closed space inside, 6 high around the Ø24 wall of the hole.
await run("feat.shell");
await value("Thickness", 2);
check("closed shell: no face is asked for", items("faces").length === 0 && !error() && !a.message, { e: error(), m: a.message });
await accept("closed shell", BLOCK - (56 * 36 - Math.PI * 144) * 6);
await undo();
// Outwards the walls meet in sharp edges: 64 × 44 × 12 around the part, the hole Ø16 in it.
await run("feat.shell");
await value("Thickness", 2);
await click([10, 30, 10]);
await previewed(() => [...document.querySelectorAll(".pm label.chk")].find((x) => x.textContent.includes("Shell outward")).querySelector("input").click());
await accept("outward shell", (64 * 44 - Math.PI * 64) * 12 - BLOCK);
await undo();
await run("feat.shell");
await value("Thickness", 2);
await click([10, 30, 10]); // front removed
check("shell: the face to remove", items("faces").join() === "Face<1>" && !error(), { e: error(), m: a.message });
await box("thicknesses");
await click([60, 20, 5]); // right wall
check("shell: a wall with its own thickness", items("thicknesses").join() === "Face<1>", { f: a.pm.feature, m: a.message });
await value("Thickness(es)", 5);
check("shell: the thickness is the wall's", a.pm.feature.thickness === 2 && a.pm.feature.thicknesses?.[0]?.thickness === 5, a.pm.feature);
// Cavity: 53 × 36 around the Ø24 wall of the hole, 8 deep.
await accept("shell with two thicknesses", BLOCK - (53 * 36 - Math.PI * 144) * 8);
{
  const text = a.serialize();
  a.loadDocument(text, "fillets");
  await rebuilt();
  check("saved and opened again", near(await volume(), BLOCK - (53 * 36 - Math.PI * 144) * 8) && a.doc.features.at(-1).thicknesses?.length === 1, await volume());
}
await orient("isometric");

if (fails.length) throw new Error("fillets: " + JSON.stringify(fails));
return { ok: true, checks: out, gpu: await a.kernel.adapter?.() };
