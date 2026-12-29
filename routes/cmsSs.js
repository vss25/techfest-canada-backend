import express from "express";
import { requireSS, ssAtLeast, ssRoleForbidden, SS_ROLE_FORBIDDEN_CODE } from "../middleware/ssAuth.js";
import { AdminAudit } from "../models/Admin.js";
import SsCmsChange from "../models/SsCmsChange.js";
import { draftId, publishedId, publishedFromDraft } from "../services/cmsDrafts.js";
import { applyPatch, changedFields, cleanDoc, newDocId, overlayChanges, strongRefs, weakRefs, withAssetUrls } from "../services/cmsWorkflow.js";
import { SS_CMS_TYPES, SS_SINGLETONS, SS_TYPE_MIN_ROLE, SS_WRITER_READABLE, SS_REVALIDATE_TYPES, TYPE_LABELS_SS, ssMissingRequired, ssPatch } from "../services/ssCmsSchema.js";
import { ssMutate, ssQuery, ssSanityConfig, ssUploadImage, SanityNotConfigured } from "../services/ssSanity.js";
import { revalidateSite } from "../services/ssRevalidate.js";

/* =========================================================
   /api/cms-ss — StartupStory's content in its own Sanity project (Dec 29 2026; jqlny6yt, never TTFC's 021qtoci;
   docs/startupstory.md §4). The sibling of routes/cms.js with the same save → staging → publish workflow:
     • Save (?draft=1 is implied; there is no straight-to-live edit here): the document is kept in MongoDB
       (SsCmsChange.wip). Nothing on startupstory.ca changes.
     • Send to staging (editor+): it becomes the Sanity draft (drafts.<id>), which the site's preview shows.
     • Publish (editor+): the draft becomes the published document, and the site is told to rebuild that page
       (services/ssRevalidate.js; skipped while SS_SITE_URL / SS_REVALIDATE_SECRET are unset).
     • Unpublish (editor+): the published document goes back to unsent work, off the site.
   Rights (middleware/ssAuth.js requireSS): writers create stories and save their OWN stories (the row's ownerId),
   and read stories; editors and admins edit any type and stage / publish / unpublish; deleting needs an admin.
   Writes need SS_SANITY_WRITE_TOKEN; saving work in progress doesn't (MongoDB only).
========================================================= */

const router = express.Router();
router.use(requireSS("writer"));

const validId = (id) => /^[A-Za-z0-9._-]{1,128}$/.test(String(id || "")) && !String(id).startsWith("drafts.");
const who = (req) => ({ id: String(req.user?._id || ""), name: String(req.user?.name || "") });
const project = () => { const c = ssSanityConfig(); return [c.projectId, c.dataset]; };
const withUrls = (doc) => withAssetUrls(doc, ...project());
const titleOf = (type, doc = {}) => (SS_SINGLETONS[type] || String(doc?.title || doc?.name || doc?.headline || doc?.cellId || doc?._id || "Untitled")).slice(0, 160);

function fail(res, err) {
  if (err instanceof SanityNotConfigured || err?.code === "not_configured") return res.status(503).json({ error: err.message, code: "not_configured" });
  return res.status(err?.status && err.status < 500 ? err.status : 502).json({ error: err?.message || "Sanity error" });
}
const forbidden = (res, role) => res.status(403).json({ error: ssRoleForbidden(role), code: SS_ROLE_FORBIDDEN_CODE });

async function audit(req, action, type, id, detail = "") {
  await AdminAudit.create({ adminId: req.user._id, adminName: req.user.name, action, targetType: `cms-ss:${type}`,
    targetId: String(id || ""), detail: String(detail).slice(0, 500) }).catch(() => {});
}

/** May this person save this type at all? */
const maySave = (req, type) => ssAtLeast(req, SS_TYPE_MIN_ROLE[type] || "admin");
/** A writer may change a story only when they started it. */
const ownsDoc = (req, change) => ssAtLeast(req, "editor") || (!!change?.ownerId && change.ownerId === String(req.user._id));

/** Published, staged and unsent versions of one document; null (404 sent) unless one exists with this type. */
async function loadState(res, type, id) {
  if (!validId(id)) { res.status(404).json({ error: "Not found" }); return null; }
  const out = await ssQuery(`{ "published": *[_id == $id][0], "draft": *[_id == $d][0] }`, { id, d: draftId(id) });
  const published = out?.published || null;
  const draftRaw = out?.draft || null;
  const change = await SsCmsChange.findOne({ docId: id }).lean();
  const wip = change?.wip || null;
  if ([published, draftRaw, wip].some((d) => d && d._type !== type) || (!published && !draftRaw && !wip)) { res.status(404).json({ error: "Not found" }); return null; }
  const draft = draftRaw && change?.stagedAt ? draftRaw : null;
  return { published, draft, older: draftRaw && !change?.stagedAt ? draftRaw : null, change, wip };
}

/** The id a new document gets: singletons their type, hubs their cell, sections / authors their slug, stories random. */
function idFor(type, set) {
  if (SS_SINGLETONS[type]) return type;
  if (type === "hubCell") return `hubCell-${set.cellId}`;
  if ((type === "section" || type === "author") && set.slug?.current) return `${type}-${set.slug.current}`;
  return newDocId(type);
}

/** Is this story / section / author address already used by another document? */
async function slugTaken(type, slug, exceptId = "") {
  if (!slug) return false;
  const n = await ssQuery(`count(*[_type == $type && slug.current == $slug && !(_id in [$id, $d])])`, { type, slug, id: exceptId, d: draftId(exceptId) });
  if (n) return true;
  return !!(await SsCmsChange.exists({ type, "wip.slug.current": slug, docId: { $ne: exceptId } }));
}

/** Save a new document as unsent work. Used by the routes below and by the console (interview → story, roundup).
    → the stored doc. Throws { status, message } on a clash. */
export async function createSsDraft({ type, set, owner, extra = {} }) {
  const id = idFor(type, set);
  if (SS_SINGLETONS[type] || type === "hubCell" || type === "section" || type === "author") {
    const taken = await ssQuery(`count(*[_id in [$id, $d]])`, { id, d: draftId(id) });
    if (taken || await SsCmsChange.exists({ docId: id })) throw Object.assign(new Error(`${TYPE_LABELS_SS[type]} already exists. Edit it instead.`), { status: 409 });
  }
  if (set.slug?.current && await slugTaken(type, set.slug.current, id)) throw Object.assign(new Error("That address (slug) is already used. Choose another."), { status: 409 });
  const doc = { _id: id, _type: type, ...extra, ...set };
  await SsCmsChange.create({ docId: id, type, ownerId: owner.id, ownerName: owner.name, wip: doc, wipAt: new Date(), wipBy: owner });
  return doc;
}

/* ---------- status, uploads, the changes list ---------- */

router.get("/status", (req, res) => {
  const c = ssSanityConfig();
  res.json({ configured: c.hasToken, project: c.projectId, dataset: c.dataset, types: SS_CMS_TYPES, role: req.ssRole });
});

/* A photo → Sanity asset in StartupStory's project. Body { data: "data:image/png;base64,…", filename }. Writers too (hero images). */
router.post("/upload", async (req, res) => {
  const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/is.exec(String(req.body?.data || ""));
  if (!m) return res.status(400).json({ error: "Send an image as a data URL" });
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > 6 * 1024 * 1024) return res.status(413).json({ error: "Image must be under 6 MB" });
  const filename = String(req.body?.filename || "upload").replace(/[^\w.-]+/g, "_").slice(0, 80);
  try {
    const out = await ssUploadImage(buf, m[1], filename);
    await audit(req, "cms_upload", "asset", out?.document?._id, filename);
    res.status(201).json({ assetId: out?.document?._id, url: out?.document?.url });
  } catch (err) { fail(res, err); }
});

/* Everything on its way to the site (editor+). */
router.get("/changes", async (req, res) => {
  if (!ssAtLeast(req, "editor")) return forbidden(res, "editor");
  try {
    const rows = await SsCmsChange.find({ $or: [{ wip: { $ne: null } }, { stagedAt: { $exists: true } }] }).lean();
    const ids = rows.map((r) => r.docId);
    const live = new Map(((ids.length ? await ssQuery(`*[_id in $ids]{ _id, _type, title, name }`, { ids }) : []) || []).map((d) => [d._id, d]));
    res.json({ items: rows.map((r) => ({ id: r.docId, type: r.type, typeLabel: TYPE_LABELS_SS[r.type] || r.type, title: titleOf(r.type, r.wip || live.get(r.docId)),
      unsent: !!r.wip, staged: !!r.stagedAt, isNew: !live.has(r.docId), owner: r.ownerName || "", wipAt: r.wipAt || null, stagedAt: r.stagedAt || null,
      missing: r.wip ? ssMissingRequired(r.type, r.wip) : [] })) });
  } catch (err) { fail(res, err); }
});

/* ---------- one type ---------- */

function knownType(req, res, next) {
  if (!SS_CMS_TYPES.includes(req.params.type)) return res.status(404).json({ error: "Unknown content type" });
  next();
}

/* The list. Writers: published stories, sections and authors (the story editor's pickers; ?drafts=1 adds a
   writer's own unsent stories only, never others' unsent sections or authors); every other type is editor+. */
router.get("/:type", knownType, async (req, res) => {
  const { type } = req.params;
  if (!ssAtLeast(req, "editor") && !SS_WRITER_READABLE.includes(type)) return forbidden(res, "editor");
  try {
    const published = (await ssQuery(`*[_type == $type && !(_id in path("drafts.**"))] | order(coalesce(publishedAt, _updatedAt) desc)`, { type })) || [];
    if (req.query.drafts !== "1" || (type !== "story" && !ssAtLeast(req, "editor"))) return res.json(published.map(withUrls));
    const rows = await SsCmsChange.find({ type }).lean();
    const mine = ssAtLeast(req, "editor") ? rows : rows.filter((r) => r.ownerId === String(req.user._id));
    const stagedIds = new Set(mine.filter((r) => r.stagedAt).map((r) => r.docId));
    const drafts = stagedIds.size ? (await ssQuery(`*[_id in $ids]`, { ids: [...stagedIds].map(draftId) })) || [] : [];
    const owners = new Map(rows.map((r) => [r.docId, r.ownerName || ""]));
    res.json(overlayChanges(published, drafts, mine.map((r) => ({ docId: r.docId, wip: r.wip })))
      .map((d) => ({ ...withUrls(d), owner: owners.get(d._id) || "" })));
  } catch (err) { fail(res, err); }
});

router.get("/:type/:id", knownType, async (req, res) => {
  const { type, id } = req.params;
  if (type !== "story" && !ssAtLeast(req, "editor")) return forbidden(res, "editor");
  try {
    const st = await loadState(res, type, id);
    if (!st) return;
    const own = ownsDoc(req, st.change);
    if (!st.published && !own) return res.status(404).json({ error: "Not found" }); // a writer sees others' unpublished work nowhere
    const content = (own && st.wip) || (own && st.draft) || st.published;
    res.json({ ...withUrls(cleanDoc(content)), _id: id, hasDraft: own && !!st.wip, staged: !!st.draft, unpublished: !st.published,
      owner: st.change?.ownerName || "", canEdit: maySave(req, type) && own, fields: st.wip ? changedFields(st.wip, st.draft || st.published) : [] });
  } catch (err) { fail(res, err); }
});

/* Create: always unsent work. Writers: stories only. */
router.post("/:type", knownType, async (req, res) => {
  const { type } = req.params;
  if (!maySave(req, type)) return forbidden(res, SS_TYPE_MIN_ROLE[type] || "admin");
  const { set, error } = ssPatch(type, req.body || {}, { creating: true, draft: true });
  if (error) return res.status(400).json({ error });
  if (type === "hubCell" && !set.cellId) return res.status(400).json({ error: "Choose the hub (a 5x5 cell)." });
  if ((type === "section" || type === "author") && !set.slug?.current) return res.status(400).json({ error: "Give it an address (slug)." });
  try {
    const doc = await createSsDraft({ type, set, owner: who(req), extra: type === "story" && !set.language ? { language: "en" } : {} });
    await audit(req, "cms_create", type, doc._id, `${titleOf(type, doc)} (saved, not sent)`);
    res.status(201).json({ ...withUrls(doc), hasDraft: true, staged: false, unpublished: true });
  } catch (err) { fail(res, err); }
});

/* Edit: saved as unsent work on top of the newest version. Writers: their own stories only. */
router.patch("/:type/:id", knownType, async (req, res) => {
  const { type, id } = req.params;
  if (!maySave(req, type)) return forbidden(res, SS_TYPE_MIN_ROLE[type] || "admin");
  const { set, unset, error } = ssPatch(type, req.body || {}, { creating: false, draft: true });
  if (error) return res.status(400).json({ error });
  if (type === "hubCell") delete set.cellId; // part of the id
  if (!Object.keys(set).length && !unset.length) return res.status(400).json({ error: "Nothing to change" });
  try {
    const st = await loadState(res, type, id);
    if (!st) return;
    if (!ownsDoc(req, st.change)) return res.status(403).json({ error: "Writers can edit their own stories only.", code: SS_ROLE_FORBIDDEN_CODE });
    if (set.slug?.current && await slugTaken(type, set.slug.current, id)) return res.status(409).json({ error: "That address (slug) is already used. Choose another." });
    const base = cleanDoc(st.wip || st.draft || st.published || st.older);
    const doc = applyPatch({ ...base, _id: id, _type: type }, set, unset);
    await SsCmsChange.updateOne({ docId: id }, { $set: { type, wip: doc, wipAt: new Date(), wipBy: who(req) },
      $setOnInsert: { docId: id, ownerId: String(req.user._id), ownerName: req.user.name || "" } }, { upsert: true });
    await audit(req, "cms_draft", type, id, [...Object.keys(set), ...unset].join(", "));
    res.json({ ...withUrls(doc), hasDraft: true, staged: !!st.draft, unpublished: !st.published });
  } catch (err) { fail(res, err); }
});

/* Send to staging (editor+): the unsent work becomes the Sanity draft. */
router.post("/:type/:id/stage", knownType, async (req, res) => {
  if (!ssAtLeast(req, "editor")) return forbidden(res, "editor");
  const { type, id } = req.params;
  try {
    const st = await loadState(res, type, id);
    if (!st) return;
    if (!st.wip) return res.status(409).json({ error: "There are no saved changes to send to staging." });
    const missing = ssMissingRequired(type, st.wip);
    if (missing.length) return res.status(409).json({ error: `Add ${missing.join(", ")} first.`, missing });
    await ssMutate([{ createOrReplace: { ...weakRefs(st.wip), _id: draftId(id), _type: type } }]);
    await SsCmsChange.updateOne({ docId: id, wipAt: st.change.wipAt ?? null }, { $set: { wip: null, stagedAt: new Date(), stagedBy: who(req) }, $unset: { wipAt: 1, wipBy: 1 } });
    await SsCmsChange.updateOne({ docId: id, wip: { $ne: null } }, { $set: { stagedAt: new Date(), stagedBy: who(req) } });
    await audit(req, "cms_stage", type, id, titleOf(type, st.wip));
    res.json({ ...withUrls(st.wip), _id: id, hasDraft: false, staged: true, unpublished: !st.published });
  } catch (err) { fail(res, err); }
});

/** Publish one staged document (the publish route and the console's placement sync share it). */
async function publishStaged(req, type, id, draft) {
  const doc = publishedFromDraft(draft);
  const refs = new Set();
  JSON.stringify(doc, (k, v) => { if (k === "_ref" && typeof v === "string" && !/^(image|file)-/.test(v)) refs.add(v); return v; });
  const live = refs.size ? (await ssQuery(`*[_id in $ids]._id`, { ids: [...refs] })) || [] : [];
  const exists = new Set([...live, id]);
  if (type === "story" && !doc.publishedAt) doc.publishedAt = new Date().toISOString();
  await ssMutate([{ createOrReplace: strongRefs(doc, (r) => exists.has(r)) }, { delete: { id: draftId(id) } }]);
  await SsCmsChange.updateOne({ docId: id }, { $set: { publishedAt: new Date() }, $unset: { stagedAt: 1, stagedBy: 1 } });
  await audit(req, "cms_publish", type, id, titleOf(type, doc));
  if (SS_REVALIDATE_TYPES.includes(type)) {
    revalidateSite({ type, slug: doc.slug?.current || doc.cellId || "" }).catch(() => {});
  }
  return doc;
}

router.post("/:type/:id/publish", knownType, async (req, res) => {
  if (!ssAtLeast(req, "editor")) return forbidden(res, "editor");
  const { type, id } = req.params;
  try {
    const st = await loadState(res, type, id);
    if (!st) return;
    if (!st.draft) return res.status(409).json({ error: st.wip ? "Send these changes to staging and check them there before publishing." : "Nothing is on staging waiting to be published." });
    const doc = await publishStaged(req, type, id, st.draft);
    res.json({ ...withUrls(st.wip || doc), _id: id, hasDraft: !!st.wip, staged: false, unpublished: false });
  } catch (err) { fail(res, err); }
});

/* Unpublish (editor+): off the site; the published version is kept as unsent work (nothing is lost). */
router.post("/:type/:id/unpublish", knownType, async (req, res) => {
  if (!ssAtLeast(req, "editor")) return forbidden(res, "editor");
  const { type, id } = req.params;
  try {
    const st = await loadState(res, type, id);
    if (!st) return;
    if (!st.published) return res.status(409).json({ error: "It isn't published." });
    const keep = st.wip || cleanDoc(st.published);
    await ssMutate([{ delete: { id } }]);
    await SsCmsChange.updateOne({ docId: id }, { $set: { type, wip: keep, wipAt: new Date(), wipBy: who(req) }, $unset: { publishedAt: 1 },
      $setOnInsert: { docId: id, ownerId: "", ownerName: "" } }, { upsert: true });
    await audit(req, "cms_unpublish", type, id, titleOf(type, st.published));
    if (SS_REVALIDATE_TYPES.includes(type)) revalidateSite({ type, slug: st.published.slug?.current || st.published.cellId || "" }).catch(() => {});
    res.json({ ok: true, _id: id, hasDraft: true, staged: !!st.draft, unpublished: true });
  } catch (err) { fail(res, err); }
});

/* Throw away unsent work (writers: their own story's) or, editor+, the staged version. */
router.delete("/:type/:id/draft", knownType, async (req, res) => {
  const { type, id } = req.params;
  const which = String(req.query.which || "");
  if (which && !["unsent", "staged", "all"].includes(which)) return res.status(400).json({ error: "which must be unsent, staged or all" });
  try {
    const st = await loadState(res, type, id);
    if (!st) return;
    if (!maySave(req, type) || !ownsDoc(req, st.change)) return res.status(403).json({ error: "Writers can change their own stories only.", code: SS_ROLE_FORBIDDEN_CODE });
    const dropWip = which === "unsent" || which === "all" || (!which && !!st.wip);
    const dropStaged = which === "staged" || which === "all" || (!which && !st.wip && !!st.draft);
    if (dropStaged && !ssAtLeast(req, "editor")) return forbidden(res, "editor");
    if (dropStaged && st.draft) await ssMutate([{ delete: { id: draftId(id) } }]);
    if (dropWip) await SsCmsChange.updateOne({ docId: id }, { $set: { wip: null }, $unset: { wipAt: 1, wipBy: 1 } });
    if (dropStaged) await SsCmsChange.updateOne({ docId: id }, { $unset: { stagedAt: 1, stagedBy: 1 } });
    const left = (dropWip ? null : st.wip) || (dropStaged ? null : st.draft) || st.published;
    if (!left) await SsCmsChange.deleteOne({ docId: id });
    await audit(req, "cms_discard_draft", type, id, [dropWip && "unsent", dropStaged && "staged"].filter(Boolean).join(" and "));
    res.json({ ok: true, deleted: !left });
  } catch (err) { fail(res, err); }
});

/* Delete everywhere (admin). */
router.delete("/:type/:id", knownType, async (req, res) => {
  if (!ssAtLeast(req, "admin")) return forbidden(res, "admin");
  const { type, id } = req.params;
  try {
    const st = await loadState(res, type, id);
    if (!st) return;
    if (st.published || st.draft || st.older) await ssMutate([{ delete: { id } }, { delete: { id: draftId(id) } }]);
    await SsCmsChange.deleteOne({ docId: id });
    await audit(req, "cms_delete", type, id, titleOf(type, st.published || st.wip || st.draft));
    if (st.published && SS_REVALIDATE_TYPES.includes(type)) revalidateSite({ type, slug: st.published.slug?.current || "" }).catch(() => {});
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

export { publishStaged, publishedId };
export default router;
