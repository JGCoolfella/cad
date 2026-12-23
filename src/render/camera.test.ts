import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { ViewCamera } from "./camera";

const settle = (c: ViewCamera) => {
  const end = performance.now() + 10_000;
  while (c.tick(end));
};

describe("ViewCamera", () => {
  it("a standard view pressed during a zoom to fit keeps the fit's zoom (not where the fit had got to)", () => {
    const c = new ViewCamera();
    c.resize(1000, 800);
    c.setView("front", false);
    c.height = 3;
    c.zoomToFit(new THREE.Box3(new THREE.Vector3(-20, -20, 0), new THREE.Vector3(75, 20, 10)), 0.35);
    // Partway through the fit's animation (it began just now).
    c.tick(performance.now() + 60);
    const midway = c.height;
    c.setView("isometric", true, 0.35);
    settle(c);
    const fitted = new ViewCamera();
    fitted.resize(1000, 800);
    fitted.setView("front", false);
    fitted.zoomToFit(new THREE.Box3(new THREE.Vector3(-20, -20, 0), new THREE.Vector3(75, 20, 10)), 0);
    expect(midway).toBeLessThan(fitted.height);
    expect(c.height).toBeCloseTo(fitted.height, 6);
    expect(c.target.distanceTo(fitted.target)).toBeLessThan(1e-9);
    expect(c.viewName).toBe("Isometric");
  });

  it("with no transition running, a standard view keeps the current zoom and target", () => {
    const c = new ViewCamera();
    c.height = 42;
    c.target.set(1, 2, 3);
    c.setView("top", true, 0.35);
    settle(c);
    expect(c.height).toBe(42);
    expect(c.target.toArray()).toEqual([1, 2, 3]);
  });
});
