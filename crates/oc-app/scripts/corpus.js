// The `--corpus` scenario (`npm run native:corpus`, `npm run web:corpus`): every corpus part
// opened and regenerated through the UI, its final body reported for the comparison with
// the oracle (`check_corpus` in smoke.rs; the browser's: src/web/oracle.ts). `parts` is
// injected as `[{ name, doc }]`. The body of an async function, as smoke.js.
for (let i = 0; i < 60 && !a.kernelReady; i++) await wait(250);
const out = [];
for (const p of parts) {
  a.loadDocument(p.doc, p.name + ".ocpart");
  await wait(50); await settle();
  const r = a.result;
  const mp = await a.kernel.massProps(a.activeFeatures());
  out.push({ name: p.name, faces: r?.mesh?.faces.length ?? 0, edges: r?.mesh?.edges.length ?? 0, volume: mp?.volume ?? null, area: mp?.area ?? null,
    statuses: (r?.statuses ?? []).filter(s => s.error || s.warning), timeMs: r?.timeMs, dirty: a.dirty });
}
a.viewHooks.orient("isometric"); await wait(600);
return { parts: out, gpu: await a.kernel.adapter?.() };
