// Club name matching shared by the portal UI (live "¿es este su club?" hints)
// and the server (duplicate guard when a club is created).
import { MUNICIPALITIES } from "./tournament.js";

/** Lowercase without accents, one output char per input char (keeps highlight offsets aligned). */
export function fold(text) {
  return Array.from(String(text || ""), (ch) => {
    const base = ch.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    return base.length === 1 ? base : ch.toLowerCase();
  }).join("");
}

export const tokens = (text) => fold(text).split(/[^a-z0-9]+/).filter(Boolean);

/** Club names compared without accents, case, spaces or punctuation. */
export function normName(value) {
  return fold(value).replace(/[^a-z0-9]/g, "");
}

/** Words that say nothing about which club it is. */
export const GENERIC = new Set([
  "club", "clubs", "de", "del", "la", "las", "los", "el", "y", "e", "baloncesto", "basketball", "basket", "baskeball", "basquet",
  "academy", "academia", "league", "liga", "cb", "bc", "pr", "puerto", "rico", "inc", "team", "equipo", "sports", "deportivo", "asociacion", "the",
]);

/** Town names: many clubs share one ("Vaqueros de Bayamón", "Titanes de Bayamón"), so it counts little. */
const PLACES = new Set(MUNICIPALITIES.flatMap((m) => tokens(m)).filter((w) => w.length >= 3 && !GENERIC.has(w)));
const weight = (word) => (PLACES.has(word) ? 0.35 : 1);

function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      row.push(value);
      if (value < best) best = value;
    }
    if (best > max) return max + 1;
    prev = row;
  }
  return prev[b.length];
}

/** Same word, allowing a plural, a prefix while typing or a small typo. */
function sameWord(a, b) {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 4 && long.startsWith(short)) return true;
  if (short.length >= 5) return editDistance(a, b, short.length >= 8 ? 2 : 1) <= (short.length >= 8 ? 2 : 1);
  return false;
}

const significant = (text) => {
  const all = tokens(text);
  const strong = all.filter((w) => w.length >= 3 && !GENERIC.has(w));
  return strong.length ? strong : all.filter((w) => w.length >= 2);
};

/**
 * How alike two club names are.
 * @returns {{ score: number, exact: boolean }} score 0..1; `exact` when they are the same name
 * once accents, case, spaces and punctuation are ignored.
 */
export function clubSimilarity(a, b, acronymB = "") {
  const ca = normName(a);
  const cb = normName(b);
  if (!ca || !cb) return { score: 0, exact: false };
  if (ca === cb) return { score: 1, exact: true };
  const wa = significant(a);
  const wb = significant(b);
  const sum = (list) => list.reduce((total, w) => total + weight(w), 0);
  const total = sum(wa) + sum(wb);
  const shared = sum(wa.filter((w) => wb.some((o) => sameWord(w, o)))) + sum(wb.filter((w) => wa.some((o) => sameWord(w, o))));
  let score = total ? shared / total : 0;
  // One name inside the other ("Bayamón Cowboys" / "Club Bayamón Cowboys Inc"), unless all they share is the town.
  const [inner, innerWords] = ca.length <= cb.length ? [ca, wa] : [cb, wb];
  if (inner.length >= 5 && (ca.includes(cb) || cb.includes(ca)) && innerWords.some((w) => !PLACES.has(w))) score = Math.max(score, 0.9);
  // Whole-name typos ("Bucapla" / "Bucaplaa").
  const longest = Math.max(ca.length, cb.length);
  if (longest >= 6) {
    const limit = Math.floor(longest * 0.2);
    const distance = editDistance(ca, cb, limit);
    if (distance <= limit) score = Math.max(score, 1 - distance / longest);
  }
  const acronym = normName(acronymB);
  if (acronym.length >= 2 && acronym === ca) score = Math.max(score, 0.9);
  return { score, exact: false };
}

/**
 * Clubs whose name looks like `name`, best first.
 * @template {{ id: number, name: string, acronym?: string }} T
 * @param {T[]} clubs
 * @param {string} name
 * @param {{ limit?: number, min?: number }} [options] `min` 0.5 by default: at least half of what makes the name its own matches.
 * @returns {(T & { similarity: number, exact: boolean })[]}
 */
export function similarClubs(clubs, name, { limit = 3, min = 0.5 } = {}) {
  if (normName(name).length < 4) return [];
  return clubs
    .map((club) => {
      const { score, exact } = clubSimilarity(name, club.name, club.acronym);
      return { ...club, similarity: score, exact };
    })
    .filter((club) => club.exact || club.similarity >= min)
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.similarity - a.similarity)
    .slice(0, limit);
}
