const { parseWorkbook, classify } = require("./engine");
const realMail = require("./mail");
const realStore = require("./store");

const MIN = 60000;
const reminderAfter = () => (Number(process.env.REMINDER_MINUTES) || 30) * MIN;
const FINAL = new Set(["CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"]);
const isFinal = (i) => FINAL.has(i.status);
const isEmail = (s) => /^\S+@\S+\.\S+$/.test(String(s || ""));

async function out(deps, run, inv, { to, subject, text }) {
  const rec = await deps.mail.send({ to, subject, text, threadId: to === inv.creator.email ? inv.threadId : undefined, inReplyTo: to === inv.creator.email ? inv.lastMessageId : undefined, references: to === inv.creator.email ? inv.lastMessageId : undefined });
  run.log.push({ at: rec.at, to, subject, sent: rec.sent, error: rec.error });
  if (to === inv.creator.email) {
    if (rec.sent) { inv.lastAt = Date.now(); if (rec.threadId) inv.threadId = rec.threadId; if (rec.messageId) inv.lastMessageId = rec.messageId; }
    else inv.sendError = rec.error;
  }
  return rec;
}
const tag = (inv) => `[${inv.id}]`;

async function startRun(buf, deps = {}) {
  deps = { mail: realMail, store: realStore, ...deps };
  const parsed = parseWorkbook(buf);
  if (parsed.problems.length) {
    const mgr = (parsed.invites || []).map((i) => i.manager).find(isEmail);
    const log = [];
    if (mgr) { const r = await deps.mail.send({ to: mgr, subject: "Creator outreach: problem with uploaded file", text: "Nothing was sent to creators because:\n- " + parsed.problems.join("\n- ") }); log.push({ to: mgr, subject: "Creator outreach: problem with uploaded file", sent: r.sent, error: r.error }); }
    return { ok: false, error: "Invalid input file. No emails were sent to creators.", problems: parsed.problems, manager_notified: log.length ? log[0].sent === true : false, emails: log };
  }
  const run = { id: "run_" + Date.now().toString(36), createdAt: Date.now(), summarySent: false, log: [], invites: [] };
  for (const i of parsed.invites) {
    const inv = { id: i.id, creator: i.creator, campaign: i.campaign, deliverables: i.deliverables, deadline: i.deadline, manager: i.manager, status: "PENDING", fee: null, offered: i.creator.standard, reminded: false, clarified: false, counteredMax: false, lastAt: Date.now() };
    run.invites.push(inv);
    await out(deps, run, inv, { to: inv.creator.email, subject: `${tag(inv)} ${inv.campaign}: collaboration invite`, text: `Hi ${inv.creator.name},\n\nGlowleaf would love to work with you on "${inv.campaign}".\nDeliverables: ${inv.deliverables}\nPost deadline: ${inv.deadline}\nOur fee for this collaboration is ${inv.creator.standard}. Does that work for you?\n\nThanks,\nGlowleaf` });
  }
  const state = await deps.store.load();
  state.runs[run.id] = run;
  await deps.store.save(state);
  return { ok: true, run_id: run.id, invites: run.invites.length, sent: run.log.filter((l) => l.sent).length, failed: run.log.filter((l) => !l.sent).map((l) => ({ to: l.to, error: l.error })), message: "Outreach started. Replies are processed automatically; the manager gets one summary email when every invite is resolved." };
}

async function handleReply(deps, run, inv, text) {
  const c = inv.creator;
  const cl = await classify(text, { offered: inv.offered });
  const confirm = async (fee) => { inv.status = "CONFIRMED"; inv.fee = fee; await out(deps, run, inv, { to: c.email, subject: `${tag(inv)} Confirmed: ${inv.campaign}`, text: `Hi ${c.name}, confirmed at ${fee} for ${inv.deliverables}, posting by ${inv.deadline}. Thank you!\n\nGlowleaf` }); };
  const decline = async (msg) => { inv.status = "DECLINED"; await out(deps, run, inv, { to: c.email, subject: `${tag(inv)} Re: ${inv.campaign}`, text: msg || `Hi ${c.name}, thank you for letting us know. We'll keep you in mind for future campaigns.\n\nGlowleaf` }); };
  if (cl.intent === "STOP_EMAILING") { inv.status = "DECLINED"; inv.optOut = true; return; }
  if (cl.intent === "DECLINE") return decline();
  if (cl.intent === "OUT_OF_SCOPE") {
    inv.status = "ESCALATED"; inv.escalation = text.slice(0, 500);
    await out(deps, run, inv, { to: inv.manager, subject: `ESCALATION [${inv.id}]`, text: `Creator ${c.name} (${c.email}) on "${inv.campaign}" asked for something outside the brief (e.g. exclusivity or ad reuse). It needs your decision; we have neither agreed nor refused.\n\nTheir reply:\n${text}\n\nFee on file: ${c.standard}, approved max: ${c.max}.` });
    await out(deps, run, inv, { to: c.email, subject: `${tag(inv)} Re: ${inv.campaign}`, text: `Hi ${c.name}, thanks for your reply. We've passed your request to our brand manager, who will get back to you.\n\nGlowleaf` });
    return;
  }
  if (cl.intent === "ACCEPT") return confirm(inv.offered);
  if (cl.intent === "COUNTER" && cl.amount > 0) {
    const amt = cl.amount;
    if (amt <= inv.offered) return confirm(Math.max(amt, c.standard));
    if (amt <= c.max) return confirm(amt);
    if (!inv.counteredMax) {
      inv.counteredMax = true; inv.offered = c.max;
      return void (await out(deps, run, inv, { to: c.email, subject: `${tag(inv)} Re: ${inv.campaign}`, text: `Hi ${c.name}, thanks for your reply. The most we can offer for this campaign is ${c.max}. Would you be happy to go ahead at that fee?\n\nGlowleaf` }));
    }
    return decline(`Hi ${c.name}, thank you for your time. Unfortunately we can't go beyond ${c.max}, so we'll have to pass this time. We'd love to work together in future.\n\nGlowleaf`);
  }
  // unclear
  if (!inv.clarified) { inv.clarified = true; return void (await out(deps, run, inv, { to: c.email, subject: `${tag(inv)} Re: ${inv.campaign}`, text: `Hi ${c.name}, just to be sure: are you able to do "${inv.campaign}" for ${inv.offered}? A simple yes or no works.\n\nGlowleaf` })); }
  return decline();
}

async function tick(deps = {}) {
  deps = { mail: realMail, store: realStore, ...deps };
  const state = await deps.store.load();
  const now = Date.now();
  if (state.lockUntil && state.lockUntil > now) return { ok: true, skipped: "another tick is running" };
  const active = Object.values(state.runs).filter((r) => !r.summarySent);
  if (!active.length) return { ok: true, processed: 0, active_runs: 0 };
  state.lockUntil = now + 4 * MIN; await deps.store.save(state);
  let processed = 0;
  try {
    const since = Math.min(...active.map((r) => r.createdAt));
    const msgs = await deps.mail.fetchUnread(since);
    for (const m of msgs) {
      const t = (m.subject.match(/\[(INV-[^\]\s]+)\]/i) || [])[1];
      let hit = null;
      for (const run of active) for (const inv of run.invites) if (!isFinal(inv) && inv.creator.email.toLowerCase() === m.from && (t ? inv.id.toLowerCase() === t.toLowerCase() : true)) hit = hit && hit.inv.lastAt > inv.lastAt ? hit : { run, inv };
      if (!hit) continue;
      await handleReply(deps, hit.run, hit.inv, m.text || "");
      await deps.mail.markRead(m.id);
      processed++;
    }
    for (const run of active) for (const inv of run.invites) {
      if (isFinal(inv) || !inv.lastAt || now - inv.lastAt < reminderAfter()) continue;
      if (inv.sendError && !inv.lastMessageId) { inv.status = "NO_RESPONSE"; continue; }
      if (!inv.reminded) { inv.reminded = true; await out(deps, run, inv, { to: inv.creator.email, subject: `${tag(inv)} Reminder: ${inv.campaign}`, text: `Hi ${inv.creator.name}, a quick reminder about our invitation for "${inv.campaign}" at ${inv.offered}. Could you let us know if you can do it?\n\nGlowleaf` }); }
      else inv.status = "NO_RESPONSE";
    }
    for (const run of active) {
      if (!run.invites.every(isFinal)) continue;
      const by = {};
      for (const inv of run.invites) (by[inv.manager] = by[inv.manager] || []).push(inv);
      for (const [mgr, list] of Object.entries(by)) {
        const text = list.map((i) => `${i.id} | ${i.status} | ${i.status === "CONFIRMED" ? i.fee : "-"}`).join("\n");
        await out(deps, run, list[0], { to: mgr, subject: "Creator outreach summary", text });
      }
      run.summarySent = true; run.completedAt = Date.now();
    }
  } finally { state.lockUntil = 0; await deps.store.save(state); }
  return { ok: true, processed, active_runs: active.filter((r) => !r.summarySent).length };
}

async function status(runId, deps = {}) {
  deps = { store: realStore, ...deps };
  const state = await deps.store.load();
  const runs = runId ? [state.runs[runId]].filter(Boolean) : Object.values(state.runs);
  return runs.map((r) => ({ run_id: r.id, complete: r.summarySent, created_at: r.createdAt, invites: r.invites.map((i) => ({ invite_id: i.id, status: i.status, fee: i.fee, creator: i.creator.name, email: i.creator.email, campaign: i.campaign, offered: i.offered, standard: i.creator.standard, max: i.creator.max, reminded: i.reminded, note: i.status === "PENDING" ? (i.counteredMax ? "Countered at max, awaiting reply" : i.clarified ? "Asked for clarification" : i.reminded ? "Reminder sent" : "Invite sent, awaiting reply") : i.optOut ? "Asked not to be emailed" : i.escalation ? "Needs manager decision" : "" })), emails: r.log }));
}
module.exports = { startRun, tick, status, handleReply };
