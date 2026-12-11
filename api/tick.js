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
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const chain = async () => { // keep the poller alive; retry once if the hand-off fails
    for (let n = 0; n < 2; n++) { try { await fetch(`https://${host}/api/tick`, { headers: { authorization: `Bearer ${secret || ""}` }, signal: AbortSignal.timeout(3000) }); return; } catch (e) { if (e && e.name === "TimeoutError") return; /* request already in flight */ } }
  };
  let last = { ok: false }, status = 200;
  const started = Date.now();
  try {
    last = await tick();
    if (trusted) while (last.active_runs > 0 && Date.now() - started < 30000) { await sleep(8000); last = await tick(); }
  } catch (e) { status = 500; last = { ok: false, error: String(e.message || e), active_runs: 1 }; }
  // Always re-chain while work is open, even after an error, so one bad tick can't stop the follow-ups.
  if (trusted && (last.active_runs || 0) > 0) await chain();
  return res.status(status).json(last);
};
