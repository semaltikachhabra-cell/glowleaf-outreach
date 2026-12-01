const { status } = require("../lib/flow");
module.exports = async (req, res) => { try { res.status(200).json(await status(req.query && req.query.run_id)); } catch (e) { res.status(500).json({ error: String(e.message || e) }); } };
