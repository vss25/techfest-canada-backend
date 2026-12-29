import express from "express";
import mongoose from "mongoose";
import User from "../models/User.js";
import Proposal from "../models/Proposal.js";
import Prospect from "../models/Prospect.js";
import JobLock from "../models/JobLock.js";
import Commitment from "../models/Commitment.js";
import AdminSetting from "../models/AdminSetting.js";
import { AdminAudit } from "../models/Admin.js";
import { requireAdmin, isManagement } from "../middleware/adminAuth.js";
import { sendFormSubmissionEmail } from "../services/emailService.js";
import { torontoDay } from "../services/commitments.js";
import {
  ASK_TYPES, CLOSE_STAGES, KINDS, LOG_KINDS, SOURCES, STAGES, VIAS, afterAction, cleanLog, cleanProposal, defaultFollowUp,
  followUpEmail, isAction, isOpenStage, nudgeDue, proposalCounts, proposalDTO, prospectKey, resetNudges, sortProposals, stageLabel,
  taskFor, waitingOnAfter,
} from "../services/proposals.js";

/* =========================================================
   Sales › Proposals (Dec 29 2026). Mounted at /api/console/proposals before the console router.
   Any staff account (requireAdmin). Every proposal sales has sent, with its stage, last action and
   next follow-up. Proposals go out from the salesperson's own mailbox, so this is kept by hand; no
   file is stored. Private: MongoDB only. `value` is read and written by management only.

     GET  /?status=open|closed|all&owner=<id>|mine&eventKey=
          → { items, counts, today, stages, kinds, vias, logKinds, people, me, canSeeValue, emailReminders }
     GET  /due → { items (open, follow-up overdue / today / this week / undated), counts }  (Today overview)
     POST / { organisation, contactName?, contactEmail?, contactRole?, title?, kind?, eventKey?, stage?, sentDay?,
              sentVia?, document?, value?, currency?, ownerId?, lastAction?, lastActionDay?, nextFollowUp?, nextStep?, notes? }
          → 201 { item }   An open proposal with no follow-up day gets one a week after it was sent.
     PATCH /:id  the same fields → { item }   (a stage change is logged; closing clears the follow-up)
     POST /:id/log { kind, text, day?, nextFollowUp?, nextStep? } → { item }
          "Log a follow-up": becomes the last action; a new next follow-up moves the task.
     DELETE /:id/log/:logId → { item }   (whoever wrote it, or management)
     DELETE /:id → { ok }   (whoever added it, or management; its open task is removed)
     POST /email-me → { sent, count }   the follow-up list, emailed to the person asking (a preview)
     PUT  /settings { emailReminders } (management) → { emailReminders }

   The next follow-up is a task in Today › My work (Commitment source "proposal", proposalId) owned
   by the proposal's owner, kept in step on every change. It never emails anyone when made. The
   morning task reminders include proposal tasks only once management turns on
   "proposals.emailReminders" (AdminSetting, default off). Audited (proposal_*; organisation only).

   Dec 30 2026, Sales › Prospects: each row is an ask (askType: proposal, deck, intro, pricing, MOU…)
   of a prospect (models/Prospect.js; routes/prospects.js). Adding or renaming an ask links it to its
   prospect by name, making the prospect when it's new. More fields on POST/PATCH: askType, source,
   checklist [{ id?, text, source?, done }], prospectId; ownerId "none" = nobody yet.
     POST /:id/close { stage: won|lost|not_pursuing|duplicate|not_ask, reason? } → { item }   stops the nudges
     POST /:id/reopen → { item }   back to the stage it was closed from
     POST /:id/snooze { until: "YYYY-MM-DD" | "" } → { item }   no nudges before then ("" = wake it now)
   Any action (logged, a stage change, close, reopen) resets the nudges and, unless a day is picked,
   moves the next follow-up to 2 days later. Nudges: every morning from 8 AM Toronto, on one server
   (JobLock "proposal-nudges"), every open ask with an owner whose follow-up is due is nudged, then
   again every 2 days (runNudges): a "nudge" log entry saying who it went to and where (My work and
   Today always; an email only while proposals.emailReminders is on). The morning task email leaves
   proposal tasks out; these nudges replace it.
========================================================= */

const router = express.Router();
export default router;

export const SETTING_KEY = "proposals.emailReminders";

/** Replaced in tests: where emails go. */
export const proposalDeps = {
  send: ({ to, subject, html, text }) => sendFormSubmissionEmail({ to, subject, html, text }),
};

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
  console.error("PROPOSALS ERROR:", err?.message || err);
  if (!res.headersSent) res.status(500).json({ error: "Something went wrong. Try again." });
});
const who = (req) => String(req.user?.name || req.user?.email || "Staff").slice(0, 120);
const audit = (req, action, id, detail) =>
  AdminAudit.create({ adminId: req.user._id, adminName: req.user.name, action, targetType: "proposal",
                      targetId: String(id).slice(0, 120), detail: String(detail).slice(0, 500) }).catch(() => {});
const validId = (id) => mongoose.isValidObjectId(id);
const link = () => `${String(process.env.FRONTEND_URL || "https://www.thetechfestival.com").replace(/\/$/, "")}/admin/proposals`;
const realEmail = (e) => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(String(e || "")) && !/@ticket\.thetechfestival\.com$/i.test(e);

const staff = () => User.find({ role: "admin", banned: { $ne: true } }).select("name email staffRole role").lean();
async function ownerFor(id) {
  if (id === "none") return { ownerId: null, ownerName: "" };
  if (!validId(id)) return null;
  const u = await User.findOne({ _id: id, role: "admin" }).select("name email").lean();
  return u ? { ownerId: u._id, ownerName: u.name || u.email } : null;
}

export async function emailRemindersOn() {
  const row = await AdminSetting.findOne({ key: SETTING_KEY }).lean();
  return row?.value === true;
}

/** The prospect this ask belongs to, by id or by its organisation's name (made when new). Mutates p. */
export async function linkProspect(p, byName = "Proposals") {
  let pr = p.prospectId && validId(p.prospectId) ? await Prospect.findById(p.prospectId) : null;
  if (!pr) {
    const key = prospectKey(p.organisation) || String(p.organisation || "").toLowerCase().slice(0, 160);
    pr = await Prospect.findOne({ nameKey: key });
    if (!pr) {
      try { pr = await Prospect.create({ name: p.organisation, nameKey: key, createdByName: byName }); }
      catch (err) { if (err?.code === 11000) pr = await Prospect.findOne({ nameKey: key }); else throw err; }
    }
  }
  p.prospectId = pr._id;
  p.organisation = pr.name;
  const email = String(p.contactEmail || "").toLowerCase();
  const name = String(p.contactName || "").trim();
  if ((name || email) && !pr.people.some((x) => (email && x.email === email) || (name && x.name.toLowerCase() === name.toLowerCase()))) {
    pr.people.push({ name, email, role: p.contactRole || "" });
    await pr.save();
  }
  return pr;
}

/** Every ask not yet linked to a prospect (the proposals made before Dec 30 2026) gets one. Idempotent. */
export async function linkAllProspects() {
  const rows = await Proposal.find({ prospectId: null });
  for (const p of rows) {
    await linkProspect(p, p.createdByName || "Proposals");
    await Proposal.updateOne({ _id: p._id }, { $set: { prospectId: p.prospectId, organisation: p.organisation } });
  }
  return rows.length;
}

/** Keep the proposal's follow-up task in My work in step with it. Never emails. */
export async function syncTask(p, byName = "Proposals") {
  const want = taskFor(p);
  const task = p.taskId ? await Commitment.findById(p.taskId) : null;
  if (!want || !p.ownerId) {
    if (task && task.status === "open") {
      Object.assign(task, { status: "done", doneAt: new Date(), doneByName: byName });
      await task.save();
    }
    return;
  }
  if (task && task.status === "open") {
    Object.assign(task, want, { ownerId: p.ownerId, ownerName: p.ownerName });
    await task.save();
    return;
  }
  const made = await Commitment.create({ ...want, ownerId: p.ownerId, ownerName: p.ownerName, source: "proposal",
    proposalId: p._id, createdById: p.createdById || null, createdByName: byName });
  p.taskId = made._id;
  await Proposal.updateOne({ _id: p._id }, { $set: { taskId: made._id } });
}

router.use(requireAdmin);

export const listMeta = async (req) => {
  const people = await staff();
  return {
    stages: STAGES, kinds: KINDS, vias: VIAS, logKinds: LOG_KINDS, askTypes: ASK_TYPES, sources: SOURCES, closeStages: CLOSE_STAGES,
    me: String(req.user._id), isManagement: isManagement(req.user),
    canSeeValue: isManagement(req.user), emailReminders: await emailRemindersOn(),
    people: people.map((u) => ({ id: String(u._id), name: u.name || u.email })).sort((a, b) => a.name.localeCompare(b.name)),
  };
};

router.get("/", wrap(async (req, res) => {
  const today = torontoDay();
  const canSeeValue = isManagement(req.user);
  const q = {};
  const open = STAGES.filter((s) => s.open).map((s) => s.key);
  if (req.query.status === "closed") q.stage = { $nin: open };
  else if (req.query.status !== "all") q.stage = { $in: open };
  if (req.query.owner === "mine") q.ownerId = req.user._id;
  else if (req.query.owner === "none") q.ownerId = null;
  else if (validId(req.query.owner)) q.ownerId = req.query.owner;
  if (ASK_TYPES.some((t) => t.key === req.query.askType)) q.askType = req.query.askType;
  if (SOURCES.some((t) => t.key === req.query.source)) q.source = req.query.source;
  if (req.query.eventKey) q.eventKey = String(req.query.eventKey).toLowerCase().slice(0, 80);
  const [rows, all] = await Promise.all([
    Proposal.find(q).sort({ updatedAt: -1 }).limit(1000).lean(),
    Proposal.find({}).select("stage nextFollowUp snoozedUntil ownerId").lean(),
  ]);
  res.json({
    items: sortProposals(rows, today).map((p) => proposalDTO(p, { today, canSeeValue })),
    counts: proposalCounts(all, today), today, ...(await listMeta(req)),
  });
}));

router.get("/due", wrap(async (req, res) => {
  const today = torontoDay();
  const rows = await Proposal.find({ stage: { $in: STAGES.filter((s) => s.open).map((s) => s.key) } }).lean();
  const due = sortProposals(rows, today)
    .map((p) => proposalDTO(p, { today })).filter((p) => ["overdue", "today", "soon", "none"].includes(p.followUp));
  res.json({ items: due.slice(0, 50), counts: proposalCounts(rows, today), today });
}));

router.post("/", wrap(async (req, res) => {
  const today = torontoDay();
  const canSeeValue = isManagement(req.user);
  const { set, error } = cleanProposal(req.body || {}, { creating: true, canSeeValue });
  if (error) return res.status(400).json({ error });
  const owner = await ownerFor(set.ownerId || String(req.user._id));
  if (!owner) return res.status(400).json({ error: "Pick a staff member from the list." });
  if (set.contractId && !validId(set.contractId)) set.contractId = null;
  if (set.prospectId && !validId(set.prospectId)) return res.status(400).json({ error: "That prospect wasn't found." });
  if (set.prospectId && !(await Prospect.exists({ _id: set.prospectId }))) return res.status(400).json({ error: "That prospect wasn't found." });
  const p = new Proposal({ stage: "sent", ...set, ...owner, createdById: req.user._id, createdByName: who(req) });
  const notSentYet = ["requested", "draft"].includes(p.stage);
  if (!p.sentDay && !notSentYet) p.sentDay = today;
  const label = p.askType && p.askType !== "proposal" ? (ASK_TYPES.find((t) => t.key === p.askType)?.label || "Proposal") : "Proposal";
  if (p.sentDay && !notSentYet) p.log.push({ day: p.sentDay, kind: "sent", text: `${label} sent${p.title ? `: ${p.title}` : ""}`, byName: who(req) });
  if (p.lastAction) p.log.push({ day: p.lastActionDay || today, kind: "note", text: p.lastAction, byName: who(req) });
  else if (p.sentDay && !notSentYet) { p.lastAction = `${label} sent`; p.lastActionDay = p.sentDay; }
  else { p.lastAction = `Asked for ${p.askType === "intro" ? "an intro" : `a ${label.toLowerCase()}`}`; p.lastActionDay = today; }
  if (!p.waitingOn) p.waitingOn = notSentYet ? "us" : "them";
  p.nextFollowUp = defaultFollowUp(p, today);
  await linkProspect(p, who(req));
  await p.save();
  await syncTask(p, who(req));
  audit(req, "proposal_add", p._id, `${p.organisation} (${stageLabel(p.stage)})`);
  res.status(201).json({ item: proposalDTO(p.toObject(), { today, canSeeValue }) });
}));

router.put("/settings", wrap(async (req, res) => {
  if (!isManagement(req.user)) return res.status(403).json({ error: "Management only" });
  const on = req.body?.emailReminders === true;
  await AdminSetting.findOneAndUpdate({ key: SETTING_KEY },
    { key: SETTING_KEY, module: "proposals", value: on, valueType: "boolean", updatedBy: who(req) }, { upsert: true });
  audit(req, "proposal_settings", "proposals", `email reminders ${on ? "on" : "off"}`);
  res.json({ emailReminders: on });
}));

router.post("/email-me", wrap(async (req, res) => {
  const today = torontoDay();
  if (!realEmail(req.user.email)) return res.status(400).json({ error: "Your account has no email address to send to." });
  const mine = req.body?.all === true ? {} : { ownerId: req.user._id };
  const rows = await Proposal.find({ ...mine, stage: { $in: STAGES.filter((s) => s.open && s.key !== "draft").map((s) => s.key) } }).lean();
  const mail = followUpEmail(req.user.name, sortProposals(rows, today), link(), today);
  await proposalDeps.send({ to: [req.user.email], subject: mail.subject, html: mail.html, text: mail.text });
  res.json({ sent: true, count: mail.count, to: req.user.email });
}));

const findOne = (id) => (validId(id) ? Proposal.findById(id) : Promise.resolve(null));

router.patch("/:id", wrap(async (req, res) => {
  const today = torontoDay();
  const canSeeValue = isManagement(req.user);
  const p = await findOne(req.params.id);
  if (!p) return res.status(404).json({ error: "Not found" });
  const { set, error } = cleanProposal(req.body || {}, { canSeeValue });
  if (error) return res.status(400).json({ error });
  if ("ownerId" in set) {
    const owner = await ownerFor(set.ownerId);
    if (!owner) return res.status(400).json({ error: "Pick a staff member from the list." });
    Object.assign(set, owner);
  }
  if ("contractId" in set && set.contractId && !validId(set.contractId)) set.contractId = null;
  if ("prospectId" in set && set.prospectId && !(validId(set.prospectId) && await Prospect.exists({ _id: set.prospectId }))) {
    return res.status(400).json({ error: "That prospect wasn't found." });
  }
  const before = p.stage;
  const renamed = "organisation" in set && set.organisation !== p.organisation && !("prospectId" in set);
  Object.assign(p, set);
  if ("stage" in set && set.stage !== before) moveStage(p, before, set.stage, set.closedReason, who(req), today, "nextFollowUp" in set);
  if (!isOpenStage(p.stage)) p.nextFollowUp = "";
  else if (!p.nextFollowUp) p.nextFollowUp = defaultFollowUp(p, today);
  if (renamed) p.prospectId = null;            // a new name is a different company: find or make that prospect
  if (renamed || "prospectId" in set || "contactName" in set || "contactEmail" in set) await linkProspect(p, who(req));
  await p.save();
  await syncTask(p, who(req));
  audit(req, "proposal_edit", p._id, `${p.organisation} (${Object.keys(set).filter((k) => k !== "value").join(", ")})`);
  res.json({ item: proposalDTO(p.toObject(), { today, canSeeValue }) });
}));

/** A stage change, logged; it's someone acting, so the nudges start again. Mutates p. */
function moveStage(p, from, to, reason, byName, today, keepFollowUp = false) {
  p.stage = to;
  p.log.push({ day: today, kind: "stage", text: `${stageLabel(from)} → ${stageLabel(to)}${reason ? `: ${reason}` : ""}`, byName });
  p.lastAction = `Moved to ${stageLabel(to)}`; p.lastActionDay = today;
  resetNudges(p);
  if (!isOpenStage(to)) {
    if (isOpenStage(from)) p.reopenStage = from;
    p.nextFollowUp = "";
    p.waitingOn = "";
  } else if (!keepFollowUp) {
    p.nextFollowUp = afterAction(today, today);
    if (to === "requested" || to === "draft") p.waitingOn = "us";
    else if (to === "sent" || to === "agreement") p.waitingOn = "them";
  }
}

router.post("/:id/close", wrap(async (req, res) => {
  const today = torontoDay();
  const p = await findOne(req.params.id);
  if (!p) return res.status(404).json({ error: "Not found" });
  const to = String(req.body?.stage || "");
  if (!CLOSE_STAGES.some((s) => s.key === to)) return res.status(400).json({ error: "Pick why it's closed: won, lost, not pursuing, duplicate or not an ask." });
  const reason = String(req.body?.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  const before = p.stage;
  if (before === to) return res.json({ item: proposalDTO(p.toObject(), { today, canSeeValue: isManagement(req.user) }) });
  p.stage = to;
  p.closedReason = reason;
  moveStage(p, before, to, reason, who(req), today);
  await p.save();
  await syncTask(p, who(req));
  audit(req, "proposal_close", p._id, `${p.organisation} (${stageLabel(to)})`);
  res.json({ item: proposalDTO(p.toObject(), { today, canSeeValue: isManagement(req.user) }) });
}));

router.post("/:id/reopen", wrap(async (req, res) => {
  const today = torontoDay();
  const p = await findOne(req.params.id);
  if (!p) return res.status(404).json({ error: "Not found" });
  if (isOpenStage(p.stage)) return res.status(400).json({ error: "It's already open." });
  const before = p.stage;
  const to = isOpenStage(p.reopenStage) && p.reopenStage ? p.reopenStage : "discussing";
  p.stage = to;
  p.closedReason = "";
  moveStage(p, before, to, "", who(req), today);
  await p.save();
  await syncTask(p, who(req));
  audit(req, "proposal_reopen", p._id, `${p.organisation} (${stageLabel(to)})`);
  res.json({ item: proposalDTO(p.toObject(), { today, canSeeValue: isManagement(req.user) }) });
}));

router.post("/:id/snooze", wrap(async (req, res) => {
  const today = torontoDay();
  const p = await findOne(req.params.id);
  if (!p) return res.status(404).json({ error: "Not found" });
  if (!isOpenStage(p.stage)) return res.status(400).json({ error: "It's closed, so there's nothing to snooze." });
  const until = String(req.body?.until ?? "").trim();
  if (until && (!/^\d{4}-\d{2}-\d{2}$/.test(until) || until <= today)) return res.status(400).json({ error: "Snooze until a day after today." });
  if (until) {
    p.snoozedUntil = until;
    p.nextFollowUp = until;
    p.lastNudgeDay = ""; p.nudgeCount = 0;
    p.log.push({ day: today, kind: "snooze", text: `Snoozed until ${until}`, byName: who(req) });
  } else {
    p.snoozedUntil = "";
    if (!p.nextFollowUp || p.nextFollowUp > today) p.nextFollowUp = today;
    p.log.push({ day: today, kind: "snooze", text: "Woken up", byName: who(req) });
  }
  await p.save();
  await syncTask(p, who(req));
  audit(req, "proposal_snooze", p._id, `${p.organisation} (${until || "woken"})`);
  res.json({ item: proposalDTO(p.toObject(), { today, canSeeValue: isManagement(req.user) }) });
}));

router.post("/:id/log", wrap(async (req, res) => {
  const today = torontoDay();
  const p = await findOne(req.params.id);
  if (!p) return res.status(404).json({ error: "Not found" });
  const { entry, error } = cleanLog(req.body || {}, today);
  if (error) return res.status(400).json({ error });
  const { set, error: e2 } = cleanProposal({
    ...("nextFollowUp" in (req.body || {}) ? { nextFollowUp: req.body.nextFollowUp } : {}),
    ...("nextStep" in (req.body || {}) ? { nextStep: req.body.nextStep } : {}),
  });
  if (e2) return res.status(400).json({ error: e2 });
  if (set.nextFollowUp && set.nextFollowUp < today) return res.status(400).json({ error: "The next follow-up should be today or later." });
  p.log.push({ ...entry, byName: who(req) });
  const latest = !p.lastActionDay || entry.day >= p.lastActionDay;
  if (latest) { p.lastAction = entry.text; p.lastActionDay = entry.day; }
  if (isAction(entry.kind) && latest) {
    // Someone acted: the nudges start again, and the next follow-up is 2 days on unless one was picked.
    resetNudges(p);
    p.waitingOn = waitingOnAfter(entry.kind, p.waitingOn);
    if (entry.kind === "reply" && ["sent", "agreement"].includes(p.stage)) {
      moveStage(p, p.stage, "discussing", "", who(req), today, true);
      p.lastAction = entry.text; p.lastActionDay = entry.day;
      p.waitingOn = "us";
    }
    if (isOpenStage(p.stage) && !("nextFollowUp" in set && set.nextFollowUp)) p.nextFollowUp = afterAction(entry.day, today);
  }
  Object.assign(p, set);
  if (isOpenStage(p.stage) && !p.nextFollowUp) p.nextFollowUp = defaultFollowUp(p, today);
  await p.save();
  await syncTask(p, who(req));
  audit(req, "proposal_log", p._id, `${p.organisation}: ${entry.kind}`);
  res.json({ item: proposalDTO(p.toObject(), { today, canSeeValue: isManagement(req.user) }) });
}));

router.delete("/:id/log/:logId", wrap(async (req, res) => {
  const p = await findOne(req.params.id);
  if (!p) return res.status(404).json({ error: "Not found" });
  const entry = p.log.id(req.params.logId);
  if (!entry) return res.status(404).json({ error: "Not found" });
  if (entry.byName !== who(req) && !isManagement(req.user)) return res.status(403).json({ error: "Only the person who wrote it, or a manager, can remove it." });
  entry.deleteOne();
  await p.save();
  audit(req, "proposal_log_delete", p._id, p.organisation);
  res.json({ item: proposalDTO(p.toObject(), { canSeeValue: isManagement(req.user) }) });
}));

router.delete("/:id", wrap(async (req, res) => {
  const p = await findOne(req.params.id);
  if (!p) return res.status(404).json({ error: "Not found" });
  if (String(p.createdById || "") !== String(req.user._id) && !isManagement(req.user)) {
    return res.status(403).json({ error: "Only the person who added it, or a manager, can delete it. You can mark it lost instead." });
  }
  if (p.taskId) await Commitment.deleteOne({ _id: p.taskId, status: "open", source: "proposal" });
  await Proposal.deleteOne({ _id: p._id });
  audit(req, "proposal_delete", p._id, p.organisation);
  res.json({ ok: true });
}));


/* ---------------- Nudges: every 2 days once an ask is due, until it's closed or snoozed ---------------- */

const NUDGE_JOB = "proposal-nudges";
const INSTANCE = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const torontoHour = (now) => Number(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", hour: "2-digit", hour12: false }).format(now)) % 24;
const nextDayUtc = (today) => {
  const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1);
  return new Date(`${d.toISOString().slice(0, 10)}T11:00:00Z`); // before 8 AM Toronto tomorrow, summer or winter
};

/**
 * Today's nudges → { asks, people, emailed }. Each ask whose owner is due a nudge (services nudgeDue)
 * gets a "nudge" log entry naming who it went to and where. It shows in their My work (the task is
 * already due) and on Today; an email goes only while proposals.emailReminders is on, one per person.
 * Exported for tests.
 */
export async function runNudges({ today = torontoDay() } = {}) {
  const open = STAGES.filter((s) => s.open).map((s) => s.key);
  const rows = await Proposal.find({ stage: { $in: open }, ownerId: { $ne: null }, nextFollowUp: { $ne: "", $lte: today } });
  const due = rows.filter((p) => nudgeDue(p, today));
  if (!due.length) return { asks: 0, people: 0, emailed: 0 };
  const emailOn = await emailRemindersOn();
  const channels = emailOn ? ["my_work", "today", "email"] : ["my_work", "today"];
  const owners = await User.find({ _id: { $in: [...new Set(due.map((p) => String(p.ownerId)))] }, role: "admin", banned: { $ne: true } })
    .select("name email").lean();
  const byId = new Map(owners.map((u) => [String(u._id), u]));
  const byOwner = new Map();
  for (const p of due) {
    const u = byId.get(String(p.ownerId));
    if (!u) continue;
    const name = u.name || u.email;
    p.log.push({ day: today, kind: "nudge", text: `Nudged ${name}: ${p.nextStep || "follow up"}`, byName: "Proposals", toId: u._id, toName: name, channels });
    p.lastNudgeDay = today;
    p.nudgeCount = (p.nudgeCount || 0) + 1;
    await p.save();
    if (!byOwner.has(String(u._id))) byOwner.set(String(u._id), []);
    byOwner.get(String(u._id)).push(p.toObject());
  }
  let emailed = 0;
  if (emailOn) {
    for (const [id, list] of byOwner) {
      const u = byId.get(id);
      if (!realEmail(u.email)) continue;
      const mail = followUpEmail(u.name, sortProposals(list, today), link(), today);
      try { await proposalDeps.send({ to: [u.email], subject: mail.subject, html: mail.html, text: mail.text }); emailed++; }
      catch (err) { console.error("PROPOSAL NUDGE EMAIL ERROR:", err?.message || err); }
    }
  }
  return { asks: [...byOwner.values()].reduce((n, l) => n + l.length, 0), people: byOwner.size, emailed };
}

/** Once a day from 8 AM Toronto, on one server (the lock is held until the next morning). */
export async function runNudgeTick({ now = new Date() } = {}) {
  if (torontoHour(now) < 8) return null;
  const today = torontoDay(now);
  try {
    const r = await JobLock.findOneAndUpdate(
      { _id: NUDGE_JOB, until: { $lte: now } },
      { $set: { until: nextDayUtc(today), owner: INSTANCE } },
      { upsert: true, returnDocument: "after", projection: { owner: 1 } },
    ).lean();
    if (r?.owner !== INSTANCE) return null;
  } catch (err) {
    if (err?.code === 11000) return null;
    throw err;
  }
  await linkAllProspects().catch((err) => console.error("PROSPECT LINK ERROR:", err?.message || err));
  const out = await runNudges({ today });
  console.log(`PROPOSAL NUDGES: ${out.asks} asks, ${out.people} people, ${out.emailed} emailed`);
  return out;
}

export function startProposalNudges({ everyMs = 10 * 60 * 1000 } = {}) {
  const tick = () => { runNudgeTick().catch((err) => console.error("PROPOSAL NUDGES ERROR:", err?.message || err)); };
  const t = setInterval(tick, everyMs);
  t.unref?.();
  tick();
  return t;
}
