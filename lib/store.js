// Persistent state. Vercel Blob (private) in production, a local file for tests.
const fs = require("fs");
const PATH = "glowleaf/state.json";
const LOCAL = process.env.STATE_FILE || "/tmp/glowleaf-state.json";

async function load() {
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    const { get } = require("@vercel/blob");
    try {
      const r = await get(PATH, { access: "private", useCache: false });
      if (!r || r.statusCode !== 200) return { runs: {} };
      return JSON.parse(await new Response(r.stream).text());
    } catch (e) { return { runs: {} }; }
  }
  try { return JSON.parse(fs.readFileSync(LOCAL, "utf8")); } catch { return { runs: {} }; }
}
async function save(state) {
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    const { put } = require("@vercel/blob");
    await put(PATH, JSON.stringify(state), { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json", cacheControlMaxAge: 0 });
  } else fs.writeFileSync(LOCAL, JSON.stringify(state));
}
module.exports = { load, save };
