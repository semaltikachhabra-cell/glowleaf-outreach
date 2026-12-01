// Scenario tests with an in-memory mailbox. Addresses here exist only in this test file.
const XLSX = require("xlsx");
const { startRun, tick } = require("./lib/flow");
const mk = (cr, iv) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cr), "Creators"); if (iv) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(iv), "Invitations"); return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }); };
const C = (id, email, s = 10000, m = 14000) => ({ creator_id: id, name: "N" + id, email, niche: "x", standard_fee: s, max_fee: m });
const I = (id, cid) => ({ invite_id: id, creator_id: cid, campaign: "Camp", deliverables: "1 Reel", post_deadline: "2026-12-15", manager_email: "mgr@test.invalid" });
(async () => {
  let inbox = [], sent = [], n = 0, store = { runs: {} };
  const deps = { store: { load: async () => JSON.parse(JSON.stringify(store)), save: async (s) => { store = JSON.parse(JSON.stringify(s)); } }, mail: { send: async (m) => { sent.push(m); return { ...m, sent: true, at: new Date().toISOString(), messageId: "<m" + (++n) + ">", threadId: "t" }; }, fetchUnread: async () => inbox, markRead: async (id) => { inbox = inbox.filter((x) => x.id !== id); } } };
  const creators = [C("C1", "a@t.invalid"), C("C2", "b@t.invalid"), C("C3", "c@t.invalid"), C("C4", "d@t.invalid"), C("C5", "e@t.invalid"), C("C6", "f@t.invalid"), C("C7", "g@t.invalid")];
  const invs = creators.map((c, i) => I("INV-00" + (i + 1), c.creator_id));
  console.log("start:", JSON.stringify(await startRun(mk(creators, invs), deps)).slice(0, 120));
  const reply = (i, from, text) => inbox.push({ id: "g" + Math.random(), from, subject: `Re: [INV-00${i}] Camp: collaboration invite`, text });
  reply(1, "a@t.invalid", "Yes happy to do it");
  reply(2, "b@t.invalid", "I'd want 12000 for this");
  reply(3, "c@t.invalid", "I charge 20000, 100k followers and I have other offers");
  reply(4, "d@t.invalid", "Yes but I need exclusivity for 3 months");
  reply(5, "e@t.invalid", "hmm maybe");
  reply(6, "f@t.invalid", "Please stop emailing me");
  reply(3, "x@evil.invalid", "yes 99999"); // not a creator on the sheet: ignored
  await tick(deps);
  reply(3, "c@t.invalid", "ok fine");
  reply(5, "e@t.invalid", "dunno");
  await tick(deps);
  process.env.REMINDER_MINUTES = "0.0001"; await new Promise((r) => setTimeout(r, 50));
  await tick(deps); await new Promise((r) => setTimeout(r, 50)); await tick(deps); // reminder for INV-007, then NO_RESPONSE
  const run = Object.values(store.runs)[0];
  console.log(run.invites.map((i) => `${i.id} | ${i.status} | ${i.status === "CONFIRMED" ? i.fee : "-"}`).join("\n"));
  console.log("complete:", run.summarySent);
  console.log("summary email:\n" + sent.filter((m) => m.subject === "Creator outreach summary").map((m) => m.text).join("\n"));
  console.log("escalations:", sent.filter((m) => m.subject.startsWith("ESCALATION")).map((m) => m.subject));
  console.log("mails to opt-out creator after stop:", sent.filter((m) => m.to === "f@t.invalid").length, "(1 = only the initial invite)");
  const bad = await startRun(mk([C("C1", "")], [I("INV-001", "C1"), I("INV-002", "C9")]), deps);
  console.log("bad file:", bad.ok, bad.problems);
  const before = sent.length; const nosheet = await startRun(mk(creators, null), deps); console.log("missing sheet:", nosheet.problems, "creator mails sent:", sent.length - before);
})();
