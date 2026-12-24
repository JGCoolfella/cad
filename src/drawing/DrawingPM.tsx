/**
 * The drawing's PropertyManager and dialogs (OVERHAUL_PLAN H2a):
 *
 * - Standard 3 View: Part/Assembly to Insert, the open documents (the one the drawing was
 *   started from) and Browse…; OK inserts the front view and its two projected views.
 *   (Model View, Projected View and Drawing View: `ViewPM.tsx`.)
 * - Sheet Format/Size (a new drawing or sheet) and Sheet Properties (the active sheet): a standard
 *   sheet size or a custom one, whether the sheet format (border and title block) is shown;
 *   Sheet Properties also has the sheet's name, scale and type of projection.
 */
import { useState } from "react";
import type { App } from "../app/app";
import { Group } from "../ui/pmWidgets";
import { Dialog } from "../ui/Dialogs";
import { SCALES, SHEET_SIZES, defaultSheet, projectionOf, scaleLabel } from "./sheets";
import { DrawingSession, newDrawing } from "./session";
import type { Projection, SheetSize } from "./types";
import { Head, ModelFiles } from "./ViewPM";
import { showInPalette } from "./ViewPalette";

/** What the Sheet Format/Size dialog is for. */
export interface SheetDialogState {
  mode: "new" | "props" | "add";
  /** A new drawing of this part or assembly (Make Drawing from Part/Assembly). */
  make?: string;
  /** A new drawing: the document offered in Model View's open documents. */
  offer?: string;
}

export function Standard3ViewPM({ app, session }: { app: App; session: DrawingSession }) {
  const pm = session.pm;
  if (pm?.kind !== "standard3") return null;
  const set = (f: () => void) => (f(), app.changed());
  const ok = async () => {
    if (!pm.chosen || pm.busy) return;
    set(() => (pm.busy = true));
    const done = await session.standard3View(pm.chosen);
    pm.busy = false;
    if (done) session.pm = null;
    app.changed();
  };
  return (
    <div className="pm" data-std3-pm="">
      <Head icon="standard3View" title="Standard 3 View" ok={pm.chosen && !pm.busy ? () => void ok() : undefined} cancel={() => session.closePM()} />
      <Group title="Message">
        <div className="pm-message">Select a part or assembly to make its front view and the two views projected from it, or Browse for one.</div>
      </Group>
      <Group title="Part/Assembly to Insert">
        <ModelFiles app={app} files={pm.files} chosen={pm.chosen} choose={(f) => set(() => (pm.chosen = f))} open={() => void ok()} />
        {pm.busy && <div className="muted">Computing views…</div>}
      </Group>
    </div>
  );
}

/** The sizes the dialog lists: the standard's own first (Only show standard formats). */
function listed(standard: string, onlyStandard: boolean): SheetSize[] {
  const ansi = standard === "ANSI";
  const mine = SHEET_SIZES.filter((s) => s.name.includes(ansi ? "ANSI" : "ISO"));
  return onlyStandard ? mine : [...mine, ...SHEET_SIZES.filter((s) => !mine.includes(s))];
}

export function SheetFormatDialog({ app, state, onClose }: { app: App; state: SheetDialogState; onClose: () => void }) {
  const standard = String(app.drw?.doc.props?.["drafting.standard"] ?? app.docProp("drafting.standard") ?? "ISO");
  const current = state.mode !== "new" ? app.drw?.sheet() : undefined;
  const d = defaultSheet(standard);
  const start = current?.size ?? d.size;
  const [onlyStandard, setOnlyStandard] = useState(true);
  const sizes = listed(standard, onlyStandard);
  const known = SHEET_SIZES.find((s) => s.name === start.name);
  const [custom, setCustom] = useState(!known);
  const [size, setSize] = useState(known?.name ?? d.size.name);
  const [width, setWidth] = useState(start.width);
  const [height, setHeight] = useState(start.height);
  const [showFormat, setShowFormat] = useState(current ? !!current.format : true);
  const [name, setName] = useState(state.mode === "add" ? app.drw!.nextSheetName() : (current?.name ?? "Sheet1"));
  const [scale, setScale] = useState<[number, number]>(current?.scale ?? [1, 1]);
  const [projection, setProjection] = useState<Projection>(current?.projection ?? projectionOf(standard));
  const chosen = (): SheetSize => (custom ? { name: "Custom", width, height } : SHEET_SIZES.find((s) => s.name === size) ?? d.size);
  const ok = () => {
    const sz = chosen();
    if (!(sz.width > 0 && sz.height > 0)) return app.flash("The sheet needs a width and a height.", "error");
    const format = showFormat ? (standard === "ANSI" ? "ansi" : "iso") : null;
    onClose();
    if (state.mode === "props") {
      const s = app.drw!;
      s.setSheet({ name: name.trim() || s.sheet().name, size: sz, scale, projection, format: format ?? undefined });
      return;
    }
    if (state.mode === "add") {
      app.drw!.addSheet({ name: name.trim() || app.drw!.nextSheetName(), size: sz, scale, projection, format: format ?? undefined });
      return;
    }
    const n = (parseInt((app.drw?.name ?? "").replace(/\D/g, "")) || 0) + 1;
    const doc = newDrawing(n, standard, sz, format);
    const s = new DrawingSession(app, doc, null);
    app.openDrawing(s);
    // Make Drawing fills the View Palette (or inserts Standard 3 View, by the option); New
    // Drawing starts Model View unless its PropertyManager was told not to.
    if (state.make) {
      if (app.opt("drawings.makeDrawing") === "standard3") void s.standard3View(state.make);
      else showInPalette(s, state.make);
    } else if (app.opt("drawings.startModelView") !== false) s.openModelView(state.offer ? [state.offer] : []);
  };
  const title = state.mode === "new" ? "Sheet Format/Size" : "Sheet Properties";
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn primary" data-sheet-ok="" onClick={ok}>
            OK
          </button>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
        </>
      }
    >
      <div className="sheet-dialog" data-sheet-dialog={state.mode}>
        {state.mode !== "new" && (
          <div className="sheet-props">
            <label>
              Name: <input data-sheet-name="" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              Scale:{" "}
              <select data-sheet-scale="" value={scaleLabel(scale)} onChange={(e) => setScale(SCALES.find((s) => scaleLabel(s) === e.target.value) ?? [1, 1])}>
                {(SCALES.some((s) => scaleLabel(s) === scaleLabel(scale)) ? SCALES : [scale, ...SCALES]).map((s) => (
                  <option key={scaleLabel(s)} value={scaleLabel(s)}>
                    {scaleLabel(s)}
                  </option>
                ))}
              </select>
            </label>
            <fieldset>
              <legend>Type of projection</legend>
              <label>
                <input type="radio" name="projection" data-sheet-projection="first" checked={projection === "first"} onChange={() => setProjection("first")} /> First angle
              </label>
              <label>
                <input type="radio" name="projection" data-sheet-projection="third" checked={projection === "third"} onChange={() => setProjection("third")} /> Third angle
              </label>
            </fieldset>
          </div>
        )}
        <label>
          <input type="radio" name="sheet-kind" checked={!custom} onChange={() => setCustom(false)} /> Standard sheet size
        </label>
        <label className="indent">
          <input type="checkbox" checked={onlyStandard} onChange={(e) => setOnlyStandard(e.target.checked)} /> Only show standard formats
        </label>
        <select className="sheet-sizes" size={8} data-sheet-size="" disabled={custom} value={size} onChange={(e) => setSize(e.target.value)}>
          {sizes.map((s) => (
            <option key={s.name} value={s.name}>
              {s.name}
            </option>
          ))}
        </select>
        <div className="muted">{custom ? "" : (() => { const s = chosen(); return `Width: ${s.width}mm  Height: ${s.height}mm`; })()}</div>
        <label className="indent">
          <input type="checkbox" data-sheet-format="" checked={showFormat} onChange={(e) => setShowFormat(e.target.checked)} /> Display sheet format
        </label>
        <label>
          <input type="radio" name="sheet-kind" data-sheet-custom="" checked={custom} onChange={() => setCustom(true)} /> Custom sheet size
        </label>
        <div className="indent sheet-custom">
          <label>
            Width: <input type="number" data-sheet-width="" disabled={!custom} value={width} onChange={(e) => setWidth(Number(e.target.value))} /> mm
          </label>
          <label>
            Height: <input type="number" data-sheet-height="" disabled={!custom} value={height} onChange={(e) => setHeight(Number(e.target.value))} /> mm
          </label>
        </div>
      </div>
    </Dialog>
  );
}
