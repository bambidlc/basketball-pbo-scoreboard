// Portal de Inscripción ACB 2027 — production server.
//
//   * Serves the built React app from ./dist (SPA fallback).
//   * Exposes a narrow JSON API under /api that reads/writes ONLY the x_acb_*
//     models in Odoo, always scoped to the signed-in club. There is no generic
//     Odoo proxy: the Odoo API key never reaches the browser.
//   * Every sign-in requires a six-digit code sent to that manager through Odoo.
//     Sessions issued before verification was enforced are intentionally invalid.
//
// Environment:
//   ODOO_URL, ODOO_API_KEY, ODOO_DB     Odoo connection (required)
//   SESSION_SECRET                      optional; derived from ODOO_API_KEY when unset
//   MAIL_FROM                           default "ACB Inscripciones <info@acbpr.com>"
//   ACB_MAIL_SERVER_ID, ACB_ALIAS_DOMAIN_ID   Odoo records for ACB outgoing mail
//   ACB_NOTIFY_EMAIL                    optional; gets new club requests only
//   PUBLIC_URL                          optional; absolute URL used in emails
//   DEV_LOGIN_CODES=1                   local development only: print codes, send no email
//   PORT                                default 10000

import { createServer } from "node:http";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzip } from "node:zlib";
import { promisify } from "node:util";

import { createOdoo, readDotEnv } from "./lib/odoo.mjs";
import { teamDocuments, welcomeDocuments } from "./lib/documents.mjs";
import { portalMailValues } from "./lib/mail.mjs";
import { CLUB, FILE_FIELDS, PLAYER, TEAM, apiKey, portalFields } from "./shared/schema.js";
import {
  COURT_DAYS,
  COURT_SLOTS,
  MAX_PLAYERS,
  PROGRAMS,
  UNIFORMS_INCLUDED,
  deliveryInstructions,
  eligibility,
  formatDateShort,
  teamCosts,
  teamLabel,
} from "./shared/tournament.js";
import { clubManagers, isEmail, parseCourtDates, parseManagers, validateClub, validateTeam } from "./shared/validation.js";
import { normName, similarClubs } from "./shared/clubMatch.js";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const DIST = join(ROOT, "dist");
const env = { ...(await readDotEnv(join(ROOT, ".env"))), ...process.env };

const PORT = Number(env.PORT) || 10000;
const DEV_CODES = env.DEV_LOGIN_CODES === "1";
if (DEV_CODES && env.RENDER) throw new Error("Development codes cannot be used on Render.");
const NOTIFY_EMAIL = (env.ACB_NOTIFY_EMAIL || "").trim();
const SECRET = env.SESSION_SECRET || createHmac("sha256", String(env.ODOO_API_KEY || "")).update("acb-portal-session-v1").digest("hex");
// Long, rolling sessions: a club that keeps using the portal never gets signed out mid-season.
const SESSION_DAYS = 90;
const CODE_MINUTES = 15;
const MAX_CODE_ATTEMPTS = 5;
const MAX_TEAMS_PER_CLUB = 40;
const MAX_FILE_BYTES = 8 * 1024 * 1024;

const odoo = createOdoo({ url: env.ODOO_URL, apiKey: env.ODOO_API_KEY, db: env.ODOO_DB });
const compress = promisify(gzip);

// --------------------------------------------------------------- utilities
class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const now = () => new Date();
const odooDateTime = (date) => date.toISOString().replace("T", " ").slice(0, 19);
const fromOdooDateTime = (value) => (value ? `${String(value).replace(" ", "T")}Z` : "");
const b64url = (buffer) => Buffer.from(buffer).toString("base64url");

function sign(value) {
  return createHmac("sha256", SECRET).update(value).digest("base64url");
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

function codeHash(clubId, email, code) {
  return createHmac("sha256", SECRET).update(`login:${clubId}:${email}:${code}`).digest("hex");
}

function clientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.socket.remoteAddress || "unknown";
}

/** "jabes@gmail.com" -> "ja•••@gmail.com": enough to recognize, not to harvest. */
function maskEmail(email) {
  const [local = "", domain = ""] = String(email || "").split("@");
  if (!domain) return "";
  return `${local.slice(0, local.length > 3 ? 2 : 1)}•••@${domain}`;
}

function isHttps(req) {
  return String(req.headers["x-forwarded-proto"] || "").includes("https");
}

function publicUrl(req) {
  return (env.PUBLIC_URL || "https://registros.acbpr.com").replace(/\/+$/, "");
}

// Simple fixed-window rate limiter (per process; fine for one instance).
const buckets = new Map();
function rateLimit(key, limit, windowMs) {
  const t = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.reset < t) {
    buckets.set(key, { count: 1, reset: t + windowMs });
    return;
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    throw new HttpError(429, "Demasiados intentos. Espere unos minutos e intente de nuevo.");
  }
}
setInterval(() => {
  const t = Date.now();
  for (const [key, bucket] of buckets) if (bucket.reset < t) buckets.delete(key);
}, 60_000).unref();

// ------------------------------------------------------------- sessions
function readCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0) out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function sessionCookie(req, value, maxAgeSeconds) {
  const parts = [`acb_session=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSeconds}`];
  if (isHttps(req)) parts.push("Secure");
  return parts.join("; ");
}

/** `email` is the person who signed in (one of the club's encargados). */
function issueSession(req, club, email = "") {
  const payload = b64url(
    JSON.stringify({ verified: true, c: club.id, v: club.x_session_version || 0, e: Date.now() + SESSION_DAYS * 86400_000, i: Date.now(), m: String(email || "").slice(0, 120) }),
  );
  return sessionCookie(req, `${payload}.${sign(payload)}`, SESSION_DAYS * 86400);
}

function readSession(req) {
  const raw = readCookies(req).acb_session || "";
  const [payload, signature] = raw.split(".");
  if (!payload || !signature || !safeEqual(sign(payload), signature)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data?.verified === true && data.c && isEmail(data.m) ? data : null;
  } catch {
    return null;
  }
}

/** Slides the 90 days forward once a day, so an active club is never asked to sign in again. */
function refreshSession(req, res) {
  const data = readSession(req);
  if (!data || data.e < Date.now() || Date.now() - (data.i || 0) < 86400_000) return;
  res.setHeader("Set-Cookie", issueSession(req, { id: data.c, x_session_version: data.v || 0 }, data.m));
}

const sessionCache = new Map();
async function requireClub(req) {
  const data = readSession(req);
  if (!data) throw new HttpError(401, "Inicie sesión para continuar.");
  if (data.e < Date.now()) throw new HttpError(401, "Su sesión expiró. Entre de nuevo.");
  let cached = sessionCache.get(data.c);
  if (!cached || cached.at < Date.now() - 30_000) {
    const [club] = await odoo.read(CLUB.model, [data.c], ["x_state", "x_session_version", "x_email", "x_access_emails"]);
    cached = { at: Date.now(), state: club?.x_state, version: club?.x_session_version || 0, exists: Boolean(club), emails: club ? accessList(club) : [] };
    sessionCache.set(data.c, cached);
  }
  if (!cached.exists || cached.state !== "active" || cached.version !== (data.v || 0)) {
    throw new HttpError(401, "Su acceso no está disponible. Comuníquese con la ACB.");
  }
  // An encargado who was removed from the club loses access right away, not when the cookie expires.
  if (!cached.emails.includes(String(data.m).toLowerCase())) {
    throw new HttpError(401, "Su email ya no está entre los encargados de este club. Pida a un encargado que lo añada de nuevo.");
  }
  return data.c;
}

// ------------------------------------------------------------ mapping
const CLUB_READ = portalFields(CLUB, "r").filter((f) => f.type !== "binary");
const TEAM_READ = portalFields(TEAM, "r").filter((f) => f.type !== "binary" && f.type !== "one2many");
const PLAYER_READ = portalFields(PLAYER, "r").filter((f) => f.type !== "binary");

function fromOdoo(fields, record) {
  const out = { id: record.id };
  for (const field of fields) {
    const value = record[field.name];
    const key = apiKey(field.name);
    switch (field.type) {
      case "boolean":
        out[key] = Boolean(value);
        break;
      case "integer":
      case "float":
        out[key] = Number(value || 0);
        break;
      case "datetime":
        out[key] = fromOdooDateTime(value);
        break;
      case "many2one":
        out[key] = Array.isArray(value) ? value[0] : value || null;
        break;
      default:
        out[key] = value === false || value === null || value === undefined ? "" : value;
    }
  }
  return out;
}

function clean(value, max = 255) {
  return String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
}

function toOdoo(model, data) {
  const values = {};
  for (const field of portalFields(model, "rw")) {
    const key = apiKey(field.name);
    if (!(key in data)) continue;
    const value = data[key];
    switch (field.type) {
      case "boolean":
        values[field.name] = Boolean(value);
        break;
      case "integer": {
        const n = Number.parseInt(value, 10);
        values[field.name] = Number.isFinite(n) ? n : 0;
        break;
      }
      case "date":
        values[field.name] = /^\d{4}-\d{2}-\d{2}$/.test(String(value || "")) ? value : false;
        break;
      case "selection":
        values[field.name] = field.selection.some(([v]) => v === value) ? value : false;
        break;
      case "text":
        if (field.json === "managers") values[field.name] = JSON.stringify(parseManagers(value));
        else if (field.json) values[field.name] = JSON.stringify(cleanCourtDates(value));
        else values[field.name] = clean(value, field.max || 4000) || false;
        break;
      default: {
        let text = clean(value, field.max || 255);
        if (field.kind === "email") text = text.toLowerCase();
        values[field.name] = text || false;
      }
    }
  }
  return values;
}

function cleanCourtDates(value) {
  const slots = new Set(COURT_SLOTS.map((s) => s.value));
  const days = new Set(COURT_DAYS);
  const seen = new Set();
  return parseCourtDates(value)
    .filter((item) => item && days.has(item.date) && slots.has(item.slot) && !seen.has(item.date) && seen.add(item.date))
    .map((item) => ({ date: item.date, slot: item.slot }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function courtDatesText(json) {
  const labels = Object.fromEntries(COURT_SLOTS.map((s) => [s.value, s.label]));
  const list = parseCourtDates(json);
  return list.length ? list.map((d) => `${formatDateShort(d.date)} · ${labels[d.slot] || d.slot}`).join("\n") : false;
}

// --------------------------------------------------------------- email
function emailLayout(title, inner, req) {
  const base = publicUrl(req);
  return `<!doctype html><html><body style="margin:0;background:#eef1f8;font-family:Arial,Helvetica,sans-serif;color:#0b1640">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef1f8;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:16px;overflow:hidden">
<tr><td style="background:#0b1640;padding:22px 28px">
  <table role="presentation" width="100%"><tr>
    <td width="64"><img src="${base}/acb-logo-256.png" width="58" alt="ACB" style="display:block"></td>
    <td style="color:#ffffff;font-size:13px;letter-spacing:2px;text-transform:uppercase;font-weight:bold">Asociación de Clubes de<br>Baloncesto de Puerto Rico<br><span style="color:#ff8a3d">Torneo #30 · 2027</span></td>
  </tr></table>
</td></tr>
<tr><td style="height:4px;background:#f26a1b"></td></tr>
<tr><td style="padding:28px">
  <h1 style="margin:0 0 14px;font-size:22px;color:#0b1640">${title}</h1>
  ${inner}
</td></tr>
<tr><td style="background:#f6f7fb;padding:16px 28px;font-size:12px;color:#5b6483">Portal de Inscripción ACB · <a href="${base}" style="color:#1d4ed8">${base.replace(/^https?:\/\//, "")}</a><br>Si usted no solicitó este mensaje, puede ignorarlo.</td></tr>
</table></td></tr></table></body></html>`;
}

const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Keep mail diagnostics free of email addresses, player data and provider errors.
let lastMailStatus = DEV_CODES ? "dev" : "unknown";
async function sendMail({ to, subject, html, text, attachments = [], record }) {
  if (DEV_CODES) {
    console.log(`[mail:dev] ${subject} ${text || ""}`);
    return "simulated";
  }
  try {
    if (!isEmail(to)) throw new Error("Invalid recipient");
    const values = portalMailValues(env, { to, subject: subject.replace(/[\r\n]+/g, " "), html });
    if (attachments.length) {
      values.attachment_ids = attachments.map(({ name, bytes }) => [0, 0, {
        name, type: "binary", mimetype: "application/pdf", public: false,
        res_model: record.model, res_id: record.id, datas: Buffer.from(bytes).toString("base64"),
      }]);
    }
    const id = await odoo.create("mail.mail", values);
    // Auto-delete removes successful mail. After a timeout check its state
    // instead of creating or sending a second copy.
    await odoo.call("mail.mail", "send", { ids: [id] }).catch(() => undefined);
    const rows = await odoo.searchRead("mail.mail", [["id", "=", id]], ["state"], { limit: 1 }).catch(() => null);
    if (!rows || rows[0]?.state === "outgoing") return (lastMailStatus = "queued");
    if (rows[0] && rows[0].state !== "sent") throw new Error("Mail rejected");
    lastMailStatus = "ok";
    return "sent";
  } catch {
    lastMailStatus = "failing";
    console.error("[mail] Could not send via ACB");
    throw new HttpError(502, "No pudimos enviar el email en este momento. Intente de nuevo en unos minutos.");
  }
}

function sendMailQuietly(message) {
  sendMail(message).catch(() => undefined);
}

// Serialize writes to one club or team on the single portal instance.
const queues = new Map();
async function exclusive(key, task) {
  const run = (queues.get(key) || Promise.resolve()).then(task, task);
  queues.set(key, run);
  try { return await run; }
  finally { if (queues.get(key) === run) queues.delete(key); }
}

// One entry per manager in the existing Odoo field. A resend invalidates
// only that person's previous code. Old, unbound codes are never accepted.
function challenges(club) {
  let data;
  try { data = JSON.parse(club.x_login_hash || "{}"); } catch { return {}; }
  return Object.fromEntries(accessList(club).flatMap((email) => {
    const key = sign(email);
    return data?.[key]?.until > Date.now() ? [[key, data[key]]] : [];
  }));
}

async function saveChallenges(id, entries, extra = {}) {
  const active = Object.values(entries);
  await odoo.write(CLUB.model, [id], {
    x_login_hash: active.length ? JSON.stringify(entries) : false,
    x_login_expiry: active.length ? odooDateTime(new Date(Math.max(...active.map((x) => x.until)))) : false,
    x_login_attempts: Math.max(0, ...active.map((x) => x.tries)),
    ...extra,
  });
}

async function sendLoginCode(req, club, email) {
  rateLimit(`code-email:${email}`, 8, 600_000);
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await exclusive(`auth:${club.id}`, async () => {
    const [fresh] = await odoo.read(CLUB.model, [club.id], [...ACCESS_FIELDS, "x_login_hash"]);
    if (!fresh || fresh.x_state === "blocked" || !accessList(fresh).includes(email)) throw new HttpError(403, "Revise el email del encargado.");
    const entries = challenges(fresh);
    entries[sign(email)] = { hash: codeHash(club.id, email, code), until: Date.now() + CODE_MINUTES * 60_000, tries: 0 };
    await saveChallenges(club.id, entries);
  });
  const link = `${publicUrl(req)}/mi-club?email=${encodeURIComponent(email)}`;
  await sendMail({
    to: email,
    subject: "Su código de acceso · Portal ACB 2027",
    text: `Código para ${email}: ${code}`,
    html: emailLayout(
      "Su código de acceso",
      `<p style="font-size:15px;line-height:1.5;margin:0 0 18px">Hola, <b>${escapeHtml(club.x_name)}</b>. Use este código para entrar al Portal de Inscripción del Torneo ACB 2027. Vence en ${CODE_MINUTES} minutos.</p>
       <div style="font-size:38px;font-weight:bold;letter-spacing:5px;text-align:center;background:#0b1640;color:#ffffff;border-radius:12px;padding:18px 0;margin:0 0 18px">${code}</div>
       <p style="text-align:center;margin:0 0 8px"><a href="${link}" style="display:inline-block;background:#f26a1b;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 26px;border-radius:999px">Entrar al portal</a></p>`,
      req,
    ),
  });
  return { ok: true, next: "verify", email };
}

// ------------------------------------------------------------- loaders
async function loadClub(clubId) {
  const fields = [...CLUB_READ.map((f) => f.name), "x_court_dates"];
  const [record] = await odoo.read(CLUB.model, [clubId], Array.from(new Set(fields)));
  if (!record) throw new HttpError(404, "Club no encontrado.");
  return withManagers(fromOdoo(CLUB_READ, record));
}

/** The portal always gets the encargados as a list (older clubs only have one contact). */
function withManagers(club) {
  club.managers = clubManagers(club);
  return club;
}

async function loadTeams(clubId) {
  const rows = await odoo.searchRead(TEAM.model, [["x_club_id", "=", clubId]], TEAM_READ.map((f) => f.name), { order: "x_category asc, id asc" });
  return rows.map((row) => fromOdoo(TEAM_READ, row));
}

function receiptKey(clubId, teamId, email) {
  return sign(`confirmation:${clubId}:${teamId}:${email}`);
}

async function loadTeamOwned(clubId, teamId, actor = "") {
  const id = Number(teamId);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, "Equipo no encontrado.");
  const fields = TEAM_READ.map((f) => f.name);
  if (actor) fields.push("x_confirmation_key");
  const [record] = await odoo.searchRead(TEAM.model, [["id", "=", id], ["x_club_id", "=", clubId]], fields, { limit: 1 });
  if (!record) throw new HttpError(404, "Equipo no encontrado.");
  const team = fromOdoo(TEAM_READ, record);
  if (actor) team.canResend = Boolean(team.certify && team.submittedOn && safeEqual(record.x_confirmation_key, receiptKey(clubId, id, actor)));
  return team;
}

async function loadPlayers(teamId) {
  const rows = await odoo.searchRead(PLAYER.model, [["x_team_id", "=", teamId]], PLAYER_READ.map((f) => f.name), { order: "x_sequence asc, id asc" });
  return rows.map((row) => fromOdoo(PLAYER_READ, row));
}

function teamFiles(team) {
  return { coachCard: Boolean(team.coachCardName), asstCard: Boolean(team.asstCardName), scorerCard: Boolean(team.scorerCardName) };
}

function playerFilesMap(players) {
  return Object.fromEntries(players.map((p) => [p.id, { birthCert: Boolean(p.birthCertName), photo: Boolean(p.photoName) }]));
}

function completion(validation) {
  const sections = ["equipo", "personal", "uniformes", "jugadores", "club"];
  const bad = new Set(validation.errors.map((e) => e.section));
  return Math.round((sections.filter((s) => !bad.has(s)).length / sections.length) * 100);
}

async function teamPayload(clubId, team) {
  const [club, players, teams] = await Promise.all([loadClub(clubId), loadPlayers(team.id), loadTeams(clubId)]);
  const validation = validateTeam(team, players, {
    club,
    otherTeams: teams.map((t) => ({ ...t, label: t.name })),
    files: teamFiles(team),
    playerFiles: playerFilesMap(players),
  });
  return { team, players, validation, otherTeams: teams.filter((t) => t.id !== team.id).map(teamSummary) };
}

function teamSummary(team) {
  return {
    id: team.id,
    name: team.name,
    program: team.program,
    category: team.category,
    gender: team.gender,
    division: team.division,
    teamName: team.teamName,
    coachName: team.coachName,
    coachLic: team.coachLic,
    state: team.state,
    playerCount: team.playerCount,
    completion: team.completion,
    total: team.total,
    amountPaid: team.amountPaid,
    adminFeedback: team.adminFeedback,
    submittedOn: team.submittedOn,
    paymentPlan: team.paymentPlan,
  };
}

function uniformSummary(team, players) {
  const count = (key) => {
    const map = new Map();
    for (const p of players) if (p[key]) map.set(p[key], (map.get(p[key]) || 0) + 1);
    return Array.from(map, ([size, n]) => `${size} × ${n}`).join(", ") || "—";
  };
  const lines = [
    `Camisetas: ${count("x_shirt_size")}`,
    `Pantalones: ${count("x_pants_size")}`,
    `Uniformes: ${players.length} (ACB provee ${UNIFORMS_INCLUDED}; adicionales: ${Math.max(0, players.length - UNIFORMS_INCLUDED)})`,
  ];
  const shorts = [];
  if (team.x_coach_shorts) shorts.push(`Dirigente cintura ${team.x_coach_waist || "?"}`);
  if (team.x_asst_shorts) shorts.push(`Asistente cintura ${team.x_asst_waist || "?"}`);
  if (shorts.length) lines.push(`Pantalón corto dirigentes: ${shorts.join("; ")}`);
  return lines.join("\n");
}

// ------------------------------------------------------- club directory
// Public list behind the "Mi club" search: name, town and progress counts
// only. Contact data never leaves the server and the access email is masked.
const DIRECTORY_TTL_MS = 15_000;
let directoryCache = { at: 0, clubs: null };
const invalidateDirectory = () => {
  directoryCache = { at: 0, clubs: null };
};

async function buildDirectory() {
  const fields = Array.from(new Set([...CLUB_READ.map((f) => f.name), "x_court_dates", "x_access_emails"]));
  const rows = await odoo.searchRead(CLUB.model, [["x_state", "!=", "blocked"]], fields, { order: "x_name asc" });
  const ids = rows.map((r) => r.id);
  const teams = ids.length ? await odoo.searchRead(TEAM.model, [["x_club_id", "in", ids]], ["x_club_id", "x_state"]) : [];
  const counts = new Map();
  for (const team of teams) {
    const clubId = Array.isArray(team.x_club_id) ? team.x_club_id[0] : team.x_club_id;
    const c = counts.get(clubId) || { total: 0, draft: 0, changes: 0, submitted: 0, approved: 0 };
    c.total += 1;
    if (team.x_state in c) c[team.x_state] += 1;
    counts.set(clubId, c);
  }
  return rows.map((row) => {
    const club = fromOdoo(CLUB_READ, row);
    const { errors, warnings } = validateClub(club);
    return {
      id: club.id,
      name: club.name,
      acronym: club.acronym || "",
      municipality: club.municipality || "",
      state: club.state,
      review: club.review || "new",
      // Preloaded from the ACB's 2026 lists without an access email: the club activates it from /mi-club.
      claimed: Boolean(club.email),
      emailHint: maskEmail(club.email),
      // Every encargado's email opens the portal: show them masked so each person recognizes theirs.
      emailHints: accessList(row).map(maskEmail),
      // Only what is missing (never the values), so a club can see what to complete.
      profile: { missing: errors.length, recommended: warnings.length, items: [...errors, ...warnings].map((i) => i.message) },
      teams: counts.get(club.id) || { total: 0, draft: 0, changes: 0, submitted: 0, approved: 0 },
    };
  });
}

async function handleClubDirectory(req) {
  // Generous: on registration days many clubs share one venue's WiFi (one IP).
  rateLimit(`directory:${clientIp(req)}`, 900, 600_000);
  if (!directoryCache.clubs || Date.now() - directoryCache.at > DIRECTORY_TTL_MS) {
    directoryCache = { at: Date.now(), clubs: await buildDirectory() };
  }
  return { clubs: directoryCache.clubs, loginCode: true };
}

/** A preloaded club has no access email until someone activates it. */
function unclaimed(club) {
  return new HttpError(409, `«${club.x_name}» todavía no tiene email de acceso. Actívelo primero con «Activar mi club».`, { clubId: club.id, claim: true });
}

const ACCESS_FIELDS = ["id", "x_state", "x_email", "x_name", "x_acronym", "x_municipality", "x_session_version", "x_access_emails"];

/** Emails that open a club's portal: the main one plus every encargado's. */
function accessList(row) {
  const out = [];
  for (const raw of [row.x_email, ...String(row.x_access_emails || "").split("|")]) {
    const email = String(raw || "").trim().toLowerCase();
    if (email && isEmail(email) && !out.includes(email)) out.push(email);
  }
  return out;
}

/** Clubs (blocked ones too) that any of these emails opens. */
async function findClubsByEmails(emails, excludeId = 0) {
  const list = Array.from(new Set(emails.map((e) => String(e || "").trim().toLowerCase()).filter(isEmail)));
  if (!list.length) return [];
  const terms = list.flatMap((email) => [["x_email", "=ilike", email], ["x_access_emails", "ilike", `|${email}|`]]);
  const domain = [...Array(terms.length - 1).fill("|"), ...terms];
  const rows = await odoo.searchRead(CLUB.model, domain, ACCESS_FIELDS);
  // "_" and "%" are wildcards for Odoo's ilike: keep only real matches.
  return rows.filter((row) => row.id !== excludeId && accessList(row).some((email) => list.includes(email)));
}

/** Club page → "Entrar": the visitor types the email of any of the club's encargados. */
async function handleClubEnter(req, clubId, body, res) {
  const id = Number(clubId);
  rateLimit(`login:${clientIp(req)}`, 120, 600_000);
  rateLimit(`login-club:${id}`, 20, 600_000);
  const email = clean(body.email, 121).toLowerCase();
  const [club] =
    Number.isInteger(id) && id > 0 ? await odoo.searchRead(CLUB.model, [["id", "=", id], ["x_state", "!=", "blocked"]], ACCESS_FIELDS, { limit: 1 }) : [];
  if (!club) throw new HttpError(404, "No encontramos ese club. Búsquelo de nuevo en la lista.");
  const allowed = accessList(club);
  if (!allowed.length) throw unclaimed(club);
  if (!isEmail(email)) throw new HttpError(422, "Escriba su email (el de un encargado del club).");
  if (!allowed.includes(email)) {
    throw new HttpError(403, `Ese email no está entre los encargados de este club (${allowed.map(maskEmail).join(", ")}). Revíselo o llame a la ACB.`);
  }
  return sendLoginCode(req, club, email);
}

// ------------------------------------------------------------- handlers
/** Tells the ACB that a club was created or activated. Never blocks the club. */
function notifyClubCreated(req, values, managers, activated) {
  if (!NOTIFY_EMAIL) return;
  const row = (label, value) => (value ? `<tr><td style="padding:4px 12px 4px 0;color:#5b6483">${label}</td><td style="padding:4px 0"><b>${escapeHtml(value)}</b></td></tr>` : "");
  const title = activated ? "Club activado en el portal" : "Club nuevo en el portal";
  sendMailQuietly({
    to: NOTIFY_EMAIL,
    subject: `[ACB 2027] ${title}: ${values.x_name}`,
    html: emailLayout(
      title,
      `<p style="font-size:14px">${activated ? "Un club de la lista 2026 fue activado" : "Un club nuevo se creó"} y ya puede registrar sus equipos. No requiere aprobación.</p>
       <table style="font-size:14px;border-collapse:collapse">${row("Club", values.x_name)}${row("Municipio", values.x_municipality)}${managers
         .map((m, i) => row(i ? `Encargado ${i + 1}` : "Encargado principal", [m.name, m.role, m.phone, m.email].filter(Boolean).join(" · ")))
         .join("")}</table>
       <p style="font-size:13px;color:#5b6483;margin-top:16px">Está en Odoo → ACB Inscripciones → Clubes.</p>`,
      req,
    ),
  });
}

async function sendWelcome(req, club, email) {
  const link = `${publicUrl(req)}/portal`;
  return sendMail({
    to: email,
    subject: `${club.x_name} ya está en el Portal ACB 2027`,
    record: { model: CLUB.model, id: club.id },
    attachments: await welcomeDocuments(),
    html: emailLayout("¡Su club ya está activo!", `
      <p>Gracias por verificar su email para <b>${escapeHtml(club.x_name)}</b>.</p>
      <p>Adjuntamos la información del torneo y la disponibilidad de cancha. Complete el perfil del club y registre sus equipos. Puede guardar el progreso y volver en cualquier momento.</p>
      <p>Al enviar cada equipo recibirá los formularios de ese equipo en el email que usó para entrar.</p>
      <p><a href="${link}">Continuar en el portal de mi club</a></p>`, req),
  });
}

/** Odoo values kept in step with the encargados: main contact, main email, every access email. */
function managerValues(managers) {
  const main = managers[0] || { name: "", role: "", phone: "", email: "" };
  const emails = managers.map((m) => m.email).filter(Boolean);
  return {
    x_managers: JSON.stringify(managers),
    x_managers_text: managers.map((m) => [m.name, m.role, m.phone, m.email].filter(Boolean).join(" · ")).join("\n") || false,
    x_access_emails: emails.length ? `|${emails.join("|")}|` : false,
    x_email: emails[0] || false,
    x_contact_name: main.name || false,
    x_contact_role: main.role || false,
    x_contact_phone: main.phone || false,
    x_contact_email: main.email || false,
  };
}

/** One email opens one club: tell the person which club already uses it. */
function emailTaken(owner, emails) {
  const taken = accessList(owner).find((email) => emails.includes(email)) || emails[0];
  if (owner.x_state === "blocked") return new HttpError(409, `El email ${taken} no está disponible. Comuníquese con la ACB.`, { code: "email-in-use" });
  return new HttpError(409, `El email ${taken} ya entra al club «${owner.x_name}». Entre a ese club o use otro email.`, {
    code: "email-in-use",
    clubId: owner.id,
    clubName: owner.x_name,
    email: taken,
  });
}

const publicClub = (row) => ({
  id: row.id,
  name: row.x_name,
  acronym: row.x_acronym || "",
  municipality: row.x_municipality || "",
  claimed: accessList(row).length > 0,
  emailHints: accessList(row).map(maskEmail),
});

// One club is created at a time, so two people pressing "Crear" for the same club
// at the same moment cannot slip past the duplicate checks.
let registerQueue = Promise.resolve();
function serialized(task) {
  const run = registerQueue.then(task, task);
  registerQueue = run.catch(() => undefined);
  return run;
}

/**
 * "Crear mi club" / "Activar mi club". No approval and no waiting: the club is
 * activated after a manager verifies their email.
 *
 *   - `clubId` activates a club preloaded from the ACB's 2026 lists.
 *   - A name that looks like an existing club answers 409 `similar` with the
 *     candidates ("¿acaso este es su club?"); the form asks and, if the person
 *     says it is a different club, sends `confirmNew` to create it anyway.
 *   - Sending the same form twice (double tap, retry on a slow connection)
 *     opens the club created the first time instead of failing or duplicating.
 */
async function handleRegister(req, body, res) {
  rateLimit(`register:${clientIp(req)}`, 60, 3600_000);
  if (body.hp) {
    // Spam trap filled: log it and say so, rather than faking success (that hid real requests).
    console.warn(`[register] spam trap filled from ${clientIp(req)}; request not saved`);
    throw new HttpError(400, "No pudimos crear el club. Recargue la página e intente de nuevo.");
  }
  if (!body.acceptTerms) throw new HttpError(422, "Debe aceptar los términos de la ACB para continuar.");
  const data = { ...(body.club || {}) };
  const managers = parseManagers(data.managers);
  data.managers = managers;
  const { errors } = validateClub(data, { quick: true });
  if (errors.length) throw new HttpError(422, errors[0].message, { errors });
  const emails = managers.map((m) => m.email).filter(Boolean);

  const values = { ...toOdoo(CLUB, data), ...managerValues(managers) };
  if ("x_court_dates" in values) values.x_court_dates_text = courtDatesText(values.x_court_dates);
  if (!values.x_phone && managers[0].phone) values.x_phone = managers[0].phone;
  const claimId = body.clubId === undefined || body.clubId === null || body.clubId === "" ? 0 : Number(body.clubId);

  return serialized(async () => {
    const all = await odoo.searchRead(CLUB.model, [], ACCESS_FIELDS);
    const key = normName(values.x_name);

    // Same person, same club, sent again: open it.
    const owners = all.filter((row) => row.id !== claimId && accessList(row).some((email) => emails.includes(email)));
    const mine = owners.find((row) => row.x_state !== "blocked" && normName(row.x_name) === key && accessList(row).includes(emails[0]));
    if (mine && !claimId) return sendLoginCode(req, mine, emails[0]);
    if (owners.length) throw emailTaken(owners[0], emails);

    const live = all.filter((row) => row.x_state !== "blocked" && row.id !== claimId);
    const sameName = live.find((row) => normName(row.x_name) === key);
    if (sameName) {
      const claimed = accessList(sameName).length > 0;
      throw new HttpError(
        409,
        claimed
          ? `«${sameName.x_name}» ya está en el portal. Entre con el email de uno de sus encargados.`
          : `«${sameName.x_name}» ya está en la lista de clubes de la ACB. Actívelo en vez de crearlo de nuevo.`,
        { code: "exists", clubId: sameName.id, club: publicClub(sameName) },
      );
    }

    let club;
    if (claimId) {
      const target = all.find((row) => row.id === claimId && row.x_state !== "blocked");
      if (!target) throw new HttpError(404, "No encontramos ese club. Búsquelo de nuevo en la lista.");
      if (accessList(target).length) {
        // Activated a moment ago by this same person (retry) → open it; by someone else → say so.
        if (accessList(target).includes(emails[0])) return sendLoginCode(req, target, emails[0]);
        throw new HttpError(409, `«${target.x_name}» ya fue activado. Entre con el email de uno de sus encargados (${accessList(target).map(maskEmail).join(", ")}).`, {
          code: "exists",
          clubId: target.id,
          club: publicClub(target),
        });
      }
      // Bumping the session version signs out any session left from an earlier activation the ACB undid.
      const version = (target.x_session_version || 0) + 1;
      await odoo.write(CLUB.model, [target.id], {
        ...values,
        x_state: "pending",
        x_review: "new",
        x_terms_accepted: true,
        x_terms_accepted_on: odooDateTime(now()),
        x_session_version: version,
      });
      club = { ...target, ...values, x_state: "pending", x_session_version: version };
    } else {
      if (!body.confirmNew) {
        const similar = similarClubs(live.map(publicClub), values.x_name, { limit: 3 });
        if (similar.length) {
          throw new HttpError(409, "Encontramos clubes con un nombre parecido. ¿Acaso alguno es su club?", {
            code: "similar",
            similar: similar.map(({ similarity, exact, ...rest }) => rest),
          });
        }
      }
      const id = await odoo.create(CLUB.model, {
        ...values,
        x_state: "pending",
        x_review: "new",
        x_terms_accepted: true,
        x_terms_accepted_on: odooDateTime(now()),
        x_session_version: 0,
      });
      club = { id, ...values, x_state: "pending", x_session_version: 0 };
    }
    sessionCache.delete(club.id);
    invalidateDirectory();
    notifyClubCreated(req, values, managers, Boolean(claimId));
    return { ...(await sendLoginCode(req, club, emails[0])), created: true };
  });
}

/** "Entrar con mi email": any encargado's email opens the club's portal. */
async function handleLoginRequest(req, body, res) {
  const email = clean(body.email, 121).toLowerCase();
  rateLimit(`login:${clientIp(req)}`, 120, 600_000);
  rateLimit(`login-email:${email}`, 12, 600_000);
  if (!isEmail(email)) throw new HttpError(422, "Escriba un email válido.");
  const [club] = (await findClubsByEmails([email])).filter((row) => row.x_state !== "blocked");
  if (club) await sendLoginCode(req, club, email);
  return { ok: true, next: "verify" };
}

async function handleLoginVerify(req, body, res) {
  rateLimit(`verify:${clientIp(req)}`, 60, 600_000);
  const email = clean(body.email, 121).toLowerCase();
  const code = String(body.code || "").replace(/\s/g, "");
  const invalid = new HttpError(400, "Código inválido o vencido. Revise el código o solicite uno nuevo.");
  if (!isEmail(email) || !/^\d{6}$/.test(code)) throw invalid;
  const [match] = await findClubsByEmails([email]);
  if (!match) throw invalid;
  const club = await exclusive(`auth:${match.id}`, async () => {
    const [fresh] = await odoo.read(CLUB.model, [match.id], [...ACCESS_FIELDS, "x_login_hash"]);
    if (!fresh || fresh.x_state === "blocked") throw invalid;
    const entries = challenges(fresh);
    const entry = entries[sign(email)];
    if (!entry || entry.tries >= MAX_CODE_ATTEMPTS) throw invalid;
    if (!safeEqual(codeHash(fresh.id, email, code), entry.hash)) {
      entry.tries++;
      await saveChallenges(fresh.id, entries);
      throw invalid;
    }
    delete entries[sign(email)];
    await saveChallenges(fresh.id, entries, { x_last_login: odooDateTime(now()), x_state: "active" });
    return fresh;
  });
  sessionCache.delete(club.id);
  invalidateDirectory();
  res.setHeader("Set-Cookie", issueSession(req, club, email));
  const activated = club.x_state === "pending";
  const welcome = activated ? await sendWelcome(req, club, email).catch(() => "failed") : undefined;
  return { ok: true, clubId: club.id, clubName: club.x_name, activated, welcome };
}

/** Who is signed in on this device, without ever answering 401 (the landing page asks on every visit). */
async function handleSession(req, res) {
  try {
    const clubId = await requireClub(req);
    const [club] = await odoo.read(CLUB.model, [clubId], ["x_name", "x_municipality"]);
    if (!club) return { club: null };
    refreshSession(req, res);
    return { club: { id: clubId, name: club.x_name, municipality: club.x_municipality || "" }, email: readSession(req)?.m || "" };
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) return { club: null };
    throw error;
  }
}

async function handleMe(req, res) {
  const clubId = await requireClub(req);
  const [club, teams] = await Promise.all([loadClub(clubId), loadTeams(clubId)]);
  refreshSession(req, res);
  return { club, teams: teams.map(teamSummary), clubValidation: validateClub(club), me: readSession(req)?.m || "" };
}

async function handleUpdateClub(req, body, res) {
  const clubId = await requireClub(req);
  const data = body.club || {};
  const values = toOdoo(CLUB, data);
  if ("x_name" in values) {
    if (!values.x_name) throw new HttpError(422, "El nombre del club es requerido.");
    const others = await odoo.searchRead(CLUB.model, [["id", "!=", clubId], ["x_state", "!=", "blocked"]], ["id", "x_name"]);
    const sameName = others.find((row) => normName(row.x_name) === normName(values.x_name));
    if (sameName) throw new HttpError(409, `Ya hay otro club llamado «${sameName.x_name}» en el portal. Use un nombre distinto.`, { field: "name" });
  }
  if ("x_court_dates" in values) values.x_court_dates_text = courtDatesText(values.x_court_dates);
  if ("x_managers" in values) {
    const managers = parseManagers(data.managers);
    const emails = managers.map((m) => m.email).filter(Boolean);
    // The portal must always have a way back in.
    if (!managers.length || !isEmail(managers[0].email)) {
      throw new HttpError(422, "El encargado principal necesita un email: con él se entra al portal.", { field: "managers.0.email" });
    }
    const bad = managers.findIndex((m) => m.email && !isEmail(m.email));
    if (bad >= 0) throw new HttpError(422, `El email del encargado ${bad + 1} no es válido.`, { field: `managers.${bad}.email` });
    const owners = await findClubsByEmails(emails, clubId);
    if (owners.length) {
      const taken = accessList(owners[0]).find((email) => emails.includes(email));
      throw new HttpError(409, `El email ${taken} ya entra a otro club («${owners[0].x_name}»). Use otro email para este encargado.`, {
        field: `managers.${managers.findIndex((m) => m.email === taken)}.email`,
      });
    }
    Object.assign(values, managerValues(managers), { x_login_hash: false, x_login_expiry: false, x_login_attempts: 0 });
  }
  if (Object.keys(values).length) await odoo.write(CLUB.model, [clubId], values);
  if ("x_managers" in values) {
    sessionCache.delete(clubId);
    if (!accessList(values).includes(readSession(req).m)) {
      invalidateDirectory();
      res.setHeader("Set-Cookie", sessionCookie(req, "", 0));
      throw new HttpError(401, "Se guardaron los cambios. Verifique su nuevo email para entrar.");
    }
  }
  invalidateDirectory();
  const club = await loadClub(clubId);
  return { club, clubValidation: validateClub(club) };
}

async function handleCreateTeam(req, body) {
  const clubId = await requireClub(req);
  const count = await odoo.searchCount(TEAM.model, [["x_club_id", "=", clubId]]);
  if (count >= MAX_TEAMS_PER_CLUB) throw new HttpError(422, "Su club alcanzó el máximo de equipos permitidos en el portal.");
  // Clubs pick only the category: every team starts as ACB Regular, masculino.
  // The ACB changes the program (Alternativo) or the rama in Odoo when needed.
  const values = toOdoo(TEAM, {
    program: "regular",
    category: body.category,
    gender: "M",
    division: body.division,
    teamName: body.teamName,
  });
  if (!values.x_category) throw new HttpError(422, "Seleccione la categoría.");
  // A retry on a slow connection must not leave two copies of the same new team.
  const twins = await odoo.searchRead(
    TEAM.model,
    [["x_club_id", "=", clubId], ["x_category", "=", values.x_category], ["x_player_count", "=", 0], ["x_state", "=", "draft"], ["create_date", ">=", odooDateTime(new Date(Date.now() - 90_000))]],
    ["id", "x_division", "x_team_name"],
  );
  const twin = twins.find((row) => (row.x_division || "") === (values.x_division || "") && (row.x_team_name || "") === (values.x_team_name || ""));
  if (twin) return { id: twin.id };
  const club = await loadClub(clubId);
  const team = { program: values.x_program, category: values.x_category, gender: values.x_gender, division: values.x_division };
  const costs = teamCosts(team, 0, 0);
  const id = await odoo.create(TEAM.model, {
    ...values,
    x_club_id: clubId,
    x_name: `${club.acronym || club.name} · ${teamLabel(team)}`,
    x_state: "draft",
    // A new team starts with the club's colors; the club can change them per team.
    x_shirt_color: club.shirtColor || false,
    x_number_color: club.numberColor || false,
    x_pants_color: club.pantsColor || false,
    x_schedule_pref: "none",
    x_payment_plan: "deposit",
    x_fee: costs.base,
    x_total: costs.total,
    x_player_count: 0,
    x_completion: 0,
    x_rev: 1,
  });
  return { id };
}

async function handleGetTeam(req, teamId) {
  const clubId = await requireClub(req);
  const team = await loadTeamOwned(clubId, teamId, readSession(req).m);
  return teamPayload(clubId, team);
}

function assertEditable(team) {
  if (team.state === "submitted") throw new HttpError(409, "Este equipo ya fue enviado. Pulse «Editar equipo» para hacer cambios.", { code: "submitted" });
  if (team.state === "approved") throw new HttpError(409, "Este equipo ya fue aprobado por la ACB. Comuníquese con la ACB para cambios.");
}

async function handleSaveTeam(req, teamId, body) {
  const clubId = await requireClub(req);
  const team = await loadTeamOwned(clubId, teamId);
  assertEditable(team);
  // Two encargados (or two devices) editing the same team: the second save is told
  // instead of silently erasing what the first one did. `force` keeps this version.
  const baseRev = Number(body.rev);
  if (Number.isInteger(baseRev) && baseRev !== (team.rev || 0) && !body.force) {
    throw new HttpError(409, "Este equipo se actualizó desde otro dispositivo.", { code: "conflict", rev: team.rev || 0 });
  }

  const incoming = Array.isArray(body.players) ? body.players.slice(0, MAX_PLAYERS + 1) : null;
  if (incoming && incoming.length > MAX_PLAYERS) throw new HttpError(422, `Máximo ${MAX_PLAYERS} jugadores por equipo.`);

  const values = toOdoo(TEAM, body.team || {});
  // Program and rama are the ACB's call (set in Odoo), never the club's.
  delete values.x_program;
  delete values.x_gender;
  const merged = {
    program: values.x_program ?? team.program,
    category: values.x_category ?? team.category,
    gender: values.x_gender ?? team.gender,
    division: values.x_division === undefined ? team.division : values.x_division || "",
  };

  const existing = await odoo.searchRead(
    PLAYER.model,
    [["x_team_id", "=", team.id]],
    ["id", "x_consent", "x_consent_on", "x_shirt_size", "x_pants_size"],
  );
  const existingById = new Map(existing.map((p) => [p.id, p]));
  let playerRows = existing;

  if (incoming) {
    const commands = [];
    const keep = new Set();
    playerRows = [];
    incoming.forEach((raw, index) => {
      const vals = toOdoo(PLAYER, raw || {});
      vals.x_sequence = index + 1;
      vals.x_name = `${vals.x_first_name || ""} ${vals.x_last_name || ""}`.trim() || false;
      vals.x_eligibility = eligibility(vals.x_birthdate || "", merged.category).message;
      const current = existingById.get(Number(raw?.id));
      if (vals.x_consent && vals.x_consent_name) {
        vals.x_consent_on = current?.x_consent && current?.x_consent_on ? current.x_consent_on : odooDateTime(now());
      } else {
        vals.x_consent = false;
        vals.x_consent_on = false;
      }
      if (current) {
        keep.add(current.id);
        commands.push([1, current.id, vals]);
      } else {
        commands.push([0, 0, vals]);
      }
      playerRows.push(vals);
    });
    for (const p of existing) if (!keep.has(p.id)) commands.push([2, p.id]);
    values.x_player_ids = commands;
  }

  const teamForCost = {
    x_coach_shorts: values.x_coach_shorts ?? team.coachShorts,
    x_coach_waist: values.x_coach_waist ?? team.coachWaist,
    x_asst_shorts: values.x_asst_shorts ?? team.asstShorts,
    x_asst_waist: values.x_asst_waist ?? team.asstWaist,
  };
  const shorts = (teamForCost.x_coach_shorts ? 1 : 0) + (teamForCost.x_asst_shorts ? 1 : 0);
  const costs = teamCosts(merged, playerRows.length, shorts);
  const club = await loadClub(clubId);
  Object.assign(values, {
    x_name: `${club.acronym || club.name} · ${teamLabel(merged)}${(values.x_team_name ?? team.teamName) ? ` · ${values.x_team_name ?? team.teamName}` : ""}`,
    x_fee: costs.base,
    x_extra_fee: costs.extraFee,
    x_shorts_fee: costs.shortsFee,
    x_total: costs.total,
    x_player_count: playerRows.length,
    x_uniform_summary: uniformSummary(teamForCost, playerRows),
    x_rev: (team.rev || 0) + 1,
  });

  await odoo.write(TEAM.model, [team.id], values);
  const fresh = await loadTeamOwned(clubId, team.id);
  const payload = await teamPayload(clubId, fresh);
  const pct = completion(payload.validation);
  if (pct !== fresh.completion) {
    await odoo.write(TEAM.model, [team.id], { x_completion: pct });
    payload.team.completion = pct;
  }
  return payload;
}

async function handleSubmitTeam(req, teamId, body) {
  const clubId = await requireClub(req);
  const team = await loadTeamOwned(clubId, teamId);
  if (team.state === "submitted") return { ok: true, delivery: "existing" }; // sent a moment ago (double tap / retry)
  assertEditable(team);
  if (body.rev !== (team.rev || 0)) {
    throw new HttpError(409, "El equipo cambió. Recargue y revise la última versión antes de certificar.", { code: "conflict" });
  }
  const certifyName = clean(body.certifyName, 120);
  if (!body.certify || certifyName.length < 4) {
    throw new HttpError(422, "Escriba su nombre y marque la certificación de la Regla 3 para enviar.");
  }
  const payload = await teamPayload(clubId, team);
  if (payload.validation.errors.length) {
    throw new HttpError(422, "El equipo tiene información pendiente.", { validation: payload.validation });
  }
  const submittedOn = now();
  await odoo.write(TEAM.model, [team.id], {
    x_state: "submitted",
    x_submitted_on: odooDateTime(submittedOn),
    x_confirmation_key: receiptKey(clubId, team.id, readSession(req).m),
    x_certify: true,
    x_certify_name: certifyName,
    x_certify_on: odooDateTime(submittedOn),
    x_completion: 100,
  });
  return confirmTeam(req, clubId, { ...team, certifyName, submittedOn: submittedOn.toISOString() }, payload.players);
}

async function handleResend(req, teamId) {
  const clubId = await requireClub(req);
  const team = await loadTeamOwned(clubId, teamId, readSession(req).m);
  if (!["submitted", "approved"].includes(team.state) || !team.certify || !team.submittedOn) {
    throw new HttpError(409, "Primero debe certificar y enviar este equipo.");
  }
  if (!team.canResend) throw new HttpError(403, "Solo el encargado que envió el equipo puede reenviar esta confirmación.");
  rateLimit(`receipt:${clubId}:${team.id}:${readSession(req).m}`, 3, 600_000);
  return confirmTeam(req, clubId, team, await loadPlayers(team.id));
}

async function confirmTeam(req, clubId, team, players) {
  // The submission is durable even when the mail server is unavailable.
  try {
    const club = await loadClub(clubId);
    const attachments = await teamDocuments(club, team, players, async (player) => {
      const [row] = await odoo.searchRead(PLAYER.model, [["id", "=", player.id], ["x_team_id", "=", team.id]], ["x_photo"], { limit: 1 });
      return row?.x_photo ? Buffer.from(row.x_photo, "base64") : null;
    });
    const session = readSession(req);
    const [owner] = await odoo.read(CLUB.model, [clubId], ACCESS_FIELDS);
    if (!session || session.e <= Date.now() || owner?.x_state !== "active" ||
        session.v !== (owner.x_session_version || 0) || !accessList(owner).includes(session.m)) {
      return { ok: true, delivery: "failed" };
    }
    const summary = `<table style="width:100%;border-collapse:collapse;font-size:14px">
    <tr><td style="padding:6px 0;color:#5b6483">Club</td><td style="padding:6px 0"><b>${escapeHtml(club.name)}</b></td></tr>
    <tr><td style="padding:6px 0;color:#5b6483">Equipo</td><td style="padding:6px 0"><b>${escapeHtml(team.name)}</b></td></tr>
    <tr><td style="padding:6px 0;color:#5b6483">Dirigente</td><td style="padding:6px 0">${escapeHtml(team.coachName)} · ${escapeHtml(team.coachPhone)}</td></tr>
    <tr><td style="padding:6px 0;color:#5b6483">Jugadores</td><td style="padding:6px 0">${players.length}</td></tr>
    <tr><td style="padding:6px 0;color:#5b6483">Total estimado</td><td style="padding:6px 0">$${Number(team.total || 0).toLocaleString("en-US")}</td></tr>
    <tr><td style="padding:6px 0;color:#5b6483">Certificado por</td><td style="padding:6px 0">${escapeHtml(team.certifyName)}</td></tr>
  </table>`;
    const delivery = await sendMail({
      to: session.m,
      record: { model: TEAM.model, id: team.id },
      attachments,
      subject: `Inscripción recibida · ACB 2027 · ${team.name}`,
      html: emailLayout("Recibimos su inscripción", `
        <p>Conserve esta confirmación del equipo #${team.id}. Puede consultar el estado de la revisión en el portal.</p>
        ${summary}
        <p><b>Documentos adjuntos</b></p>
        <ul><li>Hoja de Uniformes</li><li>Lista Oficial de Jugadores y Carnet (dos páginas)</li><li>Roster de Juego (imprima tres copias)</li></ul>
        <p>Revise los datos y complete las fotos, tarjetas federativas y firmas pendientes. Guarde estos documentos de forma privada.</p>
        <p>El registro en línea requiere completar la entrega presencial. ${deliveryInstructions(team.category)}</p>
        <p><a href="${publicUrl(req)}/portal/equipo/${team.id}">Ver mi equipo y sus documentos</a></p>`, req),
    });
    return { ok: true, delivery };
  } catch {
    console.error("[confirmation] Team saved but confirmation could not be sent");
    return { ok: true, delivery: "failed" };
  }
}

async function handleReopenTeam(req, teamId) {
  const clubId = await requireClub(req);
  const team = await loadTeamOwned(clubId, teamId);
  if (team.state === "approved") throw new HttpError(409, "Este equipo ya fue aprobado. Comuníquese con la ACB para cambios.");
  if (team.state === "submitted") await odoo.write(TEAM.model, [team.id], { x_state: "draft", x_certify: false, x_confirmation_key: false, x_rev: (team.rev || 0) + 1 });
  return { ok: true };
}

async function handleDeleteTeam(req, teamId) {
  const clubId = await requireClub(req);
  const team = await loadTeamOwned(clubId, teamId);
  if (team.state === "submitted" || team.state === "approved") {
    throw new HttpError(409, "Solo puede eliminar equipos en borrador.");
  }
  // Delete players through the ORM first: a database-level cascade would leave
  // their birth certificates and photos behind as orphaned attachments.
  const playerIds = (await odoo.searchRead(PLAYER.model, [["x_team_id", "=", team.id]], ["id"])).map((p) => p.id);
  if (playerIds.length) await odoo.unlink(PLAYER.model, playerIds);
  await odoo.unlink(TEAM.model, [team.id]);
  return { ok: true };
}

// --------------------------------------------------------------- files
function sniff(buffer) {
  if (buffer.length < 12) return null;
  if (buffer.subarray(0, 4).toString("latin1") === "%PDF") return { kind: "pdf", mime: "application/pdf", ext: "pdf" };
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { kind: "image", mime: "image/jpeg", ext: "jpg" };
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: "image", mime: "image/png", ext: "png" };
  if (buffer.subarray(0, 4).toString("latin1") === "RIFF" && buffer.subarray(8, 12).toString("latin1") === "WEBP") return { kind: "image", mime: "image/webp", ext: "webp" };
  const brand = buffer.subarray(4, 12).toString("latin1");
  if (/^ftyp(heic|heix|mif1|msf1|hevc)/.test(brand)) return { kind: "image", mime: "image/heic", ext: "heic" };
  return null;
}

async function resolveFileTarget(clubId, owner, id, field) {
  const spec = FILE_FIELDS[owner]?.[field];
  if (!spec) throw new HttpError(404, "Archivo no permitido.");
  const recordId = Number(id);
  if (!Number.isInteger(recordId) || recordId <= 0) throw new HttpError(404, "Registro no encontrado.");
  if (owner === "club") {
    if (recordId !== clubId) throw new HttpError(404, "Registro no encontrado.");
    return { model: CLUB.model, id: recordId, spec, team: null };
  }
  if (owner === "team") {
    const team = await loadTeamOwned(clubId, recordId);
    return { model: TEAM.model, id: recordId, spec, team };
  }
  const [player] = await odoo.searchRead(PLAYER.model, [["id", "=", recordId]], ["x_team_id"], { limit: 1 });
  if (!player?.x_team_id) throw new HttpError(404, "Registro no encontrado.");
  const team = await loadTeamOwned(clubId, player.x_team_id[0]);
  return { model: PLAYER.model, id: recordId, spec, team };
}

async function handleUploadFile(req, owner, id, field, body) {
  const clubId = await requireClub(req);
  rateLimit(`upload:${clubId}`, 900, 600_000); // a club uploading every certificate and photo in one sitting
  const target = await resolveFileTarget(clubId, owner, id, field);
  if (target.team) assertEditable(target.team);
  const data = String(body.data || "").replace(/^data:[^,]*,/, "");
  const buffer = Buffer.from(data, "base64");
  if (!buffer.length) throw new HttpError(422, "Archivo vacío.");
  if (buffer.length > MAX_FILE_BYTES) throw new HttpError(413, "El archivo excede 8 MB. Use una foto o PDF más liviano.");
  const type = sniff(buffer);
  if (!type || !target.spec.kinds.includes(type.kind)) {
    throw new HttpError(422, target.spec.kinds.includes("pdf") ? "Suba una imagen (JPG, PNG, HEIC) o un PDF." : "Suba una imagen JPG o PNG.");
  }
  const base = clean(body.name, 80).replace(/\.[a-z0-9]+$/i, "").replace(/[^\w\- áéíóúñÁÉÍÓÚÑ]/g, "") || field.replace(/^x_/, "");
  const name = `${base}.${type.ext}`;
  await odoo.write(target.model, [target.id], { [field]: buffer.toString("base64"), [target.spec.nameField]: name });
  return { ok: true, name };
}

async function handleDeleteFile(req, owner, id, field) {
  const clubId = await requireClub(req);
  const target = await resolveFileTarget(clubId, owner, id, field);
  if (target.team) assertEditable(target.team);
  await odoo.write(target.model, [target.id], { [field]: false, [target.spec.nameField]: false });
  return { ok: true };
}

async function handleDownloadFile(req, res, owner, id, field) {
  const clubId = await requireClub(req);
  const target = await resolveFileTarget(clubId, owner, id, field);
  const [record] = await odoo.read(target.model, [target.id], [field, target.spec.nameField]);
  const data = record?.[field];
  if (!data) throw new HttpError(404, "Sin archivo.");
  const buffer = Buffer.from(data, "base64");
  const type = sniff(buffer) || { mime: "application/octet-stream" };
  const filename = String(record[target.spec.nameField] || "archivo").replace(/[^\w.\- ]/g, "_");
  res.writeHead(200, {
    "Content-Type": type.mime,
    "Content-Length": buffer.length,
    "Content-Disposition": `inline; filename="${filename}"`,
    "Cache-Control": "private, max-age=60",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(buffer);
}

// --------------------------------------------------------------- static
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};
const assetCache = new Map();

async function serveStatic(req, res) {
  let urlPath = (req.url || "/").split("?")[0];
  try {
    urlPath = decodeURIComponent(urlPath);
  } catch {
    /* keep raw */
  }
  const relative = normalize(urlPath).replace(/^([/\\]|\.\.([/\\]|$))+/, "");
  let file = join(DIST, relative);
  if (!file.startsWith(DIST + sep) && file !== DIST) file = join(DIST, "index.html");
  try {
    const info = await stat(file);
    if (info.isDirectory()) file = join(file, "index.html");
  } catch {
    file = join(DIST, "index.html");
  }
  try {
    let cached = assetCache.get(file);
    if (!cached) {
      const data = await readFile(file);
      const zippable = /\.(html|js|css|json|svg|webmanifest)$/.test(file) && data.length > 1024;
      cached = { data, gz: zippable ? await compress(data) : null };
      if (assetCache.size < 200) assetCache.set(file, cached);
    }
    const useGz = cached.gz && /\bgzip\b/.test(String(req.headers["accept-encoding"] || ""));
    const body = useGz ? cached.gz : cached.data;
    res.writeHead(200, {
      "Content-Type": MIME[extname(file).toLowerCase()] || "application/octet-stream",
      "Content-Length": body.length,
      Vary: "Accept-Encoding",
      ...(useGz ? { "Content-Encoding": "gzip" } : {}),
      "Cache-Control": file.includes(`${sep}assets${sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
    });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

// --------------------------------------------------------------- router
async function readJson(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "La solicitud es demasiado grande.");
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "JSON inválido.");
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

const routes = [
  ["GET", /^\/api\/health$/, async () => ({ ok: true, programs: PROGRAMS.length, loginCode: true, mail: lastMailStatus, uptime: Math.round(process.uptime()) })],
  ["GET", /^\/api\/session$/, (req, _b, res) => handleSession(req, res)],
  ["GET", /^\/api\/clubs$/, (req) => handleClubDirectory(req)],
  ["POST", /^\/api\/clubs\/(\d+)\/enter$/, (req, body, res, m) => handleClubEnter(req, m[1], body, res)],
  ["POST", /^\/api\/register$/, (req, body, res) => handleRegister(req, body, res)],
  ["POST", /^\/api\/login\/request$/, (req, body, res) => handleLoginRequest(req, body, res)],
  ["POST", /^\/api\/login\/verify$/, (req, body, res) => handleLoginVerify(req, body, res)],
  ["POST", /^\/api\/logout$/, async (req, _body, res) => {
    res.setHeader("Set-Cookie", sessionCookie(req, "", 0));
    return { ok: true };
  }],
  ["GET", /^\/api\/me$/, (req, _b, res) => handleMe(req, res)],
  ["PUT", /^\/api\/club$/, (req, body, res) => handleUpdateClub(req, body, res)],
  ["POST", /^\/api\/teams$/, (req, body) => handleCreateTeam(req, body)],
  ["GET", /^\/api\/teams\/(\d+)$/, (req, _b, _r, m) => handleGetTeam(req, m[1])],
  ["PUT", /^\/api\/teams\/(\d+)$/, (req, body, _r, m) => handleSaveTeam(req, m[1], body)],
  ["DELETE", /^\/api\/teams\/(\d+)$/, (req, _b, _r, m) => handleDeleteTeam(req, m[1])],
  ["POST", /^\/api\/teams\/(\d+)\/submit$/, (req, body, _r, m) => handleSubmitTeam(req, m[1], body)],
  ["POST", /^\/api\/teams\/(\d+)\/confirmation$/, (req, _b, _r, m) => handleResend(req, m[1])],
  ["POST", /^\/api\/teams\/(\d+)\/reopen$/, (req, _b, _r, m) => handleReopenTeam(req, m[1])],
  ["PUT", /^\/api\/files\/(club|team|player)\/(\d+)\/(x_[a-z_]+)$/, (req, body, _r, m) => handleUploadFile(req, m[1], m[2], m[3], body)],
  ["DELETE", /^\/api\/files\/(club|team|player)\/(\d+)\/(x_[a-z_]+)$/, (req, _b, _r, m) => handleDeleteFile(req, m[1], m[2], m[3])],
  ["GET", /^\/api\/files\/(club|team|player)\/(\d+)\/(x_[a-z_]+)$/, async (req, _b, res, m) => {
    await handleDownloadFile(req, res, m[1], m[2], m[3]);
    return undefined;
  }],
];

// A POST that carries X-Idempotency-Key runs once: when the browser repeats it
// (double tap, or a retry because the answer got lost on a slow connection) it
// gets the first answer back instead of doing the work twice. Sign-in routes are
// left out: their answer is a cookie, and they are safe to repeat anyway.
const onceCache = new Map();
function once(req, path, run) {
  const key = String(req.headers["x-idempotency-key"] || "");
  if (req.method !== "POST" || key.length < 8 || key.length > 80 || /^\/api\/(register|login|logout|clubs)/.test(path)) return run();
  const id = `${readCookies(req).acb_session || clientIp(req)}|${path}|${key}`;
  const hit = onceCache.get(id);
  if (hit) return hit.promise;
  const promise = Promise.resolve().then(run);
  onceCache.set(id, { promise, at: Date.now() });
  promise.catch(() => onceCache.delete(id)); // a failed attempt may be tried again
  return promise;
}
setInterval(() => {
  const limit = Date.now() - 600_000;
  for (const [id, entry] of onceCache) if (entry.at < limit) onceCache.delete(id);
}, 60_000).unref();

const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "geolocation=(), microphone=(), payment=()",
};

const server = createServer(async (req, res) => {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(key, value);
  if (isHttps(req)) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  const path = (req.url || "/").split("?")[0];

  if (!path.startsWith("/api/")) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405);
      res.end();
      return;
    }
    if (path === "/") {
      // The portal starts at Mi club (the old information page was retired).
      const query = (req.url || "").slice(path.length);
      res.writeHead(302, { Location: `/mi-club${query}`, "Cache-Control": "no-cache" });
      res.end();
      return;
    }
    await serveStatic(req, res);
    return;
  }

  try {
    const route = routes.find(([method, pattern]) => method === req.method && pattern.test(path));
    if (!route) throw new HttpError(404, "Ruta no encontrada.");
    if (req.method !== "GET" && req.headers["x-requested-with"] !== "acb-portal") {
      throw new HttpError(403, "Solicitud no permitida.");
    }
    // Generous on purpose: on registration days dozens of clubs share one venue's WiFi (one IP).
    rateLimit(`api:${clientIp(req)}`, 3000, 60_000);
    const isUpload = path.startsWith("/api/files/");
    const body = req.method === "GET" || req.method === "DELETE" ? {} : await readJson(req, isUpload ? 12 * 1024 * 1024 : 1024 * 1024);
    const run = () => route[2](req, body, res, path.match(route[1]));
    const mutation = req.method !== "GET" && path.match(/^\/api\/teams\/(\d+)(?:\/|$)/);
    const fileMutation = req.method !== "GET" && path.match(/^\/api\/files\/(team|player)\/(\d+)\/(x_[a-z_]+)$/);
    let teamId = mutation ? Number(mutation[1]) : null;
    if (fileMutation) {
      const target = await resolveFileTarget(await requireClub(req), ...fileMutation.slice(1));
      teamId = target.team.id;
    }
    const result = await once(req, path, teamId ? () => exclusive(`team:${teamId}`, run) : run);
    if (result !== undefined && !res.headersSent) sendJson(res, 200, result);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : error?.status === 429 ? 503 : 500;
    if (status >= 500) console.error("[api]", req.method, path, error?.message || error);
    if (!res.headersSent) {
      sendJson(res, status, {
        error: status >= 500 && !(error instanceof HttpError) ? "Error del servidor. Intente de nuevo en unos segundos." : error.message,
        ...(error.extra || {}),
      });
    } else {
      res.destroy();
    }
  }
});

// Keep serving through anything unexpected: one bad request must not take the portal down.
process.on("unhandledRejection", (reason) => console.error("[acb-portal] unhandled rejection:", reason?.message || reason));
process.on("uncaughtException", (error) => console.error("[acb-portal] uncaught exception:", error?.stack || error));

// Longer than the load balancer's idle timeout, so it never reuses a connection we already closed (random 502s).
server.keepAliveTimeout = 75_000;
server.headersTimeout = 80_000;
// Slow phones on slow networks uploading photos: give a request time to arrive.
server.requestTimeout = 180_000;

// Deploys: finish what is in flight before exiting.
process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 20_000).unref();
});

server.listen(PORT, env.HOST || "0.0.0.0", () => {
  console.log(`[acb-portal] listening on :${PORT}${DEV_CODES ? " (DEV_LOGIN_CODES: codes printed, no emails)" : ""}`);
});
