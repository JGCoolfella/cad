/**
 * The browser's Open and Save As dialog (OVERHAUL_PLAN W1e): what `app_pick_file` shows in
 * the browser on the native engine, where there is no native dialog. It browses the
 * workspace (`src/web/workspace.ts`: a folder of the user's, or the browser's own storage)
 * and answers a path the engine knows (`/work/...`), as the native dialog answers a path on
 * disk, so Open, Save, Save As, Insert Components and Export work by path as in the desktop
 * app. Laid out as Windows' common dialog: the folder and its contents, File name, the file
 * types, Open or Save and Cancel; Save asks before replacing a file.
 *
 * The browser's own: the workspace itself (choose a folder of the user's, where the browser
 * allows it; the folder of an earlier visit again, which needs a click; the browser's
 * storage), importing files or a folder into it, and downloading a file or a zip of a folder.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "./icons";
import { Workspace, enginePath, picker, workspace, workspacePath, type Entry, type PickRequest } from "../web/workspace";

/** The file types offered, as the native dialog's (`crates/oc-app/src/dialog.rs`). */
const TYPES: Record<string, { label: string; ext: string[] }> = {
  open: { label: "OpenCAD Files (*.ocpart; *.ocasm; *.ocdrw; *.step; *.stp)", ext: ["ocpart", "ocasm", "ocdrw", "step", "stp"] },
  part: { label: "OpenCAD Part (*.ocpart)", ext: ["ocpart"] },
  assembly: { label: "OpenCAD Assembly (*.ocasm)", ext: ["ocasm"] },
  drawing: { label: "OpenCAD Drawing (*.ocdrw)", ext: ["ocdrw"] },
  step: { label: "STEP AP203/214/242 (*.step; *.stp)", ext: ["step", "stp"] },
  stl: { label: "STL (*.stl)", ext: ["stl"] },
};
const ALL = { label: "All Files (*.*)", ext: [] as string[] };

/** The extension a saved file gets when its name has none (the native dialog's `lpstrDefExt`). */
const defaultExt = (kinds: string[]) => ({ assembly: "ocasm", drawing: "ocdrw", step: "step", stl: "stl" })[kinds[0] as "assembly"] ?? "ocpart";

const parent = (dir: string) => dir.split("/").slice(0, -1).join("/");
const extOf = (name: string) => (/\.([^./]+)$/.exec(name)?.[1] ?? "").toLowerCase();
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.ceil(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Folders remembered between dialogs (as Windows remembers the last folder per program). */
let lastDir = "";

export function FileDialogHost() {
  const req = useSyncExternalStore(
    (f) => picker.subscribe(f),
    () => picker.current,
  );
  const ws = workspace();
  if (!req || !ws) return null;
  return <FileDialog key={String(req.save) + req.kinds.join() + req.name} ws={ws} req={req} done={req.done} />;
}

function FileDialog({ ws, req, done }: { ws: Workspace; req: PickRequest; done: (path: string | null) => void }) {
  const types = useMemo(() => [...req.kinds.map((k) => TYPES[k]).filter(Boolean), ALL], [req.kinds]);
  const [type, setType] = useState(0);
  const [dir, setDir] = useState(() => {
    // Save As starts where the suggested name says, else where the last dialog was.
    const at = req.name ? workspacePath(req.name) : null;
    return at !== null && at.includes("/") ? parent(at) : lastDir;
  });
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [name, setName] = useState(() => (req.name ? req.name.replace(/\\/g, "/").split("/").pop()! : ""));
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [replace, setReplace] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rev, setRev] = useState(0);
  /** Create New Folder: the new folder's name being typed in the list. */
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const off = ws.subscribe(() => setRev((r) => r + 1));
    return () => void off();
  }, [ws]);
  // Files changed in the folder from outside reach the engine when the dialog opens.
  useEffect(() => {
    void ws.sync().catch((e) => setError(String((e as Error)?.message ?? e)));
  }, [ws]);
  useEffect(() => {
    let live = true;
    ws.list(dir).then(
      (es) => live && (setEntries(es), setError(null)),
      () => {
        // The folder is gone (or this is another workspace): its top.
        if (live && dir) setDir("");
        else if (live) setEntries([]);
      },
    );
    return () => {
      live = false;
    };
  }, [ws, dir, rev]);

  const shown = (entries ?? []).filter((e) => e.folder || !types[type].ext.length || types[type].ext.includes(extOf(e.name)));
  const close = (path: string | null) => {
    lastDir = dir;
    done(path);
  };

  /** Open or Save with what the name box says. */
  const accept = async (typed = name) => {
    const n = typed.trim().replace(/\\/g, "/");
    if (!n) return;
    const rel = (n.startsWith("/") ? n.replace(/^\/+/, "") : dir ? `${dir}/${n}` : n).replace(/\/+$/, "");
    if (await ws.isFolder(rel)) {
      setDir(rel);
      setName("");
      return;
    }
    if (!req.save) {
      if (!(await ws.exists(rel))) return setError(`${n}\nFile not found. Check the file name and try again.`);
      return close(enginePath(rel));
    }
    const full = extOf(rel) ? rel : `${rel}.${defaultExt(req.kinds)}`;
    if (parent(full) && !(await ws.isFolder(parent(full)))) return setError(`${parent(full)}\nThe folder does not exist.`);
    if (await ws.exists(full)) return setReplace(full);
    close(enginePath(full));
  };

  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
      setError(null);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
      setRev((r) => r + 1);
    }
  };

  const crumbs = ["", ...dir.split("/").filter(Boolean).map((_, i, a) => a.slice(0, i + 1).join("/"))];
  return (
    <div className="modal-bg" onMouseDown={() => close(null)}>
      <div
        className="modal file-dialog"
        role="dialog"
        aria-label={req.save ? "Save As" : "Open"}
        data-file-dialog={req.save ? "save" : "open"}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") replace ? setReplace(null) : close(null);
          e.stopPropagation();
        }}
      >
        <div className="modal-head">
          {req.save ? "Save As" : "Open"}
          <button onClick={() => close(null)}>✕</button>
        </div>
        <div className="fd-bar">
          <span className="muted">Look in:</span>
          <span className="fd-crumbs" data-fd-dir={dir}>
            {crumbs.map((c, i) => (
              <span key={c}>
                {i > 0 && <span className="muted"> › </span>}
                <button className="fd-crumb" onClick={() => setDir(c)}>
                  {i === 0 ? ws.name : c.split("/").pop()}
                </button>
              </span>
            ))}
          </span>
          <button className="btn small" title="Up One Level" disabled={!dir} onClick={() => setDir(parent(dir))}>
            ↑
          </button>
          <button
            className="btn small"
            title="Create New Folder"
            data-fd-newfolder=""
            onClick={() => {
              const taken = new Set((entries ?? []).map((e) => e.name.toLowerCase()));
              let n = "New folder";
              for (let k = 2; taken.has(n.toLowerCase()); k++) n = `New folder (${k})`;
              setNewFolder(n);
            }}
          >
            New Folder
          </button>
        </div>
        <div className="fd-list" data-fd-list="">
          <div className="fd-row fd-head">
            <span>Name</span>
            <span>Date modified</span>
            <span>Size</span>
          </div>
          {entries === null && <div className="muted fd-empty">Reading…</div>}
          {newFolder !== null && (
            <div className="fd-row sel">
              <span className="fd-name">
                <Icon name="folder" size={14} />{" "}
                <input
                  autoFocus
                  data-fd-newfolder-name=""
                  value={newFolder}
                  onChange={(e) => setNewFolder(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  onBlur={() => setNewFolder(null)}
                  onKeyDown={(e) => {
                    const n = newFolder.trim().replace(/[\\/]/g, "");
                    if (e.key === "Enter" && n) void act(() => ws.mkdir(dir ? `${dir}/${n}` : n)).then(() => setNewFolder(null));
                    if (e.key === "Escape") setNewFolder(null);
                    e.stopPropagation();
                  }}
                />
              </span>
            </div>
          )}
          {entries !== null && !shown.length && newFolder === null && <div className="muted fd-empty">This folder is empty.</div>}
          {shown.map((e) => (
            <div
              key={e.path}
              className={`fd-row ${selected === e.path ? "sel" : ""}`}
              data-fd-entry={e.path}
              onClick={() => {
                setSelected(e.path);
                if (!e.folder) setName(e.name);
              }}
              onDoubleClick={() => {
                if (e.folder) {
                  setDir(e.path);
                  setSelected(null);
                } else void accept(e.name);
              }}
            >
              <span className="fd-name">
                <Icon name={e.folder ? "folder" : extOf(e.name) === "ocasm" ? "assembly" : extOf(e.name) === "ocdrw" ? "drawing" : "part"} size={14} /> {e.name}
              </span>
              <span className="muted">{e.folder ? "" : new Date(e.modified).toLocaleString()}</span>
              <span className="muted">{e.folder ? "" : size(e.size)}</span>
            </div>
          ))}
        </div>
        <div className="fd-fields">
          <label>File name:</label>
          <input
            autoFocus
            data-fd-name=""
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void accept();
            }}
          />
          <label>{req.save ? "Save as type:" : "Files of type:"}</label>
          <select data-fd-type="" value={type} onChange={(e) => setType(Number(e.target.value))}>
            {types.map((t, i) => (
              <option key={t.label} value={i}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        {error && (
          <div className="fd-error" data-fd-error="">
            {error}
          </div>
        )}
        <div className="fd-foot">
          <div className="fd-ws">
            <span className="muted" data-fd-workspace={ws.kind} title={ws.kind === "browser" ? "Kept by this browser on this computer. Download a copy to keep it elsewhere." : "A folder on this computer."}>
              Workspace: {ws.kind === "browser" ? "Browser storage" : ws.root.name}
            </span>
            {ws.pending && (
              <button className="btn small" disabled={busy} onClick={() => void act(() => ws.reconnect())}>
                Reopen {ws.pending.name}
              </button>
            )}
            {Workspace.canChooseFolder() && (
              <button className="btn small" disabled={busy} data-fd-choose="" onClick={() => void act(() => ws.chooseFolder().then(() => setDir("")))}>
                Choose Folder…
              </button>
            )}
            {ws.kind === "folder" && (
              <button className="btn small" disabled={busy} onClick={() => void act(() => ws.useBrowserStorage().then(() => setDir("")))}>
                Use Browser Storage
              </button>
            )}
            <button className="btn small" disabled={busy} data-fd-import="" onClick={() => filesInput.current?.click()}>
              Import Files…
            </button>
            <button className="btn small" disabled={busy} data-fd-import-folder="" onClick={() => folderInput.current?.click()}>
              Import Folder…
            </button>
            <button className="btn small" disabled={busy} data-fd-download="" title="Downloads the selected file, or the folder shown as a zip" onClick={() => void act(() => ws.download(selected ?? dir))}>
              Download
            </button>
            <input ref={filesInput} type="file" multiple hidden data-fd-import-input="" onChange={(e) => e.target.files && void act(() => ws.importFiles(e.target.files!, dir))} />
            <input ref={folderInput} type="file" hidden {...{ webkitdirectory: "" }} data-fd-import-folder-input="" onChange={(e) => e.target.files && void act(() => ws.importFiles(e.target.files!, dir))} />
          </div>
          <div className="sc-buttons">
            <button className="btn primary" data-fd-ok="" disabled={busy} onClick={() => void accept()}>
              {req.save ? "Save" : "Open"}
            </button>
            <button className="btn" data-fd-cancel="" onClick={() => close(null)}>
              Cancel
            </button>
          </div>
        </div>
        {replace && (
          <div className="modal-bg" onMouseDown={() => setReplace(null)}>
            <div className="modal save-changes" role="alertdialog" aria-label="Confirm Save As" data-fd-replace={replace} onMouseDown={(e) => e.stopPropagation()}>
              <div className="modal-head">Confirm Save As</div>
              <div className="sc-body">
                <div className="sc-q">{replace.split("/").pop()} already exists.</div>
                <div>Do you want to replace it?</div>
              </div>
              <div className="sc-buttons">
                <button className="btn primary" autoFocus data-fd-replace-yes="" onClick={() => close(enginePath(replace))}>
                  Yes
                </button>
                <button className="btn" data-fd-replace-no="" onClick={() => setReplace(null)}>
                  No
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
