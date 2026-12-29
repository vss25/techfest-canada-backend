/* =========================================================
   StartupStory placements (Dec 29 2026, docs/startupstory.md): Featured profiles, partner content, sponsored
   stories, hub sponsors, homepage slots, newsletter sponsors, and any type admins add later.
   Pure: the seed, the live rule, labels, and the checks a booking must pass (appliesTo, dates, maxPerTarget).
   Tests: test/startupstory.test.js.
========================================================= */

import { APPLIES_TO, PRICE_UNITS } from "../models/PlacementType.js";
import { PLACEMENT_STATUSES } from "../models/Placement.js";
import { isCellId } from "./ssTaxonomy.js";

export { APPLIES_TO, PRICE_UNITS, PLACEMENT_STATUSES };

export const PLACEMENT_TYPE_SEED = Object.freeze([
  { key: "featured-profile", name: "Featured profile", appliesTo: "startup", labelEn: "Featured", labelFr: "En vedette", maxPerTarget: 1, rankBoost: 100, priceCad: 49, priceUnit: "month", requiresPayment: true },
  { key: "partner-content", name: "Partner content", appliesTo: "story", labelEn: "Partner content · {sponsor}", labelFr: "Contenu partenaire · {sponsor}", maxPerTarget: 1, rankBoost: 0, priceCad: 1250, priceUnit: "once", requiresPayment: true },
  { key: "sponsored-story", name: "Sponsored story", appliesTo: "story", labelEn: "Sponsored", labelFr: "Commandité", maxPerTarget: 1, rankBoost: 0, priceCad: 1250, priceUnit: "once", requiresPayment: true },
  { key: "hub-sponsor", name: "Hub sponsor", appliesTo: "hub", labelEn: "Presented by {sponsor}", labelFr: "Présenté par {sponsor}", maxPerTarget: 1, rankBoost: 0, priceCad: 2500, priceUnit: "quarter", requiresPayment: true },
  { key: "homepage-slot", name: "Homepage slot", appliesTo: "homepage", labelEn: "Sponsored", labelFr: "Commandité", maxPerTarget: 1, rankBoost: 0, priceCad: 300, priceUnit: "once", requiresPayment: true },
  { key: "newsletter-sponsor", name: "Newsletter sponsor", appliesTo: "newsletter", labelEn: "Sponsored by {sponsor}", labelFr: "Commandité par {sponsor}", maxPerTarget: 1, rankBoost: 0, priceCad: 300, priceUnit: "send", requiresPayment: true },
].map((t) => Object.freeze({ offeringKey: t.key, active: true, ...t })));

const time = (d) => (d ? new Date(d).getTime() : NaN);

/** Is this placement live now? status "live", or "scheduled" and now between its dates (an open end = no end);
    never "awaiting-payment" when the type needs payment (that status is never live anyway), never ended / cancelled. */
export function isLive(placement, type, now = new Date()) {
  if (!placement) return false;
  const st = placement.status;
  if (st === "cancelled" || st === "ended") return false;
  if (st === "awaiting-payment") return false;
  if (type && type.active === false) return false;
  const t = time(now);
  const starts = time(placement.startsAt), ends = time(placement.endsAt);
  if (Number.isFinite(ends) && t >= ends) return false; // past its end: never live, whatever the status says
  if (st === "live") return true;
  if (st === "scheduled") return Number.isFinite(starts) && t >= starts;
  return false;
}

/** { en, fr } with {sponsor} filled in (and a dangling " · " left over when there's no sponsor, removed). */
export function labelFor(type, sponsorName = "") {
  const sponsor = String(sponsorName || "").trim();
  const fill = (s) => String(s || "").replace(/\{sponsor\}/g, sponsor).replace(/\s*·\s*$/, "").replace(/\s+(par|by)\s*$/i, "").trim();
  return { en: fill(type?.labelEn || type?.name || ""), fr: fill(type?.labelFr || type?.labelEn || type?.name || "") };
}

const overlaps = (a, b) => {
  const aS = Number.isFinite(time(a.startsAt)) ? time(a.startsAt) : -Infinity, aE = Number.isFinite(time(a.endsAt)) ? time(a.endsAt) : Infinity;
  const bS = Number.isFinite(time(b.startsAt)) ? time(b.startsAt) : -Infinity, bE = Number.isFinite(time(b.endsAt)) ? time(b.endsAt) : Infinity;
  return aS < bE && bS < aE;
};

/** Does this target id fit the target type? (a cell id for hubs, a date for newsletters, a slug otherwise) */
export function targetIdProblem(targetType, targetId) {
  const id = String(targetId || "").trim();
  if (!id || id.length > 160) return "Choose what this placement is on.";
  if (targetType === "hub" && !isCellId(id)) return "A hub is a 5x5 cell like ai-health.";
  if (targetType === "newsletter" && !/^\d{4}-\d{2}-\d{2}$/.test(id)) return "A newsletter placement is on one send date, like 2027-01-15.";
  if (targetType !== "hub" && targetType !== "newsletter" && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) return "Use the address (slug) of what it's on: small letters, numbers and dashes.";
  return "";
}

/** A booking (create or the result of an edit) → "" when fine, else what's wrong. `others` = the same type's other
    placements on the same target (any status; cancelled and ended ones don't count). */
export function placementProblem(p, type, others = []) {
  if (!type) return "Unknown placement type.";
  if (!PLACEMENT_STATUSES.includes(p.status || "scheduled")) return "Unknown status.";
  if (p.targetType !== type.appliesTo) return `A ${type.name} goes on a ${type.appliesTo}, not a ${p.targetType || "nothing"}.`;
  const idProblem = targetIdProblem(p.targetType, p.targetId);
  if (idProblem) return idProblem;
  const s = time(p.startsAt), e = time(p.endsAt);
  if (p.startsAt && !Number.isFinite(s)) return "The start date isn't a date.";
  if (p.endsAt && !Number.isFinite(e)) return "The end date isn't a date.";
  if (Number.isFinite(s) && Number.isFinite(e) && e <= s) return "The end must be after the start.";
  if (/\{sponsor\}/.test(`${type.labelEn || ""}${type.labelFr || ""}`) && !String(p.sponsorName || "").trim()) return "This placement's label names the sponsor: add the sponsor's name.";
  const max = Number(type.maxPerTarget) || 0;
  if (max > 0 && !["cancelled", "ended"].includes(p.status)) {
    const clash = others.filter((o) => String(o._id) !== String(p._id || "") && o.typeKey === type.key && o.targetType === p.targetType
      && o.targetId === p.targetId && !["cancelled", "ended"].includes(o.status) && overlaps(o, p));
    if (clash.length >= max) return `There ${max === 1 ? "is already a" : `are already ${max}`} ${type.name} on this ${p.targetType} for those dates.`;
  }
  return "";
}

/** PlacementType body → { ok, value } or { ok: false, error }. `creating`: key, name and appliesTo needed. */
export function cleanPlacementType(body, { creating = false } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const v = {};
  const str = (x, max) => String(x ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  if (creating || b.key !== undefined) {
    if (!creating) return { ok: false, error: "A placement type's key can't change." };
    const key = str(b.key, 60).toLowerCase();
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(key)) return { ok: false, error: "The key uses small letters, numbers and dashes." };
    v.key = key;
  }
  if (creating || b.name !== undefined) { v.name = str(b.name, 80); if (!v.name) return { ok: false, error: "Give it a name." }; }
  if (creating || b.appliesTo !== undefined) {
    if (!APPLIES_TO.includes(b.appliesTo)) return { ok: false, error: `appliesTo must be one of: ${APPLIES_TO.join(", ")}` };
    v.appliesTo = b.appliesTo;
  }
  for (const k of ["labelEn", "labelFr", "offeringKey"]) if (b[k] !== undefined) v[k] = str(b[k], 120);
  for (const k of ["maxPerTarget", "rankBoost", "priceCad"]) {
    if (b[k] === undefined) continue;
    const n = Number(b[k]);
    if (!Number.isFinite(n) || n < (k === "rankBoost" ? -1000 : 0) || n > 1e7) return { ok: false, error: `${k} must be a number` };
    v[k] = k === "maxPerTarget" ? Math.floor(n) : n;
  }
  if (b.priceUnit !== undefined) { if (!PRICE_UNITS.includes(b.priceUnit)) return { ok: false, error: `priceUnit must be one of: ${PRICE_UNITS.join(", ")}` }; v.priceUnit = b.priceUnit; }
  for (const k of ["requiresPayment", "active"]) if (b[k] !== undefined) v[k] = b[k] === true || b[k] === "true";
  return { ok: true, value: v };
}

/** Placement body → { ok, value } or { ok: false, error } (shape only; placementProblem checks it against its type). */
export function cleanPlacement(body, { creating = false } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const v = {};
  const str = (x, max) => String(x ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  for (const k of ["typeKey", "targetType", "targetId"]) {
    if (b[k] === undefined) { if (creating) return { ok: false, error: `${k} is required` }; continue; }
    v[k] = str(b[k], 160);
  }
  if (b.sponsorName !== undefined) v.sponsorName = str(b.sponsorName, 120);
  if (b.notes !== undefined) v.notes = String(b.notes ?? "").slice(0, 2000);
  for (const k of ["startsAt", "endsAt"]) {
    if (b[k] === undefined) continue;
    if (b[k] === null || b[k] === "") { v[k] = null; continue; }
    const d = new Date(b[k]);
    if (Number.isNaN(d.getTime())) return { ok: false, error: `${k} isn't a date` };
    v[k] = d;
  }
  if (b.status !== undefined) { if (!PLACEMENT_STATUSES.includes(b.status)) return { ok: false, error: "Unknown status" }; v.status = b.status; }
  for (const k of ["leadId", "sponsorStartupId"]) {
    if (b[k] === undefined) continue;
    if (b[k] === null || b[k] === "") { v[k] = null; continue; }
    if (!/^[a-f0-9]{24}$/i.test(String(b[k]))) return { ok: false, error: `${k} isn't an id` };
    v[k] = String(b[k]);
  }
  if (creating && !v.status) v.status = "scheduled";
  return { ok: true, value: v };
}

/** A placement as the public API shows it: no lead, notes, dates or who booked it. */
export function placementPublic(p, type) {
  return { typeKey: p.typeKey, targetType: p.targetType, targetId: p.targetId, sponsorName: p.sponsorName || "", label: labelFor(type, p.sponsorName) };
}

/** A placement type for the console. Writers never see prices (placements are editor+ anyway; belt and braces). */
export function placementTypeView(t, role) {
  const out = { key: t.key, name: t.name, appliesTo: t.appliesTo, labelEn: t.labelEn || "", labelFr: t.labelFr || "", maxPerTarget: t.maxPerTarget || 0,
    rankBoost: t.rankBoost || 0, offeringKey: t.offeringKey || "", priceUnit: t.priceUnit || "once", requiresPayment: !!t.requiresPayment, active: t.active !== false };
  if (role !== "writer") out.priceCad = Number(t.priceCad) || 0;
  return out;
}

/** A placement for the console (editors and admins). */
export function placementAdmin(p, type, now = new Date()) {
  return { id: String(p._id), typeKey: p.typeKey, typeName: type?.name || p.typeKey, targetType: p.targetType, targetId: p.targetId,
    sponsorName: p.sponsorName || "", sponsorStartupId: p.sponsorStartupId ? String(p.sponsorStartupId) : null,
    startsAt: p.startsAt || null, endsAt: p.endsAt || null, leadId: p.leadId ? String(p.leadId) : null, status: p.status,
    live: isLive(p, type, now), label: labelFor(type, p.sponsorName), notes: p.notes || "", createdBy: p.createdBy || "",
    createdAt: p.createdAt || null, updatedAt: p.updatedAt || null };
}

/** Mongo filter for the placements that may be live now (isLive still decides). */
export function maybeLiveFilter(now = new Date()) {
  return { status: { $in: ["live", "scheduled"] }, $and: [
    { $or: [{ endsAt: null }, { endsAt: { $gt: now } }] },
    { $or: [{ status: "live" }, { startsAt: { $lte: now } }] },
  ] };
}
