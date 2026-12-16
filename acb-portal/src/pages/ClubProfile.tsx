import { useCallback, useEffect, useRef, useState } from "react";
import { Cloud, CloudOff, CloudUpload, Image, Loader2, MessageSquare, PenLine, Users } from "lucide-react";
import { api, ApiError } from "../api";
import { Footer } from "../components/Brand";
import { FileUpload } from "../components/FileUpload";
import { ManagersEditor } from "../components/ManagersEditor";
import { Alert, TextArea, toast } from "../components/ui";
import { CanchaSection, ClubInfoSection, ColoresSection, DirectivaSection, SeguroSection, type ClubDraft, type SetClub } from "../clubForm";
import { usePortal } from "../portal";
import { drafts } from "../session";
import { useUploadDone } from "../uploads";
import { parseCourtDates, validateClub } from "../../shared/validation.js";
import type { Club, Issue, Manager, Validation } from "../types";

const RETRY_MS = [3000, 6000, 12_000, 20_000, 30_000];
const draftKey = (id: number) => `acb-club-draft-${id}`;

/**
 * The club's profile saves itself: a moment after the last change, again by
 * itself if the connection fails, and to this device in between so a refresh
 * never loses anything.
 */
export function ClubProfile() {
  const { me, setMe } = usePortal();
  const [club, setClub] = useState<ClubDraft>(() => {
    const saved = drafts.load<{ club: ClubDraft }>(draftKey(me.club.id));
    return { ...me.club, courtDates: parseCourtDates(me.club.courtDates), ...(saved?.club || {}) };
  });
  const [dirty, setDirty] = useState(() => Boolean(drafts.load(draftKey(me.club.id))));
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "offline" | "error">("idle");
  const [serverIssue, setServerIssue] = useState<Issue | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const clubRef = useRef(club);
  const meRef = useRef(me);
  const versionRef = useRef(0);
  const dirtyRef = useRef(dirty);
  const savingRef = useRef(false);
  const failuresRef = useRef(0);
  const blockedRef = useRef(false);
  clubRef.current = club;
  meRef.current = me;
  dirtyRef.current = dirty;

  const validation = validateClub(club) as Validation;
  const errors = serverIssue ? [serverIssue, ...validation.errors] : validation.errors;

  const set: SetClub = (key, value) => {
    setClub((c) => ({ ...c, [key]: value }));
    versionRef.current += 1;
    blockedRef.current = false;
    setServerIssue(null);
    setDirty(true);
  };

  const save = useCallback(async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    const version = versionRef.current;
    setSaveState("saving");
    try {
      // Something half-typed (a name too short, an encargado's email still being written) waits on this
      // device until it is complete; everything else is saved meanwhile.
      const pending = (validateClub(clubRef.current, { quick: true }).errors as Issue[]).filter((e) => e.field === "name" || e.field.startsWith("managers"));
      const payload: ClubDraft = { ...clubRef.current };
      if (pending.some((e) => e.field === "name")) delete payload.name;
      if (pending.some((e) => e.field.startsWith("managers"))) delete payload.managers;
      // The server only accepts the club's editable fields; anything else is ignored.
      const result = await api.put<{ club: Club; clubValidation: Validation }>("/api/club", { club: payload });
      failuresRef.current = 0;
      setMe({ ...meRef.current, club: result.club, clubValidation: result.clubValidation });
      if (versionRef.current === version && !pending.length) {
        setDirty(false);
        drafts.clear(draftKey(meRef.current.club.id));
      }
      setSaveState(pending.length ? "error" : "saved");
    } catch (e) {
      const error = e as ApiError;
      if (error.transient) {
        failuresRef.current += 1;
        setSaveState("offline");
        window.setTimeout(() => setRetryTick((n) => n + 1), RETRY_MS[Math.min(failuresRef.current - 1, RETRY_MS.length - 1)]);
      } else {
        // Something in the form is not acceptable (e.g. an email another club uses): wait for the person to fix it.
        blockedRef.current = true;
        setSaveState("error");
        if (typeof error.extra?.field === "string") setServerIssue({ section: "encargados", field: error.extra.field, message: error.message });
        toast(error.message, "error");
      }
    } finally {
      savingRef.current = false;
    }
  }, [setMe]);

  useEffect(() => {
    if (!dirty || blockedRef.current) return;
    const timer = window.setTimeout(() => void save(), failuresRef.current ? 400 : 1500);
    return () => window.clearTimeout(timer);
  }, [dirty, club, retryTick, save]);

  useEffect(() => {
    if (!dirty) return;
    const timer = window.setTimeout(() => drafts.save(draftKey(me.club.id), { at: Date.now(), club }), 250);
    return () => window.clearTimeout(timer);
  }, [dirty, club, me.club.id]);

  useEffect(() => {
    const flush = () => {
      if (document.visibilityState === "hidden" && dirtyRef.current && !blockedRef.current) void save();
    };
    const online = () => dirtyRef.current && setRetryTick((n) => n + 1);
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", flush);
    window.addEventListener("online", online);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("online", online);
    };
  }, [save]);

  useUploadDone((done) => {
    if (done.owner === "club" && done.id === me.club.id) {
      setMe({ ...meRef.current, club: { ...meRef.current.club, logoName: done.name } });
      toast("Logo subido");
    }
  });

  const badge =
    saveState === "saving" ? (
      <span className="save-state">
        <Loader2 className="spin" /> Guardando…
      </span>
    ) : saveState === "offline" && dirty ? (
      <span className="save-state save-state--dirty">
        <CloudUpload /> Guardado aquí · esperando conexión
      </span>
    ) : saveState === "error" ? (
      <span className="save-state save-state--error">
        <CloudOff /> Revise lo marcado para guardar
      </span>
    ) : dirty ? (
      <span className="save-state save-state--dirty">
        <PenLine /> Guardando cambios…
      </span>
    ) : (
      <span className="save-state save-state--ok">
        <Cloud /> Todo guardado
      </span>
    );

  const pending = [...validation.errors, ...validation.warnings];

  return (
    <>
      <main className="page">
        <div className="wrap" style={{ maxWidth: 1000 }}>
          <div className="page-head page-head--sticky">
            <div>
              <p className="eyebrow">Perfil</p>
              <h1 className="display">
                Datos del <em>club</em>
              </h1>
              <p className="lead">Se guarda solo mientras escribe. Complete lo que pueda hoy y continúe cuando quiera.</p>
            </div>
            {badge}
          </div>

          {pending.length > 0 && (
            <div style={{ marginBottom: 18 }}>
              <Alert kind={validation.errors.length ? "warn" : "info"} title={pending.length === 1 ? "Falta 1 dato" : `Faltan ${pending.length} datos`}>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                  {pending.map((i) => (
                    <li key={i.field}>{i.message}</li>
                  ))}
                </ul>
              </Alert>
            </div>
          )}

          <ClubInfoSection club={club} set={set} issues={errors} />
          <section className="form-section" id="encargados">
            <div className="form-section__head">
              <div className="form-section__icon">
                <Users />
              </div>
              <div>
                <div className="h3">Encargados y acceso al portal</div>
                <p>Cada encargado entra con su propio email y todos ven y editan lo mismo. Añada o quite personas cuando quiera.</p>
              </div>
            </div>
            <ManagersEditor value={(club.managers as Manager[]) || []} onChange={(v) => set("managers", v as never)} issues={errors} />
          </section>
          <ColoresSection club={club} set={set} />
          <section className="form-section">
            <div className="form-section__head">
              <div className="form-section__icon">
                <Image />
              </div>
              <div>
                <div className="h3">Logo del club</div>
                <p>Aparece en su portal. JPG o PNG.</p>
              </div>
            </div>
            <FileUpload
              owner="club"
              recordId={me.club.id}
              field="x_logo"
              label="Logo"
              hint="Suba el logo del club"
              accept="image/png,image/jpeg,image/webp"
              fileName={me.club.logoName}
              preview
              maxSide={800}
              onChange={(name) => setMe({ ...me, club: { ...me.club, logoName: name } })}
            />
          </section>
          <DirectivaSection club={club} set={set} issues={errors} />
          <SeguroSection club={club} set={set} issues={validation.warnings} />
          <CanchaSection club={club} set={set} issues={validation.warnings} />
          <section className="form-section">
            <div className="form-section__head">
              <div className="form-section__icon">
                <MessageSquare />
              </div>
              <div>
                <div className="h3">Comentarios para la ACB</div>
                <p>Solicitudes especiales, información adicional del club.</p>
              </div>
            </div>
            <TextArea label="Comentarios" value={club.comments || ""} onChange={(v) => set("comments", v)} maxLength={2000} />
          </section>

          <div className="page-foot">{badge}</div>
        </div>
      </main>
      <Footer />
    </>
  );
}
