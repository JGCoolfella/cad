/**
 * The drawing sheet in the graphics area (OVERHAUL_PLAN H2a): the display list
 * (`display.ts`) drawn on a 2D canvas over the 3D graphics area, in both apps (the desktop
 * app's renderer and the browser's draw under it). Lines are drawn as vectors at the
 * current zoom, so the sheet stays sharp at any magnification; dash patterns and line
 * weights are in sheet millimetres.
 *
 * Mouse: a view is selected by clicking inside its box and moved by dragging it (a
 * projected view only along its alignment); the middle button pans, the wheel zooms about
 * the pointer, as in a model's graphics area. Zoom to Fit (F) shows the whole sheet.
 */
import { useEffect, useRef } from "react";
import type { App } from "../app/app";
import { useApp } from "../ui/hooks";
import { PENS, type Prim } from "./display";
import type { DrawingSession } from "./session";

const PAPER = "#ffffff";
const AROUND = "#8c949e";
const INK = "#000000";
const HOVER = "#e07b00";
const SELECTED = "#1f6fd6";

export interface SheetCamera {
  cx: number;
  cy: number;
  zoom: number;
}

/** The camera that shows the whole sheet in a w × h canvas (css pixels), with a margin. */
export function fitCamera(s: DrawingSession, w: number, h: number): SheetCamera {
  const { width, height } = s.sheet().size;
  const zoom = Math.max(1e-3, Math.min(w / (width * 1.08), h / (height * 1.08)));
  return { cx: width / 2, cy: height / 2, zoom };
}

export function SheetView({ app, session }: { app: App; session: DrawingSession }) {
  useApp(app);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useRef({ w: 1, h: 1 });
  const drag = useRef<null | { kind: "pan" | "view"; x: number; y: number; id?: string; moved: boolean; from?: [number, number]; at0?: [number, number] }>(null);

  const cam = (): SheetCamera => session.camera ?? fitCamera(session, size.current.w, size.current.h);
  const toSheet = (x: number, y: number): [number, number] => {
    const c = cam();
    return [c.cx + (x - size.current.w / 2) / c.zoom, c.cy - (y - size.current.h / 2) / c.zoom];
  };

  const draw = () => {
    const el = canvas.current;
    if (!el) return;
    const dpr = window.devicePixelRatio || 1;
    const { w, h } = size.current;
    if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
    }
    const g = el.getContext("2d");
    if (!g) return;
    const c = cam();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = AROUND;
    g.fillRect(0, 0, w, h);
    const X = (x: number) => (x - c.cx) * c.zoom + w / 2;
    const Y = (y: number) => h / 2 - (y - c.cy) * c.zoom;
    const sheet = session.sheet();
    // The paper, with a shadow.
    const [px, py, pw, ph] = [X(0), Y(sheet.size.height), sheet.size.width * c.zoom, sheet.size.height * c.zoom];
    g.fillStyle = "rgba(0,0,0,0.25)";
    g.fillRect(px + 4, py + 4, pw, ph);
    g.fillStyle = PAPER;
    g.fillRect(px, py, pw, ph);
    g.lineCap = "round";
    g.lineJoin = "round";
    const stroke = (p: Exclude<Prim, { k: "text" }>, color: string) => {
      const pen = PENS[p.pen];
      g.strokeStyle = color;
      g.lineWidth = Math.max(1, pen.width * c.zoom);
      g.setLineDash(pen.dash.map((d) => d * c.zoom));
      g.beginPath();
      if (p.k === "line") {
        g.moveTo(X(p.a[0]), Y(p.a[1]));
        g.lineTo(X(p.b[0]), Y(p.b[1]));
      } else if (p.k === "arc") {
        g.moveTo(X(p.c[0] + p.r * Math.cos(p.a0)), Y(p.c[1] + p.r * Math.sin(p.a0)));
        // Counter-clockwise on the sheet (y up) is anticlockwise on the canvas (y down).
        g.arc(X(p.c[0]), Y(p.c[1]), p.r * c.zoom, -p.a0, -p.a1, true);
      } else {
        for (let i = 0; i + 1 < p.pts.length; i += 2) (i ? g.lineTo : g.moveTo).call(g, X(p.pts[i]), Y(p.pts[i + 1]));
      }
      g.stroke();
    };
    const prims = session.prims(sheet);
    const sel = new Set(session.selected);
    for (const p of prims) {
      if (p.k === "text") {
        g.fillStyle = INK;
        g.font = `${p.bold ? "bold " : ""}${Math.max(1, p.size * c.zoom)}px Arial, Helvetica, sans-serif`;
        g.textAlign = p.align;
        g.textBaseline = "alphabetic";
        g.fillText(p.text, X(p.at[0]), Y(p.at[1]));
        continue;
      }
      stroke(p, p.view && sel.has(p.view) ? SELECTED : INK);
    }
    // View boundaries: the hovered view's and the selected views', dashed.
    g.setLineDash([5, 4]);
    g.lineWidth = 1;
    for (const v of sheet.views) {
      const on = sel.has(v.id);
      if (!on && session.hover !== v.id) continue;
      const b = session.box(v.id);
      if (!b) continue;
      const m = 4 / c.zoom;
      g.strokeStyle = on ? SELECTED : HOVER;
      g.strokeRect(X(b[0] - m), Y(b[3] + m), (b[2] - b[0] + 2 * m) * c.zoom, (b[3] - b[1] + 2 * m) * c.zoom);
    }
    g.setLineDash([]);
  };

  // Size: the graphics area.
  useEffect(() => {
    const el = canvas.current!;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      size.current = { w: Math.max(1, r.width), h: Math.max(1, r.height) };
      draw();
    });
    ro.observe(el);
    return () => ro.disconnect();
  });
  // Every change of the app redraws (the list is small: thousands of primitives draw in a few ms).
  useEffect(draw);
  // Zoom to Fit and the scripts reach the sheet through the session.
  useEffect(() => {
    (window as unknown as { opencadSheet?: unknown }).opencadSheet = { draw, toSheet, canvas: canvas.current, fit: () => ((session.camera = null), draw()) };
  });

  const local = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = canvas.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  return (
    <canvas
      ref={canvas}
      className="sheet-view"
      data-sheet-view=""
      tabIndex={0}
      onPointerDown={(e) => {
        const [x, y] = local(e);
        try {
          canvas.current!.setPointerCapture(e.pointerId);
        } catch {
          // A pointer that is gone (or a synthetic one) cannot be captured: the press still counts.
        }
        if (e.button === 1 || (e.button === 0 && e.altKey)) {
          drag.current = { kind: "pan", x, y, moved: false };
          return;
        }
        if (e.button !== 0) return;
        const id = session.viewAt(toSheet(x, y));
        if (!id) {
          if (!e.ctrlKey) session.select([]);
          return;
        }
        if (e.ctrlKey) session.select(session.selected.includes(id) ? session.selected.filter((s) => s !== id) : [...session.selected, id]);
        else if (!session.selected.includes(id)) session.select([id]);
        const v = session.view(id)!;
        drag.current = { kind: "view", x, y, id, moved: false, from: toSheet(x, y), at0: [...v.at] as [number, number] };
      }}
      onPointerMove={(e) => {
        const [x, y] = local(e);
        const d = drag.current;
        if (!d) {
          const id = session.viewAt(toSheet(x, y));
          if (id !== session.hover) {
            session.hover = id;
            draw();
          }
          return;
        }
        if (!d.moved && Math.hypot(x - d.x, y - d.y) < 3) return;
        if (d.kind === "pan") {
          const c = cam();
          session.camera = { ...c, cx: c.cx - (x - d.x) / c.zoom, cy: c.cy + (y - d.y) / c.zoom };
          d.x = x;
          d.y = y;
          d.moved = true;
          draw();
          return;
        }
        if (!d.moved) session.checkpoint("Move View");
        d.moved = true;
        const p = toSheet(x, y);
        session.moveView(d.id!, [d.at0![0] + p[0] - d.from![0], d.at0![1] + p[1] - d.from![1]]);
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerLeave={() => {
        if (session.hover) {
          session.hover = null;
          draw();
        }
      }}
      onWheel={(e) => {
        const [x, y] = local(e);
        const c = cam();
        const at = toSheet(x, y);
        const zoom = Math.min(200, Math.max(0.02, c.zoom * Math.pow(1.0015, -e.deltaY)));
        // The sheet point under the pointer stays there.
        session.camera = { zoom, cx: at[0] - (x - size.current.w / 2) / zoom, cy: at[1] + (y - size.current.h / 2) / zoom };
        draw();
      }}
    />
  );
}
