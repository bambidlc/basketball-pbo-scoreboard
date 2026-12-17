import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { api } from "./api";
import { TopBar } from "./components/Brand";
import { Alert, CenterLoad } from "./components/ui";
import { drafts, remember } from "./session";
import { resumeUploads } from "./uploads";
import type { MePayload } from "./types";

type PortalCtx = { me: MePayload; refresh: () => Promise<MePayload | undefined>; setMe: (me: MePayload) => void };
const Ctx = createContext<PortalCtx | null>(null);

// Confirm the signed session before rendering any club data.
const CACHE_KEY = "acb-me";

export function PortalLayout({ children }: { children: ReactNode }) {
  const [me, setMeState] = useState<MePayload | undefined>();
  const [error, setError] = useState("");
  const setMe = useCallback((value: MePayload) => {
    drafts.clear(CACHE_KEY);
    setMeState(value);
  }, []);
  const refresh = useCallback(async () => {
    try {
      const value = await api.get<MePayload>("/api/me");
      setMe(value);
      setError("");
      if (value.me) remember({ clubId: value.club.id, clubName: value.club.name, email: value.me });
      return value;
    } catch (e) {
      setError((e as Error).message);
      return undefined;
    }
  }, [setMe]);
  useEffect(() => {
    void refresh().then((value) => value && resumeUploads());
  }, [refresh]);

  return (
    <>
      <TopBar clubName={me?.club.name || " "} />
      {me ? (
        <Ctx.Provider value={{ me, refresh, setMe }}>{children}</Ctx.Provider>
      ) : error ? (
        <div className="center-load">
          <div style={{ display: "grid", gap: 14, maxWidth: 440, padding: 20 }}>
            <Alert kind="warn" title="No pudimos cargar su club">
              {error}
            </Alert>
            <button type="button" className="btn btn--blue" onClick={() => void refresh()}>
              <RefreshCw /> Reintentar
            </button>
          </div>
        </div>
      ) : (
        <CenterLoad />
      )}
    </>
  );
}

export function usePortal() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("usePortal outside PortalLayout");
  return ctx;
}

export function clearPortalCache() {
  drafts.clear(CACHE_KEY);
}
