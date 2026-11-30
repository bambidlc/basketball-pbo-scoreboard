// Preloads the clubs that played the 2026 tournament (ACB lists "Clubes
// participantes 1ra. etapa, 6 a 16 años" and "2da. etapa, 17, 18 y 19 años")
// into x_acb_club, so each club can find itself on /mi-club, activate its
// access email and register its 2027 teams under the right club.
//
//   node scripts/seed-clubs-2026.mjs           # dry run: shows what would change
//   node scripts/seed-clubs-2026.mjs --apply   # creates the missing clubs
//
// Idempotent: a club whose name (ignoring accents, case and punctuation) is
// already in Odoo is skipped, so clubs that registered themselves are untouched.
// Preloaded clubs have no access email (state "pending", review "verified"):
// the portal shows them as "Sin activar" until someone activates them, which
// sets the email and flags the club as a new request for the ACB to check.

import { fileURLToPath } from "node:url";
import { createOdoo, readDotEnv } from "../lib/odoo.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const env = { ...(await readDotEnv(`${root}.env`)), ...process.env };
const APPLY = process.argv.includes("--apply");

// [name, municipality (only when the list names it), 2026 teams 1ra etapa (6–16), 2026 teams 2da etapa (17–19)]
// Names follow the ACB lists; spelling variants of the same club between the two
// lists are merged (e.g. "Aguadillas - Shark" / "Aguadilla Sharsk").
const CLUBS = [
  ["ABB Vaqueros", "", "7, 8A, 8B, 9A, 9B, 10A, 10B, 11A, 11B, 11C, 12A, 12B, 12C, 14B, 14C, 14D, 15A, 16", "17A, 17B, 17C, 18A, 18B, 19"],
  ["Aguadilla Sharks", "Aguadilla", "13", "17"],
  ["Águilas Negras", "", "", "17"],
  ["Alpinista de Gurabo", "Gurabo", "13, 14, 15", "18, 19"],
  ["Amelia Mets", "", "15", "17, 19"],
  ["Arecibo - ARVJA", "Arecibo", "10", ""],
  ["Arecibo Basketball", "Arecibo", "13, 14", ""],
  ["Artesanos Las Piedras", "Las Piedras", "", "19"],
  ["Avancinos Basketball - Villalba", "Villalba", "12, 14, 15, 16", ""],
  ["Bayamón Cowboys", "Bayamón", "6, 7, 8, 9, 10, 11B, 11C", ""],
  ["Bravos de Cidra", "Cidra", "", "19A, 19B"],
  ["Bucaplaa", "", "6 a 16 (27 equipos)", "17-1, 17-2, 18, 19"],
  ["Caciques Orocovis", "Orocovis", "", "17"],
  ["Caguas LIBAC", "Caguas", "10, 11, 13, 14, 15, 16", ""],
  ["Camuy Basketball", "Camuy", "", "19"],
  ["Cardenales - Fairview", "", "16", "17A, 17B, 18, 19"],
  ["Cariduros de Fajardo", "Fajardo", "14, 16", ""],
  ["Carolina Balom", "Carolina", "", "19"],
  ["Carolina Pumas", "Carolina", "7, 8, 9, 10, 11, 13A, 13B, 15, 16", "18, 19"],
  ["Cayey ADECAY", "Cayey", "11, 12, 13, 15", "18"],
  ["CBL - Naranjito", "Naranjito", "7, 9A, 9B, 10, 11, 12A, 12B, 14A, 14B, 14C, 15, 16", ""],
  ["Chamo Pérez Basketball", "", "13, 15A, 15B", "17"],
  ["Changos de Naranjito", "Naranjito", "13, 14, 15", ""],
  ["Chris Basketball", "", "", "17"],
  ["Cocoteros Basketball - Loíza", "Loíza", "9, 11, 14", ""],
  ["Colegio de Ingenieros (CIAPR)", "", "7, 8, 9, 10, 11, 12, 13A, 13B, 14A, 14B, 14C, 15A, 15B, 16", "17A, 17B, 18, 19"],
  ["Coquí Llanero - Toa Baja", "Toa Baja", "12, 13, 16", ""],
  ["Delfines Jr. Salinas", "Salinas", "6, 8, 9, 11, 12A, 12B, 13, 14, 15, 16", ""],
  ["Diamantes - Arecibo", "Arecibo", "14, 15", "17, 18"],
  ["Dorado Guardianes", "Dorado", "14, 15A, 15B", ""],
  ["EDC - Carolina", "Carolina", "13, 14", ""],
  ["Fraigcomar", "", "7, 8, 9, 10A, 10B, 11, 12, 13A, 13B, 14A, 14B, 15A, 15B, 16", "17, 18A, 18B, 19"],
  ["George Basketball", "", "", "18, 19"],
  ["Guaynabo Mets", "Guaynabo", "", "17A, 17B"],
  ["Gurabo Hawks", "Gurabo", "11, 15A, 15B, 15C, 16A, 16B", "19A, 19B"],
  ["Hornets - San Juan", "San Juan", "9, 13, 14, 15, 16", "18"],
  ["Humacao Basketball", "Humacao", "12, 13A, 13C, 14", ""],
  ["Interamericana Pitirres", "", "6, 7, 8, 10, 11A, 11B, 12A, 12B, 14, 15, 16", "17A, 17B, 18A, 18B"],
  ["Jayuya Basketball", "Jayuya", "12, 13, 14", ""],
  ["Juncos - ABAV", "Juncos", "8, 9, 10, 11, 13", "18"],
  ["Kiko Basket - Corozal", "Corozal", "9, 10A, 10B, 11, 12A, 12B, 13A, 13B, 16", "17A, 17B, 17C, 18A, 18B, 19A, 19B"],
  ["La Zona - Ponce", "Ponce", "10, 16", "17, 18"],
  ["Lancheros - Cataño", "Cataño", "10, 11A, 11B, 12, 13A, 14A, 14B, 15", ""],
  ["Lares Basketball Elite", "Lares", "", "19"],
  ["Leñeros de Lares", "Lares", "7, 9, 10, 11, 12, 13A, 13B, 14", ""],
  ["Levittown - Toa Baja", "Toa Baja", "", "17A, 17B, 19"],
  ["LIBB - Barranquitas", "Barranquitas", "10, 11, 14", ""],
  ["Liga Atlética - Toa Baja", "Toa Baja", "", "17, 19"],
  ["Lomanview - Carolina", "Carolina", "", "19"],
  ["Los Borinvillas", "", "", "18"],
  ["Luquillo ABIL", "Luquillo", "7, 8, 9, 10, 11, 12, 14", ""],
  ["Mets Basketball Academy", "", "9, 11, 12, 13", ""],
  ["Molina Basketball", "", "10, 12, 13, 14, 15A, 15B, 15C, 16", "18, 19"],
  ["Monarcas Toa Alta", "Toa Alta", "", "18"],
  ["Ponce United", "Ponce", "13, 15", ""],
  ["Ponce YMCA", "Ponce", "7, 8, 9, 12, 13A, 13B, 14, 16", ""],
  ["PR Jireh - Bayamón", "Bayamón", "", "19"],
  ["Pro Bounce Basketball", "", "", "17"],
  ["Próceres - Barranquitas", "Barranquitas", "8, 11, 12, 14, 15, 16", "18"],
  ["Real Basketball Academy", "Caguas", "13, 14, 16", "17 (como «Real Basketball - Caguas»)"],
  ["Rexville Basketball", "", "6, 7, 9, 11, 13, 14, 15", "17"],
  ["Spartans Vega Baja", "Vega Baja", "6, 7, 8, 9, 10, 11, 12, 13, 15", "18"],
  ["The One Percent - Caguas", "Caguas", "7, 9, 10", "17A, 17B, 18, 19"],
  ["The Rosario Knights", "", "14A, 14B, 15", ""],
  ["Van Scoy Basketball", "", "7, 8, 10, 11, 16", "17, 18A, 18AA, 19"],
  ["Víctor López Basketball", "", "14, 15, 16", ""],
  ["VLBA - Corozal", "Corozal", "", "17, 19"],
  ["Yabucoa Basketball", "Yabucoa", "16A, 16B", "17"],
  ["YUUP Basketball", "", "", "17, 18"],
];

/** Same comparison the portal uses for duplicate club names. */
function normName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function notes(stage1, stage2) {
  const lines = ["Precargado de las listas de clubes participantes del Torneo 2026 (ACB)."];
  if (stage1) lines.push(`2026 · 1ra etapa (6 a 16 años): ${stage1}`);
  if (stage2) lines.push(`2026 · 2da etapa (17 a 19 años): ${stage2}`);
  return lines.join("\n");
}

const seen = new Set();
for (const [name] of CLUBS) {
  const key = normName(name);
  if (seen.has(key)) throw new Error(`Duplicate club in seed list: ${name}`);
  seen.add(key);
}

const odoo = createOdoo({ url: env.ODOO_URL, apiKey: env.ODOO_API_KEY, db: env.ODOO_DB });
const existing = await odoo.searchRead("x_acb_club", [], ["id", "x_name"]);
const byKey = new Map(existing.map((row) => [normName(row.x_name), row]));

let created = 0;
let skipped = 0;
for (const [name, municipality, stage1, stage2] of CLUBS) {
  const found = byKey.get(normName(name));
  if (found) {
    skipped += 1;
    console.log(`= ${name} (ya existe, id ${found.id})`);
    continue;
  }
  const values = {
    x_name: name,
    x_state: "pending",
    x_review: "verified",
    x_session_version: 0,
    x_notes: notes(stage1, stage2),
    ...(municipality ? { x_municipality: municipality } : {}),
  };
  if (!APPLY) {
    console.log(`+ ${name}${municipality ? ` · ${municipality}` : ""}`);
    created += 1;
    continue;
  }
  const id = await odoo.create("x_acb_club", values);
  byKey.set(normName(name), { id, x_name: name });
  created += 1;
  console.log(`+ ${name} (id ${id})`);
}

console.log(`\n${APPLY ? "Creados" : "Se crearían"}: ${created} · ya existían: ${skipped} · lista: ${CLUBS.length}`);
if (!APPLY) console.log("Dry run. Re-run with --apply to create them.");
