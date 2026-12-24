/** Measure's drawing over the graphics area (H1b): the distance and its way along X, Y and
 * Z, the picked points, and the values at the measured entities. */
import type { MeasureTool } from "../app/measureTool";
import { frameToWorld } from "../core/math";
import type { Vec3 } from "../core/types";
import { sampleEntity } from "../sketch/model";

type Project = (p: Vec3) => [number, number];

const AXIS = ["#d02020", "#148a14", "#2050d0"];

/** Boxes drawn so far, so that a new one can step aside. */
type Box = { x: number; y: number; w: number; h: number };

function label(ctx: CanvasRenderingContext2D, boxes: Box[], at: [number, number], lines: string[], size: number, colour: string) {
  if (!Number.isFinite(at[0]) || !Number.isFinite(at[1])) return;
  ctx.font = `${size}px Segoe UI, sans-serif`;
  const row = Math.round(size * 1.35);
  const b: Box = { x: Math.round(at[0] + 14), y: Math.round(at[1] - 10), w: Math.ceil(Math.max(...lines.map((l) => ctx.measureText(l).width))) + 12, h: lines.length * row + 6 };
  const hits = (o: Box) => b.x < o.x + o.w + 2 && o.x < b.x + b.w + 2 && b.y < o.y + o.h + 2 && o.y < b.y + b.h + 2;
  for (let k = 0; k <= boxes.length; k++) {
    const o = boxes.find(hits);
    if (!o) break;
    b.y = o.y + o.h + 4;
  }
  boxes.push(b);
  ctx.strokeStyle = colour;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(at[0], at[1]);
  ctx.lineTo(b.x, b.y + b.h / 2);
  ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,0.96)";
  ctx.fillRect(b.x, b.y, b.w, b.h);
  ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
  ctx.fillStyle = "#1e1e1e";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  lines.forEach((l, i) => ctx.fillText(l, b.x + 6, b.y + 3 + row * (i + 0.5)));
}

export function drawMeasure(ctx: CanvasRenderingContext2D, tool: MeasureTool, project: Project, colour: string) {
  const line = (pts: Vec3[], width: number, c: string) => {
    ctx.strokeStyle = c;
    ctx.lineWidth = width;
    ctx.beginPath();
    pts.forEach((p, i) => ctx[i ? "lineTo" : "moveTo"](...project(p)));
    ctx.stroke();
  };
  const dot = (p: Vec3) => {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(...project(p), 3, 0, Math.PI * 2);
    ctx.fill();
  };
  // An entity of a sketch that is not open: only Measure shows it selected.
  for (const e of tool.measured) {
    const r = e.ref;
    if (r.kind !== "sketch" || e.item.kind !== "feature") continue;
    const en = r.sketch.entities[r.entity];
    if (en && en.type !== "point") line(sampleEntity(r.sketch, en).map((p) => frameToWorld(r.frame, p)), 3, colour);
    else for (const p of Object.values(r.sketch.points)) dot(frameToWorld(r.frame, [p.x, p.y]));
  }
  for (const i of tool.reply?.items ?? []) if (i?.kind === "point") dot(i.point);
  const pair = tool.reply?.pair;
  const boxes: Box[] = [];
  const size = tool.fontSize;
  if (pair) {
    line([pair.p1, pair.p2], 1.5, colour);
    dot(pair.p1);
    dot(pair.p2);
  }
  for (const c of tool.callouts()) label(ctx, boxes, project(c.at), c.lines, size, colour);
  if (pair)
    for (const d of tool.deltas()) {
      line([d.from, d.to], 1.5, AXIS[d.axis]);
      if (tool.showCallouts) label(ctx, boxes, project(d.from.map((x, i) => (x + d.to[i]) / 2) as Vec3), [d.text], size, AXIS[d.axis]);
    }
}
