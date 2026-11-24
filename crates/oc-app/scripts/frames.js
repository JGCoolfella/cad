// Frame and pick times on the smoke part, the same in the desktop app and in the browser
// (OVERHAUL_PLAN W1d measurements):
//   opencad --script=crates/oc-app/scripts/frames.js --smoke=native-frames.png
//   node scripts/web-check.mjs script --script=crates/oc-app/scripts/frames.js
// The body of an async function: `a` is window.opencad, `wait` and `settle` come from
// smoke.rs (the browser's: scripts/web-check.mjs). Reports times only; checks nothing.
//
// - turn: a middle-button turn of the view in 60 steps; per step the time from the pointer
//   event to `view_stats` naming the frame it caused (`toDrawnMs`) and the renderer's own
//   time for that frame (`renderMs`: the frame encoded and the GPU done, its counts read
//   back);
// - hover: 40 pointer moves over the front face, each until its pick is answered (as
//   picking.js' `hoverMs`), and the same pick asked of the renderer directly (`pickMs`).
const inv = window.opencadInvoke;
const v = window.opencadView;
const V3 = v.cam.target.constructor;

a.select({ kind: "plane", id: "front" }); a.startSketch();
await wait(300);
{
  const sk = a.sketch.data;
  const P = (id, x, y) => (sk.points[id] = { id, x, y });
  P("b", 60, 0); P("c", 60, 40); P("d", 0, 40); P("cc", 30, 20);
  [["l1", "origin", "b"], ["l2", "b", "c"], ["l3", "c", "d"], ["l4", "d", "origin"]].forEach(([id, p1, p2]) => (sk.entities[id] = { id, type: "line", p1, p2 }));
  sk.entities.k = { id: "k", type: "circle", c: "cc", r: 10 };
}
a.resolveSketch(); a.startExtrude(false);
await wait(1200); a.acceptPM();
await wait(800); await settle();
a.viewHooks.orient("isometric"); await wait(900);

const stats = (xs) => {
  const s = [...xs].sort((x, y) => x - y);
  const q = (p) => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2);
  return { n: s.length, median: q(0.5), p95: q(0.95), max: q(1), mean: +(s.reduce((t, x) => t + x, 0) / s.length).toFixed(2) };
};
const ev = (type, [sx, sy], o = {}) => {
  const r = v.overlay.getBoundingClientRect();
  v.overlay.dispatchEvent(new PointerEvent(type, { clientX: r.left + sx, clientY: r.top + sy, bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true, button: o.button ?? 0, buttons: o.buttons ?? 0 }));
};
/** Polls `view_stats` until it names frame `seq` or a newer one. */
const drawn = async (seq) => {
  for (let i = 0; i < 2000; i++) {
    const s = await inv("view_stats");
    if (s && s.seq >= seq) return s;
  }
  return null;
};

// ---- turn
await inv("view_stats"); // turns the counting on
const W = v.overlay.clientWidth, H = v.overlay.clientHeight;
const C = [W / 2, H / 2];
ev("pointerdown", C, { button: 1, buttons: 4 });
await v.settled();
const toDrawn = [], render = [];
for (let k = 1; k <= 60; k++) {
  const before = v.native.seq;
  const t = performance.now();
  ev("pointermove", [C[0] + 4 * k, C[1] + 2 * k], { buttons: 4 });
  await v.settled();
  // The frame goes out on the viewport's next animation frame.
  for (let i = 0; i < 100 && v.native.seq === before; i++) await new Promise((r) => requestAnimationFrame(r));
  const s = await drawn(v.native.seq);
  toDrawn.push(performance.now() - t);
  if (s) render.push(s.renderMs);
}
ev("pointerup", [C[0] + 240, C[1] + 120], { button: 1 });
await v.settled();
a.viewHooks.orient("isometric"); await wait(900);

// ---- hover
const S = (p) => v.cam.project(new V3(...p));
const onFront = S([10, 30, 10]);
const hover = [], pick = [];
for (let i = 0; i < 40; i++) {
  const t = performance.now();
  ev("pointermove", [onFront[0] + (i % 2), onFront[1]]);
  await v.settled();
  hover.push(performance.now() - t);
}
for (let i = 0; i < 40; i++) {
  const t = performance.now();
  await v.native.pick(v.cam, v.host, { x: onFront[0] + (i % 2), y: onFront[1], filter: { only: null, edgesOnly: false }, wait: true, ray: "first", selector: false });
  pick.push(performance.now() - t);
}
return { turn: { toDrawnMs: stats(toDrawn), renderMs: stats(render) }, hover: { hoverMs: stats(hover), pickMs: stats(pick) }, faces: a.result?.mesh?.faces.length, gpu: await a.kernel.adapter?.() };
