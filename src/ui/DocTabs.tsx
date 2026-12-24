/**
 * Document tabs (OVERHAUL_PLAN M1): the strip over the graphics area, the way back to the
 * assembly a component was opened from, the tab menu, and the switcher shown while its key is
 * held. Documents and their order are `src/app/documents.ts`; actions are the `window.*`
 * commands.
 */
import { useEffect, useRef, useState } from "react";
import type { App } from "../app/app";
import type { DocumentState } from "../app/documents";
import type { Ctx } from "../commands/commands";
import { ContextMenu, type MI } from "./ContextMenu";
import { Icon } from "./icons";

/** Components listed in an assembly tab's menu: one for each file, so many at most. */
const LISTED = 40;

const stem = (p: string) => p.split("/").pop()!.replace(/\.[^.]+$/, "");

/** What a tab's tooltip says: the file, what a drawing is of, where it was opened from. */
function describe(app: App, d: DocumentState) {
  const lines = [d.path ?? `${d.title} (not saved yet)`];
  if (d.models.length) lines.push(`Drawing of ${d.models.map(stem).join(", ")}`);
  const parent = app.documents.parentOf(d);
  if (parent) lines.push(`Opened from ${parent.doc.label}`);
  if (d.editing) lines.push(`Editing ${stem(d.editing.file)} in this assembly`);
  return lines.join("\n");
}

function tabMenu(app: App, d: DocumentState): MI[] {
  const items: MI[] = [{ cmd: "window.save" }, { sep: true }, { cmd: "window.close" }, { cmd: "window.closeOthers" }, { cmd: "window.closeAll" }, { sep: true }, { cmd: "window.copyPath" }, { cmd: "window.showInFolder" }];
  const me = app.at(d);
  if (d.asm) {
    // Its components, to open directly: the first of each file.
    const files = new Set<string>();
    const open: MI[] = [];
    for (const i of d.asm.doc.instances) {
      const f = d.asm.componentFile(i.id);
      if (!f || files.has(f.path)) continue;
      files.add(f.path);
      open.push({ label: stem(f.path.replace(/\\/g, "/")), icon: f.kind, run: () => void me.openComponent(i.id) });
      if (files.size === LISTED) break;
    }
    if (open.length) items.push({ sep: true }, { label: "Open Component", submenu: open });
  }
  for (const m of new Set(d.models)) items.push({ sep: true }, { label: `Open ${stem(m)}`, icon: /\.ocasm$/i.test(m) ? "assembly" : "part", run: () => void app.openPath(m) });
  return items;
}

export function DocTabs({ app, ctx }: { app: App; ctx: Ctx }) {
  const docs = app.documents;
  const [menu, setMenu] = useState<{ x: number; y: number; doc: DocumentState } | null>(null);
  /** A tab dragged: where it would go (before tab `to`). */
  const [drag, setDrag] = useState<{ doc: DocumentState; x: number; moved: boolean; to: number } | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  // The tab shown is in view.
  useEffect(() => {
    strip.current?.querySelector(".doc-tab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [docs.front, docs.tabs.length]);
  const closeMenu = () => {
    // The menu closes just before its command runs, which acts on this tab.
    queueMicrotask(() => (app.menuTab = null));
    setMenu(null);
  };
  const placeAt = (x: number) => {
    const tabs = [...strip.current!.querySelectorAll<HTMLElement>(".doc-tab")];
    const k = tabs.findIndex((t) => {
      const r = t.getBoundingClientRect();
      return x < r.left + r.width / 2;
    });
    return k < 0 ? tabs.length : k;
  };
  return (
    <div className="doc-tabs" data-doc-tabs={docs.tabs.length} onContextMenu={(e) => e.preventDefault()}>
      <div className="doc-strip" ref={strip} role="tablist" aria-label="Open documents" onWheel={(e) => (e.currentTarget.scrollLeft += e.deltaY || e.deltaX)}>
        {docs.tabs.map((d, k) => {
          const parent = docs.parentOf(d);
          return (
            <div
              key={d.id}
              role="tab"
              aria-selected={d === docs.front}
              className={`doc-tab ${d === docs.front ? "on" : ""} ${parent ? "child" : ""} ${drag?.moved && drag.to === k ? "drop" : ""} ${drag?.moved && drag.to === docs.tabs.length && k === docs.tabs.length - 1 ? "drop-after" : ""}`}
              title={describe(app, d)}
              data-doc-tab={k}
              data-doc-name={d.label}
              onPointerDown={(e) => {
                if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
                if (d !== docs.front) app.showDocument(d);
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // no capture: the drag ends where the pointer leaves the tab
                }
                setDrag({ doc: d, x: e.clientX, moved: false, to: k });
              }}
              onPointerMove={(e) => {
                if (!drag || (!drag.moved && Math.abs(e.clientX - drag.x) < 5)) return;
                setDrag({ ...drag, moved: true, to: placeAt(e.clientX) });
              }}
              onPointerUp={() => {
                if (drag?.moved) docs.move(drag.doc, drag.to);
                setDrag(null);
                app.changed();
              }}
              onPointerCancel={() => setDrag(null)}
              // The middle button closes (its press would start the browser's autoscroll).
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onAuxClick={(e) => e.button === 1 && void ctx.ui.closeTabs([d])}
              onContextMenu={(e) => {
                e.preventDefault();
                app.menuTab = d;
                setMenu({ x: e.clientX, y: e.clientY, doc: d });
              }}
            >
              <Icon name={d.kind} size={14} />
              <span className="doc-label">{d.label}</span>
              {d.models.length > 0 && <span className="doc-of">{stem(d.models[0])}</span>}
              {d.dirty && <span className="doc-star">*</span>}
              <button className="doc-close" title="Close" data-doc-close={k} onClick={() => void ctx.ui.closeTabs([d])}>
                ✕
              </button>
            </div>
          );
        })}
      </div>
      <Trail app={app} />
      {menu && <ContextMenu x={menu.x} y={menu.y} spec={{ toolbar: [], items: tabMenu(app, menu.doc) }} ctx={ctx} onClose={closeMenu} />}
    </div>
  );
}

/** `Assembly1 › Bracket<1>`: the assemblies the document was opened from or is edited in.
 * Clicking one goes back to it, with the component selected. */
function Trail({ app }: { app: App }) {
  const stack = app.asmStack;
  if (!stack.length) return null;
  const front = app.documents.front;
  const top = stack[stack.length - 1];
  const id = front.editing?.context.instance ?? front.parent?.instance;
  const component = top.session.doc.instances.find((i) => i.id === id)?.name ?? app.docName();
  return (
    <div className="doc-trail" data-doc-trail="">
      {stack.map((e, k) => (
        <span key={k}>
          <button
            title={`Back to ${e.session.name}`}
            data-doc-crumb={k}
            onClick={() => {
              while (app.asmStack.length > k && app.returnToAssembly());
            }}
          >
            <Icon name="assembly" size={14} /> {e.session.name}
          </button>
          <span className="doc-sep">›</span>
        </span>
      ))}
      <span className="doc-here">{component}</span>
    </div>
  );
}

const KIND = { part: "Part", assembly: "Assembly", drawing: "Drawing" };

/** The most-recently-used switcher: shown while Ctrl is held; letting go shows the document. */
export function DocSwitcher({ app }: { app: App }) {
  const s = app.switcher;
  const on = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Braces: newer engines return a promise here, which React would call as the cleanup.
    on.current?.scrollIntoView({ block: "nearest" });
  }, [s?.at]);
  if (!s) return null;
  return (
    <div className="switcher-bg" onMouseDown={() => app.closeSwitcher(false)}>
      <div className="switcher" role="listbox" aria-label="Open documents" data-switcher={s.at} onMouseDown={(e) => e.stopPropagation()}>
        {s.list.map((d, k) => (
          <div
            key={d.id}
            ref={k === s.at ? on : undefined}
            role="option"
            aria-selected={k === s.at}
            className={`switcher-item ${k === s.at ? "on" : ""}`}
            data-switcher-item={d.label}
            onClick={() => {
              app.switcher = { ...s, at: k };
              app.closeSwitcher();
            }}
          >
            <div className="switcher-pic">{d.picture ? <img src={d.picture} alt="" draggable={false} /> : <Icon name={d.kind} size={48} />}</div>
            <div className="switcher-name">
              <Icon name={d.kind} size={14} /> {d.label}
              {d.dirty ? " *" : ""}
            </div>
            <div className="switcher-kind">{d.models.length ? `Drawing of ${stem(d.models[0])}` : KIND[d.kind]}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
