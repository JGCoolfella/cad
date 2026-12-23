/**
 * Messages between the page, the engine worker and the geometry host workers (OVERHAUL_PLAN
 * W1b). The page sends the webview's commands (`invoke`) to the engine worker; the engine
 * worker sends part jobs to its host workers. Bytes travel as transferred `ArrayBuffer`s.
 */
import type { WorkFile } from "./workspace";

/** Page → engine worker. */
export type EngineIn =
  | { type: "start"; moduleUrl: string; hosts: number; budgetMb: number; faults?: boolean; hostTimeoutMs?: number; meshes?: MessagePort }
  | { type: "invoke"; id: number; cmd: string; args: unknown }
  /** The engine module's file system (`/work`): a file written, read or listed (test hooks). */
  | { type: "fs"; id: number; op: "write" | "read" | "list" | "mkdir"; path: string; data?: ArrayBuffer }
  /** The workspace's copy (W1e): files written into `/work`, or removed (`clear`: everything in
   * `/work`). Not reported back as the engine's changes. */
  | { type: "mirror"; id: number; files: WorkFile[]; remove?: string[]; clear?: boolean }
  /** Memory of the engine worker and its host workers (W1e measurements). */
  | { type: "memory"; id: number };

/** Engine worker → page. */
export type EngineOut =
  | { type: "ready"; identity: Identity; startMs: number }
  /** `files`: what the request wrote, removed or renamed in `/work` (the page writes it to the
   * workspace before answering, W1e). */
  | { type: "reply"; id: number; ok: true; json?: ArrayBuffer; bytes?: ArrayBuffer; stats?: RequestStats; files?: WorkFile[] }
  | { type: "reply"; id: number; ok: false; error: string; files?: WorkFile[] }
  /** The engine itself trapped or aborted: everything it held is gone (the page starts another). */
  | { type: "fatal"; error: string };

/** Memory of the engine worker and its host workers, MB of WebAssembly memory (it never
 * shrinks, so it is also the peak; Chromium allows 4 GB per worker). */
export interface WorkerMemory {
  engineMb: number;
  /** Per host worker slot: its current worker's memory and the largest any worker reached (0: never started). */
  hosts: { mb: number; peakMb: number }[];
  /** Host workers started (all time). */
  hostsStarted: number;
}

/** What the engine module says it is (`oc_identity`). */
export interface Identity {
  kernel: string;
  occt: string;
  app: string;
}

/** How a request went in the engine worker (W1b measurements). */
export interface RequestStats {
  /** Times the request was deferred for parts regenerated on host workers. */
  deferrals: number;
  /** Parts regenerated on host workers for it. */
  hostParts: number;
  /** Time spent in the engine module (all runs), and waiting for host workers. */
  engineMs: number;
  hostsMs: number;
}

/** Engine worker → the mesh port (the render worker, W1c): a display mesh the engine made,
 * by the handle its reply names (`RenderMesh::to_bytes`), the render worker's own message. */
export type { MeshMessage as MeshOut } from "./render-protocol";

/** Engine worker → host worker. */
export type HostIn = { type: "start"; moduleUrl: string; faults?: boolean } | { type: "job"; job: ArrayBuffer };

/** Host worker → engine worker. */
export type HostOut =
  | { type: "ready"; startMs: number; memoryMb: number }
  | { type: "done"; kind: number; payload: ArrayBuffer; memoryMb: number }
  /** The host trapped or aborted (it closes itself; its part fails). */
  | { type: "died"; error: string };
