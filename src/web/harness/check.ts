/**
 * W1b's engine worker checks (`src/web/check.ts`) in the browser (OVERHAUL_PLAN W1d): a page
 * of the checks' web build that `scripts/web-check.mjs engine` opens in headless Chromium.
 * The script calls `window.__webCheck(input)` with the corpus (assembly files in base64)
 * and reads the report.
 */
import { run, type CheckInput } from "../check";

type Input = Omit<CheckInput, "assemblyFiles" | "moduleUrl"> & { moduleUrl?: string; assemblyFiles: { name: string; base64: string }[] };

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

(window as unknown as { __webCheck: (i: Input) => Promise<unknown> }).__webCheck = (i) =>
  run({
    ...i,
    moduleUrl: new URL(i.moduleUrl ?? "../../../engine/oc-web.js", location.href).href,
    assemblyFiles: i.assemblyFiles.map((f) => ({ name: f.name, bytes: bytes(f.base64) })),
  });
