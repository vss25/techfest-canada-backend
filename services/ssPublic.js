/* =========================================================
   What StartupStory's public API may show (Dec 29 2026, docs/startupstory.md §5). Every public answer is built
   from these whitelists, field by field, so nothing else in a row (claimedByEmail, createdBy, lead ids, notes,
   deal values, interview content) can ever leak. Pure. Tests: test/startupstory.test.js.
========================================================= */

import { labelFor } from "./ssPlacements.js";

const s = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
const n = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : null);

/** "Toronto", "ON" → "toronto-on". Pure. */
export function citySlug(city, province) {
  const c = s(city).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const p = s(province).toLowerCase().replace(/[^a-z]/g, "").slice(0, 2);
  return c && p ? `${c}-${p}` : c;
}

export const STARTUP_CARD_FIELDS = ["slug", "name", "tagline", "taglineFr", "logoUrl", "city", "province", "stage", "pillar", "sector"];

/** featured: { [startupSlug]: { type, placement } } of live featured-profile placements. */
export function startupCard(st, featured = {}) {
  const card = {};
  for (const k of STARTUP_CARD_FIELDS) card[k] = s(st?.[k]);
  const f = featured[card.slug];
  card.featured = !!f;
  card.placementLabel = f ? labelFor(f.type, f.placement?.sponsorName) : null;
  return card;
}

export function startupPublic(st, featured = {}) {
  return {
    ...startupCard(st, featured),
    description: s(st?.description), descriptionFr: s(st?.descriptionFr), website: s(st?.website),
    foundedYear: n(st?.foundedYear), teamSize: n(st?.teamSize), totalRaisedCad: n(st?.totalRaisedCad),
    founders: (Array.isArray(st?.founders) ? st.founders : []).map((f) => ({ name: s(f?.name), title: s(f?.title), linkedin: s(f?.linkedin) })),
    socials: { linkedin: s(st?.socials?.linkedin), x: s(st?.socials?.x) },
    verified: !!st?.verified,
  };
}

export function roundPublic(r, startup = null) {
  return {
    id: String(r._id), stage: s(r.stage), amountCad: n(r.amountCad), currency: r.currency === "USD" ? "USD" : "CAD", amountOriginal: n(r.amountOriginal),
    investors: (Array.isArray(r.investors) ? r.investors : []).map(s), announcedAt: r.announcedAt || null, sourceUrl: s(r.sourceUrl), storySlug: s(r.storySlug),
    ...(startup !== null ? { startup: { slug: s(startup?.slug), name: s(startup?.name), logoUrl: s(startup?.logoUrl) } } : {}),
  };
}

/** Public list sort: featured first (by the type's rankBoost), then by name. */
export function sortCards(cards, boosts = {}) {
  return [...cards].sort((a, b) => (Number(b.featured) - Number(a.featured)) || ((boosts[b.slug] || 0) - (boosts[a.slug] || 0))
    || a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}

const escaped = (v) => s(v).slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const escRx = (v) => new RegExp(escaped(v), "i");
const PLAIN = /^[a-z0-9-]{1,40}$/i;

/** ?q=&province=&city=&stage=&pillar=&sector= → a Mongo filter on published startups. Only plain values are used. */
export function publicStartupFilter(q = {}) {
  const f = { status: "published", brands: "startupstory" };
  if (typeof q.province === "string" && /^[A-Za-z]{2}$/.test(q.province)) f.province = q.province.toUpperCase();
  if (typeof q.city === "string" && q.city.trim() && q.city.length <= 80) f.city = new RegExp(`^${escaped(q.city.trim())}$`, "i"); // case-insensitive, literal
  for (const k of ["stage", "pillar", "sector"]) if (typeof q[k] === "string" && PLAIN.test(q[k])) f[k] = q[k];
  if (typeof q.q === "string" && q.q.trim()) { const rx = escRx(q.q.trim()); f.$or = [{ name: rx }, { tagline: rx }, { city: rx }]; }
  return f;
}

/** page / limit from the query: page ≥ 1, 1 ≤ limit ≤ max. */
export function pageOf(q = {}, { defLimit = 24, max = 100 } = {}) {
  const page = Math.max(1, Math.floor(Number(q.page) || 1));
  const limit = Math.min(max, Math.max(1, Math.floor(Number(q.limit) || defLimit)));
  return { page, limit, skip: (page - 1) * limit };
}

export const pagesOf = (total, limit) => Math.max(1, Math.ceil(total / limit));
