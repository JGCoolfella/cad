// `opencad --script=crates/oc-app/scripts/tabs-scale.js` (npm run native:tabs-scale): what
// switching document tabs costs (OVERHAUL_PLAN M1) with the generated 10 000-component
// assembly (`npm run native:scale` makes target/scale), a part of it and a second small part
// open. The body of an async function: `a` is window.opencad, `cwd` the checkout.
//
// Reports (ms, from the webview): per switch, until the renderer has drawn the first frame of
// the document shown (`frameMs`) and how long the switch held the UI thread (`uiMs`); the
// meshes background tabs hold on the GPU and the process' memory with the assembly shown, in
// the background, and closed. `OC_BACKGROUND_GPU_MB=0` measures switches that upload again.
const A = window.opencadAsm;
const inv = window.opencadInvoke;
const v = window.opencadView;
const docs = a.documents;
const out = {};
const fails = [];
const ms = (t) => Math.round((performance.now() - t) * 10) / 10;
const idle = async () => {
  for (let i = 0; i < 4800 && (a.rebuilding || a.needsRebuild || a.asm?.building || (a.asm && !a.asm.built)); i++) await wait(25);
};
const drawn = async (want) => {
  for (let i = 0; i < 8000; i++) {
    const s = await inv("view_stats");
    if (s && s.seq >= want) return s;
    await wait(1);
  }
  return null;
};
const memory = async () => {
  const p = await inv("app_process_stats").catch(() => null);
  return p && { workingSetMb: Math.round(p.workingSetMb), hostsMb: Math.round(p.hostsWorkingSetMb) };
};
const show = async (d) => {
  const seq = v.native.seq;
  const t = performance.now();
  a.showDocument(d);
  const uiMs = ms(t);
  while (v.native.seq === seq) await new Promise((r) => requestAnimationFrame(r));
  const s = await drawn(v.native.seq);
  return { frameMs: ms(t), uiMs, instances: s?.instances ?? null, backgroundMb: s && +(s.backgroundBytes / 1048576).toFixed(1), poolMb: s && +(s.poolBytes / 1048576).toFixed(1) };
};
const median = (xs) => [...xs].sort((p, q) => p - q)[xs.length >> 1];
try {
  const dir = `${cwd}/target/scale`;
  await inv("view_stats");
  out.start = await memory();
  await a.openPath(`${cwd}/corpus/assemblies/plate.ocpart`);
  await idle();
  const small = docs.front;
  const t = performance.now();
  await a.openPath(`${dir}/scale-10000.ocasm`);
  await idle();
  const big = docs.front;
  await drawn(v.native.seq);
  out.openMs = ms(t);
  out.shown = await memory();
  await a.openPath(`${dir}/scale-p007.ocpart`);
  await idle();
  const part = docs.front;
  out.toPart = [];
  out.toAssembly = [];
  out.partToPart = [];
  const gen = big.asm.built.gen;
  for (let k = 0; k < 8; k++) {
    out.toAssembly.push(await show(big));
    out.toPart.push(await show(part));
    out.partToPart.push(await show(small));
    if (k === 0) {
      await wait(1500);
      out.background = await memory();
    }
  }
  out.medians = Object.fromEntries(["toAssembly", "toPart", "partToPart"].map((k) => [k, { frameMs: median(out[k].map((x) => x.frameMs)), uiMs: median(out[k].map((x) => x.uiMs)) }]));
  if (out.toAssembly.some((x) => x.instances !== 10000)) fails.push({ name: "the assembly's first frame shows all of it", detail: out.toAssembly });
  if (big.asm.built.gen !== gen) fails.push({ name: "nothing was rebuilt" });
  if (out.medians.toAssembly.frameMs > 250) fails.push({ name: "to the assembly within 250 ms (median)", detail: out.medians });
  if (out.medians.toPart.frameMs > 100 || out.medians.partToPart.frameMs > 100) fails.push({ name: "to a part within 100 ms (median)", detail: out.medians });
  // An edit of the part, seen in the assembly's tab.
  a.showDocument(part);
  a.checkpoint("Edit");
  const f = a.doc.features.find((x) => x.type === "extrude");
  f.end1.depth += 1;
  await a.rebuild();
  await idle();
  const t1 = performance.now();
  const first = await show(big);
  await idle();
  out.editSeen = { firstFrameMs: first.frameMs, rebuiltMs: ms(t1), regenerated: big.asm.built.regenerated };
  a.showDocument(small);
  a.closeDocuments([big, part]);
  await wait(2500);
  a.changed();
  v.invalidate();
  await wait(500);
  const s = await inv("view_stats");
  out.closed = { ...(await memory()), backgroundMb: s && +(s.backgroundBytes / 1048576).toFixed(1), poolMb: s && +(s.poolBytes / 1048576).toFixed(1) };
} catch (e) {
  fails.push({ name: "exception", detail: String(e?.stack ?? e) });
}
if (fails.length) throw new Error("tabs-scale: " + JSON.stringify(fails) + " " + JSON.stringify(out));
return { ok: true, ...out };
