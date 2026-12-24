/**
 * A drawing's FeatureManager design tree (OVERHAUL_PLAN H2a): the drawing, its annotations
 * folder, then each sheet with its sheet format and its views; a view lists the model it
 * shows. Clicking a view selects it on the sheet; Delete deletes it with the views projected
 * from it.
 */
import type { App } from "../app/app";
import { useApp } from "../ui/hooks";
import { Icon } from "../ui/icons";
import { modelOf } from "./orient";
import type { DrawingSession } from "./session";

const stem = (p: string) => p.replace(/\\/g, "/").split("/").pop()!.replace(/\.[^.]+$/, "");

export function DrawingTree({ app, session }: { app: App; session: DrawingSession }) {
  useApp(app);
  const s = session;
  const row = (key: string, depth: number, icon: string, label: string, opts: { id?: string; muted?: boolean; title?: string } = {}) => {
    const sel = !!opts.id && s.selected.includes(opts.id);
    return (
      <div
        key={key}
        className={`tree-row ${sel ? "sel" : ""} ${opts.muted ? "muted" : ""}`}
        style={{ paddingLeft: 6 + depth * 16 }}
        title={opts.title}
        data-drw-row={key}
        onClick={(e) => {
          if (!opts.id) return;
          const id = opts.id;
          s.select(e.ctrlKey ? (sel ? s.selected.filter((x) => x !== id) : [...s.selected, id]) : [id]);
        }}
      >
        <span className="twisty" />
        <Icon name={icon} size={16} />
        <span className="tree-label">{label}</span>
      </div>
    );
  };
  const rows = [row("$drawing", 0, "drawing", s.name), row("$annotations", 1, "annotations", "Annotations", { muted: true, title: "Annotations (H2c)" })];
  for (const sheet of s.doc.sheets) {
    rows.push(row(`$sheet:${sheet.id}`, 1, "sheet", sheet.name));
    if (sheet.format) rows.push(row(`$format:${sheet.id}`, 2, "sheetFormat", "Sheet Format1"));
    for (const v of sheet.views) {
      const g = s.geometry.get(v.id);
      rows.push(row(v.id, 2, "drawingView", v.name, { id: v.id, title: g?.error }));
      const m = s.doc.models.find((x) => x.id === modelOf(s.doc, v));
      if (m && v.type === "model") rows.push(row(`${v.id}/$model`, 3, m.kind === "assembly" ? "assembly" : "part", stem(m.path), { title: m.path }));
    }
  }
  return (
    <div className="tree drw-tree">
      <div className="tree-body" data-drw-rows={rows.length}>
        {rows}
      </div>
    </div>
  );
}
