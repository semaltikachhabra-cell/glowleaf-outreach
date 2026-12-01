const { tick } = require("../lib/flow");
// Polls the inbox, handles replies, sends reminders, sends the summary. Called by the scheduler (and by the UI).
module.exports = async (req, res) => {
  const secret = process.env.TICK_SECRET;
  const given = (req.headers.authorization || "").replace(/^Bearer /, "") || (req.query && req.query.key);
  if (secret && given !== secret && req.headers["x-vercel-cron"] === undefined) return res.status(401).json({ ok: false, error: "unauthorized" });
  try { return res.status(200).json(await tick()); } catch (e) { return res.status(500).json({ ok: false, error: String(e.message || e) }); }
};
