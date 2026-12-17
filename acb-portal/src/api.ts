// API client built for bad connections: every request has a timeout, is retried
// with backoff when the network or the server hiccups, and POSTs carry an
// idempotency key so a retry can never do the work twice. The connection state
// (offline / slow / reconnecting) is published for the banner at the top.
import { useSyncExternalStore } from "react";
import { navigate } from "./router";

export class ApiError extends Error {
  status: number;
  extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
  /** Nothing reached the server (offline, timeout) or it was briefly unavailable: worth trying again. */
  get transient() {
    return this.status === 0 || this.status === 502 || this.status === 503 || this.status === 504;
  }
}

// ------------------------------------------------------- connection state
export type Connection = { online: boolean; slow: boolean; retrying: boolean };
let connection: Connection = { online: typeof navigator === "undefined" || navigator.onLine !== false, slow: false, retrying: false };
const connectionListeners = new Set<() => void>();
let slowCount = 0;
let retryCount = 0;

function setConnection(patch: Partial<Connection>) {
  const next = { ...connection, ...patch };
  if (next.online === connection.online && next.slow === connection.slow && next.retrying === connection.retrying) return;
  connection = next;
  connectionListeners.forEach((fn) => fn());
}

function subscribeConnection(fn: () => void) {
  connectionListeners.add(fn);
  return () => {
    connectionListeners.delete(fn);
  };
}

export function useConnection() {
  return useSyncExternalStore(subscribeConnection, () => connection);
}

/** Resolves when the browser is back online (or right away if it already is). */
export function whenOnline(maxWaitMs = 30_000) {
  if (navigator.onLine !== false) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      window.removeEventListener("online", done);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(done, maxWaitMs);
    window.addEventListener("online", done);
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => setConnection({ online: true }));
  window.addEventListener("offline", () => setConnection({ online: false }));
}

// ----------------------------------------------------------------- requests
const RETRY_STATUS = new Set([502, 503, 504]);
const BACKOFF_MS = [700, 1500, 3000, 6000, 10_000];
const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export function newKey() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

type Options = {
  /** How many times to try again after a network failure or a 502/503/504. */
  retries?: number;
  timeoutMs?: number;
  /** Lets the browser finish the request while the page is closing (small bodies only). */
  keepalive?: boolean;
  /** Reuse the same key to make an explicit "try again" of a POST safe. */
  key?: string;
};

function failure(status: number, payload: unknown, path: string) {
  const { error, ...extra } = (payload || {}) as { error?: string };
  if (status === 401 && !path.startsWith("/api/login")) {
    try {
      window.localStorage.removeItem("acb-me"); // the cached copy of the club belongs to a session that ended
    } catch {
      /* ignore */
    }
    const back = window.location.pathname;
    navigate(`/mi-club${back.startsWith("/portal") ? `?next=${encodeURIComponent(back)}` : ""}`, { replace: true });
  }
  return new ApiError(status, error || "Ocurrió un error. Intente de nuevo.", extra);
}

const offlineMessage = () =>
  navigator.onLine === false
    ? "Sin conexión a internet. Lo que escribió sigue aquí; se enviará cuando vuelva la conexión."
    : "No pudimos conectar con el servidor. Lo que escribió sigue aquí; intente de nuevo en un momento.";

async function request<T>(method: string, path: string, body?: unknown, options: Options = {}): Promise<T> {
  const auth = /^\/api\/(register|login|clubs\/\d+\/enter)/.test(path);
  const retries = options.retries ?? (auth ? 0 : 4);
  const headers: Record<string, string> = { "X-Requested-With": "acb-portal" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method === "POST") headers["X-Idempotency-Key"] = options.key || newKey();
  const payload = body === undefined ? undefined : JSON.stringify(body);

  // The banner shows "conectando…" when an answer takes long (weak signal, or the server waking up).
  let isSlow = false;
  const slowTimer = window.setTimeout(() => {
    isSlow = true;
    slowCount += 1;
    setConnection({ slow: true });
  }, 4000);
  let retrying = false;
  const startRetrying = () => {
    if (retrying) return;
    retrying = true;
    retryCount += 1;
    setConnection({ retrying: true });
  };

  try {
    for (let attempt = 0; ; attempt += 1) {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), options.timeoutMs ?? 45_000);
      let response: Response;
      try {
        response = await fetch(path, { method, credentials: "same-origin", headers, body: payload, signal: controller.signal, keepalive: options.keepalive });
      } catch {
        window.clearTimeout(timer);
        if (attempt >= retries) throw new ApiError(0, offlineMessage());
        startRetrying();
        await wait(BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
        await whenOnline();
        continue;
      }
      window.clearTimeout(timer);
      if (RETRY_STATUS.has(response.status) && attempt < retries) {
        startRetrying();
        await wait(BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
        continue;
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw failure(response.status, data, path);
      setConnection({ online: true });
      return data as T;
    }
  } finally {
    window.clearTimeout(slowTimer);
    if (isSlow) slowCount -= 1;
    if (retrying) retryCount -= 1;
    setConnection({ slow: slowCount > 0, retrying: retryCount > 0 });
  }
}

export const api = {
  get: <T,>(path: string, options?: Options) => request<T>("GET", path, undefined, options),
  post: <T,>(path: string, body: unknown = {}, options?: Options) => request<T>("POST", path, body, options),
  put: <T,>(path: string, body: unknown, options?: Options) => request<T>("PUT", path, body, options),
  del: <T,>(path: string, options?: Options) => request<T>("DELETE", path, undefined, options),
};

/** Wakes the server up while the person is still reading the page (it sleeps when idle). */
export function warmUp() {
  void request("GET", "/api/health", undefined, { retries: 2 }).catch(() => undefined);
}

// ------------------------------------------------------------------ uploads
/**
 * PUT a file with upload progress (fetch cannot report it). One attempt:
 * the upload queue in uploads.ts decides when to try again.
 */
export function putWithProgress<T>(path: string, body: unknown, onProgress: (fraction: number) => void, timeoutMs = 240_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", path);
    xhr.withCredentials = true;
    xhr.timeout = timeoutMs;
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.setRequestHeader("X-Requested-With", "acb-portal");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.min(0.97, event.loaded / event.total));
    };
    xhr.onload = () => {
      let data: unknown = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(1);
        resolve(data as T);
      } else {
        reject(failure(xhr.status, data, path));
      }
    };
    const fail = () => reject(new ApiError(0, offlineMessage()));
    xhr.onerror = fail;
    xhr.ontimeout = fail;
    xhr.onabort = fail;
    xhr.send(JSON.stringify(body));
  });
}

/**
 * Read a File as base64. Photos are always shrunk first: a 6 MB phone picture
 * becomes a few hundred KB, which is what makes uploading on a weak signal work.
 * `maxSide` 1800 keeps a birth certificate readable; a carnet photo needs far less.
 */
export async function fileToUpload(file: File, maxSide = 1800): Promise<{ name: string; data: string }> {
  const isRaster = /^image\/(jpeg|png|webp|heic|heif)$/.test(file.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name);
  if (isRaster && file.size > 250_000) {
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#fff"; // transparent PNGs become white, not black
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close?.();
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
      if (blob && blob.size < file.size) return { name: file.name.replace(/\.\w+$/, "") + ".jpg", data: await blobToBase64(blob) };
    } catch {
      /* this browser cannot decode it (e.g. HEIC on Chrome): send the original file */
    }
  }
  return { name: file.name, data: await blobToBase64(file) };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
