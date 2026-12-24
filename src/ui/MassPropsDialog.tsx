/**
 * Evaluate > Mass Properties (H1a), parts and assemblies: every value exact on the B-rep
 * (`oc_engine::mass`), shown as SOLIDWORKS lays it out (`src/app/massProps.ts`), with its
 * Options and Override Mass Properties dialogs (`MassPropsOptions.tsx`).
 */
import { useEffect, useMemo, useState } from "react";
import type { App } from "../app/app";
import type { Id } from "../core/types";
import { MATERIALS, materialByName } from "../core/materials";
import { activeConfiguration } from "../core/configurations";
import { frameAxes, isEmptyOverride, massReport, massSettings, type MassOptions, type MassOverride, type MassValues, type OverrideContext } from "../app/massProps";
import { Dialog } from "./Dialogs";
import { MassOptionsDialog, OverrideDialog } from "./MassPropsOptions";

type Result = { values: MassValues | null; text: string; count?: number } | "loading" | string;

/** Instances selected beforehand (FeatureManager or graphics area): the Selected items. */
function selectedInstances(app: App): Id[] {
  const s = app.asm;
  if (!s) return [];
  const ids = app.selection.flatMap((x) => (x.kind === "feature" ? [x.id] : "body" in x && x.body !== undefined ? [s.instanceOfOccurrence(x.body) ?? ""] : []));
  return [...new Set(ids)].filter((id) => s.doc.instances.some((i) => i.id === id));
}

/** The text in a print dialog of its own. */
function printText(title: string, text: string) {
  const f = document.createElement("iframe");
  f.style.cssText = "position:fixed;width:0;height:0;border:0;left:-10px";
  document.body.appendChild(f);
  const d = f.contentDocument!;
  d.title = title;
  const pre = d.createElement("pre");
  pre.style.font = "11pt Consolas, monospace";
  pre.textContent = text;
  d.body.appendChild(pre);
  f.contentWindow!.focus();
  f.contentWindow!.print();
  setTimeout(() => f.remove(), 1000);
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = document.createElement("textarea");
    t.value = text;
    document.body.appendChild(t);
    t.select();
    document.execCommand("copy");
    t.remove();
  }
}

export function MassPropsDialog({ app, onClose }: { app: App; onClose: () => void }) {
  const asm = app.asm;
  const [sub, setSub] = useState<null | "options" | "override">(null);
  const [tick, setTick] = useState(0);
  const recalc = () => setTick((t) => t + 1);
  const units = asm ? asm.doc.units : app.doc.units;
  const settings = useMemo(
    () => massSettings((k) => app.opt(k), units, asm ? 2 : Number(app.docProp("units.massDecimals") ?? 2)),
    // Read again after the Options dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [app, units, tick],
  );
  // Report coordinate values relative to: the part's coordinate systems.
  const systems = asm ? [] : app.doc.features.filter((f) => f.type === "coordsys" && app.result?.csys?.[f.id]).map((f) => ({ id: f.id, name: f.name }));
  const [csys, setCsys] = useState<Id | null>(null);
  const [hidden, setHidden] = useState(app.opt("asm.massIncludeHidden") !== false);
  const [selected, setSelected] = useState<Id[]>(() => selectedInstances(app));
  const [r, setR] = useState<Result>("loading");
  const config = activeConfiguration(asm ? asm.doc : app.doc).name;
  const override: MassOverride | undefined = asm ? asm.doc.massOverride : app.doc.massOverride;
  const axesOf = (id: string) => {
    const f = app.result?.csys?.[id];
    return f ? frameAxes(f) : null;
  };

  const options = (withOverride: boolean): MassOptions => {
    const o: MassOptions = {};
    const f = csys ? app.result?.csys?.[csys] : null;
    if (f) o.frame = { origin: f.origin, x: f.x, y: f.y };
    if (withOverride && !isEmptyOverride(override)) o.override = override;
    if (asm) {
      o.densities = Object.fromEntries(MATERIALS.map((m) => [m.name, m.density]));
      o.includeHidden = hidden;
      if (selected.length) o.selected = selected.map((id) => [id]);
    } else {
      o.density = settings.density ?? materialByName(app.doc.material)?.density ?? Number(app.docProp("material.density") ?? 1000);
    }
    return o;
  };

  useEffect(() => {
    let live = true;
    setR("loading");
    const name = asm ? asm.name : app.doc.name;
    const head = { name, config, csys: systems.find((s) => s.id === csys)?.name ?? null };
    const run = async (): Promise<Result> => {
      if (asm) {
        const m = await asm.massProps(options(true));
        if (!m.total) return { values: null, text: "" };
        const names = selected.map((id) => asm.doc.instances.find((i) => i.id === id)?.name ?? id);
        return { values: m.total, count: m.occurrences.filter((o) => o.included).length, text: massReport(m.total, { ...head, selected: names, overriddenParts: m.overriddenParts }, settings) };
      }
      const m = await app.kernel.massProps(app.activeFeatures(), options(true));
      if (!m) return { values: null, text: "" };
      if (m.mass === undefined) {
        // The frozen TypeScript engine (Electron app): volume, area and centroid only.
        const rho = options(false).density ?? 1000;
        const c = m.centerOfMass;
        const text = `Mass = ${(m.volume * 1e-6 * rho).toFixed(2)} grams\nVolume = ${m.volume.toFixed(2)} cubic millimeters\nSurface area = ${m.area.toFixed(2)} square millimeters\n\nCenter of mass: ( millimeters )\n\tX = ${c[0].toFixed(2)}\n\tY = ${c[1].toFixed(2)}\n\tZ = ${c[2].toFixed(2)}`;
        return { values: null, text };
      }
      const v = m as MassValues;
      return { values: v, text: massReport(v, head, settings) };
    };
    run()
      .then((x) => live && setR(x))
      .catch((e) => live && setR(String(e?.message ?? e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app, csys, hidden, selected, tick, settings]);

  const text = typeof r === "object" ? r.text : "";
  const ctx = async (): Promise<OverrideContext> => {
    // The values without the document's own override (the Override dialog shows them).
    const computed = asm ? (await asm.massProps(options(false))).total : await app.kernel.massProps(app.activeFeatures(), options(false));
    if (!computed || computed.mass === undefined) throw new Error("No solid bodies.");
    return { units: settings.units, notation: settings.notation, axesOf, computed: computed as MassValues };
  };
  const setOverride = (o: MassOverride | undefined) => {
    if (asm) asm.checkpoint("Override Mass Properties");
    else app.checkpoint("Override Mass Properties");
    const doc = asm ? asm.doc : app.doc;
    if (isEmptyOverride(o)) delete doc.massOverride;
    else doc.massOverride = o;
    app.dirty = true;
    app.changed();
    recalc();
  };
  const native = typeof r === "object" && !!r.values;

  return (
    <Dialog title="Mass Properties" onClose={sub ? () => {} : onClose} wide>
      <div className="massprops" data-mass={asm ? "asm" : "part"} {...(asm ? { "data-mass-asm": "" } : {})}>
        <div className="row mp-tools">
          <button className="btn" disabled={!text} onClick={() => printText(`Mass properties of ${asm ? asm.name : app.doc.name}`, text)}>
            Print...
          </button>
          <button className="btn" disabled={!text} onClick={() => copyText(text).then(() => app.flash("Mass properties copied to the clipboard"))}>
            Copy to Clipboard
          </button>
          <button className="btn" data-mass-options="" onClick={() => setSub("options")}>
            Options...
          </button>
          <button className="btn" data-mass-override="" disabled={!native || (asm ? selected.length > 0 : false)} title={asm && selected.length ? "Not available for selected components" : undefined} onClick={() => setSub("override")}>
            Override Mass Properties...
          </button>
          <button className="btn" onClick={recalc}>
            Recalculate
          </button>
        </div>
        <div className="mp-grid">
          <div>
            <div className="sub">Selected items:</div>
            <div className="mp-list" data-mass-selected="">
              {asm ? (
                selected.length ? (
                  selected.map((id) => (
                    <div key={id} className="mp-item">
                      {asm.doc.instances.find((i) => i.id === id)?.name ?? id}
                      <button className="btn small" title="Remove" onClick={() => setSelected(selected.filter((x) => x !== id))}>
                        ✕
                      </button>
                    </div>
                  ))
                ) : (
                  <div className="muted">{asm.name} (the whole assembly)</div>
                )
              ) : (
                <div className="muted">{app.doc.name} (the whole part)</div>
              )}
            </div>
          </div>
          <div className="mp-checks">
            <label className={`chk ${asm ? "" : "disabled"}`}>
              <input type="checkbox" data-mass-hidden="" disabled={!asm} checked={asm ? hidden : true} onChange={(e) => setHidden(e.target.checked)} /> Include hidden bodies/components
            </label>
            <label className="chk disabled" title="Not yet available">
              <input type="checkbox" disabled /> Create Center of Mass feature
            </label>
            <label className="chk disabled" title="Not yet available">
              <input type="checkbox" disabled /> Show weld bead mass
            </label>
            <label className="row">
              Report coordinate values relative to:
              <select data-mass-csys="" value={csys ?? ""} onChange={(e) => setCsys(e.target.value || null)}>
                <option value="">-- default --</option>
                {systems.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
        {r === "loading" ? (
          <p>Calculating…</p>
        ) : typeof r === "string" ? (
          <p className="err">{r}</p>
        ) : !r.text ? (
          <p>No solid bodies.</p>
        ) : (
          <>
            {asm && <div className="row muted">{r.count} components</div>}
            <pre data-mass-text="">{r.text}</pre>
          </>
        )}
      </div>
      {sub === "options" && (
        <MassOptionsDialog
          app={app}
          units={units}
          onClose={(changed) => {
            setSub(null);
            if (changed) recalc();
          }}
        />
      )}
      {sub === "override" && <OverrideDialog load={ctx} current={override} axes={systems.map((s) => ({ ...s, axes: axesOf(s.id)! }))} onClose={() => setSub(null)} onApply={setOverride} />}
    </Dialog>
  );
}

