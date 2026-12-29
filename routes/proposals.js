import express from "express";
import mongoose from "mongoose";
import User from "../models/User.js";
import Proposal from "../models/Proposal.js";
import Commitment from "../models/Commitment.js";
import AdminSetting from "../models/AdminSetting.js";
import { AdminAudit } from "../models/Admin.js";
import { requireAdmin, isManagement } from "../middleware/adminAuth.js";
import { sendFormSubmissionEmail } from "../services/emailService.js";
import { torontoDay } from "../services/commitments.js";
import {
  KINDS, LOG_KINDS, STAGES, VIAS, cleanLog, cleanProposal, defaultFollowUp, followUpEmail, isOpenStage, proposalCounts,
  proposalDTO, sortProposals, stageLabel, taskFor,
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
  if (!validId(id)) return null;
  const u = await User.findOne({ _id: id, role: "admin" }).select("name email").lean();
  return u ? { ownerId: u._id, ownerName: u.name || u.email } : null;
}

export async function emailRemindersOn() {
  const row = await AdminSetting.findOne({ key: SETTING_KEY }).lean();
  return row?.value === true;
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

const listMeta = async (req) => {
  const people = await staff();
  return {
    stages: STAGES, kinds: KINDS, vias: VIAS, logKinds: LOG_KINDS, me: String(req.user._id),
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
  else if (validId(req.query.owner)) q.ownerId = req.query.owner;
  if (req.query.eventKey) q.eventKey = String(req.query.eventKey).toLowerCase().slice(0, 80);
  const [rows, all] = await Promise.all([
    Proposal.find(q).sort({ updatedAt: -1 }).limit(1000).lean(),
    Proposal.find({}).select("stage nextFollowUp").lean(),
  ]);
  res.json({
    items: sortProposals(rows, today).map((p) => proposalDTO(p, { today, canSeeValue })),
    counts: proposalCounts(all, today), today, ...(await listMeta(req)),
  });
}));

router.get("/due", wrap(async (req, res) => {
  const today = torontoDay();
  const rows = await Proposal.find({ stage: { $in: STAGES.filter((s) => s.open).map((s) => s.key) } }).lean();
  const due = sortProposals(rows, today).filter((p) => p.stage !== "draft")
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
  const p = new Proposal({ stage: "sent", ...set, ...owner, createdById: req.user._id, createdByName: who(req) });
  if (!p.sentDay && p.stage !== "draft") p.sentDay = today;
  p.nextFollowUp = defaultFollowUp(p, today);
  if (p.sentDay && p.stage !== "draft") p.log.push({ day: p.sentDay, kind: "sent", text: `Proposal sent${p.title ? `: ${p.title}` : ""}`, byName: who(req) });
  if (p.lastAction) p.log.push({ day: p.lastActionDay || today, kind: "note", text: p.lastAction, byName: who(req) });
  else if (p.sentDay) { p.lastAction = "Proposal sent"; p.lastActionDay = p.sentDay; }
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
  const before = p.stage;
  Object.assign(p, set);
  if ("stage" in set && set.stage !== before) {
    p.log.push({ day: today, kind: "stage", text: `${stageLabel(before)} → ${stageLabel(set.stage)}${set.closedReason ? `: ${set.closedReason}` : ""}`, byName: who(req) });
    p.lastAction = `Moved to ${stageLabel(set.stage)}`; p.lastActionDay = today;
  }
  if (!isOpenStage(p.stage)) p.nextFollowUp = "";
  else if (!p.nextFollowUp && p.stage !== "on_hold") p.nextFollowUp = defaultFollowUp(p, today);
  await p.save();
  await syncTask(p, who(req));
  audit(req, "proposal_edit", p._id, `${p.organisation} (${Object.keys(set).filter((k) => k !== "value").join(", ")})`);
  res.json({ item: proposalDTO(p.toObject(), { today, canSeeValue }) });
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
  if (!p.lastActionDay || entry.day >= p.lastActionDay) { p.lastAction = entry.text; p.lastActionDay = entry.day; }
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
