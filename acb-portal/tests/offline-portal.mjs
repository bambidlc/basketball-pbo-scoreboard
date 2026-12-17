// Local-only JSON-2 stand-in. No connection to Odoo or an email provider.
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";

export async function offlinePortal() {
  const data = { x_acb_club: [], x_acb_team: [], x_acb_player: [], "mail.mail": [] };
  const captured = [];
  let next = 10;
  let rejectMail = false;
  const create = (model, row) => {
    const id = ++next;
    data[model].push({ id, ...row });
    return id;
  };
  function query(model, method, args) {
    const rows = data[model];
    const selected = rows.filter((row) => !args.ids || args.ids.includes(row.id));
    if (method === "create") return args.vals_list.map((row) => create(model, row));
    if (method === "send") {
      for (const mail of selected) {
        captured.push(mail);
        if (rejectMail) mail.state = "exception";
        else rows.splice(rows.indexOf(mail), 1);
      }
      return true;
    }
    if (method === "write") {
      for (const row of selected) {
        const { x_player_ids = [], ...vals } = args.vals;
        Object.assign(row, vals);
        for (const [op, id, fields] of x_player_ids) {
          if (op === 0) create("x_acb_player", { ...fields, x_team_id: row.id });
          else if (op === 1) Object.assign(data.x_acb_player.find((p) => p.id === id), fields);
          else if (op === 2) data.x_acb_player = data.x_acb_player.filter((p) => p.id !== id);
        }
      }
      return true;
    }
    if (!["read", "search_read", "search_count"].includes(method)) throw new Error(method);
    const domain = args.domain || [];
    const matched = selected.filter((row) => {
      const clauses = domain.filter(Array.isArray).map(([field, op, value]) => {
        if (op === "=") return row[field] === value;
        if (op === "!=") return row[field] !== value;
        if (op === "ilike") return String(row[field]).includes(value);
        if (op === "=ilike") return row[field] === value;
        if (op === ">=") return row[field] >= value;
        if (op === "in") return value.includes(row[field]);
        throw new Error(op);
      });
      return domain.includes("|") ? clauses.some(Boolean) : clauses.every(Boolean);
    });
    if (method === "search_count") return matched.length;
    return matched.slice(0, args.limit || matched.length).map((row) => ({
      id: row.id, ...Object.fromEntries(args.fields.map((k) =>
        [k, ["x_team_id", "x_club_id"].includes(k) ? [row[k], "Test"] : row[k] ?? false])),
    }));
  }
  const fake = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    try {
      const [model, method] = req.url.split("/").slice(-2);
      const result = query(model, method, JSON.parse(Buffer.concat(chunks)));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(400);
      res.end(JSON.stringify({ message: error.message }));
    }
  });
  fake.listen(0, "127.0.0.1");
  await once(fake, "listening");
  const reserve = createServer().listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const port = reserve.address().port;
  reserve.close();
  const secret = "fictional-session-key";
  const child = spawn(process.execPath, ["server.mjs"], {
    env: {
      PORT: String(port), HOST: "127.0.0.1", DEV_LOGIN_CODES: "0", ACB_NOTIFY_EMAIL: "",
      SESSION_SECRET: secret, ODOO_URL: "http://127.0.0.1:" + fake.address().port,
      ODOO_API_KEY: "offline-only", ODOO_DB: "test", MAIL_FROM: "ACB Inscripciones <info@acbpr.com>",
      PUBLIC_URL: "https://registros.acbpr.com", ACB_MAIL_SERVER_ID: "42", ACB_ALIAS_DOMAIN_ID: "17",
    },
  });
  const close = () => { child.kill(); fake.close(); };
  const ready = await Promise.race([once(child.stdout, "data"), once(child, "exit").then(() => null)]);
  if (!ready) { close(); throw new Error("Local server failed to start"); }
  const base = "http://127.0.0.1:" + port;
  const request = async (path, body, cookie = "", method = body ? "POST" : "GET", key = "") => {
    const res = await fetch(base + "/api/" + path, {
      method, redirect: "error",
      headers: { "x-requested-with": "acb-portal", "x-idempotency-key": key, "Content-Type": "application/json", cookie },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json(), cookie: res.headers.get("set-cookie")?.split(";")[0] };
  };
  function oldCookie(id, email) {
    const payload = Buffer.from(JSON.stringify({ c: id, m: email, v: 0, e: Date.now() + 60000 })).toString("base64url");
    return "acb_session=" + payload + "." + createHmac("sha256", secret).update(payload).digest("base64url");
  }
  return { request, close, data, captured, base, oldCookie, reject: (flag) => { rejectMail = flag; } };
}
