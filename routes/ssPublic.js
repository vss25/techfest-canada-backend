import express from "express";
import crypto from "node:crypto";
import Startup from "../models/Startup.js";
import FundingRound from "../models/FundingRound.js";
import Placement from "../models/Placement.js";
import PlacementType from "../models/PlacementType.js";
import Taxonomy from "../models/Taxonomy.js";
import Lead from "../models/Lead.js";
import { makeLimiter } from "../services/ticketAccess.js";
import { CELL_IDS, isCellId, loadTaxonomy, splitCellId } from "../services/ssTaxonomy.js";
import { citySlug, pageOf, pagesOf, publicStartupFilter, roundPublic, sortCards, startupCard, startupPublic } from "../services/ssPublic.js";
import { isLive, maybeLiveFilter, placementPublic, PLACEMENT_TYPE_SEED } from "../services/ssPlacements.js";
import { emailMatchesWebsite } from "../services/ssStartups.js";
import { buildClaimEmail, ssEmailDeps } from "../services/ssEmail.js";
import { brandConfig } from "../services/brandAccess.js";

/* =========================================================
   StartupStory's public API (Dec 29 2026, docs/startupstory.md §5), mounted at /api/public:
     GET  /taxonomy/5x5                         the 5x5 (cached 1 h)
     GET  /ss/startups?q=&province=&city=&stage=&pillar=&sector=&page=&limit=   published startups, Featured first
     GET  /ss/startups/:slug                    one published startup, its published rounds and live placements
     POST /ss/startups/:slug/claim { email, name }   a founder claims a profile (→ { ok: true }, whatever happened)
     POST /ss/claims/verify { token }           the link from the claim email
     GET  /ss/funding?limit=&before=            published rounds, newest first
     GET  /ss/cells/summary                     startups per 5x5 cell
     GET  /ss/cells/:cellId/startups?limit=     one cell's startups
     GET  /ss/cities                            cities with published startups
     GET  /ss/placements?targetType=&targetId=  live placements, labels filled in
     GET  /ss/placement-types                   the rate card for /advertise (active types)
   No sign-in. Every answer is built from the whitelists in services/ssPublic.js: never emails, lead data, deal
   values or interview content. GETs: Cache-Control public, s-maxage=300, stale-while-revalidate=600. Rate-limited
   per address (services/ticketAccess.js makeLimiter, as for the other public routes).
   makeSsPublicRouter(deps): the data reads are passed in so tests use fakes (test/startupstory-public.test.js).
========================================================= */

export const CLAIM_TTL_MS = 48 * 60 * 60 * 1000;
const claimKey = () => crypto.createHash("sha256").update(`startupstory-claim:${process.env.CLAIM_SECRET || process.env.JWT_SECRET || ""}`).digest();

/** A signed, expiring claim token (no database row): { s: startupId, e: email, n: name, x: expiry }. */
export function signClaim({ startupId, email, name }, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ s: String(startupId), e: String(email), n: String(name || "").slice(0, 120), x: now + CLAIM_TTL_MS })).toString("base64url");
  const sig = crypto.createHmac("sha256", claimKey()).update(body).digest("base64url");
  return `${body}.${sig}`;
}
export function readClaim(token, now = Date.now()) {
  const [body, sig] = String(token || "").split(".");
  if (!body || !sig || body.length > 2000) return null;
  const want = crypto.createHmac("sha256", claimKey()).update(body).digest("base64url");
  if (want.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  let p;
  try { p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return null; }
  if (!p || typeof p.x !== "number" || p.x < now || !/^[a-f0-9]{24}$/i.test(String(p.s || ""))) return null;
  return { startupId: p.s, email: String(p.e || ""), name: String(p.n || "") };
}

const PUBLIC_CACHE = "public, max-age=60, s-maxage=300, stale-while-revalidate=600";
const isEmail = (v) => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(String(v || ""));
const CARD_SELECT = "slug name tagline taglineFr logoUrl city province stage pillar sector";
const PUBLIC_SELECT = `${CARD_SELECT} description descriptionFr website foundedYear teamSize totalRaisedCad founders socials verified`;

/** The real reads (Mongoose). Each returns plain objects. */
export const defaultSsPublicDeps = () => ({
  taxonomy: () => loadTaxonomy(Taxonomy),
  types: async () => {
    const rows = await PlacementType.find({}).lean();
    if (rows.length) return rows;
    // First read on a fresh database: the seed (the console seeds the collection on its first read too).
    return PLACEMENT_TYPE_SEED.map((t) => ({ ...t }));
  },
  maybeLive: (filter) => Placement.find({ ...filter, ...maybeLiveFilter() }).lean(),
  findStartups: (filter, { skip = 0, limit = 1000 } = {}) => Startup.find(filter).select(CARD_SELECT).sort({ name: 1 }).skip(skip).limit(limit).lean(),
  countStartups: (filter) => Startup.countDocuments(filter),
  startupBySlug: (slug) => Startup.findOne({ slug, status: "published", brands: "startupstory" }).select(PUBLIC_SELECT).lean(),
  startupForClaim: (slug) => Startup.findOne({ slug, status: "published", brands: "startupstory" }).select("_id slug name website claimedByEmail").lean(),
  startupsById: (ids) => Startup.find({ _id: { $in: ids }, status: "published" }).select("_id slug name logoUrl").lean(),
  rounds: (filter, limit) => FundingRound.find(filter).sort({ announcedAt: -1, createdAt: -1 }).limit(limit).lean(),
  cellCounts: () => Startup.aggregate([{ $match: { status: "published", brands: "startupstory", pillar: { $ne: "" }, sector: { $ne: "" } } },
    { $group: { _id: { p: "$pillar", s: "$sector" }, n: { $sum: 1 } } }]),
  cityCounts: () => Startup.aggregate([{ $match: { status: "published", brands: "startupstory", city: { $ne: "" } } },
    { $group: { _id: { c: "$city", p: "$province" }, n: { $sum: 1 } } }]),
  claimStartup: (id, email) => Startup.updateOne({ _id: id }, { $set: { claimedByEmail: email, claimedAt: new Date() } }),
  recordClaimLead: (doc) => Lead.create(doc),
  sendEmail: (msg) => ssEmailDeps.send(msg),
  siteUrl: () => String(process.env.SS_SITE_URL || brandConfig().startupstory.siteUrl).replace(/\/+$/, ""),
});

export function makeSsPublicRouter(deps = defaultSsPublicDeps(), {
  readLimiter = makeLimiter({ max: 240, windowMs: 60 * 1000 }),
  claimIpLimiter = makeLimiter({ max: 5, windowMs: 15 * 60 * 1000 }),
  claimEmailLimiter = makeLimiter({ max: 3, windowMs: 60 * 60 * 1000 }),
  log = console,
} = {}) {
  const router = express.Router();
  const ip = (req) => String(req.ip || "unknown");
  const cached = (res, value = PUBLIC_CACHE) => res.set("Cache-Control", value);
  const oops = (res, err) => { log.error?.("SS PUBLIC ERROR:", err?.name || err?.message || "error"); res.status(500).json({ error: "Something went wrong. Try again." }); };

  router.use((req, res, next) => {
    if (req.method === "GET" && !readLimiter.hit(ip(req))) return res.status(429).json({ error: "Too many requests. Try again in a minute." });
    next();
  });

  /** Live placements of one target type (optionally some ids) with their types: [{ placement, type }]. */
  async function liveOf(targetType, targetIds = null) {
    const types = await deps.types();
    const byKey = new Map(types.map((t) => [t.key, t]));
    const rows = await deps.maybeLive({ targetType, ...(targetIds ? { targetId: { $in: targetIds } } : {}) });
    const now = new Date();
    return rows.map((p) => ({ placement: p, type: byKey.get(p.typeKey) })).filter((x) => x.type && isLive(x.placement, x.type, now));
  }
  /** { [startupSlug]: { type, placement } } for live featured profiles (the type that boosts most wins). */
  async function featuredMap(slugs = null) {
    const live = (await liveOf("startup", slugs)).filter((x) => x.type.key === "featured-profile" || (x.type.rankBoost || 0) > 0);
    const out = {};
    for (const x of live) if (!out[x.placement.targetId] || (x.type.rankBoost || 0) > (out[x.placement.targetId].type.rankBoost || 0)) out[x.placement.targetId] = x;
    return out;
  }

  router.get("/taxonomy/5x5", async (req, res) => {
    try { cached(res, "public, max-age=3600, s-maxage=3600, stale-while-revalidate=7200"); res.json(await deps.taxonomy()); } catch (err) { oops(res, err); }
  });

  router.get("/ss/startups", async (req, res) => {
    try {
      const filter = publicStartupFilter(req.query);
      const { page, limit, skip } = pageOf(req.query, { defLimit: 24, max: 60 });
      const featured = await featuredMap();
      const featuredSlugs = Object.keys(featured);
      // Featured first across pages: the featured ones matching the filter, then the rest by name.
      const [total, top] = await Promise.all([deps.countStartups(filter),
        featuredSlugs.length ? deps.findStartups({ ...filter, slug: { $in: featuredSlugs } }, { limit: 200 }) : []]);
      const boosts = Object.fromEntries(Object.entries(featured).map(([k, v]) => [k, v.type.rankBoost || 0]));
      const topCards = sortCards(top.map((s) => startupCard(s, featured)), boosts);
      const rest = Math.max(0, skip - topCards.length);
      const firstTop = topCards.slice(skip, skip + limit);
      const more = limit - firstTop.length;
      const others = more > 0 ? await deps.findStartups({ ...filter, ...(featuredSlugs.length ? { slug: { $nin: featuredSlugs } } : {}) }, { skip: rest, limit: more }) : [];
      cached(res);
      res.json({ items: [...firstTop, ...others.map((s) => startupCard(s, {}))], total, page, pages: pagesOf(total, limit) });
    } catch (err) { oops(res, err); }
  });

  router.get("/ss/startups/:slug", async (req, res) => {
    try {
      const slug = String(req.params.slug || "");
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return res.status(404).json({ error: "Not found" });
      const st = await deps.startupBySlug(slug);
      if (!st) return res.status(404).json({ error: "Not found" });
      const [featured, rounds, live] = await Promise.all([featuredMap([slug]), deps.rounds({ startupId: st._id, status: "published" }, 50), liveOf("startup", [slug])]);
      cached(res);
      res.json({ startup: startupPublic(st, featured), rounds: rounds.map((r) => roundPublic(r, st)), placements: live.map((x) => placementPublic(x.placement, x.type)) });
    } catch (err) { oops(res, err); }
  });

  router.post("/ss/startups/:slug/claim", async (req, res) => {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 200);
      const name = String(req.body?.name || "").replace(/\s+/g, " ").trim().slice(0, 120);
      if (!isEmail(email)) return res.status(400).json({ ok: false, field: "email", error: "Enter a valid email address." });
      if (!claimIpLimiter.hit(ip(req)) || !claimEmailLimiter.hit(email)) return res.status(429).json({ ok: false, error: "Too many requests. Please try again later." });
      const slug = String(req.params.slug || "");
      const st = /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) ? await deps.startupForClaim(slug) : null;
      if (!st) return res.status(404).json({ ok: false, error: "Not found" });
      if (emailMatchesWebsite(email, st.website)) {
        const link = `${deps.siteUrl()}/startups/${st.slug}/claim?token=${encodeURIComponent(signClaim({ startupId: st._id, email, name }))}`;
        const locale = req.body?.locale === "fr" ? "fr" : "en";
        deps.sendEmail({ to: [email], ...buildClaimEmail({ name, startupName: st.name, link, locale }) })
          .catch((err) => log.error?.("SS CLAIM EMAIL ERROR:", err?.message || "error"));
      } else {
        // Not the startup's own domain: the team checks it by hand.
        await deps.recordClaimLead({ leadName: name || email, companyName: st.name, email, website: st.website || "", brand: "startupstory", ssStage: "new",
          source: "startupstory-claim", startupId: st._id, notes: "Claim from an address outside the startup's website domain: check by hand." });
      }
      res.json({ ok: true });
    } catch (err) { oops(res, err); }
  });

  router.post("/ss/claims/verify", async (req, res) => {
    try {
      if (!claimIpLimiter.hit(ip(req))) return res.status(429).json({ ok: false, error: "Too many requests. Please try again later." });
      const claim = readClaim(req.body?.token);
      if (!claim) return res.status(400).json({ ok: false, error: "This link has expired or isn't valid. Ask for a new one." });
      await deps.claimStartup(claim.startupId, claim.email);
      await deps.recordClaimLead({ leadName: claim.name || claim.email, email: claim.email, brand: "startupstory", ssStage: "new", source: "startupstory-claim",
        startupId: claim.startupId, notes: "Claim verified by email (same domain as the startup's website)." });
      res.json({ ok: true });
    } catch (err) { oops(res, err); }
  });

  router.get("/ss/funding", async (req, res) => {
    try {
      const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit) || 20)));
      const filter = { status: "published" };
      if (req.query.before) { const d = new Date(String(req.query.before)); if (!Number.isNaN(d.getTime())) filter.announcedAt = { $lt: d }; }
      const rounds = await deps.rounds(filter, limit * 2);
      const startups = new Map((await deps.startupsById([...new Set(rounds.map((r) => String(r.startupId)))])).map((s) => [String(s._id), s]));
      // A round shows only when its startup is published too.
      const items = rounds.filter((r) => startups.has(String(r.startupId))).slice(0, limit).map((r) => roundPublic(r, startups.get(String(r.startupId))));
      cached(res);
      res.json({ items });
    } catch (err) { oops(res, err); }
  });

  router.get("/ss/cells/summary", async (req, res) => {
    try {
      const cells = Object.fromEntries(CELL_IDS.map((id) => [id, { startups: 0 }]));
      for (const g of await deps.cellCounts()) { const id = `${g._id?.p}-${g._id?.s}`; if (cells[id]) cells[id].startups = g.n; }
      cached(res);
      res.json({ cells });
    } catch (err) { oops(res, err); }
  });

  router.get("/ss/cells/:cellId/startups", async (req, res) => {
    try {
      const cell = splitCellId(String(req.params.cellId || ""));
      if (!cell) return res.status(404).json({ error: "Unknown cell" });
      const limit = Math.min(60, Math.max(1, Math.floor(Number(req.query.limit) || 12)));
      const rows = await deps.findStartups({ status: "published", brands: "startupstory", pillar: cell.pillar, sector: cell.sector }, { limit: 300 });
      const featured = await featuredMap(rows.map((r) => r.slug));
      const boosts = Object.fromEntries(Object.entries(featured).map(([k, v]) => [k, v.type.rankBoost || 0]));
      cached(res);
      res.json({ items: sortCards(rows.map((s) => startupCard(s, featured)), boosts).slice(0, limit) });
    } catch (err) { oops(res, err); }
  });

  router.get("/ss/cities", async (req, res) => {
    try {
      const bySlug = new Map();
      for (const g of await deps.cityCounts()) {
        const slug = citySlug(g._id?.c, g._id?.p);
        if (!slug) continue;
        const row = bySlug.get(slug) || { slug, city: String(g._id.c || "").trim(), province: String(g._id.p || ""), startups: 0 };
        row.startups += g.n;
        bySlug.set(slug, row);
      }
      cached(res);
      res.json({ items: [...bySlug.values()].sort((a, b) => b.startups - a.startups || a.city.localeCompare(b.city)) });
    } catch (err) { oops(res, err); }
  });

  router.get("/ss/placements", async (req, res) => {
    try {
      const targetType = String(req.query.targetType || "");
      if (!["story", "startup", "hub", "homepage", "newsletter", "city"].includes(targetType)) return res.status(400).json({ error: "targetType must be story, startup, hub, homepage, newsletter or city" });
      const targetId = typeof req.query.targetId === "string" && req.query.targetId ? req.query.targetId.slice(0, 160) : null;
      if (targetType === "hub" && targetId && !isCellId(targetId)) return res.json({ items: [] });
      const live = await liveOf(targetType, targetId ? [targetId] : null);
      cached(res);
      res.json({ items: live.map((x) => placementPublic(x.placement, x.type)) });
    } catch (err) { oops(res, err); }
  });

  router.get("/ss/placement-types", async (req, res) => {
    try {
      const types = (await deps.types()).filter((t) => t.active !== false);
      cached(res);
      res.json({ items: types.map((t) => ({ key: t.key, name: t.name, appliesTo: t.appliesTo, labelEn: t.labelEn || "", labelFr: t.labelFr || "",
        priceCad: Number(t.priceCad) || 0, priceUnit: t.priceUnit || "once" })) });
    } catch (err) { oops(res, err); }
  });

  return router;
}

export default makeSsPublicRouter();
