import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { App } from "../app/app";
import { Viewport } from "../render/viewport";
import { fileKey, type DocumentState, type Unsaved } from "../app/documents";
import { handleKey, handleTabKey } from "../commands/keyboard";
import type { Ctx, UiHooks } from "../commands/commands";
import { useApp } from "./hooks";
import { TopBar } from "./TopBar";
import { DocSwitcher, DocTabs } from "./DocTabs";
import { CommandManager, HeadsUpToolbar } from "./CommandManager";
import { FeatureTree } from "./FeatureTree";
import { PropertyManager } from "./PropertyManager";
import { SketchSelectionPM } from "./SketchPM";
import { ConfirmationCorner, FilterBar, GestureWheel, ModifyBox, SelectOtherList, ShortcutBar } from "./Overlays";
import { ContextMenu, ContextToolbar, buildMenu, type MenuSpec } from "./ContextMenu";
import { OptionsDialog } from "./OptionsDialog";
import { MeasureDialog } from "./MeasureDialog";
import { OrientationDialog } from "./ViewOrientation";
import { TooltipLayer } from "./Tooltip";
import { ConfigDialog, ConfigurationManager } from "./ConfigurationManager";
import { AboutDialog, ComponentPropsDialog, ConfirmDeleteDialog, EquationsDialog, MaterialDialog, SaveChangesDialog, SaveModifiedDialog, type ModifiedDoc } from "./Dialogs";
import { MassPropsDialog } from "./MassPropsDialog";
import { Icon } from "./icons";
import { UNIT_INFO, formatLength } from "../core/units";
import { saveBlob, openTextFile, saveText } from "./files";
import { NO_GRAPHICS, invoke, isNative } from "../native/tauri";
import { AssemblySession, newAssembly, saveComponent } from "../assembly/session";
import { AssemblyTree } from "../assembly/AssemblyTree";
import { MatePM, MatePopup } from "../assembly/MatePM";
import { MovePM } from "../assembly/MovePM";
import { InterferencePM } from "../assembly/InterferencePM";
import { FileDialogHost } from "./FileDialog";
import { SheetView } from "../drawing/SheetView";
import { DrawingTree } from "../drawing/DrawingTree";
import { SheetFormatDialog, Standard3ViewPM } from "../drawing/DrawingPM";
import { drawingPM } from "../drawing/ViewPM";
import { ViewPalette } from "../drawing/ViewPalette";
import { SheetTabs } from "../drawing/SheetTabs";
import { DRAWINGS_NOTE, drawingsAvailable } from "../commands/commands";

/** The native Open / Save As dialog (G1a: assemblies need real paths). Null when cancelled. */
function pickFile(save: boolean, kinds: string[], name?: string) {
  return invoke<string | null>("app_pick_file", { save, kinds, name: name ?? null });
}

const fileName = (p: string) => p.replace(/\\/g, "/").split("/").pop()!;

/** Save Modified Documents' row for a modified document. */
const listed = (u: Unsaved, k: number): ModifiedDoc => ({ key: String(k), name: u.title, kind: u.kind });

export function Shell({ app }: { app: App }) {
  useApp(app);
  const host = useRef<HTMLDivElement>(null);
  /** The last press in the graphics area (the Mate pop-up toolbar opens there). */
  const lastPress = useRef<[number, number]>([200, 200]);
  const [vp, setVp] = useState<Viewport | null>(null);
  /** Nothing can draw (no WebGPU and no WebGL in this browser, W1f): the graphics area says so. */
  const [noGraphics, setNoGraphics] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | "options" | "about" | "material" | "equations">(null);
  const [optionsPage, setOptionsPage] = useState<string | undefined>(undefined);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [compProps, setCompProps] = useState<string | null>(null);
  // "Save changes to <part>?" before an action that would discard unsaved changes.
  const [saveAsk, setSaveAsk] = useState<{ then: () => void } | null>(null);
  // Save Modified Documents (G1c): saving or leaving an assembly with edited components.
  const [saveModified, setSaveModified] = useState<{ mode: "save" | "close"; docs: ModifiedDoc[]; done: (keys: string[] | null | "discard") => void } | null>(null);
  const [ctxBar, setCtxBar] = useState<{ x: number; y: number; rows: string[][] } | null>(null);
  const [orient, setOrient] = useState(false);
  const [shortcutBar, setShortcutBar] = useState<{ x: number; y: number } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; spec: MenuSpec } | null>(null);
  const [gesture, setGesture] = useState<{ x: number; y: number; dir: number | null } | null>(null);
  const [taskPane, setTaskPane] = useState(false);
  const [treePane, setTreePane] = useState(true);
  const mouse = useRef({ x: 0, y: 0 });
  const closeOrient = useCallback(() => setOrient(false), []);
  // Auto-dismiss messages (System Options > Messages/Errors/Warnings).
  useEffect(() => {
    if (!app.message || app.opt("messages.dismissTimes") === false) return;
    const msg = app.message;
    const t = setTimeout(() => {
      if (app.message === msg) {
        app.message = null;
        app.changed();
      }
    }, Number(app.opt("messages.seconds") ?? 5) * 1000 * (msg.kind === "error" ? 2 : 1));
    return () => clearTimeout(t);
  }, [app.message]);
  // Viewport background (System Options > Colors).
  const bgMode = app.opt<string>("ui.bgMode") ?? "scene";
  const [bgTop, bgBottom] = app.options.colors.background;
  const gfxStyle = bgMode === "plain" ? { background: bgBottom } : bgMode === "gradient" ? { background: `linear-gradient(${bgTop}, ${bgBottom})` } : undefined;

  /** The engine's display quality, for the caches an assembly is saved with. */
  const quality = () => (app.kernel as { quality?: number }).quality ?? 3;

  /** Saves an open document, asking for its file where it has none (or `as`). False when that
   * was cancelled or the save failed. */
  const saveDocument = async (d: DocumentState, as = false): Promise<boolean> => {
    const me = app.at(d);
    const old = d.path;
    const path = !as && old ? old : await pickFile(true, [d.kind], d.title).catch(() => null);
    if (!path) return false;
    const other = app.documents.find(path);
    if (other && other !== d) {
      app.flash(`${other.title} is open. Close it first, or save under another name.`, "error");
      return false;
    }
    if (d.drw) return d.drw.save(path);
    if (d.asm) return d.asm.save(path, []);
    const text = d.text();
    try {
      await invoke("app_write_text", { path, text });
    } catch (e) {
      app.flash(`Save failed: ${(e as Error).message ?? e}`, "error");
      return false;
    }
    // Saved as another file: the old one keeps what it has on the disk.
    if (old && old !== path.replace(/\\/g, "/")) app.documents.discard(old);
    d.filePath = path;
    app.documents.saved(path, text);
    me.flash(`Saved ${d.name}`);
    app.changed();
    return true;
  };

  /** Saves modified documents, each after the ones it shows. False when one was not saved. */
  const saveUnsaved = async (list: Unsaved[]): Promise<boolean> => {
    const docs = app.documents;
    const left = [...list];
    const uses = (u: Unsaved) => new Set((u.doc ? docs.uses(u.doc) : []).map(fileKey));
    while (left.length) {
      const k = left.findIndex((u) => !left.some((o) => o !== u && o.file && uses(u).has(fileKey(o.file))));
      const [u] = left.splice(Math.max(0, k), 1);
      if (u.doc) {
        if (!(await saveDocument(u.doc))) return false;
        continue;
      }
      const text = docs.textOf(u.file!);
      if (text === undefined) continue;
      try {
        await saveComponent(u.file!, text, docs.memory, quality());
      } catch (e) {
        app.flash(`Save failed: ${(e as Error).message ?? e}`, "error");
        return false;
      }
      docs.saved(u.file!, text);
    }
    return true;
  };

  /** Save Modified Documents (G1c, M1) for `list`, then `then`: at once when nothing is
   * modified, not at all on Cancel or when a save fails. What was not saved is lost. */
  const whenUnsavedSettled = (list: Unsaved[], then: () => void) => {
    if (!list.length) return then();
    setSaveModified({
      mode: "close",
      docs: list.map(listed),
      done: (keys) => {
        setSaveModified(null);
        if (keys === null) return;
        if (keys === "discard") return then();
        const chosen = list.filter((_, k) => keys.includes(String(k)));
        void saveUnsaved(chosen).then((ok) => {
          if (!ok) return;
          // Edited again while they were being saved: asked again.
          whenUnsavedSettled(chosen.filter((u) => (u.doc ? u.doc.modified : app.documents.textOf(u.file!) !== undefined)), then);
        });
      },
    });
  };

  const ui: UiHooks = useMemo(
    () => ({
      // The Electron app's one document gives way to another; with tabs nothing is left.
      whenSaved: (then) => {
        if (!app.documents.multiple && app.dirty) setSaveAsk({ then });
        else then();
      },
      closeTabs: (tabs) => {
        const keep = app.opt("tabs.askUsed") === false;
        whenUnsavedSettled(app.documents.unsavedIn(tabs, keep), () => app.closeDocuments(tabs, keep));
      },
      closeWindow: (close) => whenUnsavedSettled(app.documents.unsaved(), close),
      saveAll: async () => {
        const list = app.documents.unsaved();
        if (!(await saveUnsaved(list))) return false;
        if (list.length) app.flash(`Saved ${list.length === 1 ? list[0].title : `${list.length} documents`}`);
        app.changed();
        return true;
      },
      saveTab: (d) => (d === app.documents.active ? ui.saveFile(false) : saveDocument(d)),
      newFile: () => ui.whenSaved(() => app.newDocument({ tab: true })),
      newAssembly: () => app.openAssembly(new AssemblySession(app, newAssembly(app.nextDocumentNumber("assembly")), null), true, { tab: true }),
      newDrawing: () => {
        if (!drawingsAvailable()) return app.flash(DRAWINGS_NOTE, "error");
        // The document open now is offered to Model View (SOLIDWORKS lists the open documents);
        // unsaved changes are drawn from memory (M1).
        const offer = (app.drw ? undefined : app.asm ? app.asm.path : app.filePath) ?? undefined;
        app.sheetDialog = { mode: "new", offer };
        app.changed();
      },
      makeDrawing: async () => {
        if (!drawingsAvailable()) return app.flash(DRAWINGS_NOTE, "error");
        if (app.drw) return;
        // The drawing refers to the document's file, so one without a file is saved first;
        // unsaved changes are drawn from memory (M1).
        const file = () => (app.asm ? app.asm.path : app.filePath);
        if (!file() && !(await ui.saveFile(false))) return;
        const make = file();
        if (!make) return;
        app.sheetDialog = { mode: "new", make };
        app.changed();
      },
      insertComponent: async () => {
        const asm = app.asm;
        if (!asm) return;
        try {
          const path = await pickFile(false, ["part", "assembly"]);
          if (path) await asm.insertComponent(path);
        } catch (e) {
          app.flash(String((e as Error).message ?? e), "error");
        }
      },
      openFile: () =>
        ui.whenSaved(async () => {
          if (isNative()) {
            // The native app opens by path: assemblies refer to their parts by path.
            try {
              const path = await pickFile(false, ["open", "part", "assembly", "drawing", "step"]);
              if (path) await app.openPath(path);
            } catch (e) {
              app.flash(String((e as Error).message ?? e), "error");
            }
            return;
          }
          const f = await openTextFile();
          if (!f) return;
          try {
            if (/\.(step|stp)$/i.test(f.name)) return app.importStep(f.text, f.name);
            app.loadDocument(f.text, f.name);
            app.fileHandle = f.handle ?? null;
          } catch (e) {
            app.flash((e as Error).message, "error");
          }
        }),
      saveFile: async (as) => {
        const doc = app.tab;
        if (app.drw) {
          // Its models with unsaved changes are saved with it if the user wants (as SOLIDWORKS).
          const models = new Set(doc.models.flatMap((m) => [m, ...(app.documents.find(m)?.asm?.unsaved() ?? [])]).map(fileKey));
          const edited = app.documents.unsaved().filter((u) => u.doc !== doc && u.file && models.has(fileKey(u.file)));
          if (edited.length) {
            const keys = await new Promise<string[] | null>((resolve) => {
              const docs: ModifiedDoc[] = [{ key: "$current", name: doc.title, kind: "drawing", locked: true }, ...edited.map(listed)];
              setSaveModified({ mode: "save", docs, done: (k) => (setSaveModified(null), resolve(k === "discard" ? null : k)) });
            });
            if (!keys || !(await saveUnsaved(edited.filter((_, k) => keys.includes(String(k)))))) return false;
          }
          return saveDocument(doc, as);
        }
        if (app.asm) {
          const a = app.asm;
          const path = !as && a.path ? a.path : await pickFile(true, ["assembly"], `${a.name}.ocasm`).catch(() => null);
          if (!path) return false;
          const other = app.documents.find(path);
          if (other && other !== doc) {
            app.flash(`${other.title} is open. Close it first, or save under another name.`, "error");
            return false;
          }
          const edited = a.unsaved();
          if (!edited.length) return a.save(path);
          // Components opened from the assembly and edited: Save Modified Documents.
          const keys = await new Promise<string[] | null>((resolve) => {
            const docs: ModifiedDoc[] = [{ key: "$current", name: fileName(path), kind: "assembly", locked: true }, ...edited.map((f) => ({ key: f, name: fileName(f), kind: (/\.ocasm$/i.test(f) ? "assembly" : "part") as ModifiedDoc["kind"] }))];
            setSaveModified({ mode: "save", docs, done: (k) => (setSaveModified(null), resolve(k === "discard" ? null : k)) });
          });
          if (!keys) return false;
          return a.save(path, edited.filter((f) => keys.includes(f)));
        }
        // The native app saves parts to a path through the Save As dialog (as SOLIDWORKS).
        if (isNative()) return saveDocument(doc, as);
        const h = await saveText(app.serialize(), `${app.doc.name}.ocpart`, as ? null : app.fileHandle);
        if (h === false) return false;
        app.dirty = false;
        if (h) app.fileHandle = h;
        app.flash(`Saved ${app.doc.name}`);
        return true;
      },
      exportFile: async (fmt) => {
        if (app.drw) return;
        if (isNative()) {
          // The native app exports through the Save As dialog, to a path (as SOLIDWORKS).
          try {
            const path = await pickFile(true, [fmt], `${app.docName()}.${fmt}`);
            if (!path) return;
            await invoke("engine_export_to", { features: app.activeFeatures(), format: fmt, quality: (app.kernel as { quality?: number }).quality ?? 3, path });
            app.flash(`Exported ${path.replace(/\\/g, "/").split("/").pop()}`);
          } catch (e) {
            app.flash(`Export failed: ${(e as Error).message ?? e}`, "error");
          }
          return;
        }
        try {
          const buf = await app.kernel.exportFile(app.activeFeatures(), fmt);
          await saveBlob(new Blob([buf]), `${app.doc.name}.${fmt}`);
        } catch (e) {
          app.flash(`Export failed: ${(e as Error).message}`, "error");
        }
      },
      showOptions: (page) => {
        setOptionsPage(page);
        setDialog("options");
      },
      confirmDelete: (id) => setDeleteId(id),
      showOrientation: () => setOrient((o) => !o),
      showMassProps: () => {
        app.massPropsOpen = !app.massPropsOpen;
        app.changed();
      },
      showMaterial: () => setDialog("material"),
      showEquations: () => setDialog("equations"),
      showShortcutBar: () => setShortcutBar({ ...mouse.current }),
      toggleTaskPane: () => setTaskPane((t) => !t),
      toggleTreePane: () => setTreePane((t) => !t),
      showAbout: () => setDialog("about"),
      showComponentProps: (id) => setCompProps(id),
    }),
    [app],
  );
  const ctx: Ctx = { app, vp, ui };
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  useEffect(() => {
    let v: Viewport;
    try {
      v = new Viewport(host.current!, app);
    } catch (e) {
      // three.js could not get a WebGL context, and there is no WebGPU viewport either.
      console.error("no graphics:", e);
      setNoGraphics(NO_GRAPHICS);
      return;
    }
    // Debugging/tests: window.opencadView is the graphics area (window.opencad is the app).
    (window as unknown as { opencadView: Viewport }).opencadView = v;
    v.onGesture = (g) => setGesture(g && g.active ? { x: g.x, y: g.y, dir: g.dir } : null);
    v.onContextMenu = (x, y, item) => {
      setCtxBar(null);
      setCtxMenu({ x, y, spec: buildMenu(ctxRef.current, item, "graphics") });
    };
    v.onSelectionClick = (x, y) => {
      const sel = app.selection[app.selection.length - 1] ?? null;
      const spec = buildMenu(ctxRef.current, sel, "graphics");
      setCtxBar(spec.toolbar.length ? { x, y, rows: spec.toolbar } : null);
    };
    setVp(v);
    return () => v.dispose();
  }, [app]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialog || deleteId || saveAsk || saveModified || document.querySelector(".modal-bg")) return;
      if (handleTabKey(e, ctxRef.current)) return e.preventDefault();
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement;
      if (e.key === " " && !typing && !app.drw) {
        e.preventDefault();
        const v = ctxRef.current.vp;
        if (e.ctrlKey && v) {
          // Ctrl+Space: View Selector on its own.
          v.onSelectorPick = () => v.showSelector(false);
          v.showSelector(!v.selector.visible);
          return;
        }
        setOrient((o) => !o);
        return;
      }
      if (e.key === "Escape" && ctxRef.current.vp?.selector.visible && !orient) ctxRef.current.vp.showSelector(false);
      if (handleKey(e, ctxRef.current)) e.preventDefault();
    };
    const onKeyUp = (e: KeyboardEvent) => e.key === "Control" && app.closeSwitcher();
    const onBlur = () => app.closeSwitcher(false);
    const onMove = (e: MouseEvent) => (mouse.current = { x: e.clientX, y: e.clientY });
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (app.documents.modified) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [app, dialog, orient, deleteId, saveAsk, saveModified]);

  const nativeDoc = useRef("");
  useEffect(() => {
    document.title = `${app.docName()}${app.dirty ? " *" : ""} - OpenCAD`;
    // Native app: the window title and the unsaved state go to the shell, which asks before
    // closing a modified document (Tauri does not run `beforeunload` on close).
    // Every open document counts (M1).
    const dirty = app.documents.modified;
    const key = `${dirty}${document.title}`;
    if (isNative() && key !== nativeDoc.current) {
      nativeDoc.current = key;
      invoke("app_doc", { title: document.title, dirty }).catch(() => {});
    }
  });
  useEffect(() => {
    if (!isNative()) return;
    const w = window as unknown as { __opencadConfirmClose?: () => void };
    w.__opencadConfirmClose = () => ui.closeWindow(() => void invoke("app_close").catch(() => {}));
    return () => {
      delete w.__opencadConfirmClose;
    };
  }, [app, ui]);

  // Menus and dialogs of a document go when another one is shown.
  const shownId = app.tab.id;
  useEffect(() => {
    setCtxMenu(null);
    setCtxBar(null);
    setCompProps(null);
    setDeleteId(null);
  }, [shownId]);

  const sketchSel = app.sketch && !app.pm && app.selection.some((s) => s.kind === "skEntity" || s.kind === "skPoint");
  // The ConfigurationManager tab (G1e) while no PropertyManager is open.
  const configTab = app.leftTab === "config" && !app.pm && !app.asm?.inPM && !sketchSel;
  const drw = app.drw;
  // Make Drawing fills the View Palette: the Task Pane opens with it.
  const paletteOf = drw?.palette ? drw : null;
  useEffect(() => {
    if (paletteOf) setTaskPane(true);
  }, [paletteOf]);
  const leftContent = drw ? (
    (drawingPM(app, drw, <Standard3ViewPM app={app} session={drw} />) ?? <DrawingTree app={app} session={drw} />)
  ) : configTab ? (
    <ConfigurationManager
      app={app}
      ctx={ctx}
      onMenu={(x, y, spec) => {
        setCtxBar(null);
        setCtxMenu({ x, y, spec });
      }}
    />
  ) : app.asm ? (
    app.asm.matePM ? (
      <MatePM app={app} />
    ) : app.asm.movePM ? (
      <MovePM app={app} />
    ) : app.asm.interferencePM ? (
      <InterferencePM app={app} />
    ) : (
      <AssemblyTree
        app={app}
        onContext={(x, y, item) => {
          setCtxBar(null);
          setCtxMenu({ x, y, spec: buildMenu(ctx, item, "tree") });
        }}
      />
    )
  ) : app.pm ? <PropertyManager app={app} ctx={ctx} /> : sketchSel ? (
    <SketchSelectionPM app={app} ctx={ctx} />
  ) : (
    <FeatureTree
      app={app}
      ctx={ctx}
      onContext={(x, y, item) => {
        setCtxBar(null);
        setCtxMenu({ x, y, spec: buildMenu(ctx, item, "tree") });
      }}
    />
  );
  const an = app.sketch?.analysis;
  const status = an ? (an.status === "full" ? "Fully Defined" : an.status === "over" ? "Over Defined" : an.status === "unsolved" ? "Unsolvable" : "Under Defined") : null;

  return (
    <div className="shell" onContextMenu={(e) => e.preventDefault()}>
      <TopBar app={app} ctx={ctx} />
      <CommandManager app={app} ctx={ctx} />
      <div className="main">
        {treePane && (
          <div className="leftpane">
            <div className="lp-tabs">
              <button
                className={!app.pm && !configTab ? "on" : ""}
                title="FeatureManager Design Tree"
                data-tab-tree=""
                onClick={() => {
                  app.leftTab = "tree";
                  app.changed();
                }}
              >
                <Icon name="part" size={16} />
              </button>
              <button className={app.pm ? "on" : ""} title="PropertyManager">
                <Icon name="options" size={16} />
              </button>
              <button
                className={configTab ? "on" : ""}
                title={isNative() ? "ConfigurationManager" : "ConfigurationManager (needs the OpenCAD desktop app)"}
                data-tab-config=""
                disabled={!isNative()}
                onClick={() => {
                  app.leftTab = "config";
                  app.changed();
                }}
              >
                <Icon name="configuration" size={16} />
              </button>
              <button title="DisplayManager (not yet implemented)" disabled>
                <Icon name="appearance" size={16} />
              </button>
            </div>
            <Fragment key={shownId}>{leftContent}</Fragment>
          </div>
        )}
        <div className="docs">
        {app.documents.multiple && <DocTabs app={app} ctx={ctx} />}
        <div
          className="graphics"
          style={gfxStyle}
          onPointerDownCapture={(e) => {
            if ((e.target as HTMLElement).closest?.(".mate-popup, .flyout")) return;
            const r = e.currentTarget.getBoundingClientRect();
            lastPress.current = [e.clientX - r.left, e.clientY - r.top];
          }}
        >
          <div className="gl-host" ref={host} />
          {drw && <SheetView key={shownId} app={app} session={drw} ctx={ctx} />}
          {noGraphics && (
            <div className="no-graphics" role="alert">
              {noGraphics}
            </div>
          )}
          {!drw && <HeadsUpToolbar app={app} ctx={ctx} />}
          {!drw && app.opt("general.confirmationCorner") !== false && <ConfirmationCorner app={app} ctx={ctx} />}
          {drw ? null : app.pm || app.asm?.inPM ? <FlyoutTree app={app} ctx={ctx} /> : <Breadcrumbs app={app} />}
          {drw?.computing && <div className="rebuilding">Updating views…</div>}
          {app.asm?.matePM && app.asm.matePM.picks.length === 2 && !app.asm.matePM.popupClosed && !app.asm.matePM.picks.some((p) => p.missing) && (
            <MatePopup app={app} x={lastPress.current[0]} y={lastPress.current[1]} />
          )}
          {app.asm?.smart && (
            // SmartMates (G1d): the proposed mate's type at the pointer, as SOLIDWORKS shows its icon.
            <div className="smart-pointer" data-smart-pointer={app.asm.smart.proposal?.type ?? ""} style={{ left: app.asm.smart.at[0] + 14, top: app.asm.smart.at[1] + 14 }}>
              <Icon name="mate" size={14} />
              {app.asm.smart.proposal?.label ?? ""}
            </div>
          )}
          {app.modify && (app.editor || app.modify.target) && <ModifyBox key={app.modify.dimId} app={app} />}
          {app.measureOpen && !drw && <MeasureDialog app={app} ctx={ctx} />}
          {app.massPropsOpen && !drw && <MassPropsDialog key={shownId} app={app} onClose={() => ui.showMassProps()} />}
          {app.asm?.isolated && (
            <div className="isolate-bar" data-isolate-bar="">
              <span>Isolate</span>
              <label>
                Visibility of removed components{" "}
                <select
                  data-isolate-others=""
                  value={app.asm.isolated.others}
                  onChange={(e) => {
                    app.asm!.isolated!.others = e.target.value as "hidden" | "transparent" | "wireframe";
                    app.changed();
                  }}
                >
                  <option value="wireframe">Wireframe</option>
                  <option value="transparent">Transparent</option>
                  <option value="hidden">Hidden</option>
                </select>
              </label>
              <button className="btn" data-exit-isolate="" onClick={() => app.asm?.exitIsolate()}>
                Exit Isolate
              </button>
            </div>
          )}
          {app.filterBar && <FilterBar app={app} />}
          {app.selectOther && <SelectOtherList app={app} />}
          {orient && <OrientationDialog app={app} ctx={ctx} onClose={closeOrient} />}
          {app.message && (
            <div className={`toast ${app.message.kind}`} onClick={() => ((app.message = null), app.changed())}>
              {app.message.text}
            </div>
          )}
          {app.rebuilding && <div className="rebuilding">Rebuilding…</div>}
          {!app.kernelReady && <div className="loading">Loading geometry kernel…</div>}
        </div>
        </div>
        <div className={`taskpane ${taskPane ? "open" : ""}`}>
          <div className="tp-strip">
            {["home", "open", "part", ...(drw ? ["modelView"] : []), "appearance", "options"].map((n) => (
              <button key={n} onClick={() => setTaskPane((t) => !t)} title={n === "modelView" ? "View Palette" : "Task Pane"} data-task-pane={n}>
                <Icon name={n} size={16} />
              </button>
            ))}
          </div>
          {taskPane && (
            <div className="tp-body">
              {drw ? (
                <ViewPalette app={app} session={drw} />
              ) : (
                <>
                  <div className="tp-title">Task Pane</div>
                  <p className="muted">Design Library, File Explorer and Appearances are planned (see docs/ROADMAP.md).</p>
                  <button className="btn" onClick={() => ui.openFile()}>Open a part…</button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="bottomtabs">
        {drw ? (
          <SheetTabs app={app} ctx={ctx} session={drw} />
        ) : (
          <>
            <span className="on">Model</span>
            <span className="muted">3D Views</span>
          </>
        )}
      </div>
      <div className="statusbar">
        <span>OpenCAD — parametric 3D CAD</span>
        <span className="grow" />
        {app.sketch && <CursorCoord app={app} />}
        {status && <span className={`sk-status ${an!.status}`}>{status}</span>}
        <span>{drw ? `Editing ${drw.sheet().name}` : app.sketch ? "Editing Sketch" : app.asm ? "Editing Assembly" : "Editing Part"}</span>
        {app.asm?.built && <span title="Degrees of freedom of the assembly">{app.asm.built.dof} DOF</span>}
        {drw && <span title="Sheet scale">{`${drw.sheet().scale[0]}:${drw.sheet().scale[1]}`}</span>}
        <span>{drw ? drw.doc.units : app.doc.units}</span>
        {app.result && <span className="muted" title="Last rebuild time">{app.result.timeMs.toFixed(0)} ms</span>}
      </div>
      {ctxMenu && <ContextMenu x={ctxMenu.x} y={ctxMenu.y} spec={ctxMenu.spec} ctx={ctx} onClose={() => setCtxMenu(null)} />}
      {ctxBar && !ctxMenu && <ContextToolbar x={ctxBar.x} y={ctxBar.y} rows={ctxBar.rows} ctx={ctx} onClose={() => setCtxBar(null)} />}
      {compProps && app.asm && <ComponentPropsDialog app={app} id={compProps} onClose={() => setCompProps(null)} />}
      {app.configDialog && <ConfigDialog app={app} />}
      {app.sheetDialog && (
        <SheetFormatDialog
          app={app}
          state={app.sheetDialog}
          onClose={() => {
            app.sheetDialog = null;
            app.changed();
          }}
        />
      )}
      {deleteId && <ConfirmDeleteDialog app={app} id={deleteId} onClose={() => setDeleteId(null)} />}
      {saveModified && (
        <SaveModifiedDialog
          mode={saveModified.mode}
          docs={saveModified.docs}
          onSave={(keys) => saveModified.done(keys)}
          onDontSave={() => saveModified.done("discard")}
          onCancel={() => saveModified.done(null)}
        />
      )}
      {saveAsk && (
        <SaveChangesDialog
          name={app.docName()}
          onSave={async () => {
            if (!(await ui.saveFile(false))) return; // save picker cancelled: stay in the dialog
            setSaveAsk(null);
            saveAsk.then();
          }}
          onDontSave={() => {
            setSaveAsk(null);
            saveAsk.then();
          }}
          onCancel={() => setSaveAsk(null)}
        />
      )}
      {gesture && vp && <GestureWheel x={gesture.x} y={gesture.y} dir={gesture.dir} labels={vp.gestureCommands().map((c) => c.label)} />}
      {shortcutBar && <ShortcutBar x={shortcutBar.x} y={shortcutBar.y} ctx={ctx} onClose={() => setShortcutBar(null)} />}
      {dialog === "options" && <OptionsDialog app={app} vp={vp} initialPage={optionsPage} onClose={() => setDialog(null)} />}
      <TooltipLayer />
      <DocSwitcher app={app} />
      {dialog === "material" && <MaterialDialog app={app} onClose={() => setDialog(null)} />}
      {dialog === "equations" && <EquationsDialog app={app} onClose={() => setDialog(null)} />}
      {dialog === "about" && <AboutDialog onClose={() => setDialog(null)} />}
      {/* The browser's Open / Save As over the workspace (W1e); nothing in the desktop app. */}
      <FileDialogHost />
    </div>
  );
}

/** The FeatureManager fly-out shown in the graphics area while a PropertyManager is open. */
function FlyoutTree({ app, ctx }: { app: App; ctx: Ctx }) {
  const [open, setOpen] = useState(false);
  // An assembly's PropertyManagers pick its planes and origins from the fly-out tree.
  const shown = open || !!app.asm?.inPM;
  return (
    <div className={`flyout ${shown ? "open" : ""}`} data-flyout="">
      <div className="flyout-head" onClick={() => setOpen(!open)}>
        <span>{shown ? "▾" : "▸"}</span> <Icon name={app.asm ? "assembly" : "part"} size={14} /> {app.docName()}
      </div>
      {shown && (app.asm ? <AssemblyTree app={app} compact onContext={() => {}} /> : <FeatureTree app={app} ctx={ctx} compact onContext={() => {}} />)}
    </div>
  );
}

function CursorCoord({ app }: { app: App }) {
  useSyncExternalStore(app.subscribeCursor, app.getCursorVersion);
  const cs = app.cursorSketch;
  if (!cs) return null;
  const u = UNIT_INFO[app.doc.units].length;
  return <span className="coord">{`${formatLength(cs[0], app.doc.units)}${u}  ${formatLength(cs[1], app.doc.units)}${u}  0${u}`}</span>;
}

/** Breadcrumbs: the selected item's path, top-left of the graphics area. */
function Breadcrumbs({ app }: { app: App }) {
  if (app.opt("display.breadcrumbs") === false) return null;
  const s = app.selection[app.selection.length - 1];
  if (!s) return null;
  const std: Record<string, string> = { front: "Front Plane", top: "Top Plane", right: "Right Plane" };
  let label = "";
  let icon = "generic";
  if (s.kind === "plane") (label = std[s.id] ?? app.featureById(s.id)?.name ?? ""), (icon = "plane");
  else if (s.kind === "feature") {
    const f = app.featureById(s.id);
    label = f?.name ?? "";
    icon = f?.type === "sketch" ? "sketch" : f?.type ?? "generic";
  } else if (s.kind === "face" || s.kind === "edge" || s.kind === "vertex") (label = `${s.kind[0].toUpperCase()}${s.kind.slice(1)}<${s.id + 1}>`), (icon = "part");
  else if (s.kind === "origin") (label = "Origin"), (icon = "origin");
  else return null;
  return (
    <div className="breadcrumbs">
      <span className="crumb">
        <Icon name="part" size={14} />
      </span>
      <span className="crumb">
        <Icon name={icon} size={14} /> {label}
      </span>
    </div>
  );
}
