/**
 * The corpus oracle for the browser's checks (OVERHAUL_PLAN W1b, W1d): the final body each
 * corpus part must have (`corpus/<name>.json`, the phase-0 oracle) and the comparison of a
 * corpus report with it. The same rules as `check_corpus` in `crates/oc-app/src/smoke.rs`
 * (the desktop app's `--corpus`): faces and edges exactly, volume and area within the
 * oracle's rounding (6 significant figures), no error or warning statuses; the correction
 * recorded in section 8 (E5) applied to `through-mid-dir2`, and the sharp walls (M5) to
 * `shell-outward`.
 */

export interface OracleBody {
  volume: number;
  area: number;
  faces: number;
  edges: number;
}

/** `corpus/<name>.json`. */
export interface Oracle {
  steps: { body?: OracleBody }[];
}

/** One part of a corpus report (`crates/oc-app/scripts/corpus.js`). */
export interface CorpusResult {
  name: string;
  faces: number;
  edges: number;
  volume: number | null;
  area: number | null;
  statuses: unknown[];
}

/** Half a unit in the 6th significant figure of a recorded value. */
function rounding(x: number) {
  return x === 0 || !Number.isFinite(x) ? 1e-9 : 0.5 * 10 ** (Math.floor(Math.log10(Math.abs(x))) - 5) * (1 + 1e-9);
}

/** The final body the oracle expects and the slack its rounding allows. */
export function expected(name: string, oracle: Oracle) {
  const last = [...oracle.steps].reverse().find((s) => s.body)!.body!;
  const w: OracleBody & { slack: { volume: number; area: number } } = { ...last, slack: { volume: rounding(last.volume), area: rounding(last.area) } };
  if (name === "through-mid-dir2") {
    // The TypeScript engine's mid-plane extrusion added material that is not there.
    w.volume -= 100 * 114.288;
    w.area -= 4 * 10 * 114.288;
    w.faces -= 5;
    w.edges -= 12;
    w.slack.volume += 100 * 0.0005;
    w.slack.area += 40 * 0.0005;
  }
  if (name === "shell-outward") {
    // The walls of a shell meet sharply since M5 (owner decision); the TypeScript engine
    // rounds them. A cup of Ø23 × 21.5 around Ø20 × 20.
    w.volume = Math.PI * (132.25 * 21.5 - 2000);
    w.area = Math.PI * 1159;
    w.faces = 5;
    w.edges = 6;
  }
  return w;
}

/** The differences between one part's result and the oracle (none: `[]`). */
export function partDiffs(name: string, oracle: Oracle, got: CorpusResult): string[] {
  const w = expected(name, oracle);
  const out: string[] = [];
  for (const k of ["faces", "edges"] as const) if (got[k] !== w[k]) out.push(`${name}: ${k} ${got[k]} vs oracle ${w[k]}`);
  for (const k of ["volume", "area"] as const) if (!(Math.abs((got[k] ?? NaN) - w[k]) <= w.slack[k])) out.push(`${name}: ${k} ${got[k]} vs oracle ${w[k]}`);
  if (got.statuses.length) out.push(`${name}: statuses ${JSON.stringify(got.statuses)}`);
  return out;
}

/** A corpus report against the oracle, as the desktop app's `corpusDiffs`. */
export function corpusDiffs(oracles: { name: string; oracle: Oracle }[], got: CorpusResult[]): string[] {
  return oracles.flatMap(({ name, oracle }) => {
    const g = got.find((x) => x.name === name);
    return g ? partDiffs(name, oracle, g) : [`${name}: no result`];
  });
}
