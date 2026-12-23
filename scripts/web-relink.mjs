// The relink check (OVERHAUL_PLAN W1f; LGPL 2.1 section 6(a)): the browser ships OCCT linked
// statically into its engine program, with a relink kit. This takes the kit as published (the
// zip `node scripts/wasm.mjs web` leaves in target/web/static), relinks it with its own script
// against the OCCT archives (OCCT_WASM_DIR), and checks the result:
//
//   1. the relinked program is the published one, byte for byte (same OCCT, same Emscripten);
//   2. its corpus equals the oracle through the engine workers under Node (`web-engine.mjs`);
//   3. the web page loads it the way the kit's README tells users to, `?module=` naming an
//      engine on this computer, and its corpus through the UI equals the oracle (`web-check.mjs
//      corpus`, headless Edge or Chrome on WebGPU).
//
//   node scripts/web-relink.mjs [--no-build]        npm run web:relink
//
// `--no-build` reuses the engine program, its kit and the web build. Prints `RELINK {...}`;
// exit code 0 when all three hold.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildWeb, kitName, webOut } from "./wasm.mjs";
import { unzip } from "./zip.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const noBuild = process.argv.includes("--no-build");
const win = process.platform === "win32";
const occt = process.env.OCCT_WASM_DIR ?? (win ? "C:\\occt\\install-8.0.1-wasm" : `${process.env.HOME}/occt/install-8.0.1-wasm`);
const emsdk = process.env.EMSDK_ROOT ?? (win ? "C:\\occt\\emsdk" : `${process.env.HOME}/emsdk`);

if (process.env.OC_WASM_LINK === "side") {
  console.error("web:relink checks the static form (the browser's); unset OC_WASM_LINK");
  process.exit(2);
}
const published = noBuild ? webOut(false) : buildWeb();
if (!published) process.exit(1);
const zip = join(published, `${kitName()}.zip`);
if (!existsSync(zip)) {
  console.error(`no relink kit ${zip} (node scripts/wasm.mjs web)`);
  process.exit(1);
}

const report = { kit: zip, kitBytes: readFileSync(zip).length, failures: [] };
const work = join(root, "target", "web", "relink");
rmSync(work, { recursive: true, force: true });
// The kit as a user gets it: the zip, unpacked.
const t0 = performance.now();
for (const [name, bytes] of Object.entries(unzip(readFileSync(zip)))) {
  const f = join(work, name);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, bytes);
}
const kit = join(work, kitName());
const out = join(work, "relinked");
report.unpackMs = Math.round(performance.now() - t0);

// 1. Relink with the kit's own script.
const t1 = performance.now();
const r = spawnSync(process.execPath, [join(kit, "relink.mjs"), "--occt", occt, "--out", out, "--emsdk", emsdk], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
process.stdout.write(r.stdout ?? "");
report.relinkS = Math.round((performance.now() - t1) / 100) / 10;
if (r.status !== 0) report.failures.push(`relink.mjs failed (${r.status})`);
else {
  const same = (f) => Buffer.compare(readFileSync(join(out, f)), readFileSync(join(published, f))) === 0;
  report.identical = { "oc-web.js": same("oc-web.js"), "oc_web.wasm": same("oc_web.wasm") };
  if (!report.identical["oc-web.js"] || !report.identical["oc_web.wasm"]) report.failures.push("the relinked program differs from the published one");

  // 2. The corpus through the engine workers under Node, on the relinked program.
  const node = (script, args) => {
    const x = spawnSync(process.execPath, [join(root, "scripts", script), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], cwd: root, maxBuffer: 1 << 26 });
    const line = (x.stdout ?? "").split(/\r?\n/).find((l) => /^(WEB|SMOKE) /.test(l));
    return { status: x.status, report: line ? JSON.parse(line.replace(/^(WEB|SMOKE) /, "")) : null };
  };
  const e = node("web-engine.mjs", ["--no-build", `--engine=${out}`]);
  report.workers = e.report ? { failures: e.report.failures, corpusParts: e.report.corpus?.parts?.length ?? e.report.corpus?.length } : null;
  if (e.status !== 0) report.failures.push(`web-engine.mjs on the relinked program: exit ${e.status}${e.report ? `, ${JSON.stringify(e.report.failures)}` : ""}`);

  // 3. The page loading it by `?module=`, as the kit's README says, and the corpus through the UI.
  const c = node("web-check.mjs", ["corpus", `--module=${out}`, "--out=web-relink.png", ...(noBuild ? ["--no-build"] : [])]);
  report.page = c.report ? { module: c.report.module, corpusDiffs: c.report.corpusDiffs, corpusMs: c.report.corpusMs, viewport: c.report.page?.kind, exception: c.report.exception } : null;
  if (c.status !== 0) report.failures.push(`web-check.mjs corpus on the relinked program: exit ${c.status}`);
}
console.log(`RELINK ${JSON.stringify(report)}`);
process.exitCode = report.failures.length ? 1 : 0;
