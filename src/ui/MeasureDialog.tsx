/**
 * Evaluate > Measure (H1b): the floating dialog with its toolbar, the measured items and
 * their values. It stays open while the user selects and works; the state is `app.measure`
 * (`src/app/measureTool.ts`), every button a `measure.*` command.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { App } from "../app/app";
import { lineText, MEASURE_UNITS, type ArcCondition, type MeasureUnit } from "../app/measure";
import { CMD, runCommand, type Ctx } from "../commands/commands";
import { Dialog } from "./Dialogs";
import { FloatingPanel } from "./FloatingPanel";
import { Icon } from "./icons";

const ELSEWHERE = "Needs the OpenCAD desktop app or the browser version.";

function Tool({ id, ctx }: { id: string; ctx: Ctx }) {
  const c = CMD[id];
  const off = c.todo || (c.enabled ? !c.enabled(ctx) : false);
  return (
    <button
      className={`mt ${off ? "disabled" : ""} ${c.checked?.(ctx) ? "on" : ""}`}
      data-cmd={id}
      data-tip={c.label}
      data-tip-desc={c.todo ? "Not yet implemented in OpenCAD." : off && !ctx.app.measure.exact ? ELSEWHERE : c.tip !== c.label ? c.tip : undefined}
      onClick={() => !off && runCommand(id, ctx)}
    >
      <Icon name={c.icon ?? "generic"} size={18} />
    </button>
  );
}

/** A button that opens a list; its icon is the choice made. */
function Drop({ name, icon, tip, children }: { name: string; icon: string; tip: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [open]);
  return (
    <div className="mdrop" ref={box} data-measure-drop={name}>
      <button className={`mt ${open ? "on" : ""}`} data-tip={open ? undefined : tip} onClick={() => setOpen(!open)}>
        <Icon name={icon} size={18} />
        <span className="arrow">▾</span>
      </button>
      {open && <div className="mdrop-list">{children(() => setOpen(false))}</div>}
    </div>
  );
}

function Choices({ ids, ctx, close }: { ids: string[]; ctx: Ctx; close: () => void }) {
  return (
    <>
      {ids.map((id) => {
        const c = CMD[id];
        const off = c.todo || (c.enabled ? !c.enabled(ctx) : false);
        return (
          <div
            key={id}
            className={`mi ${off ? "disabled" : ""}`}
            data-cmd={id}
            title={off && !ctx.app.measure.exact ? ELSEWHERE : c.tip}
            onClick={() => {
              if (off) return;
              close();
              runCommand(id, ctx);
            }}
          >
            <span className="mi-icon">{c.icon && <Icon name={c.icon} size={16} />}</span>
            {c.label}
            {c.checked?.(ctx) && <span className="arrow">✓</span>}
          </div>
        );
      })}
    </>
  );
}

const ARC_ICON = { center: "measCenter", minimum: "measMin", maximum: "measMax", custom: "measCustom" } as const;
const PROJECT_ICON = { none: "measProject", screen: "measScreen", face: "measFace" } as const;

export function MeasureDialog({ app, ctx }: { app: App; ctx: Ctx }) {
  const m = app.measure;
  // The selection, the options, the model or the view: any change of the app can matter.
  useEffect(() => m.update());
  const entries = m.entries();
  const lines = m.lines();
  const note = m.note();
  const systems = m.systems();
  const condition = (side: "first" | "second") => (
    <label>
      {side === "first" ? "First" : "Second"} arc condition:
      <select data-measure-arc={side} value={m.condition(side)} onChange={(e) => app.setOpt(`measure.${side}`, e.target.value as ArcCondition)}>
        <option value="center">Center</option>
        <option value="minimum">Minimum</option>
        <option value="maximum">Maximum</option>
      </select>
    </label>
  );
  return (
    <>
      <FloatingPanel
        className={`measure ${m.active ? "" : "idle"}`}
        icon="measure"
        title={`Measure - ${app.docName()}`}
        onMouseDown={(e) => {
          e.stopPropagation();
          m.resume();
        }}
        onClose={() => {
          app.measureOpen = false;
          app.changed();
        }}
        tools={<Tool id="measure.pin" ctx={ctx} />}
      >
        <div className="measure-tools">
          <Drop name="arc" icon={ARC_ICON[m.arc]} tip="Arc/Circle Measurements">
            {(close) => <Choices ids={["measure.centerToCenter", "measure.minimum", "measure.maximum", "measure.custom"]} ctx={ctx} close={close} />}
          </Drop>
          <Tool id="measure.units" ctx={ctx} />
          <Tool id="measure.xyz" ctx={ctx} />
          <Tool id="measure.pointToPoint" ctx={ctx} />
          {systems.length > 0 && (
            <Drop name="origin" icon="measOrigin" tip="XYZ Relative To">
              {(close) =>
                [{ id: null, name: "Part Origin" }, ...systems].map((s) => (
                  <div
                    key={s.id ?? ""}
                    className="mi"
                    onClick={() => {
                      close();
                      m.relativeTo = s.id;
                      app.changed();
                    }}
                  >
                    <span className="mi-icon" />
                    {s.name}
                    {m.relativeTo === s.id && <span className="arrow">✓</span>}
                  </div>
                ))
              }
            </Drop>
          )}
          <Drop name="project" icon={PROJECT_ICON[m.projectOn]} tip="Projected On">
            {(close) => <Choices ids={["measure.projNone", "measure.projScreen", "measure.projFace"]} ctx={ctx} close={close} />}
          </Drop>
          <Tool id="measure.history" ctx={ctx} />
          <Tool id="measure.sensor" ctx={ctx} />
          <Tool id="measure.callouts" ctx={ctx} />
          <Tool id="measure.quickCopy" ctx={ctx} />
          <Tool id="measure.fontUp" ctx={ctx} />
          <Tool id="measure.fontDown" ctx={ctx} />
        </div>
        {m.arc === "custom" && !m.pointToPoint && (
          <div className="measure-custom">
            {condition("first")}
            {condition("second")}
          </div>
        )}
        <div className="measure-items" data-measure-items="">
          {entries.map((e, i) => (
            <div key={`${e.key}/${i}`} className="mp-item">
              {e.label}
              <button className="btn small" title="Remove" onClick={() => m.remove(e)}>
                ✕
              </button>
            </div>
          ))}
        </div>
        {m.projectOn === "face" && m.projection && <div className="measure-note">Projected on {m.projection.label}</div>}
        <div className="measure-body" data-measure-lines="" style={{ fontSize: m.fontSize }}>
          {lines.map((l) => (
            <div key={l.label}>{lineText(l)}</div>
          ))}
          {note && <div className="muted">{note}</div>}
        </div>
      </FloatingPanel>
      {m.dialog && createPortal(m.dialog === "units" ? <UnitsDialog app={app} /> : <HistoryDialog app={app} />, document.body)}
    </>
  );
}

const NAMES: { id: MeasureUnit; label: string }[] = (Object.keys(MEASURE_UNITS) as MeasureUnit[]).map((id) => ({ id, label: MEASURE_UNITS[id].label }));

/** Units/Precision. */
function UnitsDialog({ app }: { app: App }) {
  const m = app.measure;
  const now = m.units();
  const opt = (k: string, def: unknown) => app.opt(`measure.${k}`) ?? def;
  const [v, setV] = useState(() => ({
    custom: opt("custom", false) === true,
    length: String(opt("length", now.length)),
    scientific: opt("scientific", false) === true,
    fractions: opt("fractions", false) === true,
    denominator: Number(opt("denominator", 16)),
    decimals: Number(opt("decimals", now.decimals)),
    dual: opt("dual", false) === true,
    dualLength: String(opt("dualLength", now.length === "in" ? "mm" : "in")),
    dualDecimals: Number(opt("dualDecimals", 3)),
    angle: String(opt("angle", now.angle)),
    angleDecimals: Number(opt("angleDecimals", now.angleDecimals)),
    trailingZeros: now.zeros,
    signedDeltas: now.signed,
    obtuseAngle: now.obtuse,
  }));
  const set = (x: Partial<typeof v>) => setV({ ...v, ...x });
  const close = () => {
    m.dialog = null;
    app.changed();
  };
  const unit = (k: "length" | "dualLength", off: boolean) => (
    <select data-measure-unit={k} disabled={off} value={v[k]} onChange={(e) => set({ [k]: e.target.value })}>
      {NAMES.map((n) => (
        <option key={n.id} value={n.id}>
          {n.label}
        </option>
      ))}
    </select>
  );
  const places = (k: "decimals" | "dualDecimals" | "angleDecimals", off: boolean) => (
    <label className="row">
      Decimal places:
      <input type="number" data-measure-unit={k} className="mp-num" min={0} max={12} disabled={off} value={v[k]} onChange={(e) => set({ [k]: Math.max(0, Math.min(12, Math.round(Number(e.target.value)))) })} />
    </label>
  );
  const check = (k: "scientific" | "dual" | "trailingZeros" | "signedDeltas" | "obtuseAngle", label: string, off = false) => (
    <label className={`chk ${off ? "disabled" : ""}`}>
      <input type="checkbox" data-measure-unit={k} disabled={off} checked={v[k]} onChange={(e) => set({ [k]: e.target.checked })} /> {label}
    </label>
  );
  const doc = !v.custom;
  const inches = v.length === "in" && !doc;
  return (
    <Dialog
      title="Measure Units/Precision"
      onClose={close}
      footer={
        <>
          <button
            className="btn primary"
            data-measure-units-ok=""
            onClick={() => {
              for (const [k, x] of Object.entries(v)) app.setOpt(`measure.${k}`, x);
              close();
            }}
          >
            OK
          </button>
          <button className="btn" onClick={close}>
            Cancel
          </button>
        </>
      }
    >
      <div className="massprops measure-units" data-measure-units="">
        <label className="chk">
          <input type="radio" data-measure-unit="document" checked={doc} onChange={() => set({ custom: false })} /> Use document settings
        </label>
        <label className="chk">
          <input type="radio" data-measure-unit="custom" checked={!doc} onChange={() => set({ custom: true })} /> Use custom settings
        </label>
        <fieldset className={`opt-group ${doc ? "disabled" : ""}`}>
          <legend>Length unit</legend>
          <div className="row">
            {unit("length", doc)}
            {check("scientific", "Scientific Notation", doc)}
          </div>
          <div className="row">
            <label className="chk">
              <input type="radio" disabled={doc} checked={!v.fractions || !inches} onChange={() => set({ fractions: false })} /> Decimal
            </label>
            {places("decimals", doc)}
          </div>
          <div className="row">
            <label className={`chk ${inches ? "" : "disabled"}`} title="Inches only">
              <input type="radio" disabled={!inches} checked={v.fractions && inches} onChange={() => set({ fractions: true })} /> Fractions
            </label>
            <label className="row">
              Denominator:
              <input type="number" className="mp-num" min={2} max={1024} disabled={!inches || !v.fractions} value={v.denominator} onChange={(e) => set({ denominator: Number(e.target.value) })} />
            </label>
          </div>
          {check("dual", "Use Dual Units", doc)}
          <div className="row">
            {unit("dualLength", doc || !v.dual)}
            {places("dualDecimals", doc || !v.dual)}
          </div>
        </fieldset>
        <fieldset className={`opt-group ${doc ? "disabled" : ""}`}>
          <legend>Angular unit</legend>
          <div className="row">
            <select data-measure-unit="angle" disabled={doc} value={v.angle} onChange={(e) => set({ angle: e.target.value })}>
              <option value="deg">Degrees</option>
              <option value="rad">Radians</option>
            </select>
            {places("angleDecimals", doc)}
          </div>
        </fieldset>
        <fieldset className="opt-group">
          <legend>Display</legend>
          {check("trailingZeros", "Show trailing zeros")}
          {check("signedDeltas", "Show Delta X, Y and Z with their sign")}
          {check("obtuseAngle", "Show the larger angle")}
        </fieldset>
      </div>
    </Dialog>
  );
}

/** Measurement History: every measurement of the session, the newest first. */
function HistoryDialog({ app }: { app: App }) {
  const m = app.measure;
  const close = () => {
    m.dialog = null;
    app.changed();
  };
  return (
    <Dialog
      title="Measurement History"
      onClose={close}
      footer={
        <>
          <button className="btn primary" onClick={close}>
            Close
          </button>
          <button
            className="btn"
            disabled={!m.history.length}
            onClick={() => {
              m.history = [];
              app.changed();
            }}
          >
            Clear History
          </button>
        </>
      }
    >
      <div className="measure-history" data-measure-history="">
        {m.history.length ? (
          [...m.history].reverse().map((r, i) => (
            <div key={i} className="mh-item">
              <div className="sub">
                {m.history.length - i}. {r.document}: {r.items.join(", ")}
              </div>
              {r.lines.map((l) => (
                <div key={l}>{l}</div>
              ))}
            </div>
          ))
        ) : (
          <div className="muted">Nothing has been measured in this session.</div>
        )}
      </div>
    </Dialog>
  );
}
