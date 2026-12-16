// "Mi club": the single entry point for clubs. Search the clubs already in the
// portal; if yours is there, enter with your email; if it isn't, create it right
// here and go straight in (no approval step). A device that already signed in
// gets a one-tap way back. Every state lives in the URL (?club=, ?solicitar=,
// ?email=) so the browser's back button and a refresh both work.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Building2,
  CircleAlert,
  CircleCheck,
  Clock3,
  KeyRound,
  LogIn,
  Mail,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Users,
  X,
  Zap,
} from "lucide-react";
import { api } from "../api";
import { forget, recall, remember, type Remembered } from "../session";
import { Footer, TopBar } from "../components/Brand";
import { Alert, EmailField } from "../components/ui";
import { VerifyCode } from "../components/VerifyCode";
import { clearPortalCache } from "../portal";
import { ClubRequestForm } from "../clubRequest";
import { highlightParts, hueFor, initials, matchesClub, pendingSteps } from "../clubSearch";
import { navigate, useLocation } from "../router";
import { KEY_DATES } from "../../shared/tournament.js";
import { isEmail } from "../../shared/validation.js";
import type { DirectoryClub } from "../types";

// ---------------------------------------------------------------- data
let directoryCache: { at: number; clubs: DirectoryClub[]; loginCode: boolean } | null = null;

type SignedIn = { next?: string; clubId?: number; clubName?: string };

/** Opens the club portal after a successful sign-in (keeps a /portal… `next`). */
function enterPortal(welcome = false) {
  clearPortalCache();
  const next = new URLSearchParams(window.location.search).get("next");
  navigate(next && next.startsWith("/portal") ? next : welcome ? "/portal?bienvenida=1" : "/portal", { replace: true });
}

/** Signs in with an encargado's email and remembers it on this device for next time. */
async function signIn(email: string, clubId?: number) {
  const result = await api.post<SignedIn>(clubId ? `/api/clubs/${clubId}/enter` : "/api/login/request", { email });
  if (result.clubId) remember({ clubId: result.clubId, clubName: result.clubName || "", email });
  return result;
}

/** The club already signed in on this device (a session lasts months), if any. */
function useOpenSession() {
  const [session, setSession] = useState<{ id: number; name: string } | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .get<{ club: { id: number; name: string } | null }>("/api/session", { retries: 1 })
      .then((result) => alive && setSession(result.club))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return session;
}

function useDirectory() {
  const [clubs, setClubs] = useState<DirectoryClub[] | null>(directoryCache?.clubs ?? null);
  const [loginCode, setLoginCode] = useState(directoryCache?.loginCode ?? false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api.get<{ clubs: DirectoryClub[]; loginCode?: boolean }>("/api/clubs");
      directoryCache = { at: Date.now(), clubs: result.clubs, loginCode: Boolean(result.loginCode) };
      setClubs(result.clubs);
      setLoginCode(Boolean(result.loginCode));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!directoryCache || Date.now() - directoryCache.at > 15_000) void load();
  }, [load]);
  return { clubs, loginCode, loading, error, reload: load };
}

// ------------------------------------------------------------ pieces
/** Email sign-in card used while the emailed codes are off (old /entrar?email= links land here). */
function EnterWithEmail({ initialEmail, onBack }: { initialEmail: string; onBack: () => void }) {
  const [email, setEmail] = useState(initialEmail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const enter = async () => {
    const value = email.trim().toLowerCase();
    if (!isEmail(value)) return setError("Escriba el email de acceso del club.");
    setBusy(true);
    setError("");
    try {
      await signIn(value);
      enterPortal();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <form
      className="mc-access__form"
      onSubmit={(e) => {
        e.preventDefault();
        void enter();
      }}
    >
      <span className="mc-access__icon">
        <Mail />
      </span>
      <h2 className="h2">Entre al portal</h2>
      <p className="muted">Escriba su email (el de cualquier encargado del club) para continuar donde lo dejó.</p>
      <EmailField label="Su email" value={email} onChange={setEmail} error={error || undefined} autoFocus={!initialEmail} />
      <button className="btn btn--primary btn--lg btn--block" disabled={busy}>
        {busy ? "Entrando…" : "Entrar al portal"} {!busy && <ArrowRight />}
      </button>
      <button type="button" className="link-back" onClick={onBack}>
        <ArrowLeft /> Buscar mi club
      </button>
    </form>
  );
}

const STEPS = [
  { title: "Busque o cree su club", text: "Si no aparece, lo crea en un minuto. Sin esperar aprobación." },
  { title: "Registre equipos y jugadores", text: "A su ritmo: se guarda solo y puede continuar otro día." },
  { title: "Envíe e imprima", text: "Envíe cada equipo a la ACB e imprima sus documentos." },
];

/** One tap back in: an open session, or the email this device used last time. */
function WelcomeBack({ session, last, onForget }: { session: { id: number; name: string } | null; last: Remembered | null; onForget: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!session && !last) return null;
  const name = session?.name || last?.clubName || "su club";
  const go = async () => {
    if (session) return enterPortal();
    setBusy(true);
    setError("");
    try {
      await signIn(last!.email);
      enterPortal();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="mc-back" role="region" aria-label="Continuar con su club">
      <span className="mc-back__icon">
        <Zap />
      </span>
      <div className="mc-back__text">
        <span>{session ? "Sesión abierta en este dispositivo" : "Bienvenido de vuelta"}</span>
        <b>{name}</b>
        {!session && last && <small>{last.email}</small>}
        {error && <small className="mc-back__error">{error}</small>}
      </div>
      <div className="mc-back__actions">
        <button type="button" className="btn btn--primary" onClick={() => void go()} disabled={busy}>
          {busy ? "Entrando…" : "Continuar"} {!busy && <ArrowRight />}
        </button>
        {!session && (
          <button type="button" className="mc-back__not" onClick={onForget}>
            No soy yo
          </button>
        )}
      </div>
    </div>
  );
}

function Avatar({ club, large }: { club: Pick<DirectoryClub, "id" | "name">; large?: boolean }) {
  return (
    <span className={`club-avatar${large ? " club-avatar--lg" : ""}`} style={{ ["--h" as string]: hueFor(club.id) }} aria-hidden="true">
      {initials(club.name)}
    </span>
  );
}

function StatusBadge({ club }: { club: DirectoryClub }) {
  if (!club.claimed)
    return (
      <span className="mc-badge mc-badge--warn">
        <KeyRound /> Sin activar
      </span>
    );
  if (club.review === "verified")
    return (
      <span className="mc-badge mc-badge--ok">
        <BadgeCheck /> Verificado ACB
      </span>
    );
  return (
    <span className="mc-badge mc-badge--ok">
      <CircleCheck /> Activo
    </span>
  );
}

function teamsLine(t: DirectoryClub["teams"]) {
  if (!t.total) return "Sin equipos todavía";
  const parts = [`${t.total} ${t.total === 1 ? "equipo" : "equipos"}`];
  const sent = t.submitted + t.approved;
  if (sent) parts.push(`${sent} ${sent === 1 ? "enviado" : "enviados"}`);
  if (t.approved) parts.push(`${t.approved} ${t.approved === 1 ? "aprobado" : "aprobados"}`);
  if (t.changes) parts.push(`${t.changes} con cambios`);
  return parts.join(" · ");
}

function Highlight({ text, query }: { text: string; query: string }) {
  return <>{highlightParts(text, query).map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}</>;
}

function ClubRow({ club, query, onOpen }: { club: DirectoryClub; query: string; onOpen: () => void }) {
  const teamsDone = club.teams.total > 0 && club.teams.draft + club.teams.changes === 0;
  const pending = club.profile.missing + club.profile.recommended;
  return (
    <button type="button" className="club-row" onClick={onOpen}>
      <Avatar club={club} />
      <span className="club-row__main">
        <span className="club-row__name">
          <Highlight text={club.name} query={query} />
        </span>
        <span className="club-row__sub">
          {club.acronym && (
            <>
              <Highlight text={club.acronym} query={query} /> ·{" "}
            </>
          )}
          <Highlight text={club.municipality || "Municipio sin indicar"} query={query} />
        </span>
        <span className="club-row__chips">
          {club.claimed ? (
            <span className={`mc-chip ${pending ? "mc-chip--warn" : "mc-chip--ok"}`}>
              {pending ? <CircleAlert /> : <CircleCheck />}
              {pending ? `Perfil: ${pending} ${pending === 1 ? "pendiente" : "pendientes"}` : "Perfil completo"}
            </span>
          ) : (
            <span className="mc-chip mc-chip--warn">
              <KeyRound /> Listo para activar
            </span>
          )}
          <span className={`mc-chip ${teamsDone ? "mc-chip--ok" : club.teams.total ? "mc-chip--info" : "mc-chip--muted"}`}>
            <Users />
            {teamsLine(club.teams)}
          </span>
        </span>
      </span>
      <span className="club-row__side">
        <StatusBadge club={club} />
        <span className="club-row__go">
          <span className="club-row__go-text">{club.claimed ? "Entrar" : "Activar"}</span> <ArrowRight />
        </span>
      </span>
    </button>
  );
}

function SkeletonRows() {
  return (
    <div aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="club-row club-row--skeleton">
          <span className="club-avatar" />
          <span className="club-row__main">
            <span className="sk sk--title" />
            <span className="sk sk--line" />
            <span className="sk sk--chips" />
          </span>
        </div>
      ))}
    </div>
  );
}

function StatusItem({ tone, title, children }: { tone: "ok" | "warn" | "info"; title: string; children: React.ReactNode }) {
  const Icon = tone === "ok" ? CircleCheck : tone === "warn" ? CircleAlert : Clock3;
  return (
    <li className={`mc-check mc-check--${tone}`}>
      <Icon />
      <div>
        <b>{title}</b>
        <span>{children}</span>
      </div>
    </li>
  );
}

// ------------------------------------------------------------- views
function SearchView({
  clubs,
  loading,
  error,
  reload,
  query,
  setQuery,
  openClub,
  startRequest,
  goEmail,
  loginCode,
}: {
  clubs: DirectoryClub[] | null;
  loading: boolean;
  error: string;
  reload: () => void;
  query: string;
  setQuery: (q: string) => void;
  openClub: (id: number) => void;
  startRequest: () => void;
  goEmail: (email: string) => void;
  loginCode: boolean;
}) {
  const results = useMemo(() => (clubs || []).filter((c) => matchesClub(c, query)), [clubs, query]);
  const total = clubs?.length || 0;
  const noMatch = Boolean(clubs) && !results.length;
  const [emailOpen, setEmailOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailError, setEmailError] = useState("");

  const sendEmail = async () => {
    const value = email.trim().toLowerCase();
    if (!isEmail(value)) return setEmailError("Escriba el email de acceso del club.");
    setEmailBusy(true);
    setEmailError("");
    try {
      const result = await signIn(value);
      if (result.next === "portal") enterPortal();
      else goEmail(value);
    } catch (e) {
      setEmailError((e as Error).message);
      setEmailBusy(false);
    }
  };

  return (
    <>
      <div className="mc-search">
        <Search className="mc-search__icon" aria-hidden="true" />
        <input
          className="mc-search__input"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Nombre, siglas o municipio"
          aria-label="Buscar club"
          autoComplete="off"
          enterKeyHint="search"
        />
        {query && (
          <button type="button" className="mc-search__clear" onClick={() => setQuery("")} aria-label="Borrar búsqueda">
            <X />
          </button>
        )}
      </div>

      <div className="mc-list" aria-live="polite">
        <div className="mc-list__head">
          <span>
            {!clubs
              ? "Cargando clubes…"
              : query
                ? `${results.length} de ${total} ${total === 1 ? "club" : "clubes"}`
                : `${total} ${total === 1 ? "club" : "clubes"} en el portal`}
          </span>
          <button type="button" className="mc-list__refresh" onClick={reload} disabled={loading} aria-label="Actualizar lista" title="Actualizar lista">
            <RefreshCw className={loading ? "spin" : ""} />
          </button>
        </div>
        {error && !clubs ? (
          <div className="mc-list__empty">
            <Alert kind="error" title="No pudimos cargar los clubes">
              {error}
            </Alert>
            <button type="button" className="btn btn--ghost btn--sm" onClick={reload}>
              <RefreshCw /> Reintentar
            </button>
          </div>
        ) : !clubs ? (
          <SkeletonRows />
        ) : results.length ? (
          results.map((club) => <ClubRow key={club.id} club={club} query={query} onOpen={() => openClub(club.id)} />)
        ) : (
          <div className="mc-list__empty">
            <Building2 />
            {total ? (
              <p>
                No encontramos <b>«{query}»</b> entre los clubes del portal. Revise cómo lo escribió, pruebe con el municipio o créelo abajo.
              </p>
            ) : (
              <p>
                Todavía no hay clubes inscritos para el Torneo #30. <b>¡Sea el primero!</b>
              </p>
            )}
          </div>
        )}
      </div>

      <div className={`mc-cta${noMatch ? " mc-cta--strong" : ""}`}>
        <span className="mc-cta__icon">
          <Plus />
        </span>
        <div className="mc-cta__text">
          <b>¿Su club no aparece?</b>
          <span>Créelo aquí mismo. Toma un minuto y entra directo a registrar sus equipos: no hay que esperar aprobación.</span>
        </div>
        <button type="button" className={`btn ${noMatch ? "btn--primary" : "btn--blue"}`} onClick={startRequest}>
          {query.trim() && noMatch ? `Crear «${query.trim().slice(0, 28)}»` : "Crear mi club"} <ArrowRight />
        </button>
      </div>

      <div className="mc-email">
        {!emailOpen ? (
          <button type="button" className="mc-email__toggle" onClick={() => setEmailOpen(true)}>
            <LogIn /> ¿Ya está inscrito? Entre con su email
          </button>
        ) : (
          <form
            className="mc-email__form"
            onSubmit={(e) => {
              e.preventDefault();
              void sendEmail();
            }}
          >
            <EmailField label="Su email (el de un encargado del club)" value={email} onChange={setEmail} error={emailError || undefined} autoFocus />
            <button className="btn btn--blue" disabled={emailBusy}>
              {loginCode ? (emailBusy ? "Enviando…" : "Enviarme el código") : emailBusy ? "Entrando…" : "Entrar"}
            </button>
          </form>
        )}
      </div>
    </>
  );
}

function ClubView({
  club,
  loading,
  loginCode,
  onBack,
  onClaim,
}: {
  club: DirectoryClub | undefined;
  loading: boolean;
  loginCode: boolean;
  onBack: () => void;
  onClaim: (id: number) => void;
}) {
  const [sent, setSent] = useState<string>("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const clubId = club?.id;

  useEffect(() => {
    setSent("");
    setError("");
    setEmail("");
  }, [clubId]);

  if (!club) {
    return (
      <>
        <button type="button" className="link-back" onClick={onBack}>
          <ArrowLeft /> Todos los clubes
        </button>
        <div className="mc-card">
          {loading ? (
            <SkeletonRows />
          ) : (
            <Alert kind="warn" title="No encontramos ese club">
              Búsquelo de nuevo en la lista.
            </Alert>
          )}
        </div>
      </>
    );
  }

  const send = async () => {
    setSending(true);
    setError("");
    try {
      const result = await api.post<{ emailHint: string }>(`/api/clubs/${club.id}/code`);
      setSent(result.emailHint || club.emailHint);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  // While codes are off, the club's access email alone opens its portal.
  const enter = async () => {
    const value = email.trim().toLowerCase();
    if (!isEmail(value)) return setError("Escriba su email (el de un encargado del club).");
    setSending(true);
    setError("");
    try {
      await signIn(value, club.id);
      enterPortal();
    } catch (e) {
      setError((e as Error).message);
      setSending(false);
    }
  };
  const hints = club.emailHints?.length ? club.emailHints : club.emailHint ? [club.emailHint] : [];

  const todo = pendingSteps(club);
  const t = club.teams;
  const teamsTone = t.total && !t.draft && !t.changes ? "ok" : t.changes || !t.total ? "warn" : "info";

  return (
    <>
      <button type="button" className="link-back" onClick={onBack}>
        <ArrowLeft /> Todos los clubes
      </button>
      <div className="mc-card mc-club">
        <div className="mc-club__head">
          <Avatar club={club} large />
          <div className="mc-club__title">
            <h2 className="h2">{club.name}</h2>
            <p className="muted">{[club.acronym, club.municipality].filter(Boolean).join(" · ")}</p>
          </div>
          <StatusBadge club={club} />
        </div>

        <div className="mc-club__body">
          <section className="mc-status" aria-label="Estado de la inscripción">
            <div className="mc-status__title">Estado de la inscripción</div>
            <ul className="mc-checks">
              <StatusItem tone="ok" title={club.claimed ? "Club registrado" : "Club en la lista de la ACB"}>
                {club.claimed ? "Ya está en el portal de la ACB." : "Participó en el Torneo 2026. Ya está en el portal, listo para activar."}
              </StatusItem>
              <StatusItem tone={club.claimed ? "ok" : "warn"} title="Encargados con acceso">
                {!club.claimed ? "Sin activar: todavía nadie tiene acceso" : hints.join(" · ")}
              </StatusItem>
              <StatusItem tone={!club.claimed || club.profile.missing + club.profile.recommended ? "warn" : "ok"} title="Perfil del club">
                {!club.claimed
                  ? "Se completa al activar el club"
                  : club.profile.missing
                  ? club.profile.missing === 1 ? "Falta 1 dato requerido" : `Faltan ${club.profile.missing} datos requeridos`
                  : club.profile.recommended
                    ? `${club.profile.recommended === 1 ? "Falta 1 dato" : `Faltan ${club.profile.recommended} datos`} (póliza, cancha o fechas)`
                    : "Completo"}
              </StatusItem>
              <StatusItem tone={teamsTone} title="Equipos">
                {teamsLine(t)}
              </StatusItem>
            </ul>
            {todo.length ? (
              <div className="mc-todo">
                <b>Le falta</b>
                <ol>
                  {todo.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ol>
              </div>
            ) : (
              <div className="mc-todo mc-todo--done">
                <b>¡Todo enviado!</b> Imprima los documentos de cada equipo y llévelos el sábado 23 de enero de 2027.
              </div>
            )}
          </section>

          <section className="mc-access" aria-label="Entrar al portal del club">
            {!club.claimed ? (
              <div className="mc-access__form">
                <span className="mc-access__icon">
                  <KeyRound />
                </span>
                <div className="h3">¿Es su club? Actívelo</div>
                <p>
                  <b>{club.name}</b> ya está en la lista de clubes de la ACB. Indique quiénes son sus encargados (toma un minuto) y entra directo a registrar
                  sus equipos. No hay que esperar aprobación.
                </p>
                <button type="button" className="btn btn--primary btn--lg btn--block" onClick={() => onClaim(club.id)}>
                  Activar mi club <ArrowRight />
                </button>
                <p className="small mc-access__help">
                  Lo activa una persona y luego puede añadir a los demás encargados. ¿Dudas? Llame a la ACB (Prof. Bobby Ramírez) al{" "}
                  <a href="tel:+17876324848">787-632-4848</a>.
                </p>
              </div>
            ) : !loginCode ? (
              <form
                className="mc-access__form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void enter();
                }}
              >
                <span className="mc-access__icon">
                  <Mail />
                </span>
                <div className="h3">¿Es su club?</div>
                <p>
                  Entre para continuar donde lo dejó. Escriba su email: <b>{hints.join(" · ")}</b>
                </p>
                <EmailField label="Su email" value={email} onChange={setEmail} error={error || undefined} />
                <button className="btn btn--primary btn--lg btn--block" disabled={sending}>
                  {sending ? "Entrando…" : "Entrar al portal"} {!sending && <ArrowRight />}
                </button>
                <p className="small mc-access__help">
                  ¿Su email no está entre los encargados? Pídale a un encargado que lo añada en «Perfil del club», o llame a la ACB (Prof. Bobby Ramírez)
                  al <a href="tel:+17876324848">787-632-4848</a>.
                </p>
              </form>
            ) : !sent ? (
              <>
                <span className="mc-access__icon">
                  <Mail />
                </span>
                <div className="h3">¿Es su club?</div>
                <p>
                  Entre para completar lo que falta. Enviaremos un código de 6 dígitos al email de acceso del club: <b>{club.emailHint}</b>
                </p>
                {error && <Alert kind="error">{error}</Alert>}
                <button type="button" className="btn btn--primary btn--lg btn--block" onClick={send} disabled={sending}>
                  {sending ? "Enviando…" : "Enviar código"} {!sending && <ArrowRight />}
                </button>
                <p className="small mc-access__help">
                  ¿Ya no usa ese email? Llame a la ACB (Prof. Bobby Ramírez) al <a href="tel:+17876324848">787-632-4848</a> para actualizarlo.
                </p>
              </>
            ) : (
              <VerifyCode
                target={{ clubId: club.id }}
                shownEmail={sent}
                title="Escriba su código"
                intro="Lo enviamos a"
                onBack={() => setSent("")}
                backLabel="Cancelar"
              />
            )}
          </section>
        </div>
      </div>
    </>
  );
}

function Aside() {
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = KEY_DATES.filter((d) => (d.end || d.date) >= today).slice(0, 3);
  return (
    <aside className="mc-aside">
      <div className="mc-side">
        <div className="h3">Qué va a necesitar</div>
        <ul className="reqs">
          <li>Para crear el club: nombre, municipio y un encargado con email.</li>
          <li>Luego, a su ritmo: presidente, póliza de seguro, cancha sede y fechas.</li>
          <li>Por equipo: dirigentes con tarjeta federativa, colores y hasta 13 jugadores con certificado de nacimiento.</li>
        </ul>
      </div>
      {upcoming.length > 0 && (
        <div className="mc-side mc-side--dark">
          <div className="h3">Próximas fechas</div>
          <ul className="mc-dates">
            {upcoming.map((d) => (
              <li key={d.id}>
                <b>{d.title}</b>
                <span>{d.when}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mc-side">
        <div className="h3">¿Necesita ayuda?</div>
        <p className="small muted" style={{ margin: "4px 0 10px" }}>
          Prof. Roberto "Bobby" Ramírez · Director Ejecutivo
        </p>
        <a className="mc-contact" href="tel:+17876324848">
          <Phone /> 787-632-4848
        </a>
        <a className="mc-contact" href="mailto:bobbyramirez48@yahoo.com">
          <Mail /> bobbyramirez48@yahoo.com
        </a>
      </div>
    </aside>
  );
}

// -------------------------------------------------------------- page
export function MyClub() {
  const { search } = useLocation();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const clubId = Number(params.get("club")) || 0;
  const requesting = params.get("solicitar") === "1";
  const email = (params.get("email") || "").trim().toLowerCase();
  const justRequested = params.get("nuevo") === "1";
  const next = params.get("next") || "";
  const { clubs, loginCode, loading, error, reload } = useDirectory();
  const [query, setQuery] = useState("");
  const session = useOpenSession();
  const [last, setLast] = useState<Remembered | null>(() => recall());

  const go = (values: Record<string, string> = {}) => {
    const p = new URLSearchParams();
    if (next) p.set("next", next);
    for (const [key, value] of Object.entries(values)) if (value) p.set(key, value);
    const qs = p.toString();
    navigate(`/mi-club${qs ? `?${qs}` : ""}`);
  };

  const view = email ? "verify" : requesting ? "request" : clubId ? "club" : "search";
  const selected = clubs?.find((c) => c.id === clubId);

  // Moving between views keeps the steps and the new content in sight
  // (navigate() jumps to the top of the page).
  const viewKey = `${view}:${clubId}`;
  const lastView = useRef(viewKey);
  useEffect(() => {
    if (lastView.current === viewKey) return;
    lastView.current = viewKey;
    window.scrollTo({ top: 0 });
  }, [viewKey]);

  // A new request or a fresh sign-in should show up in the list right away.
  useEffect(() => {
    if (view === "search" && directoryCache && Date.now() - directoryCache.at > 15_000) void reload();
  }, [view, reload]);

  let content;
  if (view === "verify" && !loginCode) {
    content = (
      <div className="mc-card mc-card--narrow">
        <EnterWithEmail initialEmail={email} onBack={() => go()} />
      </div>
    );
  } else if (view === "verify") {
    content = (
      <div className="mc-card mc-card--narrow">
        <VerifyCode
          target={{ email }}
          shownEmail={email}
          title={justRequested ? "¡Club creado!" : "Revise su email"}
          intro={
            justRequested
              ? "Su club ya está creado. Para entrar, escriba el código de 6 dígitos que enviamos a"
              : "Escriba el código de 6 dígitos que enviamos a"
          }
          onBack={() => go()}
          backLabel="Buscar mi club"
        />
      </div>
    );
  } else if (view === "request" && clubId && (!selected || selected.claimed)) {
    // "Activar" only applies to a preloaded club: wait for the list, or show the club (already activated / gone).
    content = (
      <ClubView
        club={selected}
        loading={!clubs || loading}
        loginCode={loginCode}
        onBack={() => go()}
        onClaim={(id) => go({ solicitar: "1", club: String(id) })}
      />
    );
  } else if (view === "request") {
    const claim = selected && !selected.claimed ? selected : undefined;
    content = (
      <ClubRequestForm
        key={claim ? `claim-${claim.id}` : "new"}
        claim={claim}
        initialName={params.get("nombre") || query}
        clubs={clubs || []}
        onCancel={() => (clubId ? go({ club: String(clubId) }) : go())}
        loginCode={loginCode}
        onSubmitted={(value, signedIn, created) => (signedIn ? enterPortal(created) : go({ email: value, nuevo: "1" }))}
        onShowClub={(id) => go({ club: String(id) })}
      />
    );
  } else if (view === "club") {
    content = (
      <ClubView
        club={selected}
        loading={!clubs || loading}
        loginCode={loginCode}
        onBack={() => go()}
        onClaim={(id) => go({ solicitar: "1", club: String(id) })}
      />
    );
  } else {
    content = (
      <>
        <WelcomeBack
          session={session}
          last={last}
          onForget={() => {
            forget();
            setLast(null);
          }}
        />
      <SearchView
        clubs={clubs}
        loading={loading}
        error={error}
        reload={reload}
        query={query}
        setQuery={setQuery}
        openClub={(id) => go({ club: String(id) })}
        startRequest={() => go({ solicitar: "1", nombre: query.trim() })}
        goEmail={(value) => go({ email: value })}
        loginCode={loginCode}
      />
      </>
    );
  }

  const focus = view !== "search"; // one thing on screen: the club, the sign-in or the form
  return (
    <>
      <TopBar />
      <section className={`mc-head${focus ? " mc-head--compact" : ""}`}>
        <div className="wrap">
          <p className="eyebrow">Portal de clubes · Torneo #30</p>
          <h1 className="display">
            Registre su <em>Club y Equipos</em>
          </h1>
          {!focus && (
            <>
              <p className="mc-head__lead">
                Busque su club y entre con su email. Si no aparece, créelo en un minuto y empiece a registrar equipos y jugadores de inmediato. Todo se guarda
                solo: puede dejarlo a mitad y continuar cuando quiera.
              </p>
              <ol className="mc-steps" aria-label="Cómo funciona">
                {STEPS.map((s, i) => (
                  <li key={s.title}>
                    <span className="mc-steps__num">{i + 1}</span>
                    <span className="mc-steps__text">
                      <b>{s.title}</b>
                      <small>{s.text}</small>
                    </span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      </section>
      <main className="mc-main" id="mi-club-main">
        <div className={`wrap mc-grid${view === "request" ? " mc-grid--focus" : ""}`}>
          <div className="mc-col">{content}</div>
          {view !== "request" && <Aside />}
        </div>
      </main>
      <Footer />
    </>
  );
}
