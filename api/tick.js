const { tick } = require("../lib/flow");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Polls the inbox, handles replies, sends reminders and the summary.
// Self-chaining: while any run is still active it keeps polling for ~50s, then re-invokes itself,
// so no external scheduler is needed. A daily Vercel cron is a safety net.
module.exports = async (req, res) => {
  const secret = process.env.TICK_SECRET;
  const given = (req.headers.authorization || "").replace(/^Bearer /, "") || (req.query && req.query.key);
  const isCron = req.headers["x-vercel-cron"] !== undefined || /vercel-cron/.test(req.headers["user-agent"] || "");
  const anon = !secret; // open if no secret configured
  const trusted = anon || given === secret || isCron;
  try {
    const started = Date.now();
    let last = await tick();
    if (trusted) {
      while (last.active_runs > 0 && Date.now() - started < 40000) { await sleep(8000); last = await tick(); }
      if (last.active_runs > 0) {
        const host = req.headers["x-forwarded-host"] || req.headers.host;
        try { await fetch(`https://${host}/api/tick`, { headers: { authorization: `Bearer ${secret || ""}` }, signal: AbortSignal.timeout(2500) }); } catch (e) { /* request is already in flight */ }
      }
    }
    return res.status(200).json(last);
  } catch (e) { return res.status(500).json({ ok: false, error: String(e.message || e) }); }
};
