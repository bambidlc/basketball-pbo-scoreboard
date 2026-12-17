import { test } from "node:test";
import assert from "node:assert/strict";
import { portalMailValues } from "../lib/mail.mjs";

const env = { ACB_MAIL_SERVER_ID: "42", ACB_ALIAS_DOMAIN_ID: "17" };
const message = { to: "club@example.org", subject: "Inscripción", html: "<p>Confirmación</p>" };

test("ACB messages and replies use the dedicated Odoo server and alias domain", () => {
  assert.deepEqual(portalMailValues(env, message), {
    email_from: "ACB Inscripciones <info@acbpr.com>",
    reply_to: "ACB Inscripciones <info@acbpr.com>",
    mail_server_id: 42,
    record_alias_domain_id: 17,
    email_to: message.to,
    subject: message.subject,
    body_html: message.html,
    auto_delete: true,
  });
});

test("an invalid setup cannot silently send through the shared company's mailbox", () => {
  for (const override of [
    { MAIL_FROM: "ACB <info@pbopr.com>" },
    { MAIL_FROM: "info@acbpr.com\r\nBcc: other@example.org" },
    { ACB_MAIL_SERVER_ID: undefined },
    { ACB_ALIAS_DOMAIN_ID: "0" },
    { ACB_MAIL_SERVER_ID: "bad" },
  ]) assert.throws(() => portalMailValues({ ...env, ...override }, message));
});
