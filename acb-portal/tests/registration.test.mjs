// Creating a club without waiting: duplicate guard, encargados and the quick validation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clubSimilarity, normName, similarClubs } from "../shared/clubMatch.js";
import { accessEmails, clubManagers, parseManagers, validateClub, MAX_MANAGERS } from "../shared/validation.js";

const CLUBS = [
  { id: 1, name: "Club de Baloncesto Fraigcomar", acronym: "CBF", municipality: "San Juan" },
  { id: 2, name: "Titanes de Bayamón", acronym: "TDB", municipality: "Bayamón" },
  { id: 3, name: "Guaynabo Mets Basketball Academy", acronym: "", municipality: "Guaynabo" },
  { id: 4, name: "Caguas Criollos", acronym: "", municipality: "Caguas" },
];

test("a name that looks like an existing club is offered as «¿es este su club?»", () => {
  const ids = (name) => similarClubs(CLUBS, name).map((c) => c.id);
  assert.deepEqual(ids("Fraigcomar"), [1]);
  assert.deepEqual(ids("club fraicomar"), [1]); // typo
  assert.deepEqual(ids("TITANES DE BAYAMON"), [2]); // accents and case
  assert.deepEqual(ids("Mets de Guaynabo"), [3]); // word order
  assert.deepEqual(ids("CBF"), []); // too short to judge by name alone
  assert.deepEqual(ids("Leones de Ponce"), []); // a different club is not blocked
});

test("an identical name is flagged as exact, a close one is not", () => {
  assert.equal(similarClubs(CLUBS, "titanes de bayamon")[0].exact, true);
  assert.equal(similarClubs(CLUBS, "Titanes Bayamón Basket")[0].exact, false);
  assert.equal(normName("  Club   de Baloncesto FRAIGCOMAR "), normName("club de baloncesto fraigcomar"));
  assert.ok(clubSimilarity("Criollos de Caguas", "Caguas Criollos").score >= 0.9);
  assert.ok(clubSimilarity("Vaqueros de Bayamón", "Titanes de Bayamón").score < 0.5); // same town, different club
});

test("encargados are cleaned, de-duplicated and capped", () => {
  const managers = parseManagers([
    { name: "  Ana Pérez ", role: "Apoderada", phone: "787-555-1234", email: " ANA@Club.com " },
    { name: "", role: "", phone: "", email: "" }, // empty row from the form
    { name: "Luis", email: "ana@club.com" }, // same email twice
    { name: "Marta", email: "marta@club.com" },
  ]);
  assert.equal(managers.length, 3);
  assert.equal(managers[0].name, "Ana Pérez");
  assert.equal(managers[0].email, "ana@club.com");
  assert.equal(managers[1].email, ""); // the repeated email is dropped, the person stays
  assert.deepEqual(accessEmails({ managers }), ["ana@club.com", "marta@club.com"]);
  assert.equal(parseManagers(JSON.stringify(managers)).length, 3); // stored as JSON in Odoo
  assert.equal(parseManagers(Array.from({ length: 20 }, (_, i) => ({ name: `P${i}` }))).length, MAX_MANAGERS);
  assert.deepEqual(parseManagers("not json"), []);
});

test("clubs registered before «encargados» keep their contact and access email", () => {
  const legacy = { email: "viejo@club.com", contactName: "Don Pepe", contactRole: "Presidente", contactPhone: "7875550000", managers: [] };
  const [main] = clubManagers(legacy);
  assert.equal(main.name, "Don Pepe");
  assert.equal(main.email, "viejo@club.com");
  assert.deepEqual(accessEmails(legacy), ["viejo@club.com"]);
});

test("creating a club only asks for the name, the town and one encargado", () => {
  const manager = { name: "Ana Pérez", role: "", phone: "7875551234", email: "ana@club.com" };
  const quick = (club) => validateClub(club, { quick: true }).errors.map((e) => e.field);
  assert.deepEqual(quick({ name: "Leones de Ponce", municipality: "Ponce", managers: [manager] }), []);
  assert.deepEqual(quick({ name: "Le", municipality: "", managers: [{ ...manager, email: "nope", phone: "12" }] }).sort(), ["managers.0.email", "managers.0.phone", "municipality", "name"]);
  assert.ok(quick({ name: "Leones de Ponce", municipality: "Ponce", managers: [manager, { name: "Luis", email: "mal" }] }).includes("managers.1.email"));
  // The full profile still wants the president before a team is sent, but never blocks entering the portal.
  const full = validateClub({ name: "Leones de Ponce", municipality: "Ponce", managers: [manager] });
  assert.ok(full.errors.some((e) => e.field === "presidentName"));
});
