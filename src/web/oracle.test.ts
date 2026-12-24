import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { corpusDiffs, expected, type Oracle } from "./oracle";

const dir = join(__dirname, "..", "..", "corpus");
const oracles = readdirSync(dir)
  .filter((f) => f.endsWith(".ocpart"))
  .sort()
  .map((f) => f.replace(/\.ocpart$/, ""))
  .map((name) => ({ name, oracle: JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as Oracle }));

describe("corpus oracle (as check_corpus in crates/oc-app/src/smoke.rs)", () => {
  const itself = oracles.map(({ name, oracle }) => ({ name, ...expected(name, oracle), statuses: [] as unknown[] }));

  it("the oracle against itself has no differences", () => {
    expect(oracles.length).toBe(17);
    expect(corpusDiffs(oracles, itself)).toEqual([]);
  });

  it("counts exactly, measures within the oracle's rounding, statuses, missing parts", () => {
    const bad = itself.map((p) => ({ ...p }));
    bad[0].faces += 1;
    bad[1].volume! *= 1 + 2e-6;
    bad[2].area! *= 1 + 1e-7; // within 6 significant figures
    bad[3].statuses = [{ error: "x" }];
    const d = corpusDiffs(oracles, bad.slice(0, -1));
    expect(d).toHaveLength(4);
    expect(d[0]).toContain(": faces ");
    expect(d[1]).toContain(": volume ");
    expect(d[2]).toContain(": statuses ");
    expect(d[3]).toBe(`${oracles[16].name}: no result`);
  });

  it("through-mid-dir2 carries the E5 correction", () => {
    const o = oracles.find((x) => x.name === "through-mid-dir2")!;
    const last = [...o.oracle.steps].reverse().find((s) => s.body)!.body!;
    const w = expected(o.name, o.oracle);
    expect(w.faces).toBe(last.faces - 5);
    expect(w.volume).toBeCloseTo(last.volume - 11428.8, 6);
  });

  it("shell-outward has the sharp walls of M5", () => {
    const o = oracles.find((x) => x.name === "shell-outward")!;
    const w = expected(o.name, o.oracle);
    expect([w.faces, w.edges]).toEqual([5, 6]);
    expect(w.volume).toBeCloseTo(2649.5407, 4);
    expect(w.area).toBeCloseTo(3641.1059, 4);
  });
});
