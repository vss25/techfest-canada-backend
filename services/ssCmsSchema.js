/* =========================================================
   StartupStory's Sanity types (Dec 29 2026; project jqlny6yt, never TTFC's 021qtoci; docs/startupstory.md §4).
   The field rules routes/cmsSs.js checks every save against, in the same kinds as TTFC's (services/cmsSchema.js
   patchForFields), plus who may edit each type. Mirrors the schema in the startupstory-web repo. Pure.
========================================================= */

import { CELL_IDS, PILLAR_KEYS, SECTOR_KEYS } from "./ssTaxonomy.js";
import { patchForFields, missingRequiredFor } from "./cmsSchema.js";
import { STARTUP_STAGES } from "../models/Startup.js";

const str = (max) => ({ kind: "string", max });
const req = (rule) => ({ ...rule, required: true });
const oneOf = (...values) => ({ kind: "enum", values });
const bool = { kind: "boolean" };
const ref = { kind: "ref" };
const refs = { kind: "refs" };
const img = { kind: "image" };
const pt = { kind: "portableText" };
const slug = { kind: "slug" };
const date = { kind: "string", max: 40 };                     // an ISO date-time ("2027-01-15T13:00:00Z"), checked by isoDate
const links = { kind: "linkList" };
const slugList = { kind: "strings", maxItems: 20, pattern: /^[a-z0-9]+(-[a-z0-9]+)*$/ };

export const SS_SECTION_SEED = Object.freeze([
  { slug: "feature", title: "Feature", titleFr: "Reportage" },
  { slug: "the-funding-desk", title: "The Funding Desk", titleFr: "Le bureau du financement" },
  { slug: "founder-first", title: "Founder First", titleFr: "Fondateurs d'abord" },
  { slug: "explainer", title: "Explainer", titleFr: "Décryptage" },
  { slug: "heard-around-the-world", title: "Heard Around the World", titleFr: "Entendu dans le monde" },
  { slug: "partner-content", title: "Partner content", titleFr: "Contenu partenaire" },
]);
export const FUNDING_DESK_SECTION_ID = "section-the-funding-desk";
export const sectionIdOf = (sectionSlug) => `section-${sectionSlug}`;

export const SS_CMS_FIELDS = {
  story: {
    title: req(str(200)),
    slug: req(slug),
    dek: str(400),
    heroImage: { ...img, alt: true },
    body: pt,
    section: ref,
    author: ref,
    pillar: oneOf(...PILLAR_KEYS),
    sector: oneOf(...SECTOR_KEYS),
    city: str(80),
    startupSlugs: slugList,
    interviewId: str(40),
    // placementTypeKey and sponsorName are set by the backend when a placement goes live (routes/ssConsole.js);
    // a save from the panel never changes them (SS_BACKEND_ONLY).
    placementTypeKey: str(60),
    sponsorName: str(120),
    publishedAt: date,
    seoTitle: str(120),
    seoDescription: str(300),
    socialText: str(600),
    inDailyStory: bool,
    language: oneOf("en", "fr"),
    fr: { kind: "obj", fields: { title: str(200), dek: str(400), body: pt, status: oneOf("none", "auto", "reviewed") } },
  },
  author: {
    name: req(str(120)), slug: req(slug), role: str(120), photo: img, bio: str(1500), bioFr: str(1500), linkedin: { kind: "url" },
  },
  section: {
    title: req(str(120)), titleFr: str(120), slug: req(slug), description: str(600), descriptionFr: str(600),
  },
  hubCell: {
    cellId: req(oneOf(...CELL_IDS)),
    headline: str(200), headlineFr: str(200), intro: str(1500), introFr: str(1500),
    leadStory: ref,
    modules: { kind: "strings", maxItems: 5, values: ["stories", "startups", "cta", "event", "neighbours"] },
    eventRef: str(80),
  },
  ssHome: {
    leadStory: ref, rail: refs, featuredCells: { kind: "strings", maxItems: 25, values: CELL_IDS }, heardAroundWorld: refs, founderFirst: refs,
  },
  ssSettings: {
    title: str(120), description: str(400), descriptionFr: str(400), nav: links, footerLinks: links,
    // The site's Sanity schema (startupstory-web sanity/schemaTypes/ssSettings.ts) and the panel: one URL per network.
    social: { kind: "obj", fields: { linkedin: { kind: "url" }, x: { kind: "url" }, instagram: { kind: "url" }, youtube: { kind: "url" } } },
    ttfcEvent: { kind: "obj", fields: { name: str(160), dates: str(80), city: str(80), url: { kind: "href" } } },
  },
};

export const SS_CMS_TYPES = Object.keys(SS_CMS_FIELDS);
/** Types with one document whose id is the type's name. */
export const SS_SINGLETONS = { ssHome: "The homepage", ssSettings: "The site settings" };
/** Fields only the backend writes. */
export const SS_BACKEND_ONLY = { story: ["placementTypeKey", "sponsorName"] };
/** Types a writer may list (published only): the story editor's section and author pickers. */
export const SS_WRITER_READABLE = ["story", "section", "author"];
/** Who may save a type: stories are any writer's (their own, editors any); everything else editors and up. */
export const SS_TYPE_MIN_ROLE = { story: "writer", author: "editor", section: "editor", hubCell: "editor", ssHome: "editor", ssSettings: "editor" };
/** Publishing a story or hub cell tells the site to rebuild that page (services/ssRevalidate.js). */
export const SS_REVALIDATE_TYPES = ["story", "hubCell", "ssHome", "ssSettings", "section", "author"];

export const TYPE_LABELS_SS = { story: "Story", author: "Author", section: "Section", hubCell: "Hub", ssHome: "Homepage", ssSettings: "Site settings" };

const isoDate = (s) => /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/.test(s) && !Number.isNaN(new Date(s).getTime());

/** Body → { set, unset, error }, like TTFC's toSanityPatch. Backend-only fields are dropped unless `backend`. */
export function ssPatch(type, body, { creating = false, draft = false, backend = false } = {}) {
  const fields = SS_CMS_FIELDS[type];
  if (!fields) return { set: {}, unset: [], error: "Unknown content type" };
  const b = { ...(body && typeof body === "object" ? body : {}) };
  if (!backend) for (const k of SS_BACKEND_ONLY[type] || []) delete b[k];
  const out = patchForFields(fields, b, { creating, draft });
  if (out.error) return out;
  if (out.set.publishedAt !== undefined && !isoDate(out.set.publishedAt)) return { ...out, error: "publishedAt must be a date like 2027-01-15 or 2027-01-15T13:00:00Z" };
  if (type === "hubCell" && out.set.cellId) out.set.cellId = String(out.set.cellId);
  return out;
}

export const ssMissingRequired = (type, doc) => missingRequiredFor(SS_CMS_FIELDS[type], doc, { slug: "address (slug)", cellId: "hub" });

/** The stage values the console uses for startups; re-exported for the import. */
export { STARTUP_STAGES };
