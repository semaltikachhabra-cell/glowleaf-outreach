const { startRun } = require("../lib/flow");
const { tick } = require("../lib/flow");
function readBody(req) { return new Promise((res, rej) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => res(Buffer.concat(c))); req.on("error", rej); }); }
// POST /api/run  body: JSON {"file_base64": "<xlsx>"} OR the raw .xlsx bytes.
module.exports = async (req, res) => {
  res.setHeader("access-control-allow-origin", "*"); res.setHeader("access-control-allow-headers", "content-type");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Use POST with the xlsx file." });
  try {
    const raw = await readBody(req);
    const ct = String(req.headers["content-type"] || "");
    let buf;
    if (ct.includes("json")) {
      let b; try { b = JSON.parse(raw.toString("utf8") || "{}"); } catch { return res.status(400).json({ ok: false, error: "Body is not valid JSON." }); }
      if (!b.file_base64) return res.status(400).json({ ok: false, error: "Missing 'file_base64' (xlsx file, base64)." });
      buf = Buffer.from(String(b.file_base64).replace(/^data:.*?;base64,/, ""), "base64");
    } else {
      if (!raw.length) return res.status(400).json({ ok: false, error: "Empty request. Send the xlsx file." });
      buf = raw;
    }
    const r = await startRun(buf);
    if (r.ok) { // start the self-chaining poller
      const host = req.headers["x-forwarded-host"] || req.headers.host;
      try { await fetch(`https://${host}/api/tick`, { headers: { authorization: `Bearer ${process.env.TICK_SECRET || ""}` }, signal: AbortSignal.timeout(2500) }); } catch (e) {}
    }
    return res.status(r.ok ? 200 : 422).json(r);
  } catch (e) { return res.status(500).json({ ok: false, error: "Unexpected error: " + (e.message || e) }); }
};
