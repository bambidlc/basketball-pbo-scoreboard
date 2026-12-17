import { readFile } from "node:fs/promises";
import { PDFDocument, PDFTextField, StandardFonts } from "pdf-lib";
import sharp from "sharp";
import { ADULT_SIZES, KID_SIZES, ageOn } from "../shared/tournament.js";

const template = (key) => readFile(new URL(`../output/pdf/${key}-2027.pdf`, import.meta.url));
export async function welcomeDocuments() {
  return Promise.all(["informacion", "disponibilidad"].map(async (key) => ({
    name: `ACB-${key}-2027.pdf`, bytes: await template(key),
  })));
}

function datePR(value) {
  if (!value) return "";
  if (/^\d{4}-\d\d-\d\d$/.test(value)) return value.replace(/^(....)-(..)-(..)$/, "$2/$3/$1");
  return new Date(value).toLocaleDateString("en-US", { timeZone: "America/Puerto_Rico", month: "2-digit", day: "2-digit", year: "numeric" });
}

const color = (s) => String(s || "").replace(/\s*\(#[a-f\d]{6}\)\s*$/i, "");
const names = (p) => [p.firstName, p.lastName].filter(Boolean).join(" ");

function valuesFor(key, club, team, players) {
  const uniform = key === "uniformes";
  const ordered = ["coach", "asst"].filter((role) => team[role + "Shorts"]);
  const values = {
    club: [club.name, !uniform && team.teamName].filter(Boolean).join(" · "),
    category: uniform ? team.category : [team.category, team.gender, team.division].filter(Boolean).join(" "),
    leagueClub: club.name, leaguePhone: club.phone || club.presidentPhone,
    president: club.presidentName, insuranceNumber: club.insuranceNumber, insuranceCompany: club.insuranceCompany,
    shirtColor: color(team.shirtColor), numberColor: color(team.numberColor), pantsColor: color(team.pantsColor),
    shorts: ordered.length || "", waist: ordered.map((r) => team[r + "Waist"]).join(" / "),
    phone: team.managerPhone, date: datePR(team.submittedOn),
  };
  for (const role of ["coach", "asst", "scorer", "manager"]) {
    const label = role === "asst" ? "assistant" : role;
    for (const part of ["Name", "Phone", "Cert", "Lic"]) {
      values[label + (part === "Name" ? "" : part)] = team[role + part];
    }
  }
  players.forEach((p, i) => {
    const fields = {
      name: names(p), number: p.number, birthdate: datePR(p.birthdate),
      age: ageOn(p.birthdate, new Date(new Date(team.submittedOn).getTime() - 4 * 3600_000)),
      phone: p.phone || p.guardianPhone, school: p.school, grade: p.grade,
      guardian: p.consent ? [p.consentName, datePR(p.consentOn)].filter(Boolean).join(" · ") : "",
      shirt: p.shirtSize, pants: p.pantsSize,
    };
    for (const [k, v] of Object.entries(fields)) values[`p${i + 1}_${k}`] = v;
  });
  for (const [sizes, first] of [[KID_SIZES, 1], [ADULT_SIZES, 4]]) {
    sizes.forEach(({ value }, i) => {
      for (const [offset, k] of ["shirtSize", "pantsSize"].entries()) {
        values[`summary_${i}_${first + offset}`] = players.filter((p) => p[k] === value).length || "";
      }
    });
  }
  return values;
}

async function fill(key, club, team, players, photo) {
  const pdf = await PDFDocument.load(await template(key));
  const form = pdf.getForm();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const supported = new Set(font.getCharacterSet());
  const values = valuesFor(key, club, team, players);
  for (const field of form.getFields()) {
    if (!(field instanceof PDFTextField)) continue;
    const raw = String(values[field.getName()] ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
    if (!raw) continue;
    // Keep each widget's auto-size settings, including the mirrored carnet fields.
    const value = Array.from(raw, (c) => supported.has(c.codePointAt(0)) ? c : "?").join("");
    field.setText(value);
  }
  if (key === "carnet") {
    // Only player portraits. Never embed identity documents or staff card scans.
    for (const [index, p] of players.entries()) {
      if (!p.photoName) continue;
      try {
        const data = await photo(p);
        if (!data?.length || data.length > 8 * 1024 * 1024) continue;
        const image = sharp(data, { limitInputPixels: 25_000_000 });
        if (!["jpeg", "png", "webp"].includes((await image.metadata()).format)) continue;
        const bytes = await image.rotate().resize(360, 440, { fit: "inside", withoutEnlargement: true })
          .flatten({ background: "#ffffff" }).jpeg({ quality: 82 }).toBuffer();
        form.getButton(`p${index + 1}_photo`).setImage(await pdf.embedJpg(bytes));
      } catch {
        console.warn("[forms] A portrait could not be included");
      }
    }
  }
  form.updateFieldAppearances(font);
  return { name: `ACB-2027-${team.id}-${key === "carnet" ? "lista-y-carnet" : key}.pdf`, bytes: await pdf.save() };
}

export async function teamDocuments(club, team, players, photo = async () => null) {
  const result = [];
  for (const key of ["uniformes", "carnet", "roster"]) result.push(await fill(key, club, team, players, photo));
  return result;
}
