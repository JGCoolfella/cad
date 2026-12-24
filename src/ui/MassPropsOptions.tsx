/**
 * Mass/Section Property Options and Override Mass Properties (H1a), opened from the Mass
 * Properties dialog (`MassPropsDialog.tsx`).
 */
import { useEffect, useState } from "react";
import type { App } from "../app/app";
import type { UnitSystem, Vec3 } from "../core/types";
import {
  LENGTH_UNITS,
  MASS_UNITS,
  documentMassUnits,
  massSettings,
  overrideForm,
  overrideFromForm,
  type Axes,
  type LengthUnit,
  type M3,
  type MassOverride,
  type MassUnit,
  type OverrideContext,
  type OverrideForm,
} from "../app/massProps";
import { Dialog } from "./Dialogs";

/** Mass/Section Property Options: units, density, accuracy, tensor notation. */
export function MassOptionsDialog({ app, units, onClose }: { app: App; units: UnitSystem; onClose: (changed: boolean) => void }) {
  const docDecimals = app.asm ? 2 : Number(app.docProp("units.massDecimals") ?? 2);
  const start = massSettings((k) => app.opt(k), units, docDecimals);
  const [custom, setCustom] = useState(start.custom);
  const [u, setU] = useState(start.units);
  const [scientific, setScientific] = useState(start.units.scientific);
  const [useDensity, setUseDensity] = useState(start.density !== null);
  const [density, setDensity] = useState(start.density ?? Number(app.opt("massProps.density") ?? 1000));
  const [notation, setNotation] = useState(start.notation);
  const shown = custom ? u : documentMassUnits(units, docDecimals);
  const ok = () => {
    app.setOpt("massProps.custom", custom);
    if (custom) {
      app.setOpt("massProps.length", u.length);
      app.setOpt("massProps.mass", u.mass);
      app.setOpt("massProps.volume", u.volume);
      app.setOpt("massProps.decimals", u.decimals);
    }
    app.setOpt("massProps.scientific", scientific);
    app.setOpt("massProps.customDensity", useDensity && density > 0);
    if (density > 0) app.setOpt("massProps.density", density);
    app.setOpt("massProps.notation", notation);
    onClose(true);
  };
  const lengths = Object.entries(LENGTH_UNITS) as [LengthUnit, (typeof LENGTH_UNITS)[LengthUnit]][];
  return (
    <Dialog
      title="Mass/Section Property Options"
      onClose={() => onClose(false)}
      footer={
        <>
          <button className="btn primary" data-mass-options-ok="" onClick={ok}>
            OK
          </button>
          <button className="btn" onClick={() => onClose(false)}>
            Cancel
          </button>
        </>
      }
    >
      <div className="massprops mp-options">
        <fieldset className="opt-group">
          <legend>Units</legend>
          <label className="chk">
            <input type="radio" checked={!custom} onChange={() => setCustom(false)} /> Use document settings
          </label>
          <label className="chk">
            <input type="radio" data-mass-custom="" checked={custom} onChange={() => setCustom(true)} /> Use custom settings
          </label>
          <label className="chk">
            <input type="checkbox" data-mass-scientific="" checked={scientific} onChange={(e) => setScientific(e.target.checked)} /> Scientific Notation
          </label>
          <div className="row">
            Length:
            <select data-mass-length="" disabled={!custom} value={shown.length} onChange={(e) => setU({ ...u, length: e.target.value as LengthUnit })}>
              {lengths.map(([k, v]) => (
                <option key={k} value={k}>
                  {v.many[0].toUpperCase() + v.many.slice(1)}
                </option>
              ))}
            </select>
            Decimal places:
            <input type="number" data-mass-decimals="" min={0} max={12} disabled={!custom} value={shown.decimals} onChange={(e) => setU({ ...u, decimals: Math.max(0, Math.min(12, Math.round(+e.target.value))) })} />
          </div>
          <div className="row">
            Mass:
            <select data-mass-unit="" disabled={!custom} value={shown.mass} onChange={(e) => setU({ ...u, mass: e.target.value as MassUnit })}>
              {(Object.entries(MASS_UNITS) as [MassUnit, (typeof MASS_UNITS)[MassUnit]][]).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.many[0].toUpperCase() + v.many.slice(1)}
                </option>
              ))}
            </select>
          </div>
          <div className="row">
            Per unit volume:
            <select disabled={!custom} value={shown.volume} onChange={(e) => setU({ ...u, volume: e.target.value as LengthUnit })}>
              {lengths.map(([k, v]) => (
                <option key={k} value={k}>
                  {v.many[0].toUpperCase() + v.many.slice(1)}^3
                </option>
              ))}
            </select>
          </div>
        </fieldset>
        <fieldset className="opt-group">
          <legend>Material Properties</legend>
          <label className={`row ${app.asm ? "disabled" : ""}`} title="Parts: instead of the material's density">
            <input type="checkbox" disabled={!!app.asm} checked={useDensity} onChange={(e) => setUseDensity(e.target.checked)} /> Density:
            <input type="number" data-mass-density="" disabled={!!app.asm || !useDensity} value={density} onChange={(e) => setDensity(+e.target.value)} /> kg/m³
          </label>
        </fieldset>
        <fieldset className="opt-group">
          <legend>Accuracy Level</legend>
          {/* H1a: the standard integration is exact on analytic faces and the fastest
              (plan section 8, 2026-12-24); OCCT's adaptive one bounds only the volume's error. */}
          <div className="row disabled" title="Mass properties are integrated exactly on the B-rep">
            Lower (faster)
            <input type="range" min={0} max={4} value={4} disabled readOnly />
            Higher (slower)
          </div>
        </fieldset>
        <fieldset className="opt-group">
          <legend>Inertia Tensor (Crossproduct Convention)</legend>
          <label className="chk">
            <input type="radio" checked={notation === "positive"} onChange={() => setNotation("positive")} /> Positive tensor notation
          </label>
          <label className="chk">
            <input type="radio" data-mass-negative="" checked={notation === "negative"} onChange={() => setNotation("negative")} /> Negative tensor notation
          </label>
        </fieldset>
        <label className="chk disabled" title="Not yet available">
          <input type="checkbox" disabled /> Show output coordinate system in corner of window
        </label>
      </div>
    </Dialog>
  );
}

function NumberBox({ value, onChange, disabled, data }: { value: number; onChange: (v: number) => void; disabled?: boolean; data?: string }) {
  const [text, setText] = useState(String(+value.toPrecision(12)));
  useEffect(() => setText(String(+value.toPrecision(12))), [value]);
  return (
    <input
      type="text"
      className="mp-num"
      {...(data ? { [`data-${data}`]: "" } : {})}
      disabled={disabled}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const v = Number(e.target.value);
        if (Number.isFinite(v) && e.target.value.trim() !== "") onChange(v);
      }}
    />
  );
}

/** Override Mass Properties: mass, centre of mass, moments of inertia. */
export function OverrideDialog({
  load,
  current,
  axes,
  onClose,
  onApply,
}: {
  load: () => Promise<OverrideContext>;
  current: MassOverride | undefined;
  axes: { id: string; name: string; axes: Axes }[];
  onClose: () => void;
  onApply: (o: MassOverride | undefined) => void;
}) {
  const [ctx, setCtx] = useState<OverrideContext | null>(null);
  const [f, setF] = useState<OverrideForm | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    load()
      .then((c) => {
        setCtx(c);
        setF(overrideForm(current, c));
      })
      .catch((e) => setErr(String(e?.message ?? e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const ok = () => {
    if (!f || !ctx) return;
    const o = overrideFromForm(f, ctx);
    if (typeof o === "string") return setErr(o);
    onApply(o);
    onClose();
  };
  const u = ctx?.units;
  const L = u ? LENGTH_UNITS[u.length].many : "";
  const M = u ? MASS_UNITS[u.mass].many : "";
  const set = (p: Partial<OverrideForm>) => f && setF({ ...f, ...p });
  const setAxis = (i: number, k: number, v: number) => f && set({ axes: f.axes.map((a, j) => (j === i ? (a.map((x, l) => (l === k ? v : x)) as Vec3) : a)) as M3 });
  const setT = (i: number, k: number, v: number) => f && set({ tensor: f.tensor.map((r, a) => r.map((x, b) => ((a === i && b === k) || (a === k && b === i) ? v : x))) as M3 });
  const xyz = ["x", "y", "z"];
  return (
    <Dialog
      title="Override Mass Properties"
      onClose={onClose}
      footer={
        <>
          <button className="btn primary" data-override-ok="" disabled={!f} onClick={ok}>
            OK
          </button>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
        </>
      }
    >
      <div className="massprops mp-override" data-override="">
        {err && <p className="err" data-override-error="">{err}</p>}
        {!f ? (
          !err && <p>Calculating…</p>
        ) : (
          <>
            <fieldset className="opt-group">
              <label className="chk">
                <input type="checkbox" data-override-mass="" checked={f.massOn} onChange={(e) => set({ massOn: e.target.checked })} /> Override mass:
              </label>
              <div className="row">
                <NumberBox data="override-mass-value" value={f.mass} disabled={!f.massOn} onChange={(mass) => set({ mass })} /> {M}
              </div>
            </fieldset>
            <fieldset className="opt-group">
              <label className="chk">
                <input type="checkbox" data-override-center="" checked={f.centerOn} onChange={(e) => set({ centerOn: e.target.checked })} /> Override center of mass:
              </label>
              <div className="row">
                As defined in:
                <select disabled={!f.centerOn} value={f.centerCs ?? ""} onChange={(e) => set({ centerCs: e.target.value || null })}>
                  <option value="">Model coordinate system</option>
                  {axes.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="row">
                {[0, 1, 2].map((k) => (
                  <span key={k}>
                    {"XYZ"[k]} <NumberBox data={`override-center-${k}`} value={f.center[k]} disabled={!f.centerOn} onChange={(v) => set({ center: f.center.map((x, j) => (j === k ? v : x)) as Vec3 })} />
                  </span>
                ))}
                ({L})
              </div>
            </fieldset>
            <fieldset className="opt-group">
              <label className="chk">
                <input type="checkbox" data-override-inertia="" checked={f.inertiaOn} onChange={(e) => set({ inertiaOn: e.target.checked })} /> Override moments of inertia: ({M} * square {L})
              </label>
              <label className="chk">
                <input type="radio" disabled={!f.inertiaOn} checked={f.mode === "principal"} onChange={() => set({ mode: "principal" })} /> Enter principal axes and principal moments of inertia
              </label>
              {[0, 1, 2].map((i) => (
                <div key={i} className="row">
                  I{xyz[i]} = (
                  {[0, 1, 2].map((k) => (
                    <NumberBox key={k} value={f.axes[i][k]} disabled={!f.inertiaOn || f.mode !== "principal"} onChange={(v) => setAxis(i, k, v)} />
                  ))}
                  ) P{xyz[i]} = <NumberBox data={`override-p-${i}`} value={f.moments[i]} disabled={!f.inertiaOn || f.mode !== "principal"} onChange={(v) => set({ moments: f.moments.map((x, j) => (j === i ? v : x)) as Vec3 })} />
                </div>
              ))}
              <label className="chk">
                <input type="radio" data-override-frame="" disabled={!f.inertiaOn} checked={f.mode === "frame"} onChange={() => set({ mode: "frame" })} /> Enter reference frame and moments of inertia
              </label>
              <div className="row">
                Reference Frame:
                <select disabled={!f.inertiaOn || f.mode !== "frame"} value={f.ref} onChange={(e) => set({ ref: e.target.value })}>
                  <option value="com">Center of Mass</option>
                  <option value="model">Model coordinate system</option>
                  {axes.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <span className="muted">({ctx?.notation === "negative" ? "negative" : "positive"} tensor notation)</span>
              </div>
              {[0, 1, 2].map((i) => (
                <div key={i} className="row">
                  {[0, 1, 2].map((k) => (
                    <span key={k}>
                      L{xyz[i]}
                      {xyz[k]} <NumberBox data={`override-l-${i}${k}`} value={f.tensor[i][k]} disabled={!f.inertiaOn || f.mode !== "frame" || k < i} onChange={(v) => setT(i, k, v)} />
                    </span>
                  ))}
                </div>
              ))}
            </fieldset>
            <fieldset className="opt-group">
              <legend>Apply changes to</legend>
              <label className="chk disabled" title="Not yet available">
                <input type="radio" disabled /> This configuration
              </label>
              <label className="chk">
                <input type="radio" checked readOnly /> All configurations
              </label>
              <label className="chk disabled" title="Not yet available">
                <input type="radio" disabled /> Specify configurations
              </label>
            </fieldset>
          </>
        )}
      </div>
    </Dialog>
  );
}
