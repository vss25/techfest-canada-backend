/* =========================================================
   StartupStory's startups, funding rounds, Get featured submissions and leads (Dec 29 2026,
   docs/startupstory.md §3 and §6). Pure: input cleaning, the CSV import, the submission → Startup + Lead plan,
   and what each role may see of a lead (writers never get dealSize). Tests: test/startupstory.test.js.
========================================================= */

import { STARTUP_STAGES, STARTUP_STATUSES } from "../models/Startup.js";
import { ROUND_STATUSES } from "../models/FundingRound.js";
import { isPillar, isSector, PILLAR_KEYS, SECTOR_KEYS } from "./ssTaxonomy.js";
import { cleanLinkHref } from "./portableText.js";

export const SS_FEATURE_FORM = "startupstory-feature";
export const SUBMISSION_STATUSES = ["new", "shortlisted", "declined", "spam"];
export const SS_STAGES = ["new", "contacted", "proposal", "won", "nurture", "lost"];
export const PROVINCES = ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"];

const str = (v, max = 200) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[ \t]+/g, " ").trim().slice(0, max);
const isEmail = (v) => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(String(v || ""));

/** "Acme Robotics Inc." → "acme-robotics-inc". Pure. */
export function slugify(v) {
  return String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/g, "");
}
/** Company name → TTFC's Company nameKey style (lowercase letters and digits). */
export const nameKeyOf = (v) => String(v ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\b(inc|ltd|corp|llc|limited|incorporated)\b\.?/g, "").replace(/[^a-z0-9]/g, "");

/** "https://www.acme.ca/about" → "acme.ca"; "" when it isn't a website. */
export function domainOf(website) {
  let u = String(website ?? "").trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; }
}
export const emailDomain = (email) => String(email || "").toLowerCase().split("@")[1] || "";
/** Does this email belong to the startup's website (same domain or a subdomain of it)? */
export function emailMatchesWebsite(email, website) {
  const d = emailDomain(email), w = domainOf(website);
  return !!d && !!w && (d === w || d.endsWith(`.${w}`));
}

const cleanUrl = (v) => {
  const t = str(v, 500);
  if (!t) return "";
  return cleanLinkHref(/^https?:\/\//i.test(t) ? t : `https://${t}`);
};
const num = (v, { min = 0, max = 1e12, int = false } = {}) => {
  if (v === "" || v === null || v === undefined) return null;
  const x = Number(String(v).replace(/[, $]/g, ""));
  if (!Number.isFinite(x) || x < min || x > max) return undefined;
  return int ? Math.floor(x) : x;
};

/** Startup body (console) → { ok, value } or { ok: false, error }. */
export function cleanStartupInput(body, { creating = false } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const v = {};
  if (creating || b.name !== undefined) { v.name = str(b.name, 160); if (!v.name) return { ok: false, error: "Give the startup a name." }; }
  if (b.slug !== undefined || creating) {
    const sl = slugify(b.slug || v.name || "");
    if (!sl) return { ok: false, error: "The address (slug) needs letters or numbers." };
    v.slug = sl;
  }
  for (const [k, max] of [["tagline", 200], ["taglineFr", 200], ["city", 80], ["nameKey", 120]]) if (b[k] !== undefined) v[k] = str(b[k], max);
  for (const k of ["description", "descriptionFr"]) if (b[k] !== undefined) v[k] = String(b[k] ?? "").slice(0, 5000).trim();
  for (const k of ["website", "logoUrl"]) {
    if (b[k] === undefined) continue;
    v[k] = cleanUrl(b[k]);
    if (str(b[k]) && !v[k]) return { ok: false, error: `${k} isn't a link` };
  }
  if (b.province !== undefined) {
    const p = str(b.province, 2).toUpperCase();
    if (p && !PROVINCES.includes(p)) return { ok: false, error: "Province must be a 2-letter code like ON or QC." };
    v.province = p;
  }
  if (b.stage !== undefined) { const st = str(b.stage, 20).toLowerCase(); if (st && !STARTUP_STAGES.includes(st)) return { ok: false, error: `stage must be one of: ${STARTUP_STAGES.join(", ")}` }; v.stage = st; }
  if (b.pillar !== undefined) { const p = str(b.pillar, 20); if (p && !isPillar(p)) return { ok: false, error: `pillar must be one of: ${PILLAR_KEYS.join(", ")}` }; v.pillar = p; }
  if (b.sector !== undefined) { const x = str(b.sector, 20); if (x && !isSector(x)) return { ok: false, error: `sector must be one of: ${SECTOR_KEYS.join(", ")}` }; v.sector = x; }
  for (const [k, o] of [["foundedYear", { min: 1900, max: 2100, int: true }], ["teamSize", { min: 0, max: 1e6, int: true }], ["totalRaisedCad", { min: 0 }]]) {
    if (b[k] === undefined) continue;
    const x = num(b[k], o);
    if (x === undefined) return { ok: false, error: `${k} must be a number` };
    v[k] = x;
  }
  if (b.founders !== undefined) {
    if (!Array.isArray(b.founders)) return { ok: false, error: "founders must be a list" };
    v.founders = b.founders.slice(0, 12).map((f) => ({ name: str(f?.name, 120), title: str(f?.title, 120), linkedin: cleanUrl(f?.linkedin), personId: str(f?.personId, 40) })).filter((f) => f.name);
  }
  if (b.socials !== undefined) v.socials = { linkedin: cleanUrl(b.socials?.linkedin), x: cleanUrl(b.socials?.x) };
  if (b.verified !== undefined) v.verified = b.verified === true || b.verified === "true";
  if (b.status !== undefined) { if (!STARTUP_STATUSES.includes(b.status)) return { ok: false, error: `status must be one of: ${STARTUP_STATUSES.join(", ")}` }; v.status = b.status; }
  return { ok: true, value: v };
}

/** Funding round body → { ok, value } or { ok: false, error }. */
export function cleanRound(body, { creating = false } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const v = {};
  if (creating || b.startupId !== undefined) { if (!/^[a-f0-9]{24}$/i.test(String(b.startupId || ""))) return { ok: false, error: "Choose the startup." }; v.startupId = String(b.startupId); }
  if (b.stage !== undefined) v.stage = str(b.stage, 40);
  if (b.currency !== undefined) { if (!["CAD", "USD"].includes(b.currency)) return { ok: false, error: "currency must be CAD or USD" }; v.currency = b.currency; }
  for (const k of ["amountCad", "amountOriginal"]) {
    if (b[k] === undefined) continue;
    const x = num(b[k]);
    if (x === undefined) return { ok: false, error: `${k} must be a number` };
    v[k] = x;
  }
  if (b.investors !== undefined) {
    const list = Array.isArray(b.investors) ? b.investors : String(b.investors || "").split(/[;,\n]/);
    v.investors = [...new Set(list.map((x) => str(x, 120)).filter(Boolean))].slice(0, 40);
  }
  if (b.announcedAt !== undefined) {
    if (b.announcedAt === null || b.announcedAt === "") v.announcedAt = null;
    else { const d = new Date(b.announcedAt); if (Number.isNaN(d.getTime())) return { ok: false, error: "announcedAt isn't a date" }; v.announcedAt = d; }
  }
  if (b.sourceUrl !== undefined) { v.sourceUrl = cleanUrl(b.sourceUrl); if (str(b.sourceUrl) && !v.sourceUrl) return { ok: false, error: "sourceUrl isn't a link" }; }
  if (b.storySlug !== undefined) { const sl = str(b.storySlug, 120); if (sl && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(sl)) return { ok: false, error: "storySlug: small letters, numbers and dashes" }; v.storySlug = sl; }
  if (b.status !== undefined) { if (!ROUND_STATUSES.includes(b.status)) return { ok: false, error: "status must be draft or published" }; v.status = b.status; }
  if (v.currency === "CAD" && v.amountOriginal != null && v.amountCad == null) v.amountCad = v.amountOriginal;
  return { ok: true, value: v };
}

/* ---------- CSV import (POST /api/console/ss/startups/import) ---------- */

export const IMPORT_COLUMNS = ["name", "website", "city", "province", "stage", "pillar", "sector", "founderName", "linkedin"];
export const IMPORT_MAX_ROWS = 2000;

/** Split CSV text into rows (quotes, doubled quotes, commas and newlines inside quotes). Pure. */
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", q = false;
  const src = String(text ?? "").replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && src[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim()));
}

/** CSV text → { docs: [startup values], skipped: [{ line, reason }] }. Never subscribes anyone. */
export function planImport(text, { existingSlugs = new Set() } = {}) {
  const rows = parseCsv(text);
  if (!rows.length) return { error: "The file is empty." };
  const head = rows[0].map((h) => String(h).trim().replace(/\s+/g, "").toLowerCase());
  const col = Object.fromEntries(IMPORT_COLUMNS.map((c) => [c, head.indexOf(c.toLowerCase())]));
  if (col.name < 0) return { error: `The first row must name the columns: ${IMPORT_COLUMNS.join(", ")}` };
  if (rows.length - 1 > IMPORT_MAX_ROWS) return { error: `At most ${IMPORT_MAX_ROWS} rows at a time.` };
  const docs = [], skipped = [];
  const taken = new Set(existingSlugs);
  rows.slice(1).forEach((r, i) => {
    const get = (c) => (col[c] >= 0 ? r[col[c]] ?? "" : "");
    const body = { name: get("name"), website: get("website"), city: get("city"), province: get("province"), stage: String(get("stage")).toLowerCase(),
      pillar: String(get("pillar")).toLowerCase(), sector: String(get("sector")).toLowerCase() };
    const founder = str(get("founderName"), 120);
    if (founder) body.founders = [{ name: founder, linkedin: get("linkedin") }];
    const c = cleanStartupInput(body, { creating: true });
    if (!c.ok) { skipped.push({ line: i + 2, reason: c.error }); return; }
    if (taken.has(c.value.slug)) { skipped.push({ line: i + 2, reason: `already in the directory (${c.value.slug})` }); return; }
    taken.add(c.value.slug);
    docs.push({ ...c.value, nameKey: nameKeyOf(c.value.name), status: "draft", source: "import" });
  });
  return { docs, skipped };
}

/* ---------- The Get featured form (POST /api/forms/startupstory-feature) ---------- */

/** Body → { ok, value } | { ok: false, field, error }. consent must be true. */
export function validateFeatureSubmission(body) {
  const b = body && typeof body === "object" ? body : {};
  const v = {
    company: str(b.company, 160), website: str(b.website, 300), founderName: str(b.founderName, 120), email: str(b.email, 200).toLowerCase(),
    city: str(b.city, 80), province: str(b.province, 2).toUpperCase(), stage: str(b.stage, 20).toLowerCase(),
    pillar: str(b.pillar, 20), sector: str(b.sector, 20), locale: b.locale === "fr" ? "fr" : "en",
  };
  for (let i = 1; i <= 5; i++) v[`prompt${i}`] = String(b[`prompt${i}`] ?? "").slice(0, 3000).trim();
  if (!v.company) return { ok: false, field: "company", error: "Tell us your company's name." };
  if (!v.founderName) return { ok: false, field: "founderName", error: "Tell us your name." };
  if (!isEmail(v.email)) return { ok: false, field: "email", error: "Enter a valid email address." };
  if (v.website && !domainOf(v.website)) return { ok: false, field: "website", error: "That website doesn't look right." };
  if (v.province && !PROVINCES.includes(v.province)) return { ok: false, field: "province", error: "Choose a province or territory." };
  if (v.stage && !STARTUP_STAGES.includes(v.stage)) v.stage = "";
  if (v.pillar && !isPillar(v.pillar)) v.pillar = "";
  if (v.sector && !isSector(v.sector)) v.sector = "";
  if (b.consent !== true) return { ok: false, field: "consent", error: "Please agree so we can contact you about your story." };
  return { ok: true, value: v };
}

/** The FormSubmission row for a feature submission. Fields beyond the shared columns go in `fields`. */
export function submissionDoc(v, { userAgent = "", page = "", referrer = "" } = {}) {
  const { company, founderName, email, locale, ...rest } = v;
  return { form: SS_FEATURE_FORM, name: founderName, email, company, message: v.prompt1 || "", fields: { ...rest, consent: true }, locale,
    page: str(page, 300), referrer: str(referrer, 300), userAgent: str(userAgent, 300), source: "website", status: "new", emailStatus: "sending" };
}

/** An existing startup for this submission, by website domain then by name key; else the values for a new draft. */
export function matchStartup(v, candidates = []) {
  const d = domainOf(v.website), key = nameKeyOf(v.company);
  return candidates.find((c) => d && domainOf(c.website) === d) || candidates.find((c) => key && (c.nameKey || nameKeyOf(c.name)) === key) || null;
}
export function newStartupFromSubmission(v) {
  const c = cleanStartupInput({ name: v.company, website: v.website, city: v.city, province: v.province, stage: v.stage, pillar: v.pillar, sector: v.sector,
    founders: [{ name: v.founderName }] }, { creating: true });
  return { ...(c.ok ? c.value : { name: v.company, slug: slugify(v.company) || "startup" }), nameKey: nameKeyOf(v.company), status: "draft", source: "submission" };
}
export function leadFromSubmission(v, { startupId = null, source = "startupstory-feature" } = {}) {
  return { leadName: v.founderName || v.company, companyName: v.company, email: v.email, website: v.website, city: v.city, country: "Canada",
    brand: "startupstory", ssStage: "new", source, startupId, notes: "" };
}

/** Patch body for a submission (editor+). */
export function cleanSubmissionStatus(body) {
  const st = String(body?.status || "");
  if (!SUBMISSION_STATUSES.includes(st)) return { ok: false, error: `status must be one of: ${SUBMISSION_STATUSES.join(", ")}` };
  return { ok: true, status: st, publishStartup: body?.publishStartup === true };
}

/** A submission row for the console (any role: no lead money in it). */
export function submissionView(s) {
  const f = s.fields || {};
  return { id: String(s._id), status: s.status || "new", company: s.company || "", founderName: s.name || "", email: s.email || "", website: f.website || "",
    city: f.city || "", province: f.province || "", stage: f.stage || "", pillar: f.pillar || "", sector: f.sector || "", locale: s.locale || "en",
    prompts: [1, 2, 3, 4, 5].map((i) => f[`prompt${i}`] || ""), startupId: s.startupId ? String(s.startupId) : null, leadId: s.leadId ? String(s.leadId) : null,
    spam: !!s.spam, createdAt: s.createdAt || null, updatedAt: s.updatedAt || null };
}

/* ---------- Leads ---------- */

/** A StartupStory lead for the console. Writers never get dealSize (or anything about money). */
export function leadView(l, role) {
  const out = { id: String(l._id), leadName: l.leadName || "", companyName: l.companyName || "", email: l.email || "", website: l.website || "", city: l.city || "",
    ssStage: l.ssStage || "new", source: l.source || "", startupId: l.startupId ? String(l.startupId) : null, offeringKeys: l.offeringKeys || [],
    assignedTo: l.assignedTo || null, assignedToName: l.assignedToName || null, followUpDate: l.followUpDate || "", notes: l.notes || "",
    contactLog: (Array.isArray(l.contactLog) ? l.contactLog : []).slice(-50).map((c) => ({ date: c?.date || "", method: c?.method || "", notes: c?.notes || "" })),
    createdAt: l.createdAt || null, updatedAt: l.updatedAt || null };
  if (role !== "writer") out.dealSize = Number(l.dealSize) || 0;
  return out;
}

/** PATCH /leads/:id → { ok, set } or { ok: false, status, error }. dealSize: admins only. */
export function cleanLeadPatch(body, role) {
  const b = body && typeof body === "object" ? body : {};
  const set = {};
  if (b.dealSize !== undefined) {
    if (role !== "admin") return { ok: false, status: 403, error: "Only an admin can set the deal size." };
    const x = num(b.dealSize);
    if (x === undefined || x === null) return { ok: false, status: 400, error: "dealSize must be a number" };
    set.dealSize = x;
  }
  if (b.ssStage !== undefined) { if (!SS_STAGES.includes(b.ssStage)) return { ok: false, status: 400, error: `ssStage must be one of: ${SS_STAGES.join(", ")}` }; set.ssStage = b.ssStage; }
  if (b.assignedTo !== undefined) set.assignedTo = b.assignedTo ? str(b.assignedTo, 40) : null;
  if (b.followUpDate !== undefined) { const d = str(b.followUpDate, 10); if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return { ok: false, status: 400, error: "followUpDate must be like 2027-01-15" }; set.followUpDate = d; }
  if (b.offeringKeys !== undefined) {
    if (!Array.isArray(b.offeringKeys)) return { ok: false, status: 400, error: "offeringKeys must be a list" };
    set.offeringKeys = [...new Set(b.offeringKeys.map((x) => str(x, 60)).filter((x) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(x)))].slice(0, 20);
  }
  const note = b.note !== undefined ? String(b.note ?? "").slice(0, 2000).trim() : "";
  return { ok: true, set, note };
}
