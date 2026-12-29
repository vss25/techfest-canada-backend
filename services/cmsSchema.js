import { parseVideoUrl } from "./videoLinks.js";
import { cleanPortableText } from "./portableText.js";
/* Field rules for the Sanity types the admin panel edits — mirrors
   techfest-canada/schemaTypes in the website repo. Pure, unit-tested. */

const str = (max) => ({ kind: "string", max });
const url = { kind: "url" };
const href = { kind: "href" };                          // a link: a page of the site ("/…"), https, mailto: or tel: (cleanHref)
const num = { kind: "number" };
const bool = { kind: "boolean" };
const img = { kind: "image" };
const oneOf = (...values) => ({ kind: "enum", values });

const time = { kind: "time" };
const people = { kind: "people" };
const person = { kind: "person" };
const scale = { kind: "number", min: 30, max: 250 };   // logo size, % of the default
const stats = { kind: "stats" };                        // About page numbers: [{ value, suffix?, label, iconName? }]
const date = { kind: "date" };                          // "YYYY-MM-DD"
const images = { kind: "images" };                      // photo gallery: [image] (asset ids), at most 24
const photos = { kind: "photos" };                      // an event's gallery page: [{ image, tag?, alt? }], at most 400 (Dec 6 2026)
const sanityPdf = { kind: "sanityPdf" };                // a PDF uploaded to this project's Sanity files (Admin's upload): its URL
const refs = { kind: "refs" };                          // event ids → [{ _type: "reference", _ref }]
const ref = { kind: "ref" };                            // one document id → { _type: "reference", _ref }
const eventRows = { kind: "eventRows" };                // a partner's Partners page row for each event: [{ event, row }]
const facts = { kind: "facts" };                        // [{ label, value }] — "What we know so far"
const steps = { kind: "steps" };                        // [{ label, when?, done? }] — "Coming next"
const video = { kind: "video" };
const copyTexts = { kind: "copyTexts" };                // website wording changes: [{ match, page?, text }]
const copyMedia = { kind: "copyMedia" };
const copyLinks = { kind: "copyLinks" };                // where website links go: [{ match, page?, url }] (Dec 1 2026)
const invitedGroups = { kind: "invitedGroups" };        // an event's "Who's invited": [{ title, cats: [{ title, orgs: [{ name, logo?, named? }] }] }]
const brandSections = { kind: "brandSections" };        // a sister-brand page: [{ id, status, note?, eyebrow?, heading?, body[], items[], cards[], table[], stats[], faqs[], links[], fields[] }]
const pressItems = { kind: "pressItems" };              // the Newsroom: [{ date, kind, source, title, url, read?, coverage?, reach? }]
const tags = { kind: "tags" };                          // a short list of names or keys: ["ai", "Space Tech"], at most 8, each up to 40 characters
const homeSections = { kind: "homeSections" };       // the home page's sections in order, each shown or hidden: [{ key, on }]                // website picture / video swaps: [{ match, page?, url, alt? }]                        // a YouTube / Vimeo link (services/videoLinks.js); sets provider + videoId too

const LOGO_TYPE = { name: { ...str(100), required: true }, logo: { ...img, required: true }, url, order: num, active: bool, logoScale: scale };

/* Where a partner shows: the website and the apps each have their own switch on
   the same record. Missing = shown; `active` stays the master switch (off = hidden
   everywhere). New partners get both switches on. */
const shown = { ...bool, default: true };
export const SPONSOR_DESCRIPTION_MAX = 600;

/** The shade over an event's hero photo or video (website src/lib/heroShade.js; "default" = the usual fade). */
export const HERO_SHADES = ["default", "light", "strong", "brand", "none"];

/** Per-session live polls / audience Q&A switch (services/sessionLive.js has the rule). */
export const LIVE_MODES = ["auto", "on", "off"];
const liveMode = { ...oneOf(...LIVE_MODES), default: "auto" };

export const SESSION_FORMATS = ["opening", "keynote", "fireside", "panel", "briefing", "provocation", "dialogue", "networking", "break", "awards", "closing", "Performance"];

export const PARTNER_ROWS = ["featured", "ai", "quantum", "cyber", "robotics", "cleantech",
  "health", "bfsi", "supply", "defence", "energy", "ecosystem"];

export const CMS_FIELDS = {
  speaker: {
    name: { ...str(120), required: true },
    title: { ...str(160), required: true },
    company: { ...str(160), required: true },
    bio: str(2000),
    image: { ...img, required: true },
    // Nov 19 2026: the photo as uploaded, kept so the admin's photo studio can redo the speaker photo.
    imageOriginal: img,
    order: { ...num, required: true },
    rowPosition: num,
    featured: bool,
    speakerType: oneOf("speaker", "keynote", "panelist", "moderator"),
    techPillar: oneOf("ai", "cybersecurity", "cloud-data", "emerging-tech"),
    sector: oneOf("healthcare-life-sci", "manufacturing-supply", "government", "financial-services", "energy", "media"),
    linkedin: url, twitter: url, github: url, website: url,
    events: refs,                             // which events this speaker appears on (empty = every event)
  },
  partner: {
    name: { ...str(120), required: true },
    category: { ...oneOf("partnersAndSupporters", "governmentPartners", "industryAssociates", "academicResearchInstitutions",
      "corporateEnterprisePartners", "startupEcosystemPartners", "internationalTradeBodies", "other"), required: true },
    logo: { ...img, required: true },
    url, order: num, active: bool, logoScale: scale,
    // Partners page row (website src/data/partnerMatrix.js): paid partners, 5 tech pillars, 5 applied sectors, ecosystem
    matrixGroup: oneOf(...PARTNER_ROWS),
    // Nov 18 2026: a partner can sit in a different row for each event (Featured in Vancouver,
    // AI in Toronto). An event without its own row uses matrixGroup.
    events: refs,                             // which events it shows on (empty = every event)
    eventRows,
    // Sponsors = partners in the "featured" row (paid partners). The apps show this on
    // their Sponsors cards; the website as a tooltip on the logo.
    description: str(SPONSOR_DESCRIPTION_MAX),
    showOnWebsite: shown,
    showInApp: shown,
  },
  sponsor: LOGO_TYPE,
  sponsorMarquee: LOGO_TYPE,
  homeSponsor: LOGO_TYPE,
  // partnersShowCurrentYear (Nov 18 2026): the Partners page opens on the most recently completed
  // year's partners; on = it opens on the current year's instead.
  siteSettings: { attendeesCarouselEnabled: bool, speakersEnabled: bool, partnersShowCurrentYear: bool },
  // The About page (website src/components/AboutUs.tsx): only its numbers are edited here; other fields are left as they are.
  aboutContent: { stats },
  // One agenda slot. Mirrors the website's src/data/agenda.js shape.
  session: {
    sessionId: str(40),                       // stable id used by the app ("d1-06")
    day: { ...oneOf(1, 2), required: true },
    time: { ...time, required: true },        // "HH:MM", 24-hour, Toronto time
    endTime: { ...time, required: true },
    title: { ...str(200), required: true },
    type: str(60),                            // label shown on the card, e.g. "Fireside Chat"
    format: oneOf(...SESSION_FORMATS),        // drives the colour/style
    featured: bool,
    isBreak: bool,
    // Nov 26 2026 (the owner: "select multiple tech pillars, or multiple sectors … add a custom sector or a
    // pillar"). `pillars` / `sectors` hold every one chosen: a built-in key ("ai", "climate" = Clean Tech,
    // "fintech"…) or the name of one staff added ("Space Tech"). `pillar` / `sector` stay as the first of each,
    // so everything that reads a single value keeps working.
    pillar: str(40),
    sector: str(40),
    pillars: tags,
    sectors: tags,
    speakers: people,                         // [{ name, org?, tentative? }]
    moderator: person,                        // { name, org? }
    stage: str(80),
    description: str(1500),
    // Nov 25 2026 (the owner): a picture, GIF or short video on the session's card (the website's agenda cards).
    image: img,                               // a photo
    mediaUrl: url,                            // a GIF or MP4 uploaded with /cms/upload-file (the website plays only our own uploads)
    // "auto" (on when there's a moderator, never keynotes or breaks) | "on" | "off"; missing = "auto"
    polls: liveMode,
    qa: liveMode,
    events: refs,                             // which events this session belongs to (empty = every event)
  },
  // One TTFC event's public page (website src/lib/events.js + src/redesign). Edited as a draft,
  // previewed on the website, then published (routes/cms.js: ?draft=1, /publish).
  event: {
    name: { ...str(120), required: true },
    city: { ...str(60), required: true },
    type: { ...oneOf("briefing", "main-event"), required: true },
    year: { ...num, required: true },
    startDate: date,
    endDate: date,
    statusNote: str(120),                     // "February 2027 · One day" while the day isn't fixed
    venueName: str(160),
    venueAddress: str(300),
    description: str(3000),
    heroImage: img,                           // the previous design's top photo (still read by the old pages)
    citySkyline: img,                         // "City photo" on the approved design (redesign step 2)
    heroVideoUrl: url,
    heroShade: { ...oneOf(...HERO_SHADES), default: "default" },   // the shade over the hero photo / video (Nov 25 2026)
    heroMedia: oneOf("photo", "video"),       // what the top of the page shows, on phones and computers (unset: the video when there is one)
    heroFocus: { kind: "number", min: 0, max: 100 },  // framing: 0 = show the top, 100 = the bottom (unset: the design's own)
    heroHeight: oneOf("standard", "tall", "full"),   // how tall the top of the page is (unset: standard)
    photoCredit: str(200),                    // shown on the photo, e.g. "Photo: Kyle Pearce, CC BY-SA 2.0"
    // "Why come" on the event page (Nov 25 2026, the owner): its words, and a photo, GIF or video in the box beside
    // them (website src/lib/whyCome.js). Unset = the design's words (the Vancouver text only on Vancouver) and photo.
    whyEyebrow: str(40),
    whyHeading: str(160),
    whyBody: str(1500),
    whyMedia: oneOf("default", "image", "video"),   // what the box shows (unset: video, else image, else the design's photo)
    whyImage: img,                            // a photo or an animated GIF (GIFs are served as uploaded)
    whyVideoUrl: url,                         // a silent loop uploaded like the hero video (Sanity file CDN)
    whyPoster: img,                           // the video's first frame, picked in the admin
    whyHeight: oneOf("s", "m", "l"),          // box height: 260 / 340 / 440 px on computers (unset: m, the design's)
    whyFit: oneOf("cover", "contain"),        // fill the box (cropped) or show it whole (unset: cover)
    whyFocusX: { kind: "number", min: 0, max: 100 },  // framing when cropped, % from the left (unset: centre)
    whyFocusY: { kind: "number", min: 0, max: 100 },  // % from the top (unset: centre)
    whyLoop: { ...bool, default: true },      // the video loops (off: plays once and stays on its last frame)
    theme: str(120),                          // "Energy & Critical Infrastructure"
    tagline: str(240),                        // one line under the event name
    formatLine: str(120),                     // "One day · 8 sessions"
    audience: str(160),                       // "150 senior delegates"
    pageMode: { ...oneOf("auto", "coming-soon", "full"), default: "auto" },
    knownSoFar: facts,
    comingNext: steps,
    notifyHeading: str(120),
    showReport: { ...bool, default: true },   // the Toronto 2026 post-show report card
    gallery: images,                          // photo strip on the event page (redesign step 2)
    // Until this event has its own speakers / partners, the page shows another event's (Nov 22 2026, the owner):
    // which event, which people or logos (empty = featured first), and the note above them. Empty = Toronto 2026.
    standInSpeakersFrom: ref,
    standInSpeakers: refs,
    standInSpeakersHeading: str(120),
    standInSpeakersText: str(500),
    standInPartnersFrom: ref,
    standInPartners: refs,
    standInPartnersHeading: str(120),
    standInPartnersText: str(500),
    // Dec 1 2026, the owner ("I want to be able to edit everything on the current website from the admin panel"):
    // the Exhibit page shows "Coming soon" until this is on; then its booth packages and floor plan.
    exhibitOpen: bool,
    // "Who's invited" on the event page (empty = the website's built-in list, if it has one) and the note under it.
    invited: invitedGroups,
    invitedNote: str(400),
    // The Exhibit section on the event page (Dec 6 2026, the owner: "I need this to be turned on and off. I also need
    // this to be fully editable"). Unset = the design's own words, links and floor plan box. {city} in the heading
    // and text is the event's city. Website: src/lib/exhibitSection.js.
    exhibitShow: { ...bool, default: true },  // off: the section isn't on the event page (phone or computer)
    exhibitHeading: str(160),                 // "Put your product in front of {city}'s buyers."
    exhibitText: str(800),                    // the paragraph under it (computers; phones show heading, box and links)
    exhibitLink1Label: str(60),               // "Become an exhibitor →" ("" with a link = the design's words)
    exhibitLink1Url: href,                    // unset = the event's Exhibit page
    exhibitLink2Label: str(60),               // "See who's exhibiting →"
    exhibitLink2Url: href,                    // unset = the event's Exhibitors page
    exhibitLink2Show: { ...bool, default: true },
    exhibitFloorImage: img,                   // the floor plan picture in the box (unset: the note below)
    exhibitFloorNote: str(200),               // "The floor plan is published closer to the event."
    exhibitFloorLinkLabel: str(60),           // "View the floor plan →"
    exhibitFloorLinkUrl: href,                // e.g. the floor plan PDF (unset: the event's floor plan as before)
    exhibitFloorLinkShow: { ...bool, default: true },
    // Dec 6 2026 (the owner: "Post the Event Each events will also have a gallery page. Each Event will also have its
    // own brochure that customers can download after providing their details from that event page"). Approved boards
    // 19–22 of the design canvas. Website: /<city>/<year>/<type>/gallery and the event page's Brochure section.
    galleryPhotos: photos,                    // the gallery page's photos, in order, each with an optional tag and description
    galleryCover: img,                        // the gallery page's top picture (unset: the first photo)
    galleryCredit: str(120),                  // "Photos by …"
    galleryShow: oneOf("auto", "on", "off"),  // auto (unset): once the event has started and has photos
    brochurePdf: sanityPdf,                   // this event's brochure (unset: no Brochure section on the event page)
    brochureTitle: str(120),                  // "The City Briefing - Vancouver brochure" (unset: "<event name> brochure")
    brochurePages: { kind: "number", min: 1, max: 200 },
    brochureCover: img,                       // its cover beside the form (unset: a plain card)
  },
  // A YouTube or Vimeo video shown on the website (Nov 18 2026). Only the link is stored; the
  // provider streams it. Where it shows: the home page, the Media page, chosen events, chosen speakers.
  video: {
    title: { ...str(160), required: true },
    url: { ...video, required: true },
    provider: oneOf("youtube", "vimeo"),      // set from the link
    videoId: str(40),                         // set from the link
    thumbnailUrl: url,
    description: str(500),
    recordedOn: date,
    showOnHome: bool,
    showOnMedia: { ...bool, default: true },
    events: refs,                             // event pages it shows on
    speakers: refs,                           // speakers' talks
    order: num,
    active: { ...bool, default: true },
  },
  // The home page (redesign step 2): one document, id "homePage". Edited as a draft, previewed, then published.
  homePage: {
    heroEyebrow: str(120),
    heroHeadline: str(160),
    heroText: str(400),
    heroImage: img,
    heroVideoUrl: url,
    heroVideoMobileUrl: url,                  // Dec 2 2026: the portrait cut phones play instead of the wide video
    primaryCtaLabel: str(40),
    primaryCtaUrl: str(300),
    secondaryCtaLabel: str(40),
    secondaryCtaUrl: str(300),
    eventsHeading: str(120),
    eventsText: str(300),
    highlightsHeading: str(120),
    highlightsText: str(600),
    stats,                                    // [{ value, suffix?, label }], at most 8
    highlightPhotos: images,
    // Nov 26 2026 (the owner): how many of those pictures the home page shows before "See the gallery"
    // (the gallery shows them all). Unset = 5.
    highlightCount: { kind: "number", min: 0, max: 24 },
    recapVideoUrl: url,
    reportTitle: str(120),
    reportText: str(300),
    reportUrl: str(300),
    partnersHeading: str(120),
    partnerCtaHeading: str(120),
    partnerCtaText: str(300),
    /* Admin › Content › Home page (Nov 25 2026). Empty = the automatic home page (it follows the next event). Its wording
       and pictures are changed in Website text & media (siteCopy). */
    heroEvent: ref,                           // the event the top of the page promotes; empty = the next event
    sections: homeSections,                   // the sections under the top of the page, in order, each on or off (HOME_SECTIONS)
    // Nov 25 2026: the speakers Who's on stage highlights, in order (the website shows the first six). Empty = automatic.
    // The top of the page's own words and media are heroEyebrow / heroHeadline / heroText / heroImage / heroVideoUrl above.
    featuredSpeakers: refs,
  },
  /* Website text & media (Nov 25 2026): one document, id "siteCopy". Each row replaces one piece of the website's
     built-in wording (`match`, the text as built in) or one built-in picture / video (`match`, its address) with the
     staff's own, on every page or only on `page`. The website applies them (frontend src/lib/siteCopy.js); with no
     rows it shows its built-in content. Draft → staging → publish like every other type. */
  siteCopy: { texts: copyTexts, media: copyMedia, links: copyLinks },
  // The Newsroom's press releases and coverage (Dec 1 2026): one document, id "newsroom". Empty = the website's built-in list.
  newsroom: { items: pressItems },
  // Pages of a sister-brand website (ON:SITE, meetonsite.com; Dec 14 2026). One document per page, id
  // "brandPage-<brand>-<slug>". No TTFC page reads this type; the other site reads it by brand.
  brandPage: { brand: { ...str(40), required: true }, slug: { ...str(120), required: true }, title: { ...str(160), required: true }, sections: brandSections },
};

export const CMS_TYPES = Object.keys(CMS_FIELDS);

/* Audit log detail. Most fields are listed by name; these also show their value
   ("showInApp=false", "polls=off"), and a cleared one shows what it falls back to. */
const AUDIT_VALUE_FIELDS = { polls: "auto", qa: "auto", showOnWebsite: "true", showInApp: "true" };
const auditValue = (k, set, unset) => (unset.includes(k) ? AUDIT_VALUE_FIELDS[k] : set[k]);

/** Edit: "name, showInApp=false, polls=auto". Pure. */
export function auditEditDetail(set = {}, unset = []) {
  return Object.keys(set).concat(unset)
    .map((k) => (k in AUDIT_VALUE_FIELDS ? `${k}=${auditValue(k, set, unset)}` : k)).join(", ");
}

/** Create: "IBM · showOnWebsite=true, showInApp=true". Pure. */
export function auditCreateDetail(set = {}) {
  const values = Object.keys(AUDIT_VALUE_FIELDS).filter((k) => set[k] !== undefined).map((k) => `${k}=${set[k]}`).join(", ");
  return [set.name || set.title || "", values].filter(Boolean).join(" · ");
}
export const cmsFieldsFor = (type) => CMS_FIELDS[type] || null;

const keyFor = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 10);

/** { name, org?, tentative? } with trimmed strings, or null when there's no name. Pure. */
export function cleanPerson(p) {
  if (!p || typeof p !== "object") return null;
  const name = String(p.name || "").trim().slice(0, 120);
  if (!name) return null;
  const out = { name };
  const org = String(p.org || "").trim().slice(0, 160);
  if (org) out.org = org;
  if (p.tentative === true) out.tentative = true;
  return out;
}

/** One About page number → { _key, value, suffix?, label, iconName? }, or null without a label. Pure. */
export function cleanStat(s, i = 0) {
  if (!s || typeof s !== "object") return null;
  const label = String(s.label || "").trim().slice(0, 60);
  const value = Number(s.value);
  if (!label || !Number.isFinite(value) || value < 0) return null;
  const out = { _key: /^[A-Za-z0-9_-]{1,40}$/.test(String(s._key || "")) ? String(s._key) : `s${i}${keyFor(label)}`, value, label };
  const suffix = String(s.suffix || "").trim().slice(0, 4);
  if (suffix) out.suffix = suffix;
  const icon = String(s.iconName || "").trim();
  if (/^[a-z][a-z0-9-]{0,29}$/.test(icon)) out.iconName = icon;
  return out;
}

/** Crop/hotspot box: all listed keys numbers 0..1 → object; missing → null; invalid → false. */
function cleanBox(b, keys) {
  if (!b) return null;
  const out = {};
  for (const k of keys) {
    const n = Number(b[k]);
    if (!Number.isFinite(n) || n < 0 || n > 1) return false;
    out[k] = Math.round(n * 10000) / 10000;
  }
  return out;
}

/** Website/app session → Sanity document fields (for the one-time import). Pure. */
export function sessionDoc(s) {
  const { set, error } = toSanityPatch("session", {
    sessionId: s.id, day: s.day, time: s.time, endTime: s.endTime, title: s.title, type: s.type,
    format: SESSION_FORMATS.includes(s.format) ? s.format : undefined, featured: !!s.featured, isBreak: !!s.isBreak,
    pillar: s.pillar, sector: s.sector, speakers: s.speakers || [], moderator: s.moderator, stage: s.stage, description: s.description,
    polls: LIVE_MODES.includes(s.polls) ? s.polls : undefined, qa: LIVE_MODES.includes(s.qa) ? s.qa : undefined,
  }, { creating: true });
  const id = String(s.id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60) || String(Date.now());
  return error ? { error } : { doc: { _id: `session-${id}`, _type: "session", ...set } };
}

const keyFor2 = (s, i) => `k${i}${String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12)}`;

const squash = (x) => String(x ?? "").replace(/\s+/g, " ").trim();
/** "" (every page) or a website address like "/vancouver/2027/briefing"; null when it isn't one. */
function copyPage(x) {
  const p = String(x ?? "").trim().split(/[?#]/)[0].replace(/\/+$/, "");
  if (!p) return "";
  return /^\/[A-Za-z0-9/_.~%-]{0,199}$/.test(p) ? p : null;
}
export const COPY_TEXT_MAX = 1500;
export const COPY_MEDIA_MAX = 300;

/** Website wording changes → [{ _key, match, page?, text }]. A row with no `match` or no `text` is dropped (empty =
    the built-in wording); a later row for the same page and text replaces an earlier one. Pure. */
export function cleanCopyTexts(v) {
  if (!Array.isArray(v)) return { error: "must be a list" };
  const seen = new Map();
  for (const r of v) {
    const match = squash(r?.match).slice(0, 2000);
    const text = String(r?.text ?? "").replace(/[ \t]+/g, " ").trim().slice(0, 4000);
    const page = copyPage(r?.page);
    if (page === null) return { error: "a row's page must be a website address like /venue" };
    if (!match || !text || text === match) continue;
    seen.set(`${page}\n${match}`, { match, ...(page ? { page } : {}), text });
  }
  if (seen.size > COPY_TEXT_MAX) return { error: `at most ${COPY_TEXT_MAX} changes` };
  return { rows: [...seen.values()].map((r, i) => ({ _key: keyFor2(r.match, i), ...r })) };
}

/** Website picture / video swaps → [{ _key, match, page?, url, alt? }]. `url` must be an https address. Pure. */
export function cleanCopyMedia(v) {
  if (!Array.isArray(v)) return { error: "must be a list" };
  const seen = new Map();
  for (const r of v) {
    const match = String(r?.match ?? "").trim().slice(0, 1000);
    const url = String(r?.url ?? "").trim();
    const page = copyPage(r?.page);
    if (page === null) return { error: "a row's page must be a website address like /venue" };
    if (!match || !url) continue;
    let ok = false;
    try { ok = new URL(url).protocol === "https:" && url.length <= 1000 && !/[\s"'<>()\\]/.test(url); } catch { ok = false; }
    if (!ok) return { error: "each picture or video needs a full https:// address" };
    const alt = squash(r?.alt).slice(0, 300);
    seen.set(`${page}\n${match}`, { match, ...(page ? { page } : {}), url, ...(alt ? { alt } : {}) });
  }
  if (seen.size > COPY_MEDIA_MAX) return { error: `at most ${COPY_MEDIA_MAX} pictures and videos` };
  return { rows: [...seen.values()].map((r, i) => ({ _key: keyFor2(r.match, i), ...r })) };
}

export const COPY_LINK_MAX = 300;
/** A link the website may use: https://…, mailto:…, tel:… or a page of the site ("/contact"); "" when it isn't one. */
export function cleanHref(x) {
  const u = String(x ?? "").trim();
  if (!u || u.length > 1000 || /[\s"'<>\\]/.test(u)) return "";
  if (/^\/(?!\/)/.test(u)) return u;
  if (/^mailto:[^@]+@[^@]+\.[^@]+$/i.test(u) || /^tel:\+?[0-9().\- ]{5,30}$/i.test(u)) return u;
  try { return new URL(u).protocol === "https:" ? u : ""; } catch { return ""; }
}

/** Where website links go → [{ _key, match, page?, url }]. `match` is the link's built-in address. Pure. */
export function cleanCopyLinks(v) {
  if (!Array.isArray(v)) return { error: "must be a list" };
  const seen = new Map();
  for (const r of v) {
    const match = String(r?.match ?? "").trim().slice(0, 1000);
    const raw = String(r?.url ?? "").trim();
    const page = copyPage(r?.page);
    if (page === null) return { error: "a row's page must be a website address like /venue" };
    if (!match || !raw || raw === match) continue;
    const url = cleanHref(raw);
    if (!url) return { error: "each link needs a full https:// address, a mailto: or tel: link, or a page of the site such as /contact" };
    seen.set(`${page}\n${match}`, { match, ...(page ? { page } : {}), url });
  }
  if (seen.size > COPY_LINK_MAX) return { error: `at most ${COPY_LINK_MAX} links` };
  return { rows: [...seen.values()].map((r, i) => ({ _key: keyFor2(r.match, i), ...r })) };
}

/** An event's "Who's invited" → groups › categories › organisations (name; logo = an https address or a site file;
    named = show the name under the logo). Empty names are dropped; empty categories and groups too. Pure. */
export function cleanInvited(v) {
  if (!Array.isArray(v)) return { error: "must be a list" };
  if (v.length > 12) return { error: "at most 12 groups" };
  let orgCount = 0;
  const groups = [];
  for (const [gi, g] of v.entries()) {
    const title = squash(g?.title).slice(0, 80);
    const cats = [];
    for (const [ci, c] of (Array.isArray(g?.cats) ? g.cats : []).entries()) {
      const ct = squash(c?.title).slice(0, 80);
      const orgs = [];
      for (const [oi, o] of (Array.isArray(c?.orgs) ? c.orgs : []).entries()) {
        const name = squash(o?.name).slice(0, 120);
        if (!name) continue;
        const rawLogo = String(o?.logo ?? "").trim();
        const logo = rawLogo ? cleanHref(rawLogo) : "";
        if (rawLogo && (!logo || /^(mailto|tel):/i.test(logo))) return { error: `the logo for "${name}" needs a full https:// address` };
        orgs.push({ _key: keyFor2(name, oi), name, ...(logo ? { logo } : {}), ...(logo && o?.named === true ? { named: true } : {}) });
      }
      if (!ct && !orgs.length) continue;
      if (!ct) return { error: `a category in "${title || "a group"}" needs a title` };
      orgCount += orgs.length;
      cats.push({ _key: keyFor2(ct, ci), title: ct, orgs });
    }
    if (!title && !cats.length) continue;
    if (!title) return { error: "every group needs a title" };
    groups.push({ _key: keyFor2(title, gi), title, cats });
  }
  if (orgCount > 600) return { error: "at most 600 organisations" };
  return { rows: groups };
}

/** A sister-brand page's sections → [{ _key, id, status: "live"|"hold", note?, eyebrow?, heading?, body?, items?, cards?, table?, stats?, faqs?, links?, fields? }].
    "hold" sections are kept and editable but the other site never shows them. Plain text only. Pure. */
export function cleanBrandSections(v) {
  if (!Array.isArray(v)) return { error: "must be a list" };
  if (v.length > 80) return { error: "at most 80 sections" };
  const text = (x, max) => squash(x).slice(0, max);
  const lines = (a, max = 40, len = 2000) => (Array.isArray(a) ? a : []).map((x) => text(x, len)).filter(Boolean).slice(0, max);
  const rows = [];
  for (const [i, x] of v.entries()) {
    const row = { status: x?.status === "live" ? "live" : "hold" };
    for (const [k, max] of [["note", 400], ["eyebrow", 160], ["heading", 400]]) { const t = text(x?.[k], max); if (t) row[k] = t; }
    for (const k of ["body", "items", "fields"]) { const a = lines(x?.[k]); if (a.length) row[k] = a; }
    const cards = (Array.isArray(x?.cards) ? x.cards : []).slice(0, 40).map((c, ci) => {
      const card = { _key: keyFor2(text(c?.title, 40) || "card", ci) };
      for (const [k, max] of [["kicker", 160], ["title", 300]]) { const t = text(c?.[k], max); if (t) card[k] = t; }
      for (const k of ["text", "items"]) { const a = lines(c?.[k], 20); if (a.length) card[k] = a; }
      return card;
    }).filter((c) => Object.keys(c).length > 1);
    if (cards.length) row.cards = cards;
    // A table row is { cells: [] }: the content store has no lists of lists.
    const table = (Array.isArray(x?.table) ? x.table : []).slice(0, 40).map((r, ri) => ({ _key: `r${ri}`, cells: (Array.isArray(r) ? r : Array.isArray(r?.cells) ? r.cells : []).map((c) => text(c, 600)).slice(0, 8) })).filter((r) => r.cells.some(Boolean));
    if (table.length) row.table = table;
    const stats = (Array.isArray(x?.stats) ? x.stats : []).slice(0, 12).map((t, ti) => ({ _key: `t${ti}`, value: text(t?.value, 40), label: text(t?.label, 200) })).filter((t) => t.value || t.label);
    if (stats.length) row.stats = stats;
    const faqs = (Array.isArray(x?.faqs) ? x.faqs : []).slice(0, 60).map((f, fi) => ({ _key: keyFor2(text(f?.q, 40) || "q", fi), q: text(f?.q, 400), a: lines(f?.a, 12, 3000) })).filter((f) => f.q);
    if (faqs.length) row.faqs = faqs;
    const links = [];
    for (const [li, l] of (Array.isArray(x?.links) ? x.links : []).slice(0, 6).entries()) {
      const label = text(l?.label, 120);
      if (!label) continue;
      const raw = String(l?.href ?? "").trim();
      // A link is a path on the other site ("/faqs", "/#enquire") or a full https address.
      const href = /^\/[A-Za-z0-9#/_-]*$/.test(raw) ? raw : (cleanHref(raw) && /^https:/i.test(cleanHref(raw)) ? cleanHref(raw) : "");
      links.push({ _key: keyFor2(label, li), label, ...(href ? { href } : {}) });
    }
    if (links.length) row.links = links;
    if (Object.keys(row).length === 1) continue;
    const id = /^[A-Za-z0-9_-]{1,60}$/.test(String(x?.id || "")) ? String(x.id) : `s${i + 1}`;
    if (rows.some((r) => r.id === id)) return { error: `two sections share the id "${id}"` };
    rows.push({ _key: id, id, ...row });
  }
  return { rows };
}

/** The Newsroom's items → [{ _key, date, kind, source, title, url, read?, coverage?: [{ name, url }], reach? }]. Pure. */
export function cleanPressItems(v) {
  if (!Array.isArray(v)) return { error: "must be a list" };
  if (v.length > 100) return { error: "at most 100 items" };
  const rows = [];
  for (const [i, x] of v.entries()) {
    const title = squash(x?.title).slice(0, 300);
    const rawUrl = String(x?.url ?? "").trim();
    if (!title && !rawUrl) continue;
    if (!title) return { error: "every item needs a title" };
    const url = cleanHref(rawUrl);
    if (!url || !/^https:/i.test(url)) return { error: `"${title.slice(0, 40)}" needs a full https:// link` };
    const date = String(x?.date ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: `"${title.slice(0, 40)}" needs a date` };
    const row = { _key: keyFor2(title, i), date, kind: squash(x?.kind).slice(0, 60) || "Press release", source: squash(x?.source).slice(0, 160), title, url };
    const read = squash(x?.read).slice(0, 60);
    if (read) row.read = read;
    const coverage = [];
    for (const [ci, c] of (Array.isArray(x?.coverage) ? x.coverage : []).slice(0, 12).entries()) {
      const name = squash(c?.name).slice(0, 120);
      const cu = cleanHref(c?.url);
      if (!name && !String(c?.url || "").trim()) continue;
      if (!name || !cu || !/^https:/i.test(cu)) return { error: `each place that ran "${title.slice(0, 40)}" needs a name and an https:// link` };
      coverage.push({ _key: keyFor2(name, ci), name, url: cu });
    }
    if (coverage.length) row.coverage = coverage;
    const reach = squash(x?.reach).slice(0, 80);
    if (reach) row.reach = reach;
    rows.push(row);
  }
  return { rows };
}

/** [{label, value}] for "What we know so far": both required, at most 8. Pure. */
/** The home page's sections under the top of the page, in the website's order unless staff reorder them. */
// Nov 25 2026 (the website's new look): Next up, Who's on stage and Partners added. Same list as the website's src/lib/homeLayout.js.
export const HOME_SECTIONS = ["season", "partners", "next", "speakers", "agenda", "highlights", "form"];   // partners moved up under the timeline

/** [{ key, on }] → every known section once, in the given order, then any missing ones (shown). Pure. */
export function cleanHomeSections(v) {
  if (!Array.isArray(v)) return { error: "must be a list" };
  const seen = new Set();
  const rows = [];
  for (const item of v) {
    const key = String(item?.key || "").trim();
    if (!HOME_SECTIONS.includes(key)) return { error: `unknown section "${key}"` };
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ _key: key, key, on: item?.on !== false && item?.on !== "false" });
  }
  for (const key of HOME_SECTIONS) if (!seen.has(key)) rows.push({ _key: key, key, on: true });
  return { rows };
}

export function cleanFacts(v) {
  if (!Array.isArray(v)) return { error: "must be a list" };
  if (v.length > 8) return { error: "at most 8 rows" };
  const rows = [];
  for (const [i, f] of v.entries()) {
    const label = String(f?.label || "").trim().slice(0, 60);
    const value = String(f?.value || "").trim().slice(0, 160);
    if (!label && !value) continue;
    if (!label || !value) return { error: "every row needs a label and a value" };
    rows.push({ _key: keyFor2(label, i), label, value });
  }
  return { rows };
}

/** [{label, when?, done?}] for "Coming next": label required, at most 8. Pure. */
export function cleanSteps(v) {
  if (!Array.isArray(v)) return { error: "must be a list" };
  if (v.length > 8) return { error: "at most 8 steps" };
  const rows = [];
  for (const [i, st] of v.entries()) {
    const label = String(st?.label || "").trim().slice(0, 120);
    if (!label) continue;
    const row = { _key: keyFor2(label, i), label };
    const when = String(st?.when || "").trim().slice(0, 60);
    if (when) row.when = when;
    if (st?.done === true) row.done = true;
    rows.push(row);
  }
  return { rows };
}

/** Body → { set, unset, error }. Images arrive as asset ids (`image: "image-abc…-png"`).
    `draft: true` (the panel's saves, autosave included, Nov 18 2026): required fields may be
    empty or missing; they're checked when the item is sent to staging (missingRequired). */
export function toSanityPatch(type, body, { creating, draft = false }) {
  const fields = CMS_FIELDS[type];
  if (!fields) return { set: {}, unset: [], error: "Unknown content type" };
  return patchForFields(fields, body, { creating, draft });
}

/** toSanityPatch for any field list (StartupStory's types, services/ssCmsSchema.js, use the same kinds). Pure. */
export function patchForFields(fields, body, { creating, draft = false }) {
  const set = {};
  const unset = [];
  for (const [key, rule] of Object.entries(fields)) {
    if (!(key in body) || body[key] === undefined) continue;
    const v = body[key];
    if (v === null || v === "") {
      if (rule.required && !draft) return { set, unset, error: `${key} is required` };
      unset.push(key); continue;
    }
    switch (rule.kind) {
      case "string": set[key] = String(v).trim().slice(0, rule.max); break;
      case "video": {
        const parsed = parseVideoUrl(v);
        if (!parsed) return { set, unset, error: "Paste a YouTube or Vimeo link" };
        set[key] = parsed.url;
        set.provider = parsed.provider;
        set.videoId = parsed.videoId;
        break;
      }
      case "href": {
        const h = cleanHref(v);
        if (!h) return { set, unset, error: `${key}: use a page of the site (starting with /), an https link, mailto: or tel:` };
        set[key] = h; break;
      }
      case "url": {
        let u = String(v).trim();
        if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
        try { new URL(u); } catch { return { set, unset, error: `${key} isn't a valid link` }; }
        set[key] = u.slice(0, 500); break;
      }
      case "number": {
        const n = Number(v);
        if (!Number.isFinite(n)) return { set, unset, error: `${key} must be a number` };
        if (rule.min !== undefined && (n < rule.min || n > rule.max)) return { set, unset, error: `${key} must be between ${rule.min} and ${rule.max}` };
        set[key] = n; break;
      }
      case "time": {
        const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(v).trim());
        if (!m) return { set, unset, error: `${key} must be a time like 09:30` };
        set[key] = `${m[1].padStart(2, "0")}:${m[2]}`; break;
      }
      case "person": {
        const p = cleanPerson(v);
        if (!p) { unset.push(key); break; }
        set[key] = p; break;
      }
      case "people": {
        if (!Array.isArray(v)) return { set, unset, error: `${key} must be a list` };
        set[key] = v.map(cleanPerson).filter(Boolean).slice(0, 20).map((p, i) => ({ _key: `p${i}${keyFor(p.name)}`, ...p }));
        break;
      }
      case "stats": {
        if (!Array.isArray(v)) return { set, unset, error: `${key} must be a list` };
        if (v.length > 8) return { set, unset, error: `${key}: at most 8 numbers` };
        const rows = v.map(cleanStat);
        if (rows.some((r) => !r)) return { set, unset, error: `${key}: every number needs a value and a label` };
        set[key] = rows; break;
      }
      case "boolean": set[key] = v === true || v === "true"; break;
      case "photos": {
        if (!Array.isArray(v)) return { set, unset, error: `${key} must be a list` };
        if (v.length > 400) return { set, unset, error: `${key}: at most 400 photos` };
        const out = [];
        const seen = new Set();
        for (const item of v) {
          const id = typeof item === "object" ? String(item?.asset?._ref || item?.asset || item?.image || "") : String(item || "");
          if (!/^image-[A-Za-z0-9]+-\d+x\d+-[a-z0-9]+$/.test(id)) return { set, unset, error: `${key}: upload each photo first` };
          if (seen.has(id)) continue;
          seen.add(id);
          const tag = typeof item === "object" ? String(item.tag || "").replace(/\s+/g, " ").trim().slice(0, 40) : "";
          const alt = typeof item === "object" ? String(item.alt || "").replace(/\s+/g, " ").trim().slice(0, 200) : "";
          out.push({ _key: `p${id.slice(6, 22)}`, _type: "image", asset: { _type: "reference", _ref: id }, ...(tag ? { tag } : {}), ...(alt ? { alt } : {}) });
        }
        if (!out.length) { unset.push(key); break; }
        set[key] = out; break;
      }
      case "sanityPdf": {
        const u = String(v).trim();
        if (!/^https:\/\/cdn\.sanity\.io\/files\/021qtoci\/production\/[A-Za-z0-9_-]{8,128}\.pdf$/.test(u)) return { set, unset, error: `${key}: upload the PDF first` };
        set[key] = u; break;
      }
      case "images": {
        if (!Array.isArray(v)) return { set, unset, error: `${key} must be a list` };
        if (v.length > 24) return { set, unset, error: `${key}: at most 24 photos` };
        const out = [];
        for (const [i, item] of v.entries()) {
          const id = typeof item === "object" ? String(item?.asset?._ref || item?.asset || "") : String(item || "");
          if (!/^image-[A-Za-z0-9]+-\d+x\d+-[a-z0-9]+$/.test(id)) return { set, unset, error: `${key}: upload each photo first` };
          const alt = typeof item === "object" ? String(item.alt || "").trim().slice(0, 200) : "";
          out.push({ _key: `g${i}${id.slice(6, 14)}`, _type: "image", asset: { _type: "reference", _ref: id }, ...(alt ? { alt } : {}) });
        }
        if (!out.length) { unset.push(key); break; }
        set[key] = out; break;
      }
      case "date": {
        const d = String(v).trim();
        const real = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(new Date(`${d}T12:00:00Z`).getTime())
          && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
        if (!real) return { set, unset, error: `${key} must be a date like 2027-02-18` };
        set[key] = d; break;
      }
      case "tags": {
        if (!Array.isArray(v)) return { set, unset, error: `${key} must be a list` };
        const out = [];
        const seen = new Set();
        for (const item of v) {
          const t = String(item ?? "").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
          if (!t) continue;
          if (t.length > 40) return { set, unset, error: `${key}: "${t.slice(0, 20)}…" is too long (up to 40 characters)` };
          if (seen.has(t.toLowerCase())) continue;
          seen.add(t.toLowerCase());
          out.push(t);
        }
        if (out.length > 8) return { set, unset, error: `${key}: choose up to 8` };
        if (!out.length) { unset.push(key); break; }
        set[key] = out; break;
      }
      case "refs": {
        if (!Array.isArray(v)) return { set, unset, error: `${key} must be a list` };
        const ids = [...new Set(v.map((x) => String(x || "").trim()).filter(Boolean))];
        if (ids.some((x) => !/^[A-Za-z0-9._-]{1,128}$/.test(x) || x.startsWith("drafts."))) return { set, unset, error: `${key}: unknown event` };
        if (!ids.length) { unset.push(key); break; }
        set[key] = ids.slice(0, 20).map((x, i) => ({ _key: `e${i}${x.replace(/[^A-Za-z0-9]/g, "").slice(-10)}`, _type: "reference", _ref: x }));
        break;
      }
      case "ref": {
        const id = String((typeof v === "object" ? v?._ref : v) || "").trim();
        if (!/^[A-Za-z0-9._-]{1,128}$/.test(id) || id.startsWith("drafts.")) return { set, unset, error: `${key}: unknown item` };
        set[key] = { _type: "reference", _ref: id };
        break;
      }
      case "eventRows": {
        if (!Array.isArray(v)) return { set, unset, error: `${key} must be a list` };
        const seen = new Map();
        for (const item of v) {
          const ev = String(item?.event?._ref || item?.event || "").trim();
          const row = String(item?.row || "").trim();
          if (!ev && !row) continue;
          if (!/^[A-Za-z0-9._-]{1,128}$/.test(ev) || ev.startsWith("drafts.")) return { set, unset, error: `${key}: unknown event` };
          if (!PARTNER_ROWS.includes(row)) return { set, unset, error: `${key}: unknown row` };
          seen.set(ev, row);
        }
        if (!seen.size) { unset.push(key); break; }
        set[key] = [...seen].slice(0, 20).map(([ev, row], i) => ({ _key: `r${i}${ev.replace(/[^A-Za-z0-9]/g, "").slice(-10)}`, event: { _type: "reference", _ref: ev }, row }));
        break;
      }
      case "copyTexts":
      case "copyMedia":
      case "copyLinks":
      case "invitedGroups":
      case "pressItems":
      case "brandSections": {
        const clean = { copyTexts: cleanCopyTexts, copyMedia: cleanCopyMedia, copyLinks: cleanCopyLinks, invitedGroups: cleanInvited, pressItems: cleanPressItems, brandSections: cleanBrandSections }[rule.kind];
        const out = clean(v);
        if (out.error) return { set, unset, error: `${key}: ${out.error}` };
        if (!out.rows.length) { unset.push(key); break; }
        set[key] = out.rows; break;
      }
      /* StartupStory (Dec 29 2026, services/ssCmsSchema.js). No TTFC type uses these kinds. */
      case "portableText": {
        const out = cleanPortableText(v);
        if (out.error) return { set, unset, error: `${key}: ${out.error}` };
        if (!out.rows.length) { unset.push(key); break; }
        set[key] = out.rows; break;
      }
      case "slug": {
        const sl = String(typeof v === "object" ? v?.current ?? "" : v).trim().toLowerCase();
        if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(sl) || sl.length > 120) return { set, unset, error: `${key}: small letters, numbers and dashes only` };
        set[key] = { _type: "slug", current: sl }; break;
      }
      case "strings": {
        if (!Array.isArray(v)) return { set, unset, error: `${key} must be a list` };
        const out = [...new Set(v.map((x) => String(x ?? "").trim()).filter(Boolean))];
        if (out.length > (rule.maxItems || 50)) return { set, unset, error: `${key}: at most ${rule.maxItems || 50}` };
        if (rule.values && out.some((x) => !rule.values.includes(x))) return { set, unset, error: `${key}: unknown value` };
        if (rule.pattern && out.some((x) => !rule.pattern.test(x))) return { set, unset, error: `${key}: unknown value` };
        if (out.some((x) => x.length > (rule.max || 120))) return { set, unset, error: `${key}: a value is too long` };
        if (!out.length) { unset.push(key); break; }
        set[key] = out; break;
      }
      case "linkList": {
        if (!Array.isArray(v)) return { set, unset, error: `${key} must be a list` };
        if (v.length > 40) return { set, unset, error: `${key}: at most 40 links` };
        const out = [];
        for (const [i, item] of v.entries()) {
          const label = String(item?.label ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
          const labelFr = String(item?.labelFr ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
          if (!label && !item?.href) continue;
          const h = cleanHref(item?.href);
          if (!label || !h) return { set, unset, error: `${key}: every link needs a label and a page of the site, an https link or mailto:` };
          out.push({ _key: `l${i}${label.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10)}`, label, ...(labelFr ? { labelFr } : {}), href: h });
        }
        if (!out.length) { unset.push(key); break; }
        set[key] = out; break;
      }
      case "obj": {
        if (typeof v !== "object" || Array.isArray(v)) return { set, unset, error: `${key} must be an object` };
        const inner = patchForFields(rule.fields, v, { creating: false, draft });
        if (inner.error) return { set, unset, error: `${key}.${inner.error}` };
        if (!Object.keys(inner.set).length) { unset.push(key); break; }
        set[key] = inner.set; break;
      }
      case "homeSections": {
        const out = cleanHomeSections(v);
        if (out.error) return { set, unset, error: `${key}: ${out.error}` };
        set[key] = out.rows; break;
      }
      case "facts":
      case "steps": {
        const out = rule.kind === "facts" ? cleanFacts(v) : cleanSteps(v);
        if (out.error) return { set, unset, error: `${key}: ${out.error}` };
        if (!out.rows.length) { unset.push(key); break; }
        set[key] = out.rows; break;
      }
      case "enum": {
        const val = rule.values.includes(v) ? v : rule.values.find((x) => String(x) === String(v));
        if (val === undefined) return { set, unset, error: `${key} must be one of: ${rule.values.join(", ")}` };
        set[key] = val; break;
      }
      case "image": {
        // Either an asset id ("image-…") or { asset, crop?, hotspot? } from the framing tool.
        const id = typeof v === "object" ? String(v.asset || "") : String(v);
        if (!/^image-[A-Za-z0-9]+-\d+x\d+-[a-z0-9]+$/.test(id)) return { set, unset, error: `${key}: upload the image first` };
        const out = { _type: "image", asset: { _type: "reference", _ref: id } };
        if (rule.alt && typeof v === "object" && v.alt) out.alt = String(v.alt).replace(/\s+/g, " ").trim().slice(0, 300); // StartupStory heroImage
        if (typeof v === "object") {
          const crop = cleanBox(v.crop, ["top", "bottom", "left", "right"]);
          const hotspot = cleanBox(v.hotspot, ["x", "y", "width", "height"]);
          if (crop === false || hotspot === false) return { set, unset, error: `${key}: framing values must be between 0 and 1` };
          if (crop) out.crop = { _type: "sanity.imageCrop", ...crop };
          if (hotspot) out.hotspot = { _type: "sanity.imageHotspot", ...hotspot };
        }
        set[key] = out; break;
      }
      default: break;
    }
  }
  // A video's provider and id always come from its link, whatever else was sent.
  if (fields.url?.kind === "video" && set.url) {
    const parsed = parseVideoUrl(set.url);
    Object.assign(set, { provider: parsed.provider, videoId: parsed.videoId });
    for (const k of ["provider", "videoId"]) { const i = unset.indexOf(k); if (i >= 0) unset.splice(i, 1); }
  }
  if (creating) {
    for (const [key, rule] of Object.entries(fields)) {
      if (rule.required && !draft && set[key] === undefined) return { set, unset, error: `${key} is required` };
    }
    if ("active" in fields && set.active === undefined) set.active = true;
    for (const [key, rule] of Object.entries(fields)) {
      if (rule.default !== undefined && set[key] === undefined) set[key] = rule.default;
    }
  }
  return { set, unset, error: null };
}

/* The required fields a saved document still lacks, in words ("photo", "job title"), so
   "Send to staging" can say what to add. Pure. */
const REQUIRED_WORDS = { image: "photo", logo: "logo", title: "title", endTime: "end time", time: "start time", url: "link", order: "order number", day: "day", company: "company", name: "name", city: "city", type: "type", year: "year", category: "category" };
const REQUIRED_WORDS_BY_TYPE = { speaker: { title: "job title", name: "full name" } };
export function missingRequired(type, doc = {}) {
  return missingRequiredFor(CMS_FIELDS[type], doc, REQUIRED_WORDS_BY_TYPE[type]);
}

/** missingRequired for any field list. */
export function missingRequiredFor(fields, doc = {}, words = {}) {
  if (!fields) return [];
  const out = [];
  for (const [key, rule] of Object.entries(fields)) {
    if (!rule.required) continue;
    const v = doc?.[key];
    const empty = rule.kind === "image" ? !(v?.asset?._ref || (typeof v === "string" && v))
      : v === undefined || v === null || (typeof v === "string" && !v.trim());
    if (empty) out.push(words?.[key] || REQUIRED_WORDS[key] || key);
  }
  return out;
}
