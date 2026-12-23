// The default `--smoke` scenario (`npm run native:smoke`, `npm run web:smoke`): the Electron
// smoke test's, plus the native adapter. Sketch a rectangle with a hole on the Front Plane,
// extrude it, view isometric. The body of an async function: `a` is window.opencad, `wait`
// and `settle` come from smoke.rs (the browser's: scripts/web-check.mjs).
for (let i = 0; i < 60 && !a.kernelReady; i++) await wait(250);
a.select({ kind: "plane", id: "front" }); a.startSketch();
await wait(300);
const sk = a.sketch.data;
const P = (id, x, y) => sk.points[id] = { id, x, y };
P("b", 60, 0); P("c", 60, 40); P("d", 0, 40); P("cc", 30, 20);
[["l1","origin","b"],["l2","b","c"],["l3","c","d"],["l4","d","origin"]].forEach(([id,p1,p2]) => sk.entities[id] = { id, type: "line", p1, p2 });
sk.entities.k = { id: "k", type: "circle", c: "cc", r: 10 };
a.resolveSketch(); a.startExtrude(false);
await wait(1500); a.acceptPM();
await wait(1500); await settle(); a.viewHooks.orient?.("isometric"); // none without a viewport (a browser with no WebGPU and no WebGL)
await wait(800);
const mp = await a.kernel.massProps(a.activeFeatures());
return { kernel: a.kernelReady, faces: a.result?.mesh?.faces.length, volume: mp?.volume, rebuildMs: a.result?.timeMs, errors: a.result?.statuses.filter(s => s.error), gpu: await a.kernel.adapter?.() };
