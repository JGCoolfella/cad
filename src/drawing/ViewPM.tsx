/**
 * The PropertyManagers of single views (OVERHAUL_PLAN H2b):
 *
 * - Model View: page one picks the part or assembly (the open documents, Browse...), page
 *   two its configuration, orientation, display style and scale; the view follows the
 *   pointer over the sheet and a click places it (`insert.ts`).
 * - Projected View: click the view to project from, then place views around it.
 * - Drawing View: the selected view's configuration, orientation, display style, tangent
 *   edges and scale.
 */
import { useState, type ReactNode } from "react";
import type { App } from "../app/app";
import { invoke } from "../native/tauri";
import { Icon } from "../ui/icons";
import { Group } from "../ui/pmWidgets";
import { scaleOf } from "./display";
import { candidate, configFor, ORIENTATION_LABEL, type ModelViewPM as ModelViewState, type ProjectedPM as ProjectedState } from "./insert";
import { kindOf } from "./options";
import { orientationOf, STANDARD } from "./orient";
import type { DrawingSession } from "./session";
import { SCALES, scaleLabel } from "./sheets";
import type { DrawingView, Orientation, TangentEdges, ViewStyle } from "./types";

const fileName = (p: string) => p.replace(/\\/g, "/").split("/").pop()!;
const SHADED_NOTE = "Shaded views come in a later version";

export function Head({ icon, title, ok, cancel, extra, okTip = "OK" }: { icon: string; title: string; ok?: () => void; cancel: () => void; extra?: ReactNode; okTip?: string }) {
  return (
    <>
      <div className="pm-head">
        <Icon name={icon} size={18} />
        <span className="pm-title">{title}</span>
      </div>
      <div className="pm-buttons">
        <button title={okTip} data-drw-ok="" disabled={!ok} onClick={ok}>
          <Icon name="check" size={18} />
        </button>
        <button title="Cancel (Esc)" data-drw-cancel="" onClick={cancel}>
          <Icon name="cancel" size={18} />
        </button>
        {extra}
      </div>
    </>
  );
}

/** Open documents to choose a model from, and Browse... for a file. */
export function ModelFiles({ app, files, chosen, choose, open }: { app: App; files: string[]; chosen: string | null; choose: (f: string) => void; open: () => void }) {
  const browse = async () => {
    try {
      const path = await invoke<string | null>("app_pick_file", { save: false, kinds: ["part", "assembly"], name: null });
      if (!path) return;
      if (!files.includes(path)) files.push(path);
      choose(path);
    } catch (e) {
      app.flash(String((e as Error).message ?? e), "error");
    }
  };
  return (
    <>
      <div className="pm-label">Open documents:</div>
      <div className="pm-field" data-model-files="">
        {files.length ? (
          files.map((f) => (
            <div
              key={f}
              className={`pm-item ${chosen === f ? "sel" : ""}`}
              title={f}
              data-model-file={fileName(f)}
              onClick={() => choose(f)}
              onDoubleClick={() => {
                choose(f);
                open();
              }}
            >
              <Icon name={kindOf(f)} size={14} /> {fileName(f)}
            </div>
          ))
        ) : (
          <div className="muted">No open part or assembly.</div>
        )}
      </div>
      <button className="btn" data-model-browse="" onClick={() => void browse()}>
        Browse...
      </button>
    </>
  );
}

const STYLES: [ViewStyle, string, string][] = [
  ["wireframe", "Wireframe", "dsWireframe"],
  ["hiddenLinesVisible", "Hidden Lines Visible", "dsHlv"],
  ["hiddenLinesRemoved", "Hidden Lines Removed", "dsHlr"],
  ["shadedWithEdges", "Shaded With Edges", "dsShadedEdges"],
  ["shaded", "Shaded", "dsShaded"],
];
const TANGENT: [TangentEdges, string][] = [
  ["visible", "Tangent Edges Visible"],
  ["withFont", "Tangent Edges With Font"],
  ["removed", "Tangent Edges Removed"],
];
const shaded = (s: ViewStyle) => s === "shaded" || s === "shadedWithEdges";

export function StyleGroup({ style, set, disabled, children }: { style: ViewStyle; set: (s: ViewStyle) => void; disabled?: boolean; children?: ReactNode }) {
  return (
    <Group title="Display Style">
      {children}
      <div className="drw-choices">
        {STYLES.map(([s, label, icon]) => (
          <button key={s} title={shaded(s) ? `${label} (${SHADED_NOTE})` : label} data-view-style={s} className={s === style ? "on" : ""} disabled={disabled || shaded(s)} onClick={() => set(s)}>
            <Icon name={icon} size={20} />
          </button>
        ))}
      </div>
    </Group>
  );
}

function TangentGroup({ value, set }: { value: TangentEdges; set: (t: TangentEdges) => void }) {
  return (
    <Group title="Tangent Edges">
      {TANGENT.map(([t, label]) => (
        <label key={t} className="pm-check">
          <input type="radio" name="tangent" data-view-tangent={t} checked={value === t} onChange={() => set(t)} /> {label}
        </label>
      ))}
    </Group>
  );
}

const MAIN: Orientation[] = ["front", "back", "left", "right", "top", "bottom", "isometric"];
const MORE: Orientation[] = ["dimetric", "trimetric"];

function OrientationGroup({ value, set, children }: { value: Orientation | null; set: (o: Orientation) => void; children?: ReactNode }) {
  return (
    <Group title="Orientation">
      {children}
      <div className="pm-label">Standard views:</div>
      <div className="drw-choices text">
        {MAIN.map((o) => (
          <button key={o} data-view-orientation={o} className={o === value ? "on" : ""} onClick={() => set(o)}>
            {ORIENTATION_LABEL[o]}
          </button>
        ))}
      </div>
      <div className="pm-label">More views:</div>
      {MORE.map((o) => (
        <label key={o} className="pm-check">
          <input type="checkbox" data-view-orientation={o} checked={value === o} onChange={(e) => set(e.target.checked ? o : "front")} /> *{ORIENTATION_LABEL[o]}
        </label>
      ))}
    </Group>
  );
}

/** A custom scale: the list of scales, or User Defined typed as `2:3` or `0.5`. */
function CustomScale({ value, set }: { value: [number, number]; set: (s: [number, number]) => void }) {
  const known = SCALES.some((s) => scaleLabel(s) === scaleLabel(value));
  const [typing, setTyping] = useState(!known);
  const [text, setText] = useState(scaleLabel(value));
  const commit = () => {
    const s = parseScale(text);
    if (s) set(s);
    else setText(scaleLabel(value));
  };
  return (
    <div className="indent">
      <select
        data-view-scale=""
        value={typing || !known ? "user" : scaleLabel(value)}
        onChange={(e) => {
          const s = SCALES.find((x) => scaleLabel(x) === e.target.value);
          setTyping(!s);
          if (s) (setText(scaleLabel(s)), set(s));
        }}
      >
        <option value="user">User Defined</option>
        {SCALES.map((s) => (
          <option key={scaleLabel(s)} value={scaleLabel(s)}>
            {scaleLabel(s)}
          </option>
        ))}
      </select>
      {(typing || !known) && <input className="drw-scale" data-view-scale-text="" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => (e.stopPropagation(), e.key === "Enter" && commit())} />}
    </div>
  );
}

/** `1:2`, `1/2` or `0.5` as a scale, or null. */
export function parseScale(text: string): [number, number] | null {
  const m = text.trim().match(/^(\d*\.?\d+)\s*(?:[:/]\s*(\d*\.?\d+))?$/);
  if (!m) return null;
  const s: [number, number] = [Number(m[1]), m[2] === undefined ? 1 : Number(m[2])];
  return s[0] > 0 && s[1] > 0 ? s : null;
}

function ConfigGroup({ configs, value, set }: { configs: string[]; value: string; set: (c: string) => void }) {
  return (
    <Group title="Reference Configuration">
      <select data-view-config="" value={value} onChange={(e) => set(e.target.value)}>
        {(configs.includes(value) ? configs : [value, ...configs]).map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>
    </Group>
  );
}

export function ModelViewPM({ app, session, pm }: { app: App; session: DrawingSession; pm: ModelViewState }) {
  const set = (patch: Partial<ModelViewState>) => (Object.assign(pm, patch), app.changed());
  const next = () => {
    if (pm.chosen) set({ step: "view" });
  };
  // The document's configurations come with the first preview (which this asks for).
  const model = pm.step === "view" && pm.chosen ? candidate(pm.chosen, pm.config) : null;
  if (model) session.preview(model, STANDARD[pm.orientation]);
  const info = model ? session.previewInfo(model) : undefined;
  const config = configFor(info, pm.config);
  if (config !== pm.config) queueMicrotask(() => set({ config }));
  return (
    <div className="pm" data-model-view-pm={pm.step}>
      <Head
        icon="modelView"
        title="Model View"
        okTip={pm.step === "model" ? "Next" : "OK"}
        ok={pm.step === "model" ? (pm.chosen ? next : undefined) : () => session.closePM()}
        cancel={() => session.closePM()}
        extra={
          <>
            <button title="Previous" data-model-back="" disabled={pm.step === "model"} onClick={() => set({ step: "model" })}>
              ←
            </button>
            <button title="Next" data-model-next="" disabled={pm.step === "view" || !pm.chosen} onClick={next}>
              →
            </button>
          </>
        }
      />
      {pm.step === "model" ? (
        <>
          <Group title="Message">
            <div className="pm-message">Select a part or assembly from which to create a view, then click Next.</div>
          </Group>
          <Group title="Part/Assembly to Insert">
            <ModelFiles app={app} files={pm.files} chosen={pm.chosen} choose={(f) => set({ chosen: f, config: "Default" })} open={next} />
          </Group>
          <Group title="Options">
            <label className="pm-check">
              <input type="checkbox" data-model-start="" checked={app.opt("drawings.startModelView") !== false} onChange={(e) => (app.setOpt("drawings.startModelView", e.target.checked), app.changed())} /> Start command when creating new drawing
            </label>
            <label className="pm-check">
              <input type="checkbox" data-auto-project="" checked={pm.autoProject} onChange={(e) => (app.setOpt("drawings.autoProject", e.target.checked), set({ autoProject: e.target.checked }))} /> Auto-start projected view
            </label>
          </Group>
        </>
      ) : (
        <>
          <Group title="Message">
            <div className="pm-message">Set the view's orientation and options, then click on the sheet to place {fileName(pm.chosen!)}.</div>
          </Group>
          <ConfigGroup configs={info?.configs ?? []} value={pm.config} set={(c) => set({ config: c })} />
          <OrientationGroup value={pm.orientation} set={(o) => set({ orientation: o })}>
            <label className="pm-check muted" title="Planned">
              <input type="checkbox" disabled /> Create multiple views
            </label>
          </OrientationGroup>
          <StyleGroup style={pm.style} set={(s) => set({ style: s })} />
          <Group title="Scale">
            <label className="pm-check">
              <input type="radio" name="scale" data-scale-mode="sheet" checked={!pm.scale} onChange={() => set({ scale: null })} /> Use sheet scale
            </label>
            <label className="pm-check">
              <input type="radio" name="scale" data-scale-mode="custom" checked={!!pm.scale} onChange={() => set({ scale: [...session.sheet().scale] })} /> Use custom scale
            </label>
            {pm.scale && <CustomScale value={pm.scale} set={(s) => set({ scale: s })} />}
          </Group>
          <TangentGroup value={pm.tangent} set={(t) => set({ tangent: t })} />
        </>
      )}
    </div>
  );
}

export function ProjectedViewPM({ session, pm }: { session: DrawingSession; pm: ProjectedState }) {
  const parent = pm.parent ? session.view(pm.parent) : undefined;
  return (
    <div className="pm" data-projected-pm={parent?.name ?? ""}>
      <Head icon="projectedView" title="Projected View" ok={() => session.closePM()} cancel={() => session.closePM()} />
      <Group title="Message">
        <div className="pm-message">{parent ? `Move the pointer to a side of ${parent.name} and click to place the view projected there; over a corner it is an isometric view. OK or Esc ends.` : "Select a drawing view from which to project."}</div>
      </Group>
      {pm.placed.length > 0 && (
        <Group title="Views placed">
          {pm.placed.map((id) => (
            <div key={id} className="pm-item">
              <Icon name="drawingView" size={14} /> {session.view(id)?.name}
            </div>
          ))}
        </Group>
      )}
    </div>
  );
}

export function DrawingViewPM({ session, view }: { session: DrawingSession; view: DrawingView }) {
  const sheet = session.sheetOf(view.id) ?? session.sheet();
  const how = session.styleOf(view);
  const m = session.modelOfView(view);
  const info = m && session.models[m.id];
  const projected = view.type === "projected";
  const dir = session.dirOf(view);
  const set = (patch: Parameters<DrawingSession["setView"]>[1], label?: string) => session.setView([view.id], patch, label);
  const close = () => {
    session.viewPMClosed = true;
    session.select([]);
  };
  const mode = view.scale ? "custom" : projected && !view.sheetScale ? "parent" : "sheet";
  return (
    <div className="pm" data-view-pm={view.name} key={view.id}>
      <Head icon="drawingView" title={view.name} ok={close} cancel={close} />
      {info?.outdated && (
        <Group title="Message">
          <div className="pm-message">The model changed after this view was computed. Rebuild (Ctrl+B) updates it.</div>
        </Group>
      )}
      {!projected && <ConfigGroup configs={info?.configs ?? []} value={m?.config ?? "Default"} set={(config) => set({ config }, "Reference Configuration")} />}
      {projected ? (
        <Group title="Orientation">
          <div className="muted">
            {dir && orientationOf(dir) ? `${ORIENTATION_LABEL[orientationOf(dir)!]}, projected` : "Projected"} from {session.view(view.parent)?.name}
          </div>
        </Group>
      ) : (
        <OrientationGroup value={view.orientation} set={(orientation) => set({ orientation }, "Orientation")} />
      )}
      <StyleGroup style={how.style} disabled={projected && !view.style} set={(style) => set({ style }, "Display Style")}>
        {projected && (
          <label className="pm-check">
            <input type="checkbox" data-parent-style="" checked={!view.style} onChange={(e) => set({ style: e.target.checked ? undefined : how.style }, "Display Style")} /> Use parent style
          </label>
        )}
      </StyleGroup>
      <Group title="Scale">
        {projected && (
          <label className="pm-check">
            <input type="radio" name="vscale" data-scale-mode="parent" checked={mode === "parent"} onChange={() => set({ scale: undefined, sheetScale: undefined }, "Scale")} /> Use parent scale
          </label>
        )}
        <label className="pm-check">
          <input type="radio" name="vscale" data-scale-mode="sheet" checked={mode === "sheet"} onChange={() => set({ scale: undefined, sheetScale: projected ? true : undefined }, "Scale")} /> Use sheet scale
        </label>
        <label className="pm-check">
          <input type="radio" name="vscale" data-scale-mode="custom" checked={mode === "custom"} onChange={() => set({ scale: [...scaleOf(sheet, view)] as [number, number], sheetScale: undefined }, "Scale")} /> Use custom scale
        </label>
        {view.scale && <CustomScale value={view.scale} set={(scale) => set({ scale }, "Scale")} />}
      </Group>
      <TangentGroup value={how.tangent} set={(tangent) => set({ tangent }, "Tangent Edge")} />
    </div>
  );
}

/** The left pane while the drawing has a PropertyManager to show, or null (its tree). */
export function drawingPM(app: App, session: DrawingSession, standard3: ReactNode): ReactNode {
  const pm = session.pm;
  if (pm?.kind === "standard3") return standard3;
  if (pm?.kind === "modelView") return <ModelViewPM app={app} session={session} pm={pm} />;
  if (pm?.kind === "projected") return <ProjectedViewPM session={session} pm={pm} />;
  const v = session.viewPM;
  return v ? <DrawingViewPM key={v.id} session={session} view={v} /> : null;
}
