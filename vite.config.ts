/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from "vite";
import { configDefaults } from "vitest/config";
import react from "@vitejs/plugin-react";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Help > About shows the version and the build (src/app/version.ts).
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };
function commit(): string {
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "";
  }
}

/**
 * The web build has no TypeScript engine: `src/kernel/client` (which starts the OCCT 7 worker)
 * resolves to an empty module, so neither the worker nor replicad's WebAssembly is emitted
 * (the bundler would drop the unused import, but Vite emits a worker's bundle when it first
 * sees it). Type-only imports of it are erased before this runs.
 */
const noTypeScriptEngine: Plugin = {
  name: "opencad-web-without-typescript-engine",
  enforce: "pre",
  resolveId(id) {
    return /(^|[\\/])kernel[\\/](client|engine|kernel\.worker)(\.ts)?$/.test(id) ? "\0opencad-no-typescript-engine" : null;
  },
  load(id) {
    return id === "\0opencad-no-typescript-engine" ? "export const KernelClient = undefined;" : null;
  },
};

// Relative base so the same build runs from a web server and from file:// inside Electron.
// Two builds (OVERHAUL_PLAN W1f): `npm run build` (dist/), the desktop apps' UI, which the
// native app embeds and the Electron app loads (with the TypeScript engine, for Electron); and
// `--mode web` (dist-web/, `npm run build:web` = scripts/build-web.mjs), the browser version
// on the native engine, without the TypeScript engine (`src/main.tsx`). `npm run preview`
// serves the web build.
export default defineConfig(({ mode }) => ({
  base: "./",
  plugins: mode === "web" ? [react(), noTypeScriptEngine] : [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_COMMIT__: JSON.stringify(commit()),
    __APP_BUILD_DATE__: JSON.stringify(new Date().toISOString().slice(0, 10)),
  },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["replicad-opencascadejs"] },
  build: { target: "es2022", chunkSizeWarningLimit: 4000, outDir: mode === "web" ? "dist-web" : "dist" },
  server: { port: 5173 },
  // Agent worktrees under .claude/ hold other branches' copies of the tests.
  test: { exclude: [...configDefaults.exclude, ".claude/**"] },
}));
