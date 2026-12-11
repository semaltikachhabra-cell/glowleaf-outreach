// Real email through the Gmail API with OAuth2 (refresh token). No addresses are hardcoded:
// the sender is whichever Google account authorised the app, recipients come from the uploaded sheet.
const MailComposer = require("nodemailer/lib/mail-composer");

const have = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN);
let tok = { v: null, exp: 0 }, me = null;

async function accessToken() {
  if (tok.v && Date.now() < tok.exp - 60000) return tok.v;
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", signal: AbortSignal.timeout(15000), headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, refresh_token: process.env.GOOGLE_REFRESH_TOKEN, grant_type: "refresh_token" }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("Google token refresh failed: " + (j.error_description || j.error || r.status));
  tok = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return tok.v;
}
async function api(path, opts = {}) {
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/" + path, { ...opts, signal: AbortSignal.timeout(20000), headers: { authorization: "Bearer " + (await accessToken()), "content-type": "application/json", ...(opts.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error && j.error.message) || "Gmail API " + r.status);
  return j;
}
async function myAddress() { if (!me) me = (await api("profile")).emailAddress.toLowerCase(); return me; }

async function send({ to, subject, text, inReplyTo, references }) {
  const rec = { to, subject, text, at: new Date().toISOString() };
  if (!have()) { rec.sent = false; rec.error = "Google OAuth env vars not set (dry run)"; return rec; }
  try {
    const from = `${process.env.FROM_NAME || "Glowleaf"} <${await myAddress()}>`;
    const raw = await new MailComposer({ from, to, subject, text, ...(inReplyTo ? { inReplyTo, references } : {}) }).compile().build();
    const body = { raw: raw.toString("base64url") };
    if (rec.threadId = arguments[0].threadId) body.threadId = arguments[0].threadId;
    const j = await api("messages/send", { method: "POST", body: JSON.stringify(body) });
    rec.sent = true; rec.gmailId = j.id; rec.threadId = j.threadId;
    const m = await api(`messages/${j.id}?format=metadata&metadataHeaders=Message-ID`);
    const h = (m.payload.headers || []).find((x) => x.name.toLowerCase() === "message-id");
    if (h) rec.messageId = h.value;
  } catch (e) { rec.sent = false; rec.error = String(e.message || e).slice(0, 200); }
  return rec;
}

function stripQuoted(body) {
  body = String(body || "").replace(/\r?\n?On [^\n]{0,120}(\r?\n[^\n]{0,120})?wrote:[\s\S]*$/i, "");
  const out = [];
  for (const line of String(body || "").split(/\r?\n/)) {
    if (/^\s*>/.test(line)) continue;
    if (/^\s*On .+ wrote:\s*$/i.test(line) || /^-{2,}\s*(Original|Forwarded)/i.test(line) || /^_{5,}$/.test(line.trim())) break;
    out.push(line);
  }
  return out.join("\n").trim();
}
function textOf(part) {
  if (!part) return "";
  if (part.mimeType === "text/plain" && part.body && part.body.data) return Buffer.from(part.body.data, "base64url").toString("utf8");
  for (const p of part.parts || []) { const t = textOf(p); if (t) return t; }
  if (part.mimeType === "text/html" && part.body && part.body.data) return Buffer.from(part.body.data, "base64url").toString("utf8").replace(/<[^>]+>/g, " ");
  return "";
}

// Unread inbox mail since `sinceMs`, excluding our own messages.
async function fetchUnread(sinceMs, skip = {}) {
  if (!have()) return [];
  const mine = await myAddress();
  const q = `in:inbox after:${Math.floor(sinceMs / 1000) - 60}`; // read OR unread: opening Gmail must not hide replies
  const list = await api("messages?maxResults=50&q=" + encodeURIComponent(q));
  const out = [];
  for (const m of list.messages || []) {
    if (skip[m.id]) continue;
    const f = await api(`messages/${m.id}?format=full`);
    const hd = (n) => ((f.payload.headers || []).find((x) => x.name.toLowerCase() === n) || {}).value || "";
    const fromRaw = hd("from"), em = (fromRaw.match(/<([^>]+)>/) || [null, fromRaw])[1].trim().toLowerCase();
    if (em === mine) continue;
    out.push({ id: m.id, date: Number(f.internalDate) || 0, threadId: f.threadId, from: em, subject: hd("subject"), messageId: hd("message-id"), text: stripQuoted(textOf(f.payload)) });
  }
  return out;
}
async function markRead(id) { try { await api(`messages/${id}/modify`, { method: "POST", body: JSON.stringify({ removeLabelIds: ["UNREAD"] }) }); } catch (e) {} }
module.exports = { send, fetchUnread, markRead, stripQuoted, configured: have, myAddress };
