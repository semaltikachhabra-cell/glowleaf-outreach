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
const first = (n) => String(n || "there").trim().split(/\s+/)[0];
const SIGN = "\n\nWarmly,\nTeam Glowleaf\nglowing skin, good vibes";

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
    await out(deps, run, inv, { to: inv.creator.email, subject: `${tag(inv)} ${inv.campaign}: collaboration invite`, text: `Hey ${first(inv.creator.name)}! 🌿\n\nWe're Glowleaf, a skincare brand from Mumbai that's all about simple, feel-good routines and skin that actually glows.\n\nWe've been following your content and genuinely love what you're doing. It feels like such a natural fit with our brand, and we'd be so happy to work with you on our upcoming campaign, "${inv.campaign}".\n\nHere's what we have in mind:\n  • Deliverables: ${inv.deliverables}\n  • Post by: ${inv.deadline}\n  • Fee: ${inv.creator.standard}\n\nWould that work for you? Just hit reply and let us know. We're happy to chat about anything!${SIGN}` });
  }
  const state = await deps.store.load();
  state.runs[run.id] = run;
  await deps.store.save(state);
  return { ok: true, run_id: run.id, invites: run.invites.length, sent: run.log.filter((l) => l.sent).length, failed: run.log.filter((l) => !l.sent).map((l) => ({ to: l.to, error: l.error })), message: "Outreach started. Replies are processed automatically; the manager gets one summary email when every invite is resolved." };
}

async function handleReply(deps, run, inv, text) {
  const c = inv.creator;
  const cl = await classify(text, { offered: inv.offered });
  const confirm = async (fee) => { inv.status = "CONFIRMED"; inv.fee = fee; await out(deps, run, inv, { to: c.email, subject: `${tag(inv)} Confirmed: ${inv.campaign}`, text: `Yay, ${first(c.name)}! 🎉\n\nWe're so excited to officially have you on board for "${inv.campaign}".\n\nQuick recap so we're all on the same page:\n  • Deliverables: ${inv.deliverables}\n  • Post by: ${inv.deadline}\n  • Agreed fee: ${fee}\n\nOur team will be in touch soon with everything you need. Thank you for being part of this!${SIGN}` }); };
  const decline = async (msg) => { inv.status = "DECLINED"; await out(deps, run, inv, { to: c.email, subject: `${tag(inv)} Re: ${inv.campaign}`, text: msg || `Hey ${first(c.name)},\n\nThank you so much for getting back to us. We completely understand, and we really appreciate you taking the time to reply.\n\nWe'll definitely keep you in mind for future campaigns, and we're cheering you on in the meantime!${SIGN}` }); };
  if (cl.intent === "STOP_EMAILING") { inv.status = "DECLINED"; inv.optOut = true; return; }
  if (cl.intent === "DECLINE") return decline();
  if (cl.intent === "OUT_OF_SCOPE") {
    inv.status = "ESCALATED"; inv.escalation = text.slice(0, 500);
    await out(deps, run, inv, { to: inv.manager, subject: `ESCALATION [${inv.id}]`, text: `Hi!\n\n${c.name} (${c.email}) replied about "${inv.campaign}" and asked for something that isn't covered in the brief, such as exclusivity or the right to reuse content in ads. That's your call, so we haven't agreed to it or turned it down.\n\nTheir reply:\n"${text}"\n\nFor reference, the fee on file is ${c.standard} and the approved maximum is ${c.max}.\n\nLet us know how you'd like to proceed and we'll take it from there.\n\nThanks,\nYour outreach assistant` });
    await out(deps, run, inv, { to: c.email, subject: `${tag(inv)} Re: ${inv.campaign}`, text: `Hey ${first(c.name)},\n\nThank you so much for your reply, and for being upfront about what matters to you. We've shared your request with our brand manager, who'll look at it properly and get back to you soon.\n\nWe're really keen to make this work!${SIGN}` });
    return;
  }
  if (cl.intent === "ACCEPT") return confirm(inv.offered);
  if (cl.intent === "COUNTER" && cl.amount > 0) {
    const amt = cl.amount;
    if (amt <= inv.offered) return confirm(Math.max(amt, c.standard));
    if (amt <= c.max) return confirm(amt);
    if (!inv.counteredMax) {
      inv.counteredMax = true; inv.offered = c.max;
      return void (await out(deps, run, inv, { to: c.email, subject: `${tag(inv)} Re: ${inv.campaign}`, text: `Hey ${first(c.name)},\n\nThank you for coming back to us, and for sharing your rate. We really value your work. We've stretched as far as we can on our side, and the best we can offer for "${inv.campaign}" is ${c.max}.\n\nWould you be happy to go ahead at that fee? We'd love to have you on this one.${SIGN}` }));
    }
    return decline(`Hey ${first(c.name)},\n\nThank you so much for talking it through with us. We really do admire your work. Unfortunately ${c.max} is the most we're able to offer for this campaign, so we'll have to pass on this one.\n\nWe'd love to work together in the future, and we'll keep you in mind for the next one!${SIGN}`);
  }
  // unclear
  if (!inv.clarified) { inv.clarified = true; return void (await out(deps, run, inv, { to: c.email, subject: `${tag(inv)} Re: ${inv.campaign}`, text: `Hey ${first(c.name)},\n\nThanks for your reply! We want to make sure we've understood you correctly. Are you able to do "${inv.campaign}" for ${inv.offered}? A quick yes or no is all we need.\n\nNo pressure at all, and feel free to tell us if something doesn't feel right.${SIGN}` })); }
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
    // Only look back as far as the oldest still-open invite, and never re-download mail already handled/ignored.
    const open = active.flatMap((r) => r.invites).filter((i) => !isFinal(i));
    const since = open.length ? Math.min(...open.map((i) => i.lastAt || now)) : now;
    const skip = { ...(state.ignored || {}), ...(state.processed || {}) };
    const msgs = await deps.mail.fetchUnread(since, skip);
    for (const m of msgs) {
      if (state.processed && state.processed[m.id]) continue;
      const t = (m.subject.match(/\[(INV-[^\]\s]+)\]/i) || [])[1];
      let hit = null;
      for (const run of active) for (const inv of run.invites) if (!isFinal(inv) && inv.creator.email.toLowerCase() === m.from && (t ? inv.id.toLowerCase() === t.toLowerCase() : true) && (!m.date || m.date >= (inv.lastAt || 0) - 5000)) hit = hit && hit.inv.lastAt > inv.lastAt ? hit : { run, inv };
      if (!hit) { state.ignored = state.ignored || {}; state.ignored[m.id] = now; continue; }
      await handleReply(deps, hit.run, hit.inv, m.text || "");
      state.processed = state.processed || {}; state.processed[m.id] = Date.now();
      await deps.mail.markRead(m.id);
      processed++;
    }
    for (const run of active) for (const inv of run.invites) {
      if (isFinal(inv) || !inv.lastAt || now - inv.lastAt < reminderAfter()) continue;
      if (inv.sendError && !inv.lastMessageId) { inv.status = "NO_RESPONSE"; continue; }
      if (!inv.reminded) { inv.reminded = true; await out(deps, run, inv, { to: inv.creator.email, subject: `${tag(inv)} Reminder: ${inv.campaign}`, text: `Hey ${first(inv.creator.name)}! 🌸\n\nJust a gentle nudge in case our last email got buried. We'd still love to work with you on "${inv.campaign}" at ${inv.offered}.\n\nWhenever you get a moment, let us know if it's something you'd like to do. A quick yes or no is perfect, and we're happy to answer any questions.${SIGN}` }); }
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
  } finally {
    // Re-read before saving so a run uploaded while this tick was working is never overwritten.
    const fresh = await deps.store.load();
    for (const run of active) fresh.runs[run.id] = run;
    fresh.processed = { ...(fresh.processed || {}), ...(state.processed || {}) };
    fresh.ignored = { ...(fresh.ignored || {}), ...(state.ignored || {}) };
    fresh.lockUntil = 0;
    await deps.store.save(fresh);
  }
  return { ok: true, processed, active_runs: active.filter((r) => !r.summarySent).length };
}

async function status(runId, deps = {}) {
  deps = { store: realStore, ...deps };
  const state = await deps.store.load();
  const runs = runId ? [state.runs[runId]].filter(Boolean) : Object.values(state.runs);
  return runs.map((r) => ({ run_id: r.id, complete: r.summarySent, created_at: r.createdAt, invites: r.invites.map((i) => ({ invite_id: i.id, status: i.status, fee: i.fee, creator: i.creator.name, email: i.creator.email, campaign: i.campaign, offered: i.offered, standard: i.creator.standard, max: i.creator.max, reminded: i.reminded, note: i.status === "PENDING" ? (i.counteredMax ? "Countered at max, awaiting reply" : i.clarified ? "Asked for clarification" : i.reminded ? "Reminder sent" : "Invite sent, awaiting reply") : i.optOut ? "Asked not to be emailed" : i.escalation ? "Needs manager decision" : "" })), emails: r.log }));
}
module.exports = { startRun, tick, status, handleReply };
