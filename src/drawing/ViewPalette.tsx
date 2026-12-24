/**
 * The View Palette (OVERHAUL_PLAN H2b, Task Pane): the standard views of a part or assembly
 * as pictures to drag onto the sheet. Make Drawing from Part/Assembly fills it. The pictures
 * are the views' own hidden-line removal, computed one after another and kept by the
 * engine, so a dropped view appears at once.
 */
import { useEffect, useRef } from "react";
import type { App } from "../app/app";
import { invoke } from "../native/tauri";
import { Icon } from "../ui/icons";
import { viewPrims } from "./display";
import { candidate, configFor, defaults, ORIENTATION_LABEL, PALETTE_VIEWS, place } from "./insert";
import { sizeOf } from "./layout";
import { STANDARD } from "./orient";
import type { DrawingSession } from "./session";
import type { DrawingView, Orientation, Sheet, ViewGeometry } from "./types";

const W = 104;
const H = 76;
const fileName = (p: string) => p.replace(/\\/g, "/").split("/").pop()!;

/** Points the palette at a document (its pictures follow). */
export function showInPalette(s: DrawingSession, file: string, config = "Default") {
  s.palette = { file: file.replace(/\\/g, "/"), config, autoProject: s.palette?.autoProject ?? s.app.opt("drawings.autoProject") !== false };
  s.app.changed();
}

function Thumb({ session, orientation, file, config, g }: { session: DrawingSession; orientation: Orientation; file: string; config: string; g?: ViewGeometry }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current!;
    const dpr = window.devicePixelRatio || 1;
    el.width = W * dpr;
    el.height = H * dpr;
    const c = el.getContext("2d");
    if (!c || !g?.bounds) return;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const [w, h] = sizeOf(g.bounds);
    const k = Math.min((W - 12) / Math.max(w, 1e-9), (H - 12) / Math.max(h, 1e-9));
    const sheet: Sheet = { id: "$", name: "", size: { name: "", width: W, height: H }, scale: [k, 1], projection: "first", views: [] };
    const view: DrawingView = { id: "$", name: "", type: "model", model: "$", orientation, at: [W / 2, H / 2] };
    const prims: Parameters<typeof viewPrims>[4] = [];
    viewPrims(sheet, view, g, defaults(session), prims);
    c.strokeStyle = "#000";
    for (const p of prims) {
      if (p.k === "text") continue;
      c.lineWidth = p.pen === "visible" ? 1 : 0.5;
      c.setLineDash(p.pen === "hidden" ? [3, 2] : []);
      c.beginPath();
      if (p.k === "line") (c.moveTo(p.a[0], H - p.a[1]), c.lineTo(p.b[0], H - p.b[1]));
      else if (p.k === "arc") c.arc(p.c[0], H - p.c[1], p.r, -p.a0, -p.a1, true);
      else for (let i = 0; i + 1 < p.pts.length; i += 2) (i ? c.lineTo : c.moveTo).call(c, p.pts[i], H - p.pts[i + 1]);
      c.stroke();
    }
  }, [g, orientation, session]);
  // The picture keeps the pointer while it is dragged; the sheet says where it is.
  const move = (e: React.PointerEvent) => {
    if (!session.dragging) return;
    session.pointer = session.sheetPoint?.(e.clientX, e.clientY) ?? null;
    session.app.changed();
  };
  const stop = (drop: boolean) => {
    if (!session.dragging) return;
    if (drop && session.pointer) place(session);
    session.dragging = null;
    if (!session.pm) session.pointer = null;
    session.app.changed();
  };
  return (
    <div
      className="vp-view"
      data-palette-view={orientation}
      data-ready={g ? (g.error ? "error" : "1") : ""}
      title={g?.error ?? `Drag *${ORIENTATION_LABEL[orientation]} onto the sheet`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // A synthetic pointer cannot be captured.
        }
        session.pm = null;
        session.dragging = { file, config, orientation };
        session.app.changed();
      }}
      onPointerMove={move}
      onPointerUp={() => stop(true)}
      onPointerCancel={() => stop(false)}
    >
      <canvas ref={canvas} style={{ width: W, height: H }} />
      <span>*{ORIENTATION_LABEL[orientation]}</span>
    </div>
  );
}

export function ViewPalette({ app, session }: { app: App; session: DrawingSession }) {
  // Automatically populate View Palette with views: with the drawing's first document.
  const files = session.modelFiles();
  useEffect(() => {
    if (!session.palette && files.length && app.opt("drawings.viewPalette") !== false) showInPalette(session, files[0]);
  });
  const p = session.palette;
  const info = p ? session.previewInfo(candidate(p.file, p.config)) : undefined;
  const config = p ? configFor(info, p.config) : "Default";
  useEffect(() => {
    if (p && config !== p.config) (p.config = config), app.changed();
  });
  const browse = async () => {
    try {
      const path = await invoke<string | null>("app_pick_file", { save: false, kinds: ["part", "assembly"], name: null });
      if (path) showInPalette(session, path);
    } catch (e) {
      app.flash(String((e as Error).message ?? e), "error");
    }
  };
  const list = [...new Set([...(p ? [p.file] : []), ...files])];
  return (
    <div className="view-palette" data-view-palette={p ? fileName(p.file) : ""}>
      <div className="tp-title">View Palette</div>
      <div className="vp-bar">
        <select data-palette-file="" value={p?.file ?? ""} onChange={(e) => showInPalette(session, e.target.value)}>
          {!p && <option value="">Select a part or assembly</option>}
          {list.map((f) => (
            <option key={f} value={f}>
              {fileName(f)}
            </option>
          ))}
        </select>
        <button title="Browse to select a part or assembly" data-palette-browse="" onClick={() => void browse()}>
          <Icon name="open" size={16} />
        </button>
        <button title="Refresh" data-palette-refresh="" disabled={!p} onClick={() => void session.refresh()}>
          <Icon name="rebuild" size={16} />
        </button>
      </div>
      {p && (info?.configs?.length ?? 0) > 1 && (
        <label>
          Configuration:{" "}
          <select data-palette-config="" value={p.config} onChange={(e) => showInPalette(session, p.file, e.target.value)}>
            {info!.configs!.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      )}
      <label className="pm-check">
        <input
          type="checkbox"
          data-palette-auto=""
          disabled={!p}
          checked={p?.autoProject ?? true}
          onChange={(e) => {
            p!.autoProject = e.target.checked;
            app.setOpt("drawings.autoProject", e.target.checked);
            app.changed();
          }}
        />{" "}
        Auto-start projected view
      </label>
      <label className="pm-check muted" title="Planned">
        <input type="checkbox" disabled /> Import Annotations
      </label>
      {p ? (
        <>
          <div className="pm-message">Drag views to the drawing sheet.</div>
          <div className="vp-views">
            {PALETTE_VIEWS.map((o) => (
              <Thumb key={o} session={session} orientation={o} file={p.file} config={p.config} g={session.preview(candidate(p.file, p.config), STANDARD[o])} />
            ))}
          </div>
        </>
      ) : (
        <div className="muted">Browse for a part or assembly to see its views.</div>
      )}
    </div>
  );
}
