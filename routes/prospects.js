import express from "express";
import mongoose from "mongoose";
import User from "../models/User.js";
import Proposal from "../models/Proposal.js";
import Prospect from "../models/Prospect.js";
import { AdminAudit } from "../models/Admin.js";
import { requireAdmin, isManagement } from "../middleware/adminAuth.js";
import { torontoDay } from "../services/commitments.js";
import { STAGES, proposalCounts, proposalDTO, prospectDTO, prospectKey, sortProposals } from "../services/proposals.js";
import { linkAllProspects, listMeta } from "./proposals.js";

/* =========================================================
   Sales › Prospects (Dec 30 2026). Mounted at /api/console/prospects before the console router.
   One row per company the team talks to, with every ask it made (routes/proposals.js has the asks:
   add, log, close, reopen, snooze). Answers, in one place: who the prospect is, what they asked for,
   who has to do it, what it should include, whether it was sent, and whether we've chased them.
   Who sees what: management (and super admins) see every prospect and every ask; other staff see the
   prospects they have an ask in, or look after, and only their own asks. Values: management only.

     GET  /?status=open|closed|all&owner=<id>|mine|none&stage=&askType=&source=&eventKey=&q=
          → { items: [prospect + asks], counts, today, …listMeta }
     GET  /nudges?person=<id>&from=&to=  (management) → { items: [{ day, toName, channels, askId, prospect, askType, text }] }
     POST / { name, domains?, aliases?, people?, notes?, relationshipOwnerId? } → 201 { item }
     PATCH /:id  the same fields → { item }   (a new name is copied onto its asks)
     DELETE /:id → { ok }   (management; only when it has no asks)
   Private: MongoDB only. Audited (prospect_*; names only).
========================================================= */

const router = express.Router();
export default router;

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
  console.error("PROSPECTS ERROR:", err?.message || err);
  if (!res.headersSent) res.status(500).json({ error: "Something went wrong. Try again." });
});
const who = (req) => String(req.user?.name || req.user?.email || "Staff").slice(0, 120);
const audit = (req, action, id, detail) =>
  AdminAudit.create({ adminId: req.user._id, adminName: req.user.name, action, targetType: "prospect",
                      targetId: String(id).slice(0, 120), detail: String(detail).slice(0, 500) }).catch(() => {});
const validId = (id) => mongoose.isValidObjectId(id);
const str = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""));

/** The fields a request may set on a prospect → { set, error }. */
function cleanProspect(body = {}, { creating = false } = {}) {
  const set = {};
  if (creating || "name" in body) {
    set.name = str(body.name, 160);
    if (!set.name) return { set, error: "What's the company called?" };
    set.nameKey = prospectKey(set.name) || set.name.toLowerCase();
  }
  if ("domains" in body) {
    const list = (Array.isArray(body.domains) ? body.domains : String(body.domains || "").split(/[,\s]+/))
      .map((d) => str(d, 120).toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/^.*@/, "").replace(/\/.*$/, ""))
      .filter((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d));
    set.domains = [...new Set(list)].slice(0, 10);
  }
  if ("aliases" in body) set.aliases = [...new Set((Array.isArray(body.aliases) ? body.aliases : String(body.aliases || "").split(","))
    .map((a) => str(a, 160)).filter(Boolean))].slice(0, 10);
  if ("people" in body) {
    if (!Array.isArray(body.people)) return { set, error: "People is a list." };
    set.people = body.people.slice(0, 30).map((x) => ({
      ...(x?.id && /^[a-f0-9]{24}$/.test(String(x.id)) ? { _id: String(x.id) } : {}),
      name: str(x?.name, 160), role: str(x?.role, 160), email: str(x?.email, 200).toLowerCase(), linkedin: str(x?.linkedin, 300),
    })).filter((x) => x.name || x.email);
    if (set.people.some((x) => x.email && !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(x.email))) return { set, error: "One of the emails doesn't look right." };
  }
  if ("notes" in body) set.notes = String(body.notes ?? "").replace(/\r/g, "").trim().slice(0, 4000);
  if ("relationshipOwnerId" in body) set.relationshipOwnerId = str(body.relationshipOwnerId, 24);
  return { set, error: null };
}

async function relationshipOwner(id) {
  if (!id) return { relationshipOwnerId: null, relationshipOwnerName: "" };
  if (!validId(id)) return null;
  const u = await User.findOne({ _id: id, role: "admin" }).select("name email").lean();
  return u ? { relationshipOwnerId: u._id, relationshipOwnerName: u.name || u.email } : null;
}

router.use(requireAdmin);

router.get("/", wrap(async (req, res) => {
  await linkAllProspects();
  const today = torontoDay();
  const mgmt = isManagement(req.user);
  const me = String(req.user._id);
  const q = {};
  const open = STAGES.filter((s) => s.open).map((s) => s.key);
  if (req.query.status === "closed") q.stage = { $nin: open };
  else if (req.query.status !== "all") q.stage = { $in: open };
  if (STAGES.some((s) => s.key === req.query.stage)) q.stage = req.query.stage;
  if (req.query.owner === "mine") q.ownerId = req.user._id;
  else if (req.query.owner === "none") q.ownerId = null;
  else if (validId(req.query.owner)) q.ownerId = req.query.owner;
  if (req.query.askType) q.askType = String(req.query.askType).slice(0, 20);
  if (req.query.source) q.source = String(req.query.source).slice(0, 20);
  if (req.query.eventKey) q.eventKey = String(req.query.eventKey).toLowerCase().slice(0, 80);
  if (!mgmt) q.ownerId = req.user._id;           // staff: only their own asks
  const askFilter = ["owner", "stage", "askType", "source", "eventKey"].some((k) => req.query[k]) || req.query.status === "closed";
  const [asks, prospects, all] = await Promise.all([
    Proposal.find(q).lean(),
    Prospect.find(mgmt ? {} : { $or: [{ relationshipOwnerId: req.user._id }] }).lean(),
    Proposal.find(mgmt ? {} : { ownerId: req.user._id }).select("stage nextFollowUp snoozedUntil ownerId").lean(),
  ]);
  const byProspect = new Map();
  for (const a of sortProposals(asks, today)) {
    const k = String(a.prospectId || "");
    if (!byProspect.has(k)) byProspect.set(k, []);
    byProspect.get(k).push(proposalDTO(a, { today, canSeeValue: mgmt }));
  }
  const needle = str(req.query.q, 120).toLowerCase();
  const known = new Map(prospects.map((p) => [String(p._id), p]));
  const missing = [...byProspect.keys()].filter((k) => k && !known.has(k));
  if (missing.length) for (const p of await Prospect.find({ _id: { $in: missing } }).lean()) known.set(String(p._id), p);
  let items = [...known.values()]
    .filter((p) => byProspect.has(String(p._id)) || (!askFilter && (mgmt || String(p.relationshipOwnerId || "") === me)))
    .map((p) => prospectDTO(p, byProspect.get(String(p._id)) || []));
  if (needle) {
    items = items.filter((p) => [p.name, ...p.aliases, ...p.domains, ...p.people.flatMap((x) => [x.name, x.email]),
      ...p.asks.flatMap((a) => [a.title, a.contactName, a.ownerName])].join(" ").toLowerCase().includes(needle));
  }
  // Most urgent first: the soonest follow-up, then those with none, then by name.
  items.sort((a, b) => String(a.nextFollowUp || "9999").localeCompare(String(b.nextFollowUp || "9999")) || a.name.localeCompare(b.name));
  res.json({ items, counts: { ...proposalCounts(all, today), prospects: items.length }, today, ...(await listMeta(req)) });
}));

router.get("/nudges", wrap(async (req, res) => {
  if (!isManagement(req.user)) return res.status(403).json({ error: "Management only" });
  const match = { "log.kind": "nudge" };
  if (validId(req.query.person)) match["log.toId"] = new mongoose.Types.ObjectId(String(req.query.person));
  if (isDay(req.query.from)) match["log.day"] = { ...(match["log.day"] || {}), $gte: req.query.from };
  if (isDay(req.query.to)) match["log.day"] = { ...(match["log.day"] || {}), $lte: req.query.to };
  const rows = await Proposal.aggregate([
    { $match: { "log.kind": "nudge" } },
    { $unwind: "$log" },
    { $match: match },
    { $sort: { "log.day": -1, "log.at": -1 } },
    { $limit: 500 },
    { $project: { organisation: 1, askType: 1, title: 1, stage: 1, prospectId: 1, log: 1 } },
  ]);
  res.json({ items: rows.map((r) => ({
    id: String(r.log._id), day: r.log.day, at: r.log.at, toName: r.log.toName || "", toId: r.log.toId ? String(r.log.toId) : "",
    channels: r.log.channels || [], text: r.log.text, askId: String(r._id), prospectId: r.prospectId ? String(r.prospectId) : "",
    prospect: r.organisation, askType: r.askType || "proposal", title: r.title || "", stage: r.stage,
  })) });
}));

router.post("/", wrap(async (req, res) => {
  const { set, error } = cleanProspect(req.body || {}, { creating: true });
  if (error) return res.status(400).json({ error });
  if ("relationshipOwnerId" in set) {
    const o = await relationshipOwner(set.relationshipOwnerId);
    if (!o) return res.status(400).json({ error: "Pick a staff member from the list." });
    Object.assign(set, o);
  }
  if (await Prospect.exists({ nameKey: set.nameKey })) return res.status(409).json({ error: "That company is already a prospect." });
  const p = await Prospect.create({ ...set, createdByName: who(req) });
  audit(req, "prospect_add", p._id, p.name);
  res.status(201).json({ item: prospectDTO(p.toObject(), []) });
}));

router.patch("/:id", wrap(async (req, res) => {
  const today = torontoDay();
  const mgmt = isManagement(req.user);
  const p = validId(req.params.id) ? await Prospect.findById(req.params.id) : null;
  if (!p) return res.status(404).json({ error: "Not found" });
  if (!mgmt && String(p.relationshipOwnerId || "") !== String(req.user._id)
      && !(await Proposal.exists({ prospectId: p._id, ownerId: req.user._id }))) return res.status(404).json({ error: "Not found" });
  const { set, error } = cleanProspect(req.body || {});
  if (error) return res.status(400).json({ error });
  if ("relationshipOwnerId" in set) {
    const o = await relationshipOwner(set.relationshipOwnerId);
    if (!o) return res.status(400).json({ error: "Pick a staff member from the list." });
    Object.assign(set, o);
  }
  if (set.nameKey && set.nameKey !== p.nameKey && await Prospect.exists({ nameKey: set.nameKey, _id: { $ne: p._id } })) {
    return res.status(409).json({ error: "Another prospect already has that name." });
  }
  Object.assign(p, set);
  await p.save();
  if (set.name) await Proposal.updateMany({ prospectId: p._id }, { $set: { organisation: p.name } });
  const asks = await Proposal.find(mgmt ? { prospectId: p._id } : { prospectId: p._id, ownerId: req.user._id }).lean();
  audit(req, "prospect_edit", p._id, `${p.name} (${Object.keys(set).join(", ")})`);
  res.json({ item: prospectDTO(p.toObject(), sortProposals(asks, today).map((a) => proposalDTO(a, { today, canSeeValue: mgmt }))) });
}));

router.delete("/:id", wrap(async (req, res) => {
  if (!isManagement(req.user)) return res.status(403).json({ error: "Management only" });
  const p = validId(req.params.id) ? await Prospect.findById(req.params.id) : null;
  if (!p) return res.status(404).json({ error: "Not found" });
  if (await Proposal.exists({ prospectId: p._id })) return res.status(400).json({ error: "It still has asks. Close or delete them first." });
  await Prospect.deleteOne({ _id: p._id });
  audit(req, "prospect_delete", p._id, p.name);
  res.json({ ok: true });
}));
