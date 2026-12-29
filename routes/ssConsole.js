import express from "express";
import multer from "multer";
import mongoose from "mongoose";
import { requireSS, ssAtLeast, ssNeeds, SS_ROLE_FORBIDDEN_CODE } from "../middleware/ssAuth.js";
import { AdminAudit } from "../models/Admin.js";
import User from "../models/User.js";
import Startup from "../models/Startup.js";
import FundingRound from "../models/FundingRound.js";
import Interview from "../models/Interview.js";
import PlacementType from "../models/PlacementType.js";
import Placement from "../models/Placement.js";
import Taxonomy from "../models/Taxonomy.js";
import Lead from "../models/Lead.js";
import FormSubmission from "../models/FormSubmission.js";
import SsSubscriber from "../models/SsSubscriber.js";
import SsCmsChange from "../models/SsCmsChange.js";
import { SS_BRAND, cleanSsRole, ssRoleOfBrandUser, BRAND_ROLE } from "../services/brandAccess.js";
import { TAXONOMY_KEY, cleanTaxonomyPatch, loadTaxonomy } from "../services/ssTaxonomy.js";
import { PLACEMENT_TYPE_SEED, cleanPlacement, cleanPlacementType, isLive, placementAdmin, placementProblem, placementTypeView } from "../services/ssPlacements.js";
import { SS_FEATURE_FORM, cleanLeadPatch, cleanRound, cleanStartupInput, cleanSubmissionStatus, leadView, nameKeyOf, planImport, slugify, submissionView } from "../services/ssStartups.js";
import { pageOf, pagesOf } from "../services/ssPublic.js";
import { checkQuotes } from "../services/ssQuotes.js";
import { markdownToPortableText } from "../services/portableText.js";
import { audioUrlOk, AUDIO_MAX_SECONDS, beginTranscription, interviewView, KEEP_DAYS, peekTranscript, signAudioUpload } from "../services/ssInterviews.js";
import { writeDraft } from "../services/ssWriter.js";
import { FUNDING_DESK_SECTION_ID, SS_SECTION_SEED, sectionIdOf, ssPatch } from "../services/ssCmsSchema.js";
import { ssMutate, ssQuery, ssCanWrite, SanityNotConfigured } from "../services/ssSanity.js";
import { createSsDraft } from "./cmsSs.js";
import { syncStoryPlacement } from "../services/ssPlacementSync.js";
import { buildInviteEmail, ssEmailDeps } from "../services/ssEmail.js";
import { hashResetToken, newResetToken, resetLinkFor } from "../services/passwordReset.js";

/* =========================================================
   /api/console/ss — StartupStory's admin (Dec 29 2026, docs/startupstory.md §6). Mounted in server.js before
   TTFC's console router. Every route: requireSS (middleware/ssAuth.js), writer < editor < admin; the routes that
   need more carry ssNeeds("editor" | "admin") (test/startupstory-access.test.js checks every one).
   Writers never receive dealSize, offering prices or placement revenue. Lists take q, page, limit and answer
   { items, total, page, pages }. Stories themselves are edited through /api/cms-ss (routes/cmsSs.js).
========================================================= */

const router = express.Router();
router.use(requireSS("writer"));
const editor = ssNeeds("editor");
const admin = ssNeeds("admin");

const isId = (v) => mongoose.isValidObjectId(String(v || "")) && /^[a-f0-9]{24}$/i.test(String(v));
const escRx = (v) => new RegExp(String(v).slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
const me = (req) => String(req.user._id);
const list = (res, items, total, page, limit) => res.json({ items, total, page, pages: pagesOf(total, limit) });
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
  if (err instanceof SanityNotConfigured || err?.code === "not_configured") return res.status(503).json({ error: err.message, code: "not_configured" });
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: err.message });
  if (err?.code === 11000) return res.status(409).json({ error: "That already exists (the address or key is taken)." });
  console.error("SS CONSOLE ERROR:", err?.name || "error", String(err?.message || "").slice(0, 200));
  res.status(500).json({ error: "Something went wrong. Try again." });
});
async function audit(req, action, targetType, id, detail = "") {
  await AdminAudit.create({ adminId: req.user._id, adminName: req.user.name, action: `ss_${action}`, targetType: `ss:${targetType}`,
    targetId: String(id || ""), detail: String(detail).slice(0, 500) }).catch(() => {});
}
const days = (n) => new Date(Date.now() - n * 86400000);

/** The placement types, seeded the first time (an upsert per seed key, so a type admins changed is never reset). */
let typesCache = { at: 0, rows: null };
async function placementTypes({ fresh = false } = {}) {
  if (!fresh && typesCache.rows && Date.now() - typesCache.at < 30000) return typesCache.rows;
  let rows = await PlacementType.find({}).lean();
  if (!rows.length) {
    await PlacementType.bulkWrite(PLACEMENT_TYPE_SEED.map((t) => ({ updateOne: { filter: { key: t.key }, update: { $setOnInsert: { ...t } }, upsert: true } })));
    rows = await PlacementType.find({}).lean();
  }
  typesCache = { at: Date.now(), rows };
  return rows;
}
const typeMap = async () => new Map((await placementTypes()).map((t) => [t.key, t]));

/* ---------- who, the overview, the 5x5 ---------- */

router.get("/me", (req, res) => {
  res.json({ role: req.ssRole, name: req.ssUser.name, email: req.ssUser.email, isTtfcStaff: req.ssUser.isTtfcStaff });
});

router.get("/overview", wrap(async (req, res) => {
  const writer = req.ssRole === "writer";
  const storiesPublished7d = await ssQuery(`count(*[_type == "story" && !(_id in path("drafts.**")) && dateTime(publishedAt) > dateTime($since)])`, { since: days(7).toISOString() }).catch(() => null);
  const [startupsNew7d, startupsClaimed, subscribers, submissionsNew] = await Promise.all([
    Startup.countDocuments({ createdAt: { $gte: days(7) } }),
    Startup.countDocuments({ claimedAt: { $ne: null } }),
    SsSubscriber.countDocuments({ list: "dailystory", subscribed: true }),
    FormSubmission.countDocuments({ form: SS_FEATURE_FORM, status: "new", spam: { $ne: true } }),
  ]);
  const out = { storiesPublished7d, startupsNew7d, startupsClaimed, subscribers, submissionsNew, leadsQualified: null, placementsEndingSoon: [] };
  if (!writer) {
    out.leadsQualified = await Lead.countDocuments({ brand: SS_BRAND, ssStage: { $in: ["proposal", "won"] } });
    const types = await typeMap();
    const soon = await Placement.find({ status: { $in: ["live", "scheduled"] }, endsAt: { $gte: new Date(), $lte: new Date(Date.now() + 14 * 86400000) } }).sort({ endsAt: 1 }).limit(20).lean();
    out.placementsEndingSoon = soon.map((p) => placementAdmin(p, types.get(p.typeKey)));
  }
  res.json(out);
}));

router.get("/taxonomy", wrap(async (req, res) => res.json(await loadTaxonomy(Taxonomy))));
router.put("/taxonomy", admin, wrap(async (req, res) => {
  const c = cleanTaxonomyPatch(req.body);
  if (!c.ok) return res.status(400).json({ error: c.error });
  await Taxonomy.updateOne({ key: TAXONOMY_KEY }, { $set: { ...c.value, updatedBy: req.user.name || "" }, $setOnInsert: { key: TAXONOMY_KEY } }, { upsert: true });
  await audit(req, "taxonomy_edit", "taxonomy", TAXONOMY_KEY, "labels");
  res.json(await loadTaxonomy(Taxonomy));
}));

/* Seed what a fresh StartupStory needs (admin): the placement types, the 5x5 and, in Sanity, the six sections and
   the two singletons (only those that don't exist yet; never overwrites). */
router.post("/seed", admin, wrap(async (req, res) => {
  await placementTypes({ fresh: true });
  await loadTaxonomy(Taxonomy);
  let sanity = "skipped: SS_SANITY_WRITE_TOKEN is not set";
  if (ssCanWrite()) {
    const docs = SS_SECTION_SEED.map((s) => ({ _id: sectionIdOf(s.slug), _type: "section", title: s.title, titleFr: s.titleFr, slug: { _type: "slug", current: s.slug } }));
    docs.push({ _id: "ssHome", _type: "ssHome" }, { _id: "ssSettings", _type: "ssSettings", title: "StartupStory", description: "Canadian startups, the stories behind them." });
    await ssMutate(docs.map((d) => ({ createIfNotExists: d })));
    sanity = `sections and singletons ensured (${docs.length})`;
  }
  await audit(req, "seed", "setup", "", sanity);
  res.json({ ok: true, placementTypes: (await placementTypes({ fresh: true })).length, sanity });
}));

/* ---------- Startups ---------- */

const startupView = (s) => ({ ...s, id: String(s._id), _id: undefined, __v: undefined });

router.get("/startups", wrap(async (req, res) => {
  const { page, limit, skip } = pageOf(req.query, { defLimit: 50, max: 200 });
  const f = {};
  if (["draft", "published", "hidden"].includes(req.query.status)) f.status = req.query.status;
  if (typeof req.query.q === "string" && req.query.q.trim()) { const rx = escRx(req.query.q.trim()); f.$or = [{ name: rx }, { city: rx }, { website: rx }, { slug: rx }]; }
  for (const k of ["pillar", "sector", "stage", "province", "source"]) if (typeof req.query[k] === "string" && /^[A-Za-z0-9-]{1,40}$/.test(req.query[k])) f[k] = req.query[k];
  const [rows, total] = await Promise.all([Startup.find(f).sort({ updatedAt: -1 }).skip(skip).limit(limit).lean(), Startup.countDocuments(f)]);
  list(res, rows.map(startupView), total, page, limit);
}));

/** Writers may create and edit, but publishing, hiding and verifying is an editor's call. */
function startupRights(req, value) {
  if (ssAtLeast(req, "editor")) return "";
  if (value.status !== undefined && value.status !== "draft") return "Publishing or hiding a startup needs an editor.";
  if (value.verified !== undefined) return "Verifying a startup needs an editor.";
  return "";
}

router.post("/startups", wrap(async (req, res) => {
  const c = cleanStartupInput(req.body, { creating: true });
  if (!c.ok) return res.status(400).json({ error: c.error });
  const no = startupRights(req, c.value);
  if (no) return res.status(403).json({ error: no, code: SS_ROLE_FORBIDDEN_CODE });
  if (await Startup.exists({ slug: c.value.slug })) return res.status(409).json({ error: "A startup already uses that address (slug)." });
  const doc = await Startup.create({ ...c.value, nameKey: c.value.nameKey || nameKeyOf(c.value.name), source: "manual", createdBy: req.user.name || me(req) });
  await audit(req, "startup_create", "startup", doc._id, doc.name);
  res.status(201).json(startupView(doc.toObject()));
}));

router.post("/startups/import", editor, multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } }).single("file"), wrap(async (req, res) => {
  const text = req.file?.buffer?.toString("utf8") ?? (typeof req.body?.csv === "string" ? req.body.csv : "");
  if (!text) return res.status(400).json({ error: "Send a CSV file (field \"file\")." });
  const existing = new Set((await Startup.find({}, { slug: 1 }).lean()).map((s) => s.slug));
  const plan = planImport(text, { existingSlugs: existing });
  if (plan.error) return res.status(400).json({ error: plan.error });
  const by = req.user.name || me(req);
  const saved = plan.docs.length ? await Startup.insertMany(plan.docs.map((d) => ({ ...d, createdBy: by })), { ordered: false }) : [];
  await audit(req, "startup_import", "startup", "", `${saved.length} imported, ${plan.skipped.length} skipped`);
  // Nobody is subscribed to anything by an import.
  res.status(201).json({ imported: saved.length, skipped: plan.skipped });
}));

router.get("/startups/:id", wrap(async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const s = await Startup.findById(req.params.id).lean();
  if (!s) return res.status(404).json({ error: "Not found" });
  const rounds = await FundingRound.find({ startupId: s._id }).sort({ announcedAt: -1 }).lean();
  res.json({ startup: startupView(s), rounds: rounds.map((r) => ({ ...r, id: String(r._id) })) });
}));

router.patch("/startups/:id", wrap(async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const c = cleanStartupInput(req.body, { creating: false });
  if (!c.ok) return res.status(400).json({ error: c.error });
  const no = startupRights(req, c.value);
  if (no) return res.status(403).json({ error: no, code: SS_ROLE_FORBIDDEN_CODE });
  if (!Object.keys(c.value).length) return res.status(400).json({ error: "Nothing to change" });
  if (c.value.slug && await Startup.exists({ slug: c.value.slug, _id: { $ne: req.params.id } })) return res.status(409).json({ error: "A startup already uses that address (slug)." });
  const s = await Startup.findByIdAndUpdate(req.params.id, { $set: c.value }, { new: true, runValidators: true }).lean();
  if (!s) return res.status(404).json({ error: "Not found" });
  await audit(req, "startup_edit", "startup", s._id, `${s.name}: ${Object.keys(c.value).join(", ")}`);
  res.json(startupView(s));
}));

router.delete("/startups/:id", admin, wrap(async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const s = await Startup.findByIdAndDelete(req.params.id).lean();
  if (!s) return res.status(404).json({ error: "Not found" });
  await FundingRound.deleteMany({ startupId: s._id });
  await audit(req, "startup_delete", "startup", s._id, s.name);
  res.json({ ok: true });
}));

/* ---------- Funding rounds ---------- */

router.get("/funding", wrap(async (req, res) => {
  const { page, limit, skip } = pageOf(req.query, { defLimit: 50, max: 200 });
  const f = {};
  if (["draft", "published"].includes(req.query.status)) f.status = req.query.status;
  if (isId(req.query.startupId)) f.startupId = req.query.startupId;
  if (typeof req.query.q === "string" && req.query.q.trim()) {
    const ids = (await Startup.find({ name: escRx(req.query.q.trim()) }, { _id: 1 }).limit(200).lean()).map((s) => s._id);
    f.$or = [{ startupId: { $in: ids } }, { investors: escRx(req.query.q.trim()) }];
  }
  const [rows, total] = await Promise.all([FundingRound.find(f).sort({ announcedAt: -1, createdAt: -1 }).skip(skip).limit(limit).lean(), FundingRound.countDocuments(f)]);
  const names = new Map((await Startup.find({ _id: { $in: rows.map((r) => r.startupId) } }, { name: 1, slug: 1 }).lean()).map((s) => [String(s._id), s]));
  list(res, rows.map((r) => ({ ...r, id: String(r._id), startup: names.get(String(r.startupId)) ? { name: names.get(String(r.startupId)).name, slug: names.get(String(r.startupId)).slug } : null })), total, page, limit);
}));

router.post("/funding", wrap(async (req, res) => {
  const c = cleanRound(req.body, { creating: true });
  if (!c.ok) return res.status(400).json({ error: c.error });
  if (!(await Startup.exists({ _id: c.value.startupId }))) return res.status(400).json({ error: "That startup doesn't exist." });
  const r = await FundingRound.create({ ...c.value, createdBy: req.user.name || me(req) });
  await audit(req, "funding_create", "funding", r._id, `${r.stage} ${r.amountCad ?? ""}`);
  res.status(201).json({ ...r.toObject(), id: String(r._id) });
}));

router.post("/funding/roundup-draft", wrap(async (req, res) => {
  const since = days(7);
  const rounds = await FundingRound.find({ status: "published", $or: [{ announcedAt: { $gte: since } }, { announcedAt: null, createdAt: { $gte: since } }] }).sort({ amountCad: -1 }).limit(50).lean();
  if (!rounds.length) return res.status(409).json({ error: "No funding rounds were published in the last 7 days." });
  const startups = await Startup.find({ _id: { $in: rounds.map((r) => r.startupId) } }, { name: 1, slug: 1, status: 1 }).lean();
  const day = new Date().toISOString().slice(0, 10);
  const lines = rounds.map((r) => {
    const s = startups.find((x) => String(x._id) === String(r.startupId));
    const amount = r.amountCad ? `C$${(r.amountCad / 1e6).toFixed(r.amountCad >= 1e7 ? 0 : 1)}M` : "an undisclosed amount";
    return `**${s?.name || "A startup"}** raised ${amount}${r.stage ? ` (${r.stage})` : ""}${r.investors?.length ? `, led by ${r.investors.slice(0, 3).join(", ")}` : ""}.`;
  });
  const body = [...markdownToPortableText(`This week in Canadian startup funding: ${rounds.length} round${rounds.length === 1 ? "" : "s"}.\n\n${lines.join("\n\n")}`),
    { _type: "fundingTable", roundIds: rounds.map((r) => String(r._id)) }, { _type: "featureCta" }];
  let slug = `the-funding-desk-${day}`;
  for (let i = 2; (await SsCmsChange.exists({ "wip.slug.current": slug })) && i < 20; i++) slug = `the-funding-desk-${day}-${i}`;
  const { set, error } = ssPatch("story", { title: `The Funding Desk: the week to ${day}`, slug, dek: `${rounds.length} Canadian funding rounds this week.`, body,
    section: FUNDING_DESK_SECTION_ID, startupSlugs: startups.filter((s) => s.status === "published").map((s) => s.slug), language: "en", fr: { status: "none" } }, { creating: true, draft: true });
  if (error) return res.status(500).json({ error });
  const doc = await createSsDraft({ type: "story", set, owner: { id: me(req), name: req.user.name || "" } });
  await audit(req, "funding_roundup", "story", doc._id, `${rounds.length} rounds`);
  res.status(201).json({ storyId: doc._id });
}));

router.patch("/funding/:id", wrap(async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const c = cleanRound(req.body, { creating: false });
  if (!c.ok) return res.status(400).json({ error: c.error });
  if (!Object.keys(c.value).length) return res.status(400).json({ error: "Nothing to change" });
  const r = await FundingRound.findByIdAndUpdate(req.params.id, { $set: c.value }, { new: true, runValidators: true }).lean();
  if (!r) return res.status(404).json({ error: "Not found" });
  await audit(req, "funding_edit", "funding", r._id, Object.keys(c.value).join(", "));
  res.json({ ...r, id: String(r._id) });
}));

router.delete("/funding/:id", admin, wrap(async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const r = await FundingRound.findByIdAndDelete(req.params.id).lean();
  if (!r) return res.status(404).json({ error: "Not found" });
  await audit(req, "funding_delete", "funding", r._id, "");
  res.json({ ok: true });
}));

/* ---------- Interviews (private) ---------- */

/** The interview, or null (404 sent). Writers: their own only. */
async function myInterview(req, res) {
  if (!isId(req.params.id)) { res.status(404).json({ error: "Not found" }); return null; }
  const i = await Interview.findById(req.params.id).lean();
  if (!i || (!ssAtLeast(req, "editor") && i.writerId !== me(req))) { res.status(404).json({ error: "Not found" }); return null; }
  return i;
}

router.get("/interviews", wrap(async (req, res) => {
  const { page, limit, skip } = pageOf(req.query, { defLimit: 50, max: 200 });
  const f = ssAtLeast(req, "editor") ? {} : { writerId: me(req) };
  if (typeof req.query.status === "string" && /^[a-z]{1,20}$/.test(req.query.status)) f.status = req.query.status;
  if (typeof req.query.q === "string" && req.query.q.trim()) f.$or = [{ storySlug: escRx(req.query.q.trim()) }, { writerName: escRx(req.query.q.trim()) }];
  const [rows, total] = await Promise.all([Interview.find(f).select("-transcript -draft").sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), Interview.countDocuments(f)]);
  list(res, rows.map((i) => interviewView(i, { full: false })), total, page, limit);
}));

router.post("/interviews", wrap(async (req, res) => {
  const consentAt = new Date(req.body?.consentAt || "");
  if (!req.body?.consentAt || Number.isNaN(consentAt.getTime())) return res.status(400).json({ error: "Record when the founder agreed to be recorded (consentAt)." });
  const startupId = req.body?.startupId;
  if (startupId && (!isId(startupId) || !(await Startup.exists({ _id: startupId })))) return res.status(400).json({ error: "That startup doesn't exist." });
  const storySlug = String(req.body?.storySlug || "").trim();
  if (storySlug && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(storySlug)) return res.status(400).json({ error: "storySlug: small letters, numbers and dashes" });
  const _id = new mongoose.Types.ObjectId();
  const upload = signAudioUpload({ interviewId: _id });
  if (!upload) return res.status(503).json({ error: "Audio uploads aren't switched on (Cloudinary isn't configured).", code: "not_configured" });
  const i = await Interview.create({ _id, startupId: startupId || null, storySlug, writerId: me(req), writerName: req.user.name || "", consentAt,
    deleteAfter: new Date(Date.now() + KEEP_DAYS * 86400000) });
  await audit(req, "interview_create", "interview", i._id, storySlug);
  res.status(201).json({ interview: interviewView(i.toObject()), upload });
}));

router.get("/interviews/:id", wrap(async (req, res) => {
  const i = await myInterview(req, res);
  if (!i) return;
  res.json({ interview: interviewView(await peekTranscript(i)) });
}));

router.patch("/interviews/:id", wrap(async (req, res) => {
  const i = await myInterview(req, res);
  if (!i) return;
  const set = {};
  const b = req.body || {};
  if (b.audioUrl !== undefined) { if (!audioUrlOk(b.audioUrl, i._id)) return res.status(400).json({ error: "Upload the audio with the signed upload first (its Cloudinary address)." }); set.audioUrl = String(b.audioUrl); }
  if (b.audioPublicId !== undefined) set.audioPublicId = String(b.audioPublicId || "").slice(0, 300);
  if (b.durationSec !== undefined) { const d = Number(b.durationSec); if (!Number.isFinite(d) || d < 0 || d > AUDIO_MAX_SECONDS) return res.status(400).json({ error: "durationSec must be up to 3 hours" }); set.durationSec = d; }
  if (b.storySlug !== undefined) { const sl = String(b.storySlug || "").trim(); if (sl && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(sl)) return res.status(400).json({ error: "storySlug: small letters, numbers and dashes" }); set.storySlug = sl; }
  if (b.draft !== undefined) {
    // The writer's own edits to Claude's draft (headlines, dek, body…).
    const { cleanDraft } = await import("../services/ssWriter.js");
    set.draft = cleanDraft({ ...(i.draft || {}), ...(b.draft || {}) });
  }
  if (!Object.keys(set).length) return res.status(400).json({ error: "Nothing to change" });
  const out = await Interview.findByIdAndUpdate(i._id, { $set: set }, { new: true }).lean();
  res.json({ interview: interviewView(out) });
}));

router.post("/interviews/:id/transcribe", wrap(async (req, res) => {
  const i = await myInterview(req, res);
  if (!i) return;
  if (!i.consentAt) return res.status(409).json({ error: "Record the founder's consent first." });
  if (!i.audioUrl) return res.status(409).json({ error: "Upload the audio first." });
  if (i.status === "transcribing") return res.status(409).json({ error: "It's already being transcribed." });
  const out = await beginTranscription(i);
  await audit(req, "interview_transcribe", "interview", i._id, "");
  res.status(202).json({ interview: interviewView(out) });
}));

router.post("/interviews/:id/draft", wrap(async (req, res) => {
  const i = await myInterview(req, res);
  if (!i) return;
  if (!i.transcript?.segments?.length) return res.status(409).json({ error: "Transcribe the interview first." });
  if (i.status === "drafting") return res.status(409).json({ error: "A draft is already being written." });
  const startup = i.startupId ? await Startup.findById(i.startupId, { name: 1 }).lean() : null;
  await Interview.updateOne({ _id: i._id }, { $set: { status: "drafting", error: "" } });
  try {
    const draft = await writeDraft({ startupName: startup?.name || "", notes: String(req.body?.notes || "").slice(0, 4000), segments: i.transcript.segments });
    const out = await Interview.findByIdAndUpdate(i._id, { $set: { status: "drafted", draft, error: "" }, $inc: { draftVersion: 1 } }, { new: true }).lean();
    await audit(req, "interview_draft", "interview", i._id, `v${out.draftVersion}`);
    res.json({ draft: out.draft, interview: interviewView(out) });
  } catch (err) {
    await Interview.updateOne({ _id: i._id }, { $set: { status: i.draft?.bodyMarkdown ? "drafted" : "transcribed", error: String(err?.message || "").slice(0, 300) } });
    throw err;
  }
}));

router.post("/interviews/:id/quote-check", wrap(async (req, res) => {
  const i = await myInterview(req, res);
  if (!i) return;
  const text = String(req.body?.text ?? i.draft?.bodyMarkdown ?? "").slice(0, 100000);
  res.json({ quotes: checkQuotes(text, i.transcript?.segments || []) });
}));

router.post("/interviews/:id/to-story", wrap(async (req, res) => {
  const i = await myInterview(req, res);
  if (!i) return;
  const d = i.draft || {};
  if (!d.bodyMarkdown) return res.status(409).json({ error: "Write the draft first." });
  if (i.storyId && await SsCmsChange.exists({ docId: i.storyId })) return res.status(409).json({ error: "This interview already has a story.", storyId: i.storyId });
  const startup = i.startupId ? await Startup.findById(i.startupId, { slug: 1, status: 1, city: 1 }).lean() : null;
  const title = String(req.body?.title || d.headlines?.[0] || "Untitled story").slice(0, 200);
  const base = i.storySlug || slugify(title) || "story";
  let slug = base;
  for (let n = 2; n < 30; n++) {
    const taken = (await ssQuery(`count(*[_type == "story" && slug.current == $slug])`, { slug })) || (await SsCmsChange.exists({ "wip.slug.current": slug }));
    if (!taken) break;
    slug = `${base}-${n}`;
  }
  const body = markdownToPortableText(d.bodyMarkdown);
  // The first pull quote after the third paragraph.
  if (d.pullQuotes?.[0]?.text) body.splice(Math.min(3, body.length), 0, { _type: "pullQuote", text: d.pullQuotes[0].text, attribution: "" });
  const { set, error } = ssPatch("story", { title, slug, dek: d.dek || "", body, pillar: d.pillar || undefined, sector: d.sector || undefined,
    section: d.section ? sectionIdOf(d.section) : undefined, startupSlugs: startup?.slug ? [startup.slug] : [], city: startup?.city || undefined,
    interviewId: String(i._id), language: "en", fr: { status: "none" } }, { creating: true, draft: true });
  if (error) return res.status(400).json({ error });
  const doc = await createSsDraft({ type: "story", set, owner: { id: i.writerId || me(req), name: i.writerName || req.user.name || "" } });
  await Interview.updateOne({ _id: i._id }, { $set: { storyId: doc._id, storySlug: slug } });
  await audit(req, "interview_to_story", "story", doc._id, title);
  res.status(201).json({ storyId: doc._id });
}));

router.delete("/interviews/:id", admin, wrap(async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const i = await Interview.findByIdAndDelete(req.params.id).lean();
  if (!i) return res.status(404).json({ error: "Not found" });
  await audit(req, "interview_delete", "interview", i._id, "");
  res.json({ ok: true });
}));

/* ---------- Submissions (the Get featured form) ---------- */

router.get("/submissions", wrap(async (req, res) => {
  const { page, limit, skip } = pageOf(req.query, { defLimit: 50, max: 200 });
  const f = { form: SS_FEATURE_FORM };
  if (["new", "shortlisted", "declined", "spam"].includes(req.query.status)) f.status = req.query.status;
  if (req.query.status !== "spam") f.spam = { $ne: true };
  if (typeof req.query.q === "string" && req.query.q.trim()) { const rx = escRx(req.query.q.trim()); f.$or = [{ company: rx }, { name: rx }, { email: rx }]; }
  const [rows, total] = await Promise.all([FormSubmission.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), FormSubmission.countDocuments(f)]);
  list(res, rows.map(submissionView), total, page, limit);
}));

/* Shortlisting moves the lead to "contacted"; the startup is published only when the editor says so
   ({ publishStartup: true }). Declined / spam: an untouched lead is closed as lost. */
router.patch("/submissions/:id", editor, wrap(async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const c = cleanSubmissionStatus(req.body);
  if (!c.ok) return res.status(400).json({ error: c.error });
  const s = await FormSubmission.findOne({ _id: req.params.id, form: SS_FEATURE_FORM }).lean();
  if (!s) return res.status(404).json({ error: "Not found" });
  const set = { status: c.status, statusChangedAt: new Date(), updatedBy: req.user.name || "" };
  if (c.status === "spam") set.spam = true;
  const out = await FormSubmission.findByIdAndUpdate(s._id, { $set: set }, { new: true }).lean();
  if (s.leadId) {
    if (c.status === "shortlisted") await Lead.updateOne({ _id: s.leadId, ssStage: "new" }, { $set: { ssStage: "contacted" } });
    if (c.status === "declined" || c.status === "spam") await Lead.updateOne({ _id: s.leadId, ssStage: "new" }, { $set: { ssStage: "lost" } });
  }
  if (c.status === "shortlisted" && c.publishStartup && s.startupId) await Startup.updateOne({ _id: s.startupId }, { $set: { status: "published" } });
  await audit(req, "submission_status", "submission", s._id, `${s.company || ""}: ${s.status || "new"} → ${c.status}${c.publishStartup ? " (startup published)" : ""}`);
  res.json(submissionView(out));
}));

/* ---------- Leads ---------- */

router.get("/leads", wrap(async (req, res) => {
  const { page, limit, skip } = pageOf(req.query, { defLimit: 50, max: 200 });
  const f = { brand: SS_BRAND };
  if (req.ssRole === "writer") f.$and = [{ $or: [{ ownerId: me(req) }, { assignedTo: me(req) }] }];
  if (["new", "contacted", "proposal", "won", "nurture", "lost"].includes(req.query.stage)) f.ssStage = req.query.stage;
  if (typeof req.query.q === "string" && req.query.q.trim()) { const rx = escRx(req.query.q.trim()); (f.$and ||= []).push({ $or: [{ leadName: rx }, { companyName: rx }, { email: rx }] }); }
  const [rows, total] = await Promise.all([Lead.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), Lead.countDocuments(f)]);
  list(res, rows.map((l) => leadView(l, req.ssRole)), total, page, limit);
}));

router.patch("/leads/:id", wrap(async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const c = cleanLeadPatch(req.body, req.ssRole);
  if (!c.ok) return res.status(c.status).json({ error: c.error, ...(c.status === 403 ? { code: SS_ROLE_FORBIDDEN_CODE } : {}) });
  const f = { _id: req.params.id, brand: SS_BRAND };
  if (req.ssRole === "writer") f.$or = [{ ownerId: me(req) }, { assignedTo: me(req) }];
  const lead = await Lead.findOne(f).lean();
  if (!lead) return res.status(404).json({ error: "Not found" });
  const set = { ...c.set };
  if (set.assignedTo !== undefined) {
    if (set.assignedTo && !ssAtLeast(req, "editor")) return res.status(403).json({ error: "Assigning a lead needs an editor.", code: SS_ROLE_FORBIDDEN_CODE });
    const u = set.assignedTo && isId(set.assignedTo) ? await User.findById(set.assignedTo).select("name").lean() : null;
    if (set.assignedTo && !u) return res.status(400).json({ error: "Unknown person" });
    Object.assign(set, { assignedToName: u?.name || null, assignedAt: set.assignedTo ? new Date() : null });
  }
  const update = { $set: set };
  if (c.note) update.$push = { contactLog: { date: new Date().toISOString().slice(0, 10), method: "Note", notes: `${req.user.name || ""}: ${c.note}` } };
  if (!Object.keys(set).length && !c.note) return res.status(400).json({ error: "Nothing to change" });
  const out = await Lead.findByIdAndUpdate(lead._id, update, { new: true, runValidators: true }).lean();
  await audit(req, "lead_edit", "lead", lead._id, Object.keys(set).concat(c.note ? ["note"] : []).join(", "));
  res.json(leadView(out, req.ssRole));
}));

/* ---------- Placement types and placements ---------- */

router.get("/placement-types", wrap(async (req, res) => {
  res.json({ items: (await placementTypes()).map((t) => placementTypeView(t, req.ssRole)) });
}));

router.post("/placement-types", admin, wrap(async (req, res) => {
  const c = cleanPlacementType(req.body, { creating: true });
  if (!c.ok) return res.status(400).json({ error: c.error });
  if (await PlacementType.exists({ key: c.value.key })) return res.status(409).json({ error: "That key is taken." });
  await placementTypes();
  const t = await PlacementType.create({ offeringKey: c.value.key, ...c.value });
  typesCache.rows = null;
  await audit(req, "placement_type_create", "placement_type", t.key, t.name);
  res.status(201).json(placementTypeView(t.toObject(), req.ssRole));
}));

router.patch("/placement-types/:key", admin, wrap(async (req, res) => {
  const c = cleanPlacementType(req.body, { creating: false });
  if (!c.ok) return res.status(400).json({ error: c.error });
  await placementTypes();
  const t = await PlacementType.findOneAndUpdate({ key: String(req.params.key) }, { $set: c.value }, { new: true }).lean();
  if (!t) return res.status(404).json({ error: "Not found" });
  typesCache.rows = null;
  await audit(req, "placement_type_edit", "placement_type", t.key, Object.keys(c.value).join(", "));
  res.json(placementTypeView(t, req.ssRole));
}));

router.get("/placements", editor, wrap(async (req, res) => {
  const { page, limit, skip } = pageOf(req.query, { defLimit: 50, max: 200 });
  const f = {};
  if (typeof req.query.status === "string" && /^[a-z-]{1,20}$/.test(req.query.status)) f.status = req.query.status;
  if (typeof req.query.typeKey === "string" && /^[a-z0-9-]{1,60}$/.test(req.query.typeKey)) f.typeKey = req.query.typeKey;
  if (typeof req.query.q === "string" && req.query.q.trim()) { const rx = escRx(req.query.q.trim()); f.$or = [{ sponsorName: rx }, { targetId: rx }]; }
  const types = await typeMap();
  const [rows, total] = await Promise.all([Placement.find(f).sort({ startsAt: -1, createdAt: -1 }).skip(skip).limit(limit).lean(), Placement.countDocuments(f)]);
  list(res, rows.map((p) => placementAdmin(p, types.get(p.typeKey))), total, page, limit);
}));

async function checkPlacement(res, candidate) {
  const types = await typeMap();
  const type = types.get(candidate.typeKey);
  const others = type ? await Placement.find({ typeKey: type.key, targetType: candidate.targetType, targetId: candidate.targetId, _id: { $ne: candidate._id || null } }).lean() : [];
  const problem = placementProblem(candidate, type, others);
  if (problem) { res.status(400).json({ error: problem }); return null; }
  return type;
}

router.post("/placements", editor, wrap(async (req, res) => {
  const c = cleanPlacement(req.body, { creating: true });
  if (!c.ok) return res.status(400).json({ error: c.error });
  const type = await checkPlacement(res, c.value);
  if (!type) return;
  const p = await Placement.create({ ...c.value, createdBy: req.user.name || me(req) });
  if (p.targetType === "story") await syncStoryPlacement(p.targetId).catch((err) => console.error("SS PLACEMENT SYNC ERROR:", err?.status || err?.name));
  await audit(req, "placement_create", "placement", p._id, `${p.typeKey} on ${p.targetType} ${p.targetId}`);
  res.status(201).json(placementAdmin(p.toObject(), type));
}));

router.patch("/placements/:id", editor, wrap(async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const c = cleanPlacement(req.body, { creating: false });
  if (!c.ok) return res.status(400).json({ error: c.error });
  const before = await Placement.findById(req.params.id).lean();
  if (!before) return res.status(404).json({ error: "Not found" });
  const next = { ...before, ...c.value };
  const type = await checkPlacement(res, next);
  if (!type) return;
  const p = await Placement.findByIdAndUpdate(before._id, { $set: c.value }, { new: true, runValidators: true }).lean();
  for (const slug of new Set([before.targetType === "story" && before.targetId, p.targetType === "story" && p.targetId].filter(Boolean))) {
    await syncStoryPlacement(slug).catch((err) => console.error("SS PLACEMENT SYNC ERROR:", err?.status || err?.name));
  }
  await audit(req, "placement_edit", "placement", p._id, Object.keys(c.value).join(", "));
  res.json(placementAdmin(p, type));
}));

router.delete("/placements/:id", admin, wrap(async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const p = await Placement.findByIdAndDelete(req.params.id).lean();
  if (!p) return res.status(404).json({ error: "Not found" });
  if (p.targetType === "story") await syncStoryPlacement(p.targetId).catch(() => {});
  await audit(req, "placement_delete", "placement", p._id, `${p.typeKey} on ${p.targetId}`);
  res.json({ ok: true });
}));

/* ---------- Staff (admin) ---------- */

const staffView = (u) => ({ id: String(u._id), name: u.name || "", email: u.email || "", brandRole: u.role === "admin" ? "admin" : ssRoleOfBrandUser(u),
  isTtfcStaff: u.role === "admin", hasPassword: !!u.password, lastActiveAt: u.lastActiveAt || null, createdAt: u.createdAt || null });

router.get("/staff", admin, wrap(async (req, res) => {
  const rows = await User.find({ $or: [{ role: BRAND_ROLE, brand: SS_BRAND }, { role: "admin" }] }).select("name email role brand brandRole password lastActiveAt createdAt").lean();
  const items = rows.map(staffView).sort((a, b) => Number(a.isTtfcStaff) - Number(b.isTtfcStaff) || a.name.localeCompare(b.name));
  res.json({ items, total: items.length, page: 1, pages: 1 });
}));

/* Who a lead can be assigned to (editor+): StartupStory accounts and TTFC staff, id and name only (GET /staff, with
   emails and roles, stays admin-only). */
router.get("/staff/options", editor, wrap(async (req, res) => {
  const rows = await User.find({ $or: [{ role: BRAND_ROLE, brand: SS_BRAND }, { role: "admin" }], banned: { $ne: true } }).select("name").lean();
  const items = rows.map((u) => ({ id: String(u._id), name: u.name || "" })).filter((u) => u.name).sort((a, b) => a.name.localeCompare(b.name));
  res.json({ items });
}));

/* Invite a writer, editor or admin: a StartupStory account (role "brand", brand "startupstory"), then the staff
   panel's password link (as for TTFC staff: services/passwordReset.js), in a StartupStory email. Accounts that
   already exist for something else (TTFC staff, volunteers, ON:SITE, attendees) are left alone: 409. */
export const INVITE_TTL_MS = 72 * 60 * 60 * 1000;
router.post("/staff/invite", admin, wrap(async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 200);
  const name = String(req.body?.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const brandRole = cleanSsRole(req.body?.brandRole);
  if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email)) return res.status(400).json({ error: "Enter a valid email address" });
  if (!brandRole) return res.status(400).json({ error: "brandRole must be writer, editor or admin" });
  let user = await User.findOne({ email });
  if (user && user.role === "admin") return res.status(409).json({ error: "This person is TTFC staff: they already have admin access to StartupStory." });
  if (user && !(user.role === BRAND_ROLE && user.brand === SS_BRAND)) return res.status(409).json({ error: "This email already has another account. Ask TTFC management to change it in Staff accounts." });
  const created = !user;
  if (!user) user = new User({ name: name || email.split("@")[0], email, provider: "local", role: BRAND_ROLE, brand: SS_BRAND });
  if (name) user.name = name;
  user.brandRole = brandRole;
  let sent = false;
  if (!user.password) {
    const token = newResetToken();
    user.resetPasswordToken = hashResetToken(token);
    user.resetPasswordExpires = new Date(Date.now() + INVITE_TTL_MS);
    await user.save();
    const link = resetLinkFor(user, token, { base: process.env.FRONTEND_URL, admin: true });
    try { await ssEmailDeps.send({ to: [email], ...buildInviteEmail({ name: user.name, role: brandRole, link }) }); sent = true; }
    catch (err) { console.error("SS INVITE EMAIL ERROR:", err?.message || "error"); }
  } else await user.save();
  await audit(req, created ? "staff_invite" : "staff_update", "user", user._id, `${email} (${brandRole})`);
  res.status(created ? 201 : 200).json({ ...staffView(user.toObject()), created, inviteSent: sent });
}));

router.patch("/staff/:id", admin, wrap(async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const brandRole = cleanSsRole(req.body?.brandRole);
  if (!brandRole) return res.status(400).json({ error: "brandRole must be writer, editor or admin" });
  if (String(req.params.id) === me(req) && brandRole !== "admin") return res.status(400).json({ error: "You can't remove your own admin access." });
  const u = await User.findOneAndUpdate({ _id: req.params.id, role: BRAND_ROLE, brand: SS_BRAND }, { $set: { brandRole } }, { new: true }).lean();
  if (!u) return res.status(404).json({ error: "Not a StartupStory account (TTFC staff are always admins)." });
  await audit(req, "staff_role", "user", u._id, `${u.email} → ${brandRole}`);
  res.json(staffView(u));
}));

/* ---------- Stories (a convenience list; edits go through /api/cms-ss) ---------- */

router.get("/stories", wrap(async (req, res) => {
  const { page, limit, skip } = pageOf(req.query, { defLimit: 50, max: 200 });
  const writer = req.ssRole === "writer";
  const rows = await SsCmsChange.find({ type: "story", ...(writer ? { ownerId: me(req) } : {}) }).lean();
  const published = (await ssQuery(`*[_type == "story" && !(_id in path("drafts.**"))]{ _id, title, slug, publishedAt, _updatedAt, placementTypeKey, sponsorName, "section": section._ref }`)) || [];
  const live = new Map(published.map((d) => [d._id, d]));
  const owners = new Map(rows.map((r) => [r.docId, r]));
  const ids = writer ? rows.map((r) => r.docId) : [...new Set([...published.map((d) => d._id), ...rows.map((r) => r.docId)])];
  let items = ids.map((id) => {
    const r = owners.get(id), p = live.get(id), w = r?.wip;
    const content = w || p || {};
    return { id, title: content.title || "Untitled", slug: content.slug?.current || "", section: content.section?._ref || p?.section || "",
      status: p ? "published" : r?.stagedAt ? "staged" : "draft", hasUnsent: !!w, staged: !!r?.stagedAt, owner: r?.ownerName || "", ownerId: r?.ownerId || "",
      publishedAt: p?.publishedAt || null, updatedAt: r?.wipAt || r?.stagedAt || p?._updatedAt || null, placementTypeKey: p?.placementTypeKey || "", sponsorName: p?.sponsorName || "" };
  }).filter((x) => x.slug || x.title);
  if (["draft", "staged", "published"].includes(req.query.status)) items = items.filter((x) => x.status === req.query.status);
  if (typeof req.query.q === "string" && req.query.q.trim()) { const rx = escRx(req.query.q.trim()); items = items.filter((x) => rx.test(x.title) || rx.test(x.slug)); }
  items.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  list(res, items.slice(skip, skip + limit), items.length, page, limit);
}));

export default router;
