/**
 * Fillet, Chamfer and Shell PropertyManagers: the type buttons at the top, then a selection
 * box per set of edges or faces. Click a box to make it active and pick in the graphics
 * area; click a row to edit its own value, Delete removes it.
 */
import type { ReactNode } from "react";
import type { App } from "../app/app";
import {
  boxes,
  activeBox,
  filletMode,
  moveControlPoint,
  ownRadii,
  radiiOf,
  removeItem,
  setChamferMode,
  setControlPoints,
  setFilletMode,
  type ChamferMode,
  type DressupPM,
  type FilletMode,
} from "../app/dressup";
import type { ChamferFeature, EdgeSig, FaceSig, FilletFeature } from "../core/types";
import { formatLength, UNIT_INFO } from "../core/units";
import { Icon } from "./icons";
import { Group, IntField, NumField } from "./pmWidgets";

const positive = (v: number) => Math.max(1e-4, v);

function TypeButtons<T extends string>({ value, options, onChange }: { value: T; options: { id: T; label: string; icon: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="pm-row seg pm-types">
      {options.map((o) => (
        <button key={o.id} className={`tbtn ${value === o.id ? "on" : ""}`} title={o.label} data-type={o.id} onClick={() => onChange(o.id)}>
          <Icon name={o.icon} size={20} />
        </button>
      ))}
    </div>
  );
}

/** A method or profile list: what is not there yet is shown greyed. */
function Choice({ label, value, options, onChange }: { label: string; value: string; options: [string, string, boolean?][]; onChange?: (v: string) => void }) {
  return (
    <label className="numfield" title={label}>
      <span className="nf-label">{label}</span>
      <select value={value} data-choice={label} onChange={(e) => onChange?.(e.target.value)}>
        {options.map(([id, text, todo]) => (
          <option key={id} value={id} disabled={todo} title={todo ? "Not yet implemented" : undefined}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

const PROFILES: [string, string, boolean?][] = [["circular", "Circular"], ["conicRho", "Conic Rho", true], ["conicRadius", "Conic Radius", true], ["curvature", "Curvature Continuous", true]];
const FilletMethod = ({ face }: { face?: boolean }) => (
  <>
    <Choice label="Fillet Method" value="symmetric" options={[["symmetric", "Symmetric"], ...(face ? ([["chord", "Chord Width", true]] as [string, string, boolean][]) : []), ["asymmetric", "Asymmetric", true], ...(face ? ([["hold", "Hold Line", true]] as [string, string, boolean][]) : [])]} />
    <Choice label="Profile" value="circular" options={PROFILES} />
  </>
);

interface Row {
  label: ReactNode;
  /** Shown at the end of the row: the row's own value. */
  value?: string;
}

/** One selection box: its rows, the current one highlighted. */
function SetBox({ app, pm, field, icon, rows }: { app: App; pm: DressupPM; field: string; icon: string; rows: Row[] }) {
  const box = boxes(pm).find((b) => b.field === field)!;
  const active = activeBox(pm, app.pmField).field === field;
  return (
    <div className="sel-row">
      <Icon name={icon} size={18} />
      <div className={`sel-box ${active ? "active" : ""}`} title={box.label} data-box={field} onClick={() => (active ? undefined : app.pickRow(field, ""))}>
        {rows.length ? null : <span className="muted">{box.label}</span>}
        {rows.map((r, i) => {
          const current = active && app.pmRow.split(".")[0] === String(i);
          return (
            <div
              key={i}
              className={`sel-item ${current ? "current" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                app.pickRow(field, String(i));
              }}
            >
              <span>{r.label}</span>
              {r.value && <span className="muted">{r.value}</span>}
              <button
                title="Delete"
                onClick={(e) => {
                  e.stopPropagation();
                  removeItem(pm, field, i);
                  app.pickRow(field, "");
                  app.dressupChanged();
                }}
              >
                ✕
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function dressupPM(app: App, pm: DressupPM): { title: string; icon: string; body: ReactNode } {
  if (pm.kind === "fillet") return { title: "Fillet", icon: "fillet", body: <FilletBody app={app} pm={pm} /> };
  if (pm.kind === "chamfer") return { title: "Chamfer", icon: "chamfer", body: <ChamferBody app={app} pm={pm} /> };
  return { title: "Shell", icon: "shell", body: <ShellBody app={app} pm={pm} /> };
}

/** Changes the feature: the preview follows. */
const editor = (app: App) => (change: () => void) => {
  change();
  app.schedulePreview();
  app.changed();
};

const length = (app: App, v: number) => `${formatLength(v, app.doc.units)}${UNIT_INFO[app.doc.units].length}`;
const label = (app: App, id: string, kind: "Edge" | "Face", sig: EdgeSig | FaceSig, i: number) => (app.isMissingRef(id, sig) ? <b>Missing</b> : `${kind}<${i + 1}>`);
const faceRows = (app: App, id: string, list: FaceSig[] | undefined): Row[] => (list ?? []).map((s, i) => ({ label: label(app, id, "Face", s, i) }));

/** Tangent faces and edges always follow the picked ones. */
const TangentPropagation = () => (
  <label className="chk" title="Edges and faces tangent to the selected ones are always included">
    <input type="checkbox" checked readOnly /> Tangent propagation
  </label>
);

// ------------------------------------------------------------ fillet

const FILLET_TYPES: { id: FilletMode; label: string; icon: string }[] = [
  { id: "constant", label: "Constant Size Fillet", icon: "filletConstant" },
  { id: "variable", label: "Variable Size Fillet", icon: "filletVariable" },
  { id: "face", label: "Face Fillet", icon: "filletFace" },
  { id: "fullRound", label: "Full Round Fillet", icon: "filletFullRound" },
];

function FilletBody({ app, pm }: { app: App; pm: Extract<DressupPM, { kind: "fillet" }> }) {
  const f = pm.feature;
  const mode = filletMode(f);
  const set = editor(app);
  const multi = !!f.radii;
  const row = Number(app.pmRow);
  const own = multi && app.pmRow !== "" && row < f.edges.length + f.faces.length ? row : null;
  const items: Row[] = [
    ...f.edges.map((s, i) => ({ label: label(app, f.id, "Edge", s, i), value: multi ? length(app, f.radii![i] ?? f.radius) : undefined })),
    ...f.faces.map((s, i) => ({ label: label(app, f.id, "Face", s, i), value: multi ? length(app, f.radii![f.edges.length + i] ?? f.radius) : undefined })),
  ];
  return (
    <>
      <Group title="Fillet Type">
        <TypeButtons
          value={mode}
          options={FILLET_TYPES}
          onChange={(m) => {
            setFilletMode(f, m);
            app.pickRow(boxes(pm)[0].field, "");
            app.dressupChanged();
          }}
        />
      </Group>
      <Group title="Items To Fillet">
        {mode === "face" && (
          <>
            <SetBox app={app} pm={pm} field="set1" icon="faceSet1" rows={faceRows(app, f.id, f.set1)} />
            <SetBox app={app} pm={pm} field="set2" icon="faceSet2" rows={faceRows(app, f.id, f.set2)} />
          </>
        )}
        {mode === "fullRound" && (
          <>
            <SetBox app={app} pm={pm} field="set1" icon="faceSet1" rows={faceRows(app, f.id, f.set1)} />
            <SetBox app={app} pm={pm} field="center" icon="faceSetCenter" rows={faceRows(app, f.id, f.center)} />
            <SetBox app={app} pm={pm} field="set2" icon="faceSet2" rows={faceRows(app, f.id, f.set2)} />
          </>
        )}
        {(mode === "constant" || mode === "variable") && <SetBox app={app} pm={pm} field="items" icon="filletConstant" rows={items} />}
        <TangentPropagation />
      </Group>
      {mode === "constant" && (
        <Group title="Fillet Parameters">
          <NumField label="Radius" value={own !== null ? (f.radii![own] ?? f.radius) : f.radius} app={app} onChange={(v) => set(() => (own !== null ? (f.radii![own] = positive(v)) : (f.radius = positive(v))))} />
          <label className="chk">
            <input
              type="checkbox"
              checked={multi}
              data-multi-radius
              onChange={(e) =>
                set(() => {
                  if (e.target.checked) f.radii = items.map(() => f.radius);
                  else delete f.radii;
                })
              }
            />{" "}
            Multiple radius fillet
          </label>
          <FilletMethod />
          {multi && <div className="muted small">{own !== null ? "Radius of the selected item." : "Select an item in the list to set its radius. New items start with the radius above."}</div>}
        </Group>
      )}
      {mode === "face" && (
        <Group title="Fillet Parameters">
          <NumField label="Radius" value={f.radius} app={app} onChange={(v) => set(() => (f.radius = positive(v)))} />
          <FilletMethod face />
        </Group>
      )}
      {mode === "variable" && <VariableRadii app={app} f={f} />}
      {(mode === "constant" || mode === "variable") && (
        <Group title="Setback Parameters" collapsed>
          <div className="muted small">Setback fillets (not yet implemented)</div>
          <NumField label="Distance" value={0} app={app} onChange={() => {}} disabled />
        </Group>
      )}
    </>
  );
}

/** Variable Radius Parameters: every radius of every edge, the current one editable. */
function VariableRadii({ app, f }: { app: App; f: FilletFeature }) {
  const set = editor(app);
  const [e, key] = app.pmRow.split(".");
  const edge = app.pmRow === "" ? null : Number(e);
  const current = edge !== null && edge < f.edges.length ? edge : f.edges.length === 1 ? 0 : null;
  const rows = f.edges.flatMap((_, i) => {
    const r = radiiOf(f, i);
    const name = f.edges.length > 1 ? `Edge<${i + 1}> ` : "";
    return [
      { id: `${i}.start`, text: `${name}V1, R = ${length(app, r.start)}` },
      ...(r.points ?? []).map(([t, v], k) => ({ id: `${i}.p${k}`, text: `${name}P${k + 1}, ${+(t * 100).toFixed(1)}%, R = ${length(app, v)}` })),
      { id: `${i}.end`, text: `${name}V2, R = ${length(app, r.end)}` },
    ];
  });
  const at = current === null ? null : radiiOf(f, current);
  const point = key?.startsWith("p") ? Number(key.slice(1)) : null;
  const ends = key === "start" || key === "end" ? key : null;
  const p = point !== null ? at?.points?.[point] : undefined;
  const value = p ? p[1] : ends && at ? at[ends] : null;
  /** One edge with only end radii is the whole feature: those stay its two dimensions. */
  const change = (v: number) =>
    set(() => {
      if (current === null) return;
      if (ends && f.edges.length === 1 && !f.variable?.[current]) {
        if (ends === "start") f.radius = v;
        else f.radius2 = v;
        return;
      }
      const r = ownRadii(f, current);
      if (p) r.points![point!][1] = v;
      else if (ends) r[ends] = v;
    });
  return (
    <Group title="Variable Radius Parameters">
      <div className="muted small">Attached Radii</div>
      <div className="sel-box" data-box="radii">
        {rows.map((r) => (
          <div key={r.id} className={`sel-item ${app.pmRow === r.id ? "current" : ""}`} data-radius={r.id} onClick={() => app.pickRow("items", r.id)}>
            <span>{r.text}</span>
          </div>
        ))}
        {!rows.length && <span className="muted">Select edges, then a radius here to change it</span>}
      </div>
      {value !== null ? (
        <NumField label="Radius" value={value} app={app} onChange={(v) => change(positive(v))} />
      ) : (
        <>
          <NumField label="Start radius" value={f.radius} app={app} onChange={(v) => set(() => (f.radius = positive(v)))} />
          <NumField label="End radius" value={f.radius2 ?? f.radius} app={app} onChange={(v) => set(() => (f.radius2 = positive(v)))} />
        </>
      )}
      {p && current !== null && <PercentField label="Location" value={p[0] * 100} onChange={(v) => set(() => moveControlPoint(ownRadii(f, current), point!, v / 100))} />}
      <div className="pm-row">
        <button
          className="btn"
          title="Applies the radius to every point of every edge"
          onClick={() =>
            set(() => {
              const v = value ?? f.radius;
              f.radius = f.radius2 = v;
              f.variable?.forEach((r) => r && ((r.start = r.end = v), r.points?.forEach((q) => (q[1] = v))));
            })
          }
        >
          Set All
        </button>
      </div>
      {current !== null && at && (
        <IntField
          label="Number of Instances"
          min={0}
          max={20}
          value={at.points?.length ?? 0}
          onChange={(n) => {
            const r = ownRadii(f, current);
            setControlPoints(r, n);
            app.pmRow = `${current}.start`;
            set(() => {});
          }}
        />
      )}
      <FilletMethod />
      <label className="chk disabled" title="Not yet implemented">
        <input type="radio" checked disabled readOnly /> Smooth transition
      </label>
      <label className="chk disabled" title="Not yet implemented">
        <input type="radio" disabled /> Straight transition
      </label>
    </Group>
  );
}

function PercentField({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return <IntField label={`${label} (%)`} min={0} max={100} step={5} decimals value={+value.toFixed(2)} onChange={onChange} />;
}

// ------------------------------------------------------------ chamfer

type ShownChamfer = Exclude<ChamferMode, "equal">;
const CHAMFER_TYPES: { id: ShownChamfer; label: string; icon: string }[] = [
  { id: "angleDistance", label: "Angle Distance", icon: "chamferAngle" },
  { id: "distanceDistance", label: "Distance Distance", icon: "chamferDistance" },
  { id: "vertex", label: "Vertex", icon: "chamferVertex" },
  { id: "offsetFace", label: "Offset Face", icon: "chamferOffset" },
  { id: "faceFace", label: "Face Face", icon: "chamferFace" },
];

function ChamferBody({ app, pm }: { app: App; pm: Extract<DressupPM, { kind: "chamfer" }> }) {
  const f = pm.feature;
  const set = editor(app);
  const mode = f.chamferType ?? "equal";
  const shown: ShownChamfer = mode === "equal" ? "distanceDistance" : mode;
  return (
    <>
      <Group title="Chamfer Type">
        <TypeButtons
          value={shown}
          options={CHAMFER_TYPES}
          onChange={(m) => {
            setChamferMode(f, m === "distanceDistance" ? "equal" : m);
            app.pickRow(boxes(pm)[0].field, "");
            app.dressupChanged();
          }}
        />
      </Group>
      <Group title="Items To Chamfer">
        {mode === "vertex" ? (
          <SetBox app={app} pm={pm} field="vertex" icon="chamferVertex" rows={f.vertex ? [{ label: app.isMissingRef(f.id, { p: f.vertex.p }) ? <b>Missing</b> : "Vertex<1>" }] : []} />
        ) : mode === "faceFace" ? (
          <>
            <SetBox app={app} pm={pm} field="set1" icon="faceSet1" rows={faceRows(app, f.id, f.set1)} />
            <SetBox app={app} pm={pm} field="set2" icon="faceSet2" rows={faceRows(app, f.id, f.set2)} />
          </>
        ) : (
          <SetBox app={app} pm={pm} field="items" icon="chamferDistance" rows={f.edges.map((s, i) => ({ label: label(app, f.id, "Edge", s, i) }))} />
        )}
        {mode !== "vertex" && <TangentPropagation />}
      </Group>
      <Group title="Chamfer Parameters">
        <ChamferSizes app={app} f={f} mode={mode} set={set} />
      </Group>
    </>
  );
}

function ChamferSizes({ app, f, mode, set }: { app: App; f: ChamferFeature; mode: ChamferMode; set: (change: () => void) => void }) {
  const distance = (text: string) => <NumField label={text} value={f.distance} app={app} onChange={(v) => set(() => (f.distance = positive(v)))} />;
  const second = <NumField label="Distance 2" value={f.distance2 ?? f.distance} app={app} onChange={(v) => set(() => (f.distance2 = positive(v)))} />;
  const method = (symmetric: boolean, change?: (symmetric: boolean) => void, face?: boolean) => (
    <Choice
      label="Chamfer Method"
      value={symmetric ? "symmetric" : "asymmetric"}
      options={[["symmetric", "Symmetric"], ["asymmetric", "Asymmetric", !change], ...(face ? ([["chord", "Chord Width", true], ["hold", "Hold Line", true]] as [string, string, boolean][]) : [])]}
      onChange={(v) => set(() => change?.(v === "symmetric"))}
    />
  );
  const equal = (checked: boolean, change: (on: boolean) => void) => (
    <label className="chk">
      <input type="checkbox" checked={checked} data-equal onChange={(e) => set(() => change(e.target.checked))} /> Equal distance
    </label>
  );
  const flip = (
    <label className="chk">
      <input type="checkbox" checked={!!f.flip} onChange={(e) => set(() => (f.flip = e.target.checked))} /> Flip direction
    </label>
  );
  switch (mode) {
    case "angleDistance":
      return (
        <>
          {distance("Distance")}
          <NumField label="Angle" angle value={f.angle ?? Math.PI / 4} app={app} onChange={(v) => set(() => (f.angle = Math.max(0.01, Math.min(Math.PI / 2 - 0.01, v))))} />
          {flip}
        </>
      );
    case "equal":
    case "distanceDistance":
      return (
        <>
          {method(mode === "equal", (on) => setChamferMode(f, on ? "equal" : "distanceDistance"))}
          {distance(mode === "equal" ? "Distance" : "Distance 1")}
          {mode === "distanceDistance" && second}
          {mode === "distanceDistance" && flip}
        </>
      );
    case "offsetFace":
      return (
        <>
          {method(true, undefined)}
          {distance("Offset Distance")}
        </>
      );
    case "faceFace": {
      const same = f.distance2 === undefined;
      return (
        <>
          {method(same, (on) => (on ? delete f.distance2 : (f.distance2 = f.distance)), true)}
          {distance(same ? "Distance" : "Distance 1")}
          {!same && second}
        </>
      );
    }
    case "vertex": {
      const same = f.distance2 === undefined && f.distance3 === undefined;
      return (
        <>
          {equal(same, (on) => {
            if (on) delete f.distance2, delete f.distance3;
            else f.distance2 = f.distance3 = f.distance;
          })}
          {distance(same ? "Distance" : "Distance 1")}
          {!same && second}
          {!same && <NumField label="Distance 3" value={f.distance3 ?? f.distance} app={app} onChange={(v) => set(() => (f.distance3 = positive(v)))} />}
        </>
      );
    }
  }
}

// ------------------------------------------------------------ shell

function ShellBody({ app, pm }: { app: App; pm: Extract<DressupPM, { kind: "shell" }> }) {
  const f = pm.feature;
  const set = editor(app);
  const list = f.thicknesses ?? [];
  const current = activeBox(pm, app.pmField).field === "thicknesses" && app.pmRow !== "" ? list[Number(app.pmRow)] : undefined;
  return (
    <>
      <Group title="Parameters">
        <NumField label="Thickness" value={f.thickness} app={app} onChange={(v) => set(() => (f.thickness = Math.max(1e-3, v)))} />
        <SetBox app={app} pm={pm} field="faces" icon="shell" rows={faceRows(app, f.id, f.faces)} />
        <label className="chk">
          <input type="checkbox" checked={f.outward} onChange={(e) => set(() => (f.outward = e.target.checked))} /> Shell outward
        </label>
      </Group>
      <Group title="Multi-thickness Settings">
        <NumField label="Thickness(es)" value={current?.thickness ?? f.thickness} app={app} disabled={!current} onChange={(v) => set(() => current && (current.thickness = Math.max(1e-3, v)))} />
        <SetBox app={app} pm={pm} field="thicknesses" icon="shellThick" rows={list.map((t, i) => ({ label: label(app, f.id, "Face", t.face, i), value: length(app, t.thickness) }))} />
      </Group>
    </>
  );
}
