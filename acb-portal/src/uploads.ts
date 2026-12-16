// Upload queue for documents (birth certificates, federation cards, photos).
//
// Built for registration day: many files, phones, weak signal.
//   * Every file is shrunk and written to this device (IndexedDB) before it is
//     sent, so a refresh, a closed tab or a dead signal never loses it.
//   * Two files go up at a time, each with real progress.
//   * A failed upload waits and tries again by itself (and right away when the
//     connection comes back); it is only dropped when the server says the file
//     itself is not acceptable.
//   * Whatever was still pending is resumed the next time the portal opens.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { ApiError, fileToUpload, putWithProgress } from "./api";

export type UploadOwner = "club" | "team" | "player";
export type UploadJob = {
  key: string;
  owner: UploadOwner;
  id: number;
  field: string;
  label: string;
  name: string;
  /** queued → uploading → (done: removed) · waiting = will retry by itself · error = the file was rejected */
  status: "preparing" | "queued" | "uploading" | "waiting" | "error";
  progress: number;
  error?: string;
  attempts: number;
};
type Stored = { key: string; owner: UploadOwner; id: number; field: string; label: string; name: string; data: string; at: number };

export const uploadKey = (owner: string, id: number, field: string) => `${owner}/${id}/${field}`;

const MAX_PARALLEL = 2;
const RETRY_MS = [4000, 8000, 15_000, 30_000, 60_000];
const jobs = new Map<string, UploadJob>();
const payloads = new Map<string, Stored>();
const timers = new Map<string, number>();
let snapshot: UploadJob[] = [];
const listeners = new Set<() => void>();
let running = 0;

function publish() {
  snapshot = Array.from(jobs.values());
  listeners.forEach((fn) => fn());
}
function patch(key: string, change: Partial<UploadJob>) {
  const job = jobs.get(key);
  if (!job) return;
  jobs.set(key, { ...job, ...change });
  publish();
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Every upload still on its way (for the summary chip). */
export function useUploads() {
  return useSyncExternalStore(subscribe, () => snapshot);
}
/** The upload in progress for one document slot, if any. */
export function useUpload(key: string) {
  return useSyncExternalStore(subscribe, () => jobs.get(key));
}

export type UploadDone = { key: string; owner: UploadOwner; id: number; field: string; name: string; label: string };
/** Runs `handler` whenever a file finishes uploading (even one resumed from an earlier visit). */
export function useUploadDone(handler: (done: UploadDone) => void) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const on = (event: Event) => latest.current((event as CustomEvent<UploadDone>).detail);
    window.addEventListener("acb-upload-done", on);
    return () => window.removeEventListener("acb-upload-done", on);
  }, []);
}

// ------------------------------------------------------------- IndexedDB
let dbPromise: Promise<IDBDatabase | null> | null = null;
function db() {
  dbPromise ||= new Promise<IDBDatabase | null>((resolve) => {
    try {
      const open = indexedDB.open("acb-portal", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("uploads", { keyPath: "key" });
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => resolve(null);
      open.onblocked = () => resolve(null);
    } catch {
      resolve(null); // private mode / storage disabled: uploads still work, they just are not kept across a refresh
    }
  });
  return dbPromise;
}
async function store(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest | void) {
  const database = await db();
  if (!database) return undefined;
  return new Promise<unknown>((resolve) => {
    try {
      const tx = database.transaction("uploads", mode);
      const request = run(tx.objectStore("uploads"));
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      tx.onerror = () => resolve(undefined);
      tx.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

// ------------------------------------------------------------------ queue
function announce(job: UploadJob, name: string) {
  window.dispatchEvent(new CustomEvent("acb-upload-done", { detail: { key: job.key, owner: job.owner, id: job.id, field: job.field, name, label: job.label } }));
}

function pump() {
  if (running >= MAX_PARALLEL) return;
  const next = Array.from(jobs.values()).find((job) => job.status === "queued");
  if (!next) return;
  void send(next.key);
  pump();
}

async function send(key: string) {
  const job = jobs.get(key);
  const stored = payloads.get(key);
  if (!job || !stored) return;
  running += 1;
  patch(key, { status: "uploading", progress: 0.02, error: undefined, attempts: job.attempts + 1 });
  try {
    const result = await putWithProgress<{ name: string }>(`/api/files/${job.owner}/${job.id}/${job.field}`, { name: stored.name, data: stored.data }, (progress) =>
      patch(key, { progress }),
    );
    jobs.delete(key);
    payloads.delete(key);
    void store("readwrite", (s) => s.delete(key));
    publish();
    announce(job, result.name);
  } catch (e) {
    const error = e as ApiError;
    const attempts = jobs.get(key)?.attempts || 1;
    if (error.transient || error.status === 429 || error.status === 401 || error.status >= 500) {
      // Nothing wrong with the file: keep it on this device and try again by itself.
      patch(key, { status: "waiting", progress: 0, error: error.status === 401 ? "Entre de nuevo para terminar de subirlo" : "Esperando conexión para subirlo" });
      if (error.status !== 401) {
        window.clearTimeout(timers.get(key));
        timers.set(key, window.setTimeout(() => retry(key), RETRY_MS[Math.min(attempts - 1, RETRY_MS.length - 1)]));
      }
    } else {
      // The server looked at the file and said no (wrong type, too big, record gone).
      payloads.delete(key);
      void store("readwrite", (s) => s.delete(key));
      patch(key, { status: "error", progress: 0, error: error.message });
    }
  } finally {
    running -= 1;
    pump();
  }
}

function retry(key: string) {
  const job = jobs.get(key);
  if (!job || job.status !== "waiting") return;
  window.clearTimeout(timers.get(key));
  patch(key, { status: "queued" });
  pump();
}

/** Try again now (the "Reintentar" button, or the connection coming back). */
export function retryUploads(key?: string) {
  for (const job of Array.from(jobs.values())) if (job.status === "waiting" && (!key || job.key === key)) retry(job.key);
}

/** Forget a rejected upload so its slot shows "Subir" again. */
export function dismissUpload(key: string) {
  window.clearTimeout(timers.get(key));
  jobs.delete(key);
  payloads.delete(key);
  void store("readwrite", (s) => s.delete(key));
  publish();
}

/** Shrinks the file, keeps it on this device and uploads it. Returns once it is safely queued. */
export async function queueUpload(target: { owner: UploadOwner; id: number; field: string; label: string; maxSide?: number }, file: File) {
  const key = uploadKey(target.owner, target.id, target.field);
  window.clearTimeout(timers.get(key));
  jobs.set(key, { key, owner: target.owner, id: target.id, field: target.field, label: target.label, name: file.name, status: "preparing", progress: 0, attempts: 0 });
  publish();
  try {
    const payload = await fileToUpload(file, target.maxSide);
    const stored: Stored = { key, owner: target.owner, id: target.id, field: target.field, label: target.label, name: payload.name, data: payload.data, at: Date.now() };
    payloads.set(key, stored);
    await store("readwrite", (s) => s.put(stored));
    patch(key, { status: "queued", name: payload.name });
    pump();
  } catch {
    patch(key, { status: "error", error: "No pudimos leer ese archivo. Intente con otra foto o PDF." });
  }
}

let resumed = false;
/** Picks up the uploads a refresh, a closed tab or a lost signal left on this device. */
export async function resumeUploads() {
  if (resumed) {
    retryUploads();
    return;
  }
  resumed = true;
  const rows = ((await store("readonly", (s) => s.getAll())) as Stored[] | undefined) || [];
  const weekAgo = Date.now() - 7 * 86400_000;
  for (const row of rows) {
    if (!row?.key || jobs.has(row.key)) continue;
    if (row.at < weekAgo) {
      void store("readwrite", (s) => s.delete(row.key));
      continue;
    }
    payloads.set(row.key, row);
    jobs.set(row.key, { key: row.key, owner: row.owner, id: row.id, field: row.field, label: row.label, name: row.name, status: "queued", progress: 0, attempts: 0 });
  }
  publish();
  pump();
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => retryUploads());
  // Warn before closing only while a file is actually travelling: it is kept on this
  // device either way, but finishing now saves the person a second visit.
  window.addEventListener("beforeunload", (event) => {
    if (Array.from(jobs.values()).some((job) => job.status === "uploading" || job.status === "preparing")) event.preventDefault();
  });
}
