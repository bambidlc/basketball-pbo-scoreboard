import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { offlinePortal } from "./offline-portal.mjs";

const primary = "primary@example.test";
const secondary = "second@example.test";
const phone = "7875550100";
const registration = {
  club: {
    name: "Club de Prueba", municipality: "Ponce", presidentName: "Julia Prueba", presidentPhone: phone,
    insuranceNumber: "TEST-123", insuranceCompany: "Póliza de prueba",
    managers: [{ name: "Ana Prueba", phone, email: primary }, { name: "José Prueba", phone, email: secondary }],
  },
  acceptTerms: true,
};
const authCode = (message) => message.body_html.match(/>(\d{6})<\/div>/)[1];
const team = {
  teamName: "Azul", category: 12, division: "A", coachName: "José Muñoz", coachPhone: phone, coachLic: "DRD-123",
  coachCert: "FBPR-01", coachShorts: true, coachWaist: "34", managerName: "María Prueba", managerPhone: phone,
  scorerName: "Luis Prueba", scorerLic: "20", shirtColor: "Azul (#0000FF)", pantsColor: "Azul", numberColor: "Blanco",
};
const players = Array.from({ length: 13 }, (_, n) => ({
  firstName: n === 0 ? "José Alejandro" : "Jugador " + (n + 1), lastName: "Pérez Rivera",
  number: String(n).padStart(2, "0"), birthdate: "2015-03-14", school: "Esc. Eugenio María de Hostos", grade: "6",
  guardianName: "Ana Rivera", guardianPhone: phone, consent: true, consentName: "Ana Rivera",
  shirtSize: n === 0 ? "Adulto S" : "M (10-12)", pantsSize: "S (6-8)",
}));

test("Verified manager, uploads, certification, private PDF delivery, duplicate submit and failure recovery", async (t) => {
  const { request, close, captured, data, oldCookie, reject } = await offlinePortal();
  t.after(close);
  const start = await request("register", registration);
  assert.equal(start.body.next, "verify");
  assert.equal(start.cookie, undefined);
  const club = data.x_acb_club[0];
  assert.equal((await request("me", null, oldCookie(club.id, primary))).status, 401);
  const code = authCode(captured[0]);
  assert.equal(captured[0].email_to, primary);
  assert.ok(!captured[0].subject.includes(code));
  assert.equal((await request("login/verify", { code, clubId: club.id })).status, 400);
  assert.equal((await request("login/verify", { code, email: secondary })).status, 400);
  assert.equal((await request("clubs/" + club.id + "/enter", { email: "other@example.test" })).status, 403);
  assert.equal((await request("clubs/" + club.id + "/enter", { email: secondary })).body.next, "verify");
  assert.equal(captured[1].email_to, secondary);
  const secondCode = authCode(captured[1]);
  const login = await request("login/verify", { code, email: primary });
  assert.ok(login.cookie);
  assert.equal(club.x_state, "active");
  assert.equal(captured[2].email_to, primary);
  assert.equal(captured[2].attachment_ids.length, 2);
  assert.equal((await request("login/verify", { code, email: primary })).status, 400);
  const { cookie } = await request("login/verify", { code: secondCode, email: secondary });
  assert.ok(cookie);
  assert.equal((await request("me", null, cookie)).body.me, secondary);
  const retry = await request("register", { ...registration, clubId: club.id });
  assert.equal(retry.cookie, undefined);
  assert.equal(retry.body.next, "verify");
  assert.equal(data.x_acb_club.length, 1);
  const { body: { id } } = await request("teams", { category: 12 }, cookie);
  const path = "teams/" + id;
  const submit = { certify: true, certifyName: "María Prueba", rev: 1 };
  assert.equal((await request(path + "/confirmation", {}, cookie)).status, 409);
  assert.equal((await request(path + "/submit", submit, cookie)).status, 422);
  const saved = await request(path, { team, players, rev: 1 }, cookie, "PUT");
  assert.equal(saved.status, 200);
  assert.equal(saved.body.players.length, 13);
  const file = await sharp({ create: { width: 320, height: 400, channels: 3, background: "#17376a" } }).png().toBuffer();
  const upload = { data: file.toString("base64"), name: "synthetic.png" };
  for (const field of ["x_coach_card", "x_scorer_card"]) {
    assert.equal((await request("files/team/" + id + "/" + field, upload, cookie, "PUT")).status, 200);
  }
  assert.equal((await request("files/player/" + saved.body.players[0].id + "/x_photo", upload, cookie, "PUT")).status, 200);
  assert.equal((await request(path + "/submit", submit, cookie)).status, 409);
  submit.rev = saved.body.team.rev;
  const before = captured.length;
  const results = await Promise.all(["original", "duplicate"].map((key) => request(path + "/submit", submit, cookie, "POST", key)));
  assert.deepEqual(results.map((r) => r.body.delivery).sort(), ["existing", "sent"], JSON.stringify(results));
  assert.equal(captured.length, before + 1);
  const receipt = captured.at(-1);
  assert.equal(receipt.email_to, secondary);
  assert.equal(receipt.email_cc, undefined);
  assert.equal(receipt.mail_server_id, 42);
  assert.equal(receipt.record_alias_domain_id, 17);
  assert.match(receipt.reply_to, /info@acbpr\.com/);
  assert.ok(receipt.body_html.includes("https://registros.acbpr.com/portal/equipo/" + id));
  assert.equal(receipt.attachment_ids.length, 3);
  for (const [i, [op, , values]] of receipt.attachment_ids.entries()) {
    assert.equal(op, 0);
    assert.equal(values.res_model, "x_acb_team");
    assert.equal(values.res_id, id);
    assert.equal(values.public, false);
    assert.equal(values.mimetype, "application/pdf");
    const bytes = Buffer.from(values.datas, "base64");
    if (process.env.ACB_PREVIEW === "1") await writeFile(".preview/" + values.name, bytes);
    const pdf = await PDFDocument.load(bytes);
    assert.equal(pdf.getPageCount(), i === 1 ? 2 : 1);
    const field = (name) => pdf.getForm().getTextField(name).getText();
    assert.equal(field("p1_name"), "José Alejandro Pérez Rivera");
    assert.equal(field("p1_number"), "00");
    assert.equal(field("p13_number"), "12");
    if (i === 0) {
      assert.equal(field("shirtColor"), "Azul");
      assert.equal(field("summary_2_1"), "12");
      assert.equal(field("summary_0_4"), "1");
    }
    if (i === 1) {
      assert.equal(field("p1_birthdate"), "03/14/2015");
      assert.match(field("p1_guardian"), /Ana Rivera/);
      assert.equal(field("insuranceNumber"), "TEST-123");
    }
  }
  assert.equal((await request(path, { team, players }, cookie, "PUT")).status, 409);
  const submitted = await request(path, null, cookie);
  assert.equal(submitted.body.team.canResend, true);
  assert.ok(!JSON.stringify(submitted).includes(data.x_acb_team[0].x_confirmation_key));
  assert.equal((await request(path, null, login.cookie)).body.team.canResend, false);
  assert.equal((await request(path + "/confirmation", {}, login.cookie)).status, 403);
  await request(path + "/reopen", {}, cookie);
  assert.equal((await request(path + "/submit", submit, cookie)).status, 409);
  submit.rev++;
  reject(true);
  assert.equal((await request(path + "/submit", submit, cookie)).body.delivery, "failed");
  assert.equal(data.x_acb_team[0].x_state, "submitted");
  reject(false);
  assert.equal((await request(path + "/confirmation", { to: primary }, cookie)).body.delivery, "sent");
  assert.equal(captured.at(-1).email_to, secondary);
  assert.equal((await request(path + "/confirmation", {}, "")).status, 401);
  const updated = await request("club", { club: { managers: registration.club.managers.slice(0, 1) } }, cookie, "PUT");
  assert.equal(updated.status, 401);
  assert.equal((await request(path + "/confirmation", {}, cookie)).status, 401);
});

test("Code attempts, an expired challenge, unknown email and single-recipient validation", async (t) => {
  const { request, close, captured, data } = await offlinePortal();
  t.after(close);
  await request("register", registration);
  const code = authCode(captured[0]);
  for (let i = 0; i < 5; i++) {
    assert.equal((await request("login/verify", { code: code === "000000" ? "123456" : "000000", email: primary })).status, 400);
  }
  assert.equal((await request("login/verify", { code, email: primary })).status, 400);
  await request("login/request", { email: "nobody@example.test" });
  assert.equal((await request("login/request", { email: "one,two@example.test" })).status, 422);
  assert.equal(captured.length, 1);
  await request("login/request", { email: primary });
  const entries = JSON.parse(data.x_acb_club[0].x_login_hash);
  Object.values(entries)[0].until = Date.now() - 1000;
  data.x_acb_club[0].x_login_hash = JSON.stringify(entries);
  assert.equal((await request("login/verify", { code: authCode(captured[1]), email: primary })).status, 400);
});
