// One-time helper: node scripts/get-token.js  (needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in env)
// Opens a Google consent URL, catches the redirect on localhost, prints the refresh token.
const http = require("http");
const id = process.env.GOOGLE_CLIENT_ID, secret = process.env.GOOGLE_CLIENT_SECRET;
if (!id || !secret) { console.error("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET first."); process.exit(1); }
const redirect = "http://localhost:53682/cb";
const url = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({ client_id: id, redirect_uri: redirect, response_type: "code", access_type: "offline", prompt: "consent", scope: "https://www.googleapis.com/auth/gmail.modify" });
console.log("Open this URL in your browser and approve:\n\n" + url + "\n");
http.createServer(async (req, res) => {
  const code = new URL(req.url, redirect).searchParams.get("code");
  if (!code) return res.end("no code");
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code, client_id: id, client_secret: secret, redirect_uri: redirect, grant_type: "authorization_code" }) });
  const j = await r.json();
  res.end(j.refresh_token ? "Done. Return to the terminal." : "Failed: " + JSON.stringify(j));
  console.log(j.refresh_token ? "\nGOOGLE_REFRESH_TOKEN=" + j.refresh_token : j);
  process.exit(0);
}).listen(53682);
