import { AppContent } from "../models/Admin.js";

/* =========================================================
   Meetings: the numbers, the matchmaking weights and the wording, in
   one server-side document (Dec 10 2026). The owner: "I want to ensure
   most things are server side so I don't have to rely on app update to
   introduce something."
   ---------------------------------------------------------
   One AppContent row (key "meetings.config", not in CONTENT_KEYS so
   /api/app/content never sends it). What's stored is merged over
   DEFAULT_CONFIG, so a new key added here works before anyone saves.
   Management edits it: GET / PUT /api/admin/meetings/config. Cached
   10 s like the rights matrix; a save clears this process's copy.
   Every sentence the three apps show about meetings is in `wording`
   ({placeholders} filled by services/meetingRules.js say()), so the
   text changes here, not in a release.
========================================================= */

export const CONFIG_KEY = "meetings.config";

export const DEFAULT_CONFIG = Object.freeze({
  // How many meeting requests a full-access pass may send per event when its ticket type doesn't say.
  defaultRequestCap: 10,
  // The same for speakers, exhibitors, staff, media, volunteers and vendors.
  roleRequestCap: 10,
  // A pending request expires after this many hours (and always when its last proposed time starts).
  expiryHours: 48,
  // The reminder before a confirmed meeting.
  reminderMinutes: 15,
  maxProposedSlots: 3,
  noteMax: 280,
  // false: a request the sender withdraws still counts toward their cap (so the cap can't be used to spam).
  selfCancelRefunds: false,
  recommendations: { limit: 20, minScore: 3 },
  // Matchmaking (services/matchmaking.js): points per signal.
  weights: {
    sharedTopic: 6,          // a pillar or sector both list
    topicFromText: 2,        // their title, company or tagline mentions one of my topics
    inferredTopic: 2,        // they list a topic my own title / company mentions
    complement: 8,           // I'm looking for X and they are X (the pairs below)
    sameObjective: 3,        // we ticked the same objective
    similarRole: 2,          // per title word in common, at most two
    sameFunction: 2,         // same field of work
    sameLevel: 1,            // same job level
    availabilityOverlap: 2,  // we're free in the same block
    sameCompany: -6,         // colleagues rarely need an introduction
  },
  // "I'm looking for …" ↔ "they are …". `want`: words in my objectives; `is`: words in their title, company,
  // tagline, field of work or job level. The reason reads "you are looking for {label}, they are one".
  complements: [
    { label: "investors", want: ["investor", "investors", "funding", "raise", "capital", "fundraising"], is: ["investor", "venture", "vc", "capital", "angel", "fund", "partner at"] },
    { label: "startups to invest in", want: ["invest in", "startups", "deal flow", "dealflow"], is: ["founder", "co-founder", "cofounder", "startup", "ceo"] },
    { label: "customers", want: ["customers", "clients", "sell", "sales", "buyers", "leads"], is: ["procurement", "buyer", "purchasing", "head of", "director", "vp", "chief"] },
    { label: "partners", want: ["partner", "partners", "partnership", "partnerships"], is: ["partnerships", "alliances", "business development", "ecosystem"] },
    { label: "talent", want: ["hire", "hiring", "talent", "recruit"], is: ["engineer", "developer", "scientist", "student", "graduate", "researcher"] },
    { label: "a new role", want: ["job", "career", "new role", "opportunities"], is: ["recruiter", "talent", "people", "hr", "hiring"] },
    { label: "mentors", want: ["mentor", "mentors", "advice", "learn"], is: ["advisor", "mentor", "chief", "founder", "professor"] },
  ],
  // Pillars and sectors with the short name used in a reason and the words that mean them in a title.
  topics: [
    { name: "Artificial Intelligence", short: "AI", keywords: ["AI", "Artificial Intelligence", "Machine Learning", "ML", "GenAI"] },
    { name: "Quantum Computing", short: "Quantum", keywords: ["Quantum"] },
    { name: "Cybersecurity", short: "Cybersecurity", keywords: ["Cybersecurity", "Cyber", "CISO", "Security"] },
    { name: "Robotics & Automation", short: "Robotics", keywords: ["Robotics", "Robot", "Robots", "Automation"] },
    { name: "Sustainability & CleanTech", short: "Climate Tech", keywords: ["Climate Tech", "CleanTech", "Sustainability", "Climate", "Sustainable", "Clean Energy"] },
    { name: "Healthcare & Lifesciences", short: "Healthcare", keywords: ["Healthcare", "Health", "Medical", "Biotech", "Pharma"] },
    { name: "Banking, Financial Services & Insurance", short: "Financial Services", keywords: ["Financial Services", "Bank", "Banking", "Fintech", "Insurance"] },
    { name: "Supply Chain, Manufacturing & Infrastructure", short: "Manufacturing", keywords: ["Manufacturing", "Supply Chain", "Logistics", "Infrastructure"] },
    { name: "Defence & Public Safety", short: "Public Sector", keywords: ["Public Sector", "Defence", "Defense", "Government", "Public Safety"] },
    { name: "Energy & Utilities", short: "Energy", keywords: ["Energy", "Utilities", "Utility"] },
  ],
  wording: {
    featureTitle: "Meetings",
    requestButton: "Request a meeting",
    meetAtUnset: "Meet at: to be agreed",
    meetAt: "Meet at: {place}",
    remaining: "{remaining} of {cap} meeting requests left for {event}",
    prematchedIncluded: "Your pass includes {count} pre-matched meetings. Our team will suggest them; you confirm each one.",
    prematchedBadge: "Pre-matched by the TTFC team",
    locked: {
      meetings_off: "Meetings aren't open for this event yet.",
      no_times: "Meeting times open once the event's dates are set.",
      no_pass: "A pass unlocks meetings. With a pass you can request meetings and other attendees can ask to meet you.",
      view_only: "Your pass lets you receive meeting requests and answer them. Sending requests comes with passes that have full app access.",
      other_event: "Your pass is for a different event. A pass for this event, or an all-events pass, lets you request meetings here.",
      cap_zero: "Your pass doesn't include sending meeting requests. You can still receive and answer them.",
      cap_reached: "You've used all {cap} of your meeting requests for this event. One comes back when a request is declined, expires or the other person cancels.",
      account_off: "Your account can't send meeting requests in the app.",
      them_no_pass: "{name} doesn't have a pass for this event, so they can't take meeting requests here.",
      them_off: "{name} isn't taking meeting requests in the app.",
      existing: "You already have a meeting or a request with {name} at this event.",
      not_on_app: "{name} hasn't joined the app yet. You can ask once they sign in.",
    },
    cta: {
      no_pass: { label: "Get a pass", url: "/tickets" },
      view_only: { label: "Upgrade your pass", url: "/tickets" },
      other_event: { label: "See passes", url: "/tickets" },
      cap_zero: { label: "Upgrade your pass", url: "/tickets" },
      cap_reached: { label: "Upgrade your pass", url: "/tickets" },
    },
    errors: {
      slot_taken: "That time was just taken. Pick another.",
      slot_past: "That time has passed. Pick another.",
      slot_invalid: "That isn't one of this event's meeting times.",
      slots_required: "Pick one to {max} times.",
      not_found: "Meeting not found.",
      not_your_turn: "This request is waiting for the other person.",
      closed: "This meeting can't be changed any more.",
      self: "You can't request a meeting with yourself.",
    },
    notify: {
      requested: { title: "{name} wants to meet", body: "{when} at {event}. Open TTFC to answer." },
      prematched: { title: "A meeting we matched for you", body: "{name}, {when} at {event}. Confirm or ask for another time." },
      confirmed: { title: "Meeting confirmed with {name}", body: "{when}. {place}" },
      declined: { title: "{name} can't meet", body: "Your request for {event} was declined. That request is back in your allowance." },
      proposed: { title: "{name} suggested another time", body: "{when} at {event}. Open TTFC to answer." },
      cancelled: { title: "{name} cancelled your meeting", body: "{when} at {event}." },
      changeDeclined: { title: "{name} kept the original time", body: "Your meeting stays at {when}." },
      reminder: { title: "Meeting with {name} in {minutes} minutes", body: "{when}. {place}" },
    },
  },
});

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** `stored` over `defaults`, key by key (lists replace; a stored value of the wrong type is ignored). */
export function mergeConfig(stored, defaults = DEFAULT_CONFIG) {
  if (!isObj(stored)) return structuredClone(defaults);
  const out = {};
  for (const [k, d] of Object.entries(defaults)) {
    const v = stored[k];
    if (isObj(d)) out[k] = mergeConfig(v, d);
    else if (v === undefined || v === null) out[k] = Array.isArray(d) ? structuredClone(d) : d;
    else if (Array.isArray(d)) out[k] = Array.isArray(v) ? v : structuredClone(d);
    else out[k] = typeof v === typeof d ? v : d;
  }
  return out;
}

const INT_LIMITS = { defaultRequestCap: [0, 500], roleRequestCap: [0, 500], expiryHours: [1, 720], reminderMinutes: [0, 240], maxProposedSlots: [1, 5], noteMax: [0, 1000] };

/** What management sent → { config } to store (merged with what's stored), or { error }. */
export function cleanConfig(body, current = DEFAULT_CONFIG) {
  if (!isObj(body)) return { error: "Send the settings as an object" };
  const merged = mergeConfig({ ...current, ...body, weights: { ...current.weights, ...(isObj(body.weights) ? body.weights : {}) },
    recommendations: { ...current.recommendations, ...(isObj(body.recommendations) ? body.recommendations : {}) },
    wording: body.wording !== undefined ? mergeConfig(body.wording, current.wording) : current.wording });
  for (const [k, [min, max]] of Object.entries(INT_LIMITS)) {
    if (!Number.isInteger(merged[k]) || merged[k] < min || merged[k] > max) return { error: `${k} must be a whole number from ${min} to ${max}` };
  }
  for (const [k, v] of Object.entries(merged.weights)) {
    if (!Number.isFinite(v) || v < -100 || v > 100) return { error: `The weight ${k} must be a number from -100 to 100` };
  }
  const r = merged.recommendations;
  if (!Number.isInteger(r.limit) || r.limit < 1 || r.limit > 50) return { error: "recommendations.limit must be a whole number from 1 to 50" };
  if (!Number.isFinite(r.minScore) || r.minScore < 0 || r.minScore > 100) return { error: "recommendations.minScore must be a number from 0 to 100" };
  const words = (a) => Array.isArray(a) && a.length <= 40 && a.every((w) => typeof w === "string" && w.trim() && w.length <= 60);
  if (merged.complements.length > 40 || merged.complements.some((c) => !isObj(c) || typeof c.label !== "string" || !c.label.trim() || !words(c.want) || !words(c.is))) {
    return { error: "Each complement needs a label, a list of 'want' words and a list of 'is' words" };
  }
  if (merged.topics.length > 60 || merged.topics.some((t) => !isObj(t) || typeof t.name !== "string" || !t.name.trim() || (t.keywords !== undefined && !words(t.keywords)))) {
    return { error: "Each topic needs a name (and optionally a short name and keywords)" };
  }
  return { config: merged };
}

const TTL = 10_000;
let cached = null;   // { at, config, updatedBy, updatedAt }

async function readRow() {
  if (cached && Date.now() - cached.at < TTL) return cached;
  try {
    const doc = await AppContent.findOne({ key: CONFIG_KEY }).lean();
    cached = { at: Date.now(), config: mergeConfig(doc?.value), updatedBy: doc?.updatedBy || "", updatedAt: doc?.updatedAt || null };
  } catch (err) {
    if (!cached) cached = { at: Date.now(), config: mergeConfig(null), updatedBy: "", updatedAt: null };   // the defaults if Mongo hiccups
    console.error("MEETING CONFIG READ ERROR:", err?.message || err);
  }
  return cached;
}

export const loadMeetingConfig = async () => (await readRow()).config;
export const meetingConfigInfo = async () => { const { config, updatedBy, updatedAt } = await readRow(); return { config, updatedBy, updatedAt }; };
export async function saveMeetingConfig(config, by = "") {
  await AppContent.updateOne({ key: CONFIG_KEY }, { $set: { value: config, updatedBy: by } }, { upsert: true });
  cached = null;
  return config;
}
export const clearMeetingConfigCache = () => { cached = null; };
