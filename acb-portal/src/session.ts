// What this device remembers between visits, so coming back is one tap:
// the last club and email used to sign in (never anything secret).
const KEY = "acb-last-club";

export type Remembered = { clubId: number; clubName: string; email: string };

export function remember(value: Remembered) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

export function recall(): Remembered | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY) || "null");
    return value && typeof value.email === "string" && value.email ? value : null;
  } catch {
    return null;
  }
}

export function forget() {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
}

/** Small JSON drafts kept on this device (forms survive a refresh, a closed tab or a dead battery). */
export const drafts = {
  load<T>(key: string): T | null {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  },
  save(key: string, value: unknown) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage full or unavailable: the server copy is still the source of truth */
    }
  },
  clear(key: string) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
};
