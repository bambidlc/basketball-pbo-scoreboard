// "Crear mi club" / "Activar mi club": three short steps and the club is in.
// No approval and no waiting: the club is active the moment it is created and
// the person lands in its portal. Everything typed is kept on this device, so a
// refresh or a closed tab continues where it was left.
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, BadgeCheck, Building2, Check as CheckIcon, CloudCheck, KeyRound, PartyPopper, RotateCcw, Users } from "lucide-react";
import { api, ApiError, newKey } from "./api";
import { Alert, Check, Modal, SelectField, TextField, toast } from "./components/ui";
import { EMPTY_MANAGER, ManagersEditor } from "./components/ManagersEditor";
import { hueFor, initials, similarClubs } from "./clubSearch";
import { drafts, remember } from "./session";
import { parseManagers, validateClub } from "../shared/validation.js";
import { MUNICIPALITIES, RULES } from "../shared/tournament.js";
import type { DirectoryClub, Issue, Manager } from "./types";

type Draft = { name: string; acronym: string; municipality: string; managers: Manager[] };
type Saved = { club: Draft; step: number; notListed: boolean };
type Candidate = { id: number; name: string; acronym?: string; municipality?: string; claimed: boolean; emailHints?: string[] };

const STEPS = [
  { id: "club", label: "Su club", icon: Building2, sections: ["club"] },
  { id: "encargados", label: "Encargados", icon: Users, sections: ["encargados"] },
  { id: "confirmar", label: "Confirmar", icon: BadgeCheck, sections: [] as string[] },
];

const draftKey = (claim?: DirectoryClub) => (claim ? `acb-claim-draft-v2-${claim.id}` : "acb-register-draft-v2");
const EMPTY: Draft = { name: "", acronym: "", municipality: "", managers: [{ ...EMPTY_MANAGER }] };

function loadDraft(initialName: string, claim?: DirectoryClub): Saved {
  const saved = drafts.load<Saved>(draftKey(claim));
  const club: Draft = { ...EMPTY, ...(saved?.club || {}) };
  if (!Array.isArray(club.managers) || !club.managers.length) club.managers = [{ ...EMPTY_MANAGER }];
  if (claim) {
    // Activating a preloaded club: start from what the ACB already has.
    if (!club.name.trim()) club.name = claim.name;
    if (!club.municipality && claim.municipality) club.municipality = claim.municipality;
    if (!club.acronym && claim.acronym) club.acronym = claim.acronym;
  } else if (!club.name.trim() && initialName.trim()) {
    club.name = initialName.trim();
  }
  return { club, step: Math.max(0, Math.min(STEPS.length - 1, Number(saved?.step) || 0)), notListed: Boolean(saved?.notListed) };
}

function CandidateRow({ club, onPick }: { club: Candidate; onPick: () => void }) {
  return (
    <button type="button" className="dupe__item" onClick={onPick}>
      <span className="club-avatar" style={{ ["--h" as string]: hueFor(club.id) }} aria-hidden="true">
        {initials(club.name)}
      </span>
      <span className="dupe__name">
        <b>{club.name}</b>
        <span>
          {[club.acronym, club.municipality].filter(Boolean).join(" · ") || "Municipio sin indicar"} · {club.claimed ? "ya tiene encargados" : "listo para activar"}
        </span>
      </span>
      <span className="dupe__go">
        Es mi club <ArrowRight />
      </span>
    </button>
  );
}

export function ClubRequestForm({
  claim,
  initialName,
  clubs,
  loginCode,
  onCancel,
  onSubmitted,
  onShowClub,
}: {
  /** A club preloaded by the ACB (no access email yet) that is being activated. */
  claim?: DirectoryClub;
  initialName: string;
  clubs: DirectoryClub[];
  loginCode: boolean;
  onCancel: () => void;
  onSubmitted: (email: string, signedIn: boolean, created: boolean) => void;
  onShowClub: (id: number) => void;
}) {
  const initial = useMemo(() => loadDraft(initialName, claim), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [club, setClub] = useState<Draft>(initial.club);
  const [step, setStep] = useState(initial.step);
  const [notListed, setNotListed] = useState(initial.notListed);
  const [terms, setTerms] = useState(false);
  const [hp, setHp] = useState("");
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [error, setError] = useState("");
  const [exists, setExists] = useState<{ message: string; clubId: number } | null>(null);
  const [emailUsed, setEmailUsed] = useState<{ message: string; email: string; clubName: string } | null>(null);
  const [ask, setAsk] = useState<Candidate[] | null>(null);
  // One key per attempt to create: pressing the button again (or a retry on a bad signal) never creates two clubs.
  const [attemptKey] = useState(newKey);
  const restored = useMemo(() => Boolean(drafts.load(draftKey(claim))), [claim]);

  useEffect(() => {
    drafts.save(draftKey(claim), { club, step, notListed } satisfies Saved);
  }, [club, step, notListed, claim]);

  const similar = useMemo(() => (claim ? [] : similarClubs(clubs.filter((c) => c.id !== undefined), club.name)), [claim, clubs, club.name]);
  const exact = similar.find((c) => c.exact);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setClub((c) => ({ ...c, [key]: value }));
    setIssues((list) => list.filter((i) => (key === "managers" ? !i.field.startsWith("managers") : i.field !== key)));
    setError("");
    if (key === "name") {
      setExists(null);
      setNotListed(false);
    }
    if (key === "managers") setEmailUsed(null);
  };

  const scrollTop = () => document.getElementById("mi-club-main")?.scrollIntoView({ behavior: "smooth", block: "start" });
  const goTo = (index: number) => {
    setStep(index);
    scrollTop();
  };

  const stepIssues = (index: number) => (validateClub(club, { quick: true }).errors as Issue[]).filter((e) => STEPS[index].sections.includes(e.section));

  const next = () => {
    const found = stepIssues(step);
    setIssues(found);
    if (found.length) return toast(found[0].message, "error");
    if (step === 0 && exact) return toast(`«${exact.name}» ya está en la lista. Ábralo en vez de crearlo de nuevo.`, "error");
    goTo(Math.min(step + 1, STEPS.length - 1));
  };

  const startOver = () => {
    if (!window.confirm("¿Borrar lo que escribió y empezar de nuevo?")) return;
    drafts.clear(draftKey(claim));
    setClub(loadDraft(initialName, claim).club);
    setStep(0);
    setNotListed(false);
    setIssues([]);
  };

  const submit = async (confirmNew = notListed) => {
    setError("");
    setExists(null);
    setEmailUsed(null);
    const all = validateClub(club, { quick: true }).errors as Issue[];
    if (all.length) {
      setIssues(all);
      goTo(Math.max(0, STEPS.findIndex((s) => s.sections.includes(all[0].section))));
      return toast(all[0].message, "error");
    }
    if (!terms) return setError("Marque la certificación para continuar.");
    const managers = parseManagers(club.managers) as Manager[];
    setBusy(true);
    try {
      const result = await api.post<{ email: string; next?: string; clubId?: number; clubName?: string; created?: boolean }>(
        "/api/register",
        { club: { ...club, managers }, acceptTerms: terms, hp, confirmNew, ...(claim ? { clubId: claim.id } : {}) },
        { key: attemptKey },
      );
      drafts.clear(draftKey(claim));
      const email = result.email || managers[0].email;
      if (result.clubId) remember({ clubId: result.clubId, clubName: result.clubName || club.name, email });
      onSubmitted(email, result.next === "portal", Boolean(result.created));
    } catch (e) {
      const err = e as ApiError;
      const code = err.extra?.code;
      if (code === "similar" && Array.isArray(err.extra.similar)) {
        setAsk(err.extra.similar as Candidate[]);
      } else if (code === "exists" && typeof err.extra.clubId === "number") {
        setExists({ message: err.message, clubId: err.extra.clubId });
        goTo(0);
      } else if (code === "email-in-use") {
        setEmailUsed({ message: err.message, email: String(err.extra.email || ""), clubName: String(err.extra.clubName || "") });
        goTo(1);
      } else {
        setError(err.message);
        if (Array.isArray(err.extra?.errors)) {
          const list = err.extra.errors as Issue[];
          setIssues(list);
          const index = STEPS.findIndex((s) => s.sections.includes(list[0]?.section));
          if (index >= 0) goTo(index);
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const enterOther = async (email: string) => {
    setBusy(true);
    try {
      const result = await api.post<{ next?: string; clubId?: number; clubName?: string }>("/api/login/request", { email });
      if (result.clubId) remember({ clubId: result.clubId, clubName: result.clubName || "", email });
      onSubmitted(email, result.next === "portal", false);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const managers = parseManagers(club.managers) as Manager[];
  const withAccess = managers.filter((m) => m.email);

  return (
    <div className="wizard">
      <button type="button" className="link-back" onClick={onCancel}>
        <ArrowLeft /> {claim ? "Volver al club" : "Volver a la búsqueda"}
      </button>

      <div className="wizard__card">
        <header className="wizard__head">
          <div>
            <p className="wizard__kicker">{claim ? "Activar club" : "Club nuevo"} · toma un minuto</p>
            <h2 className="h2">{claim ? `Activar ${claim.name}` : "Crear mi club"}</h2>
            <p className="muted">
              Sin esperas ni aprobaciones: al terminar entra directo a registrar sus equipos y jugadores. Puede dejarlo a mitad y continuar luego.
            </p>
          </div>
          <span className="wizard__saved" title="Lo que escribe se guarda en este dispositivo">
            <CloudCheck /> Borrador guardado
          </span>
        </header>

        <ol className="wizard__steps" aria-label="Pasos">
          {STEPS.map((s, i) => (
            <li key={s.id} className={i < step ? "is-done" : i === step ? "is-current" : ""}>
              <button type="button" onClick={() => (i < step ? goTo(i) : undefined)} disabled={i > step} aria-current={i === step ? "step" : undefined}>
                <span className="wizard__dot">{i < step ? <CheckIcon /> : i + 1}</span>
                <span className="wizard__label">{s.label}</span>
              </button>
            </li>
          ))}
        </ol>
        <div className="wizard__bar" aria-hidden="true">
          <i style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
        </div>

        <div className="wizard__body">
          {step === 0 && (
            <>
              {restored && initial.club.name && (
                <div className="wizard__resume">
                  <RotateCcw />
                  <span>Continuamos donde lo dejó.</span>
                  <button type="button" onClick={startOver}>
                    Empezar de nuevo
                  </button>
                </div>
              )}
              <div className="grid grid--2">
                <TextField
                  className="span-all"
                  label="Nombre del club"
                  required
                  value={club.name}
                  onChange={(v) => set("name", v)}
                  error={issues.find((i) => i.field === "name")?.message}
                  maxLength={120}
                  placeholder="Ej. Club de Baloncesto Fraigcomar"
                  hint="Como aparecerá en la Lista Oficial y la Hoja de Uniformes"
                  autoFocus={!club.name}
                />
                <SelectField
                  label="Municipio"
                  required
                  value={club.municipality}
                  onChange={(v) => set("municipality", v)}
                  options={MUNICIPALITIES}
                  error={issues.find((i) => i.field === "municipality")?.message}
                />
                <TextField label="Siglas" value={club.acronym} onChange={(v) => set("acronym", v.toUpperCase())} maxLength={20} placeholder="CBF" hint="Opcional · se usa en los nombres de equipos" />
              </div>

              {exists && (
                <div className="dupe dupe--block" role="alert">
                  <b>{exists.message}</b>
                  <button type="button" className="btn btn--blue btn--sm" onClick={() => onShowClub(exists.clubId)}>
                    Abrir ese club <ArrowRight />
                  </button>
                </div>
              )}
              {!exists && similar.length > 0 && !notListed && (
                <div className={`dupe${exact ? " dupe--block" : ""}`} role="status">
                  <div className="dupe__head">
                    <b>{exact ? "Este club ya está en la lista" : "¿Acaso este es su club?"}</b>
                    <span>
                      {exact
                        ? "No hace falta crearlo de nuevo: ábralo y entre."
                        : "Ya hay clubes con un nombre parecido. Si es uno de estos, ábralo en vez de crear otro."}
                    </span>
                  </div>
                  <div className="dupe__list">
                    {similar.map((c) => (
                      <CandidateRow key={c.id} club={c} onPick={() => onShowClub(c.id)} />
                    ))}
                  </div>
                  {!exact && (
                    <button type="button" className="dupe__no" onClick={() => setNotListed(true)}>
                      No, es un club diferente: seguir creando «{club.name.trim()}»
                    </button>
                  )}
                </div>
              )}
            </>
          )}

          {step === 1 && (
            <>
              <Alert kind="info" title="Varias personas, un mismo club">
                Añada a todos los que ayudan con la inscripción. Cada uno entra con su propio email y ve lo mismo: lo que edite uno, lo ve el otro.
              </Alert>
              <div style={{ height: 14 }} />
              <ManagersEditor value={club.managers} onChange={(v) => set("managers", v)} issues={issues} />
              {emailUsed && (
                <div className="dupe dupe--block" role="alert" style={{ marginTop: 14 }}>
                  <b>{emailUsed.message}</b>
                  {emailUsed.email && (
                    <button type="button" className="btn btn--blue btn--sm" disabled={busy} onClick={() => void enterOther(emailUsed.email)}>
                      Entrar a {emailUsed.clubName || "ese club"} <ArrowRight />
                    </button>
                  )}
                </div>
              )}
            </>
          )}

          {step === 2 && (
            <>
              <div className="summary">
                <div className="summary__club">
                  <span className="club-avatar club-avatar--lg" style={{ ["--h" as string]: hueFor(claim?.id || club.name.length * 7) }} aria-hidden="true">
                    {initials(club.name)}
                  </span>
                  <div>
                    <b>{club.name.trim()}</b>
                    <span>{[club.acronym, club.municipality].filter(Boolean).join(" · ")}</span>
                  </div>
                  <button type="button" className="summary__edit" onClick={() => goTo(0)}>
                    Editar
                  </button>
                </div>
                <ul className="summary__people">
                  {managers.map((m, i) => (
                    <li key={i}>
                      <div>
                        <b>{m.name}</b>
                        <span>{[m.role || (i === 0 ? "Encargado principal" : "Encargado"), m.phone].filter(Boolean).join(" · ")}</span>
                      </div>
                      {m.email ? (
                        <span className="summary__access">
                          <KeyRound /> {m.email}
                        </span>
                      ) : (
                        <span className="summary__access summary__access--none">Sin email · no entra al portal</span>
                      )}
                    </li>
                  ))}
                  <li className="summary__more">
                    <button type="button" className="summary__edit" onClick={() => goTo(1)}>
                      Editar encargados
                    </button>
                  </li>
                </ul>
              </div>
              <p className="wizard__note">
                <KeyRound />
                {loginCode
                  ? `Para entrar enviaremos un código de un solo uso a ${withAccess.length > 1 ? "esos emails" : "ese email"}. No hay contraseñas.`
                  : `Para volver a entrar solo necesita ${withAccess.length > 1 ? "uno de esos emails" : "ese email"}. No hay contraseñas que recordar.`}
              </p>
              {/* Spam trap. display:none keeps browser autofill away from it. */}
              <div hidden aria-hidden="true">
                <input type="text" tabIndex={-1} autoComplete="off" value={hp} onChange={(e) => setHp(e.target.value)} name="acb_trap_field" />
              </div>
              <Check checked={terms} onChange={setTerms}>
                Certifico que represento a este club y que la información es correcta. <small>{RULES.consent}</small>
              </Check>
              {error && (
                <div style={{ marginTop: 14 }}>
                  <Alert kind="error">{error}</Alert>
                </div>
              )}
            </>
          )}
        </div>

        <footer className="wizard__nav">
          <button type="button" className="btn btn--ghost" onClick={() => (step === 0 ? onCancel() : goTo(step - 1))} disabled={busy}>
            <ArrowLeft /> {step === 0 ? "Cancelar" : "Atrás"}
          </button>
          {step < STEPS.length - 1 ? (
            <button type="button" className="btn btn--primary" onClick={next}>
              Continuar <ArrowRight />
            </button>
          ) : (
            <button type="button" className="btn btn--primary btn--lg" disabled={busy} onClick={() => void submit()}>
              {busy ? "Creando su club…" : claim ? "Activar y entrar" : "Crear club y entrar"} {!busy && <PartyPopper />}
            </button>
          )}
        </footer>
      </div>

      {ask && (
        <Modal
          title="¿Acaso este es su club?"
          onClose={() => setAsk(null)}
          footer={
            <button
              type="button"
              className="btn btn--ghost"
              disabled={busy}
              onClick={() => {
                setAsk(null);
                setNotListed(true);
                void submit(true);
              }}
            >
              No, crear «{club.name.trim().slice(0, 40)}» como club nuevo
            </button>
          }
        >
          <p className="muted" style={{ marginTop: 0 }}>
            Encontramos {ask.length === 1 ? "un club" : "clubes"} con un nombre muy parecido. Si es el suyo, ábralo para no duplicarlo: allí entra o lo activa.
          </p>
          <div className="dupe__list">
            {ask.map((c) => (
              <CandidateRow
                key={c.id}
                club={c}
                onPick={() => {
                  setAsk(null);
                  onShowClub(c.id);
                }}
              />
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}
