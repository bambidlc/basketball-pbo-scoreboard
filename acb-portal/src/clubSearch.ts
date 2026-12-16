import type { DirectoryClub } from "./types";

import { fold, similarClubs as rank, tokens as split } from "../shared/clubMatch.js";

export { fold };
const tokens = (text: string): string[] => split(text);

/** Words that say nothing about which club it is (for the avatar initials). */
const GENERIC = new Set(["club", "clubs", "de", "del", "la", "las", "los", "el", "y", "baloncesto", "basketball", "basket", "baskeball", "academy", "academia", "league", "liga", "cb", "bc", "pr", "puerto", "rico", "inc"]);

export function matchesClub(club: DirectoryClub, query: string) {
  const words = tokens(query);
  if (!words.length) return true;
  const haystack = fold(`${club.name} ${club.acronym} ${club.municipality}`);
  return words.every((w) => haystack.includes(w));
}

/** Clubs already in the portal whose name looks like the one being typed (same rule the server applies). */
export function similarClubs(clubs: DirectoryClub[], name: string, limit = 3): (DirectoryClub & { exact: boolean })[] {
  return rank(clubs, name, { limit }) as (DirectoryClub & { exact: boolean })[];
}

/** Split `text` into plain and matched parts for the words in `query`. */
export function highlightParts(text: string, query: string) {
  const words = tokens(query).filter((w) => w.length >= 2);
  if (!words.length) return [{ text, hit: false }];
  const folded = fold(text);
  const marks = new Array<boolean>(text.length).fill(false);
  for (const w of words) {
    let at = folded.indexOf(w);
    while (at >= 0) {
      for (let i = at; i < at + w.length; i++) marks[i] = true;
      at = folded.indexOf(w, at + w.length);
    }
  }
  const parts: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = parts[parts.length - 1];
    if (last && last.hit === marks[i]) last.text += text[i];
    else parts.push({ text: text[i], hit: marks[i] });
  }
  return parts;
}

export function initials(name: string) {
  const words = name.split(/\s+/).filter((w) => w && !GENERIC.has(fold(w)));
  const picked = (words.length ? words : name.split(/\s+/)).slice(0, 2);
  return picked.map((w) => w[0]?.toUpperCase() || "").join("") || "C";
}

/** Stable hue per club, so each avatar keeps its color. */
export function hueFor(id: number) {
  return (id * 47) % 360;
}

/** What the club still has to do, in plain words (most important first). */
export function pendingSteps(club: DirectoryClub) {
  const out: string[] = [];
  if (!club.claimed) return ["Activar el club: indicar sus encargados (toma un minuto)", "Registrar sus equipos y jugadores"];
  out.push(...(club.profile.items || []));
  if (!club.teams.total) out.push("Crear sus equipos");
  if (club.teams.changes) out.push(`Corregir ${club.teams.changes} ${club.teams.changes === 1 ? "equipo" : "equipos"} que la ACB devolvió`);
  if (club.teams.draft) out.push(`Terminar y enviar ${club.teams.draft} ${club.teams.draft === 1 ? "equipo" : "equipos"}`);
  return out;
}
