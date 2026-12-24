/**
 * Global keyboard handling with SOLIDWORKS default shortcuts.
 * Shortcuts are customisable later via the same table.
 */
import { CMD, numberKey, runCommand, type Ctx } from "./commands";
import { isTauri } from "../native/tauri";

/** Map of normalised key chord → command id. */
export const DEFAULT_KEYMAP: Record<string, string> = {};
for (const c of Object.values(CMD)) {
  if (c.id.startsWith("window.")) continue; // {@link handleTabKey}
  if (c.shortcut) DEFAULT_KEYMAP[normalise(c.shortcut)] = c.id;
}

function normalise(chord: string) {
  const parts = chord.split("+").map((p) => p.trim().toLowerCase());
  const key = parts.pop()!;
  const mods = ["ctrl", "alt", "shift"].filter((m) => parts.includes(m));
  return [...mods, key === "space" ? " " : key].join("+");
}

export function chordOf(e: KeyboardEvent) {
  const mods: string[] = [];
  if (e.ctrlKey || e.metaKey) mods.push("ctrl");
  if (e.altKey) mods.push("alt");
  if (e.shiftKey) mods.push("shift");
  let k = e.key.toLowerCase();
  if (k === "spacebar") k = " ";
  if (/^digit\d$/i.test(e.code)) k = e.code.slice(5);
  return [...mods, k].join("+");
}

/** Keys of the document tabs (M1), by command. */
const TAB_KEYMAP: Record<string, string> = {};
for (const c of Object.values(CMD)) {
  if (!c.id.startsWith("window.")) continue;
  for (const k of c.keys ?? (c.shortcut ? [c.shortcut] : [])) TAB_KEYMAP[normalise(k)] = c.id;
}

/** The document tabs' keys: they work wherever the focus is, also in a PropertyManager's box. */
export function handleTabKey(e: KeyboardEvent, ctx: Ctx): boolean {
  const { app } = ctx;
  if (!app.documents.multiple) return false;
  if (app.switcher && !["Control", "Shift", "Tab"].includes(e.key) && e.code !== "Backquote") {
    if (e.key === "Escape") app.closeSwitcher(false);
    else if (e.key === "Enter") app.closeSwitcher();
    else if (e.key === "ArrowRight" || e.key === "ArrowDown") app.stepSwitcher(1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") app.stepSwitcher(-1);
    return true;
  }
  const chord = e.code === "Backquote" ? chordOf(e).replace(/[^+]+$/, "`") : chordOf(e);
  const n = /^(?:ctrl|alt)\+([1-9])$/.exec(chord)?.[1];
  if (n && chord === normalise(numberKey(app, Number(n), "tab"))) {
    runCommand(`window.tab${n}`, ctx);
    return true;
  }
  const id = TAB_KEYMAP[chord];
  // The browser's stand-ins stay free in the desktop app.
  if (!id || (isTauri() && chord === "alt+w")) return false;
  runCommand(id, ctx);
  return true;
}

export function handleKey(e: KeyboardEvent, ctx: Ctx): boolean {
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return false;
  const { app, vp } = ctx;
  // Sketch editor gets first refusal (Esc, A, Delete...).
  if (app.sketch && app.editor && !e.ctrlKey && !e.altKey) {
    if (app.editor.onKey(e.key)) return true;
  }
  if (e.key === "Escape") {
    if (app.drw?.pm) {
      // Esc ends the drawing's command (views placed so far stay).
      app.drw.closePM();
      return true;
    }
    if (app.drw?.selected.length) {
      app.drw.select([]);
      return true;
    }
    if (vp?.viewMode) {
      vp.setViewMode(null);
      return true;
    }
    if (app.modify) {
      app.modify = null;
      app.changed();
      return true;
    }
    if (app.asm?.placing) {
      app.asm.cancelPlacing();
      return true;
    }
    if (app.asm?.smart) {
      app.asm.smart.cancel();
      return true;
    }
    if (app.asm?.matePM) {
      app.asm.cancelMate();
      return true;
    }
    if (app.asm?.interferencePM) {
      app.asm.closeInterference();
      return true;
    }
    if (app.asm?.movePM) {
      if (app.asm.movePM.pickingEntity) app.asm.movePM.pickingEntity = false;
      else app.asm.closeMove();
      app.changed();
      return true;
    }
    if (app.pm) {
      app.cancelPM();
      return true;
    }
    if (app.pendingSketch) {
      app.pendingSketch = false;
      app.message = null;
      app.changed();
      return true;
    }
    if (app.measure.pickingProjection) {
      app.measure.pickingProjection = false;
      app.changed();
      return true;
    }
    if (app.measureOpen && !app.measure.pinned) {
      app.measureOpen = false;
      app.changed();
      return true;
    }
    if (app.massPropsOpen && !app.selection.length) {
      app.massPropsOpen = false;
      app.changed();
      return true;
    }
    app.clearSelection();
    return true;
  }
  // View manipulation with arrows.
  const inc = app.options.view.arrowKeyIncrement;
  const arrows: Record<string, [number, number]> = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
  const a = arrows[e.key.toLowerCase()];
  if (a && vp) {
    if (e.ctrlKey) vp.panStep(-a[0] * 40, -a[1] * 40);
    else if (e.altKey) vp.rollStep(a[0] * inc);
    else if (e.shiftKey) vp.rotateStep(a[0] * 90, a[1] * 90);
    else vp.rotateStep(a[0] * inc, a[1] * inc);
    return true;
  }
  // Enter with a PropertyManager open = OK (green check), as in SOLIDWORKS.
  if (e.key === "Enter" && !app.modify && app.pmHasOk()) {
    app.acceptPM();
    return true;
  }
  if (e.key === "Enter" && app.lastCommand && !app.pm && !app.modify) {
    runCommand(app.lastCommand, ctx);
    return true;
  }
  // Alt+1 to 8 are the standard views when Ctrl+number goes to the tabs.
  const id = DEFAULT_KEYMAP[ctx.app.opt<string>("tabs.numberKeys") === "ctrl" ? chordOf(e).replace(/^alt\+(?=\d$)/, "ctrl+") : chordOf(e)];
  if (id) {
    runCommand(id, ctx);
    return true;
  }
  return false;
}
