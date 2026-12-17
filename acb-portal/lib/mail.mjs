// The Odoo company is shared with PBO. Without an explicit reply address and
// alias domain, Odoo uses the company's catchall and bounce addresses.
export function portalMailValues(env, { to, subject, html }) {
  const sender = env.MAIL_FROM?.trim() || "ACB Inscripciones <info@acbpr.com>";
  const serverId = Number(env.ACB_MAIL_SERVER_ID);
  const domainId = Number(env.ACB_ALIAS_DOMAIN_ID);
  if (!/^(?:[^<>\r\n@,]*<info@acbpr\.com>|info@acbpr\.com)$/i.test(sender)) {
    throw new Error("MAIL_FROM must use the ACB Outlook mailbox");
  }
  if (![serverId, domainId].every((id) => Number.isSafeInteger(id) && id > 0)) {
    throw new Error("Missing or invalid ACB_MAIL_SERVER_ID or ACB_ALIAS_DOMAIN_ID");
  }
  return {
    email_from: sender,
    reply_to: sender,
    mail_server_id: serverId,
    record_alias_domain_id: domainId,
    email_to: to,
    subject,
    body_html: html,
    auto_delete: true,
  };
}
