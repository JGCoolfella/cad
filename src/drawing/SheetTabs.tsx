/**
 * The drawing's sheet tabs under the graphics area (OVERHAUL_PLAN H2b): click to show a
 * sheet, double-click to rename it, drag to reorder, Add Sheet after the last, and a
 * shortcut menu. Deleting asks first; the last sheet stays.
 */
import { useRef, useState } from "react";
import type { App } from "../app/app";
import { runCommand, type Ctx } from "../commands/commands";
import { ContextMenu } from "../ui/ContextMenu";
import { Dialog } from "../ui/Dialogs";
import { Icon } from "../ui/icons";
import type { DrawingSession } from "./session";
import type { Id } from "../core/types";

export function SheetTabs({ app, ctx, session: s }: { app: App; ctx: Ctx; session: DrawingSession }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const drag = useRef<{ id: Id; x: number; moved: boolean } | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  /** The place among the tabs under a pointer: before the first tab whose middle is right of it. */
  const placeAt = (x: number) => {
    const tabs = [...bar.current!.querySelectorAll("[data-sheet-tab]")].map((t) => t.getBoundingClientRect());
    const i = tabs.findIndex((r) => x < r.left + r.width / 2);
    return i < 0 ? tabs.length : i;
  };
  const drop = (id: Id, x: number) => {
    const from = s.doc.sheets.findIndex((q) => q.id === id);
    const to = placeAt(x);
    s.moveSheet(id, to > from ? to - 1 : to);
  };
  return (
    <div className="sheet-tabs" ref={bar}>
      {s.doc.sheets.map((sh, i) =>
        s.renaming === sh.id ? (
          <input
            key={sh.id}
            className="sheet-rename"
            data-sheet-rename=""
            autoFocus
            defaultValue={sh.name}
            onFocus={(e) => e.target.select()}
            onBlur={(e) => {
              if (s.renaming !== sh.id) return;
              s.renaming = null;
              s.renameSheet(sh.id, e.target.value);
              app.changed();
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                if (s.renameSheet(sh.id, e.currentTarget.value)) s.renaming = null;
                app.changed();
              } else if (e.key === "Escape") {
                s.renaming = null;
                app.changed();
              }
            }}
          />
        ) : (
          <span
            key={sh.id}
            className={`${sh.id === s.sheetId ? "on" : ""} ${over === i ? "drop" : ""}`}
            data-sheet-tab={sh.name}
            title={sh.name}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              drag.current = { id: sh.id, x: e.clientX, moved: false };
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // A synthetic pointer cannot be captured.
              }
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d || (!d.moved && Math.abs(e.clientX - d.x) < 5)) return;
              d.moved = true;
              setOver(placeAt(e.clientX));
            }}
            onPointerUp={(e) => {
              const d = drag.current;
              drag.current = null;
              setOver(null);
              if (!d) return;
              if (d.moved) drop(d.id, e.clientX);
              else s.activateSheet(d.id);
            }}
            onPointerCancel={() => {
              drag.current = null;
              setOver(null);
            }}
            onDoubleClick={() => {
              if (s.pm) return;
              s.renaming = sh.id;
              app.changed();
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              s.activateSheet(sh.id);
              setMenu({ x: e.clientX, y: e.clientY });
            }}
          >
            {sh.name}
          </span>
        ),
      )}
      <button className={`sheet-add ${over === s.doc.sheets.length ? "drop" : ""}`} title="Add Sheet" data-sheet-add="" disabled={!!s.pm} onClick={() => runCommand("drw.addSheet", ctx)}>
        <Icon name="sheet" size={13} />+
      </button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          ctx={ctx}
          onClose={() => setMenu(null)}
          spec={{ toolbar: [], items: [{ cmd: "drw.addSheet" }, { cmd: "drw.renameSheet" }, { cmd: "drw.deleteSheet" }, { cmd: "drw.copySheet" }, { sep: true }, { cmd: "drw.sheetProperties" }] }}
        />
      )}
      {s.deletingSheet && (
        <Dialog
          title="Confirm Delete"
          onClose={() => ((s.deletingSheet = null), app.changed())}
          footer={
            <>
              <button
                className="btn primary"
                data-delete-sheet=""
                onClick={() => {
                  const id = s.deletingSheet!;
                  s.deletingSheet = null;
                  s.deleteSheet(id);
                }}
              >
                Yes
              </button>
              <button className="btn" onClick={() => ((s.deletingSheet = null), app.changed())}>
                No
              </button>
            </>
          }
        >
          <div data-delete-sheet-dialog="">
            Delete {s.doc.sheets.find((x) => x.id === s.deletingSheet)?.name} and its {count(s.doc.sheets.find((x) => x.id === s.deletingSheet)?.views.length ?? 0)}?
          </div>
        </Dialog>
      )}
    </div>
  );
}

const count = (n: number) => (n === 1 ? "drawing view" : `${n} drawing views`);
