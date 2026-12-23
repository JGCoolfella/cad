import { describe, expect, it } from "vitest";
import { hasWebGpu, startViewport, webGpuUnusable } from "./render";

describe("the browser's viewport", () => {
  it("falls back to three.js without WebGPU", async () => {
    expect(hasWebGpu()).toBe(false); // Node has no navigator.gpu
    const m = await startViewport(null);
    expect(m.kind).toBe("three");
    if (m.kind === "three") {
      expect(m.assemblies).toBe(false);
      expect(m.reason).toMatch(/WebGPU/);
    }
  });

  it("counts no adapter and a software adapter as no WebGPU (W1d decision 2)", async () => {
    const nav = globalThis.navigator as Navigator & { gpu?: unknown };
    const adapter = (a: unknown) => Object.defineProperty(nav, "gpu", { value: { requestAdapter: async () => a }, configurable: true });
    try {
      expect(await webGpuUnusable()).toMatch(/no WebGPU/);
      adapter(null);
      expect(await webGpuUnusable()).toMatch(/no graphics adapter/);
      adapter({ info: { isFallbackAdapter: true, vendor: "google" } });
      expect(await webGpuUnusable()).toMatch(/software/);
      adapter({ isFallbackAdapter: true }); // the attribute's older place
      expect(await webGpuUnusable()).toMatch(/software/);
      adapter({ info: { isFallbackAdapter: false, vendor: "nvidia" } });
      expect(await webGpuUnusable()).toBeNull();
    } finally {
      delete nav.gpu;
    }
  });
});
