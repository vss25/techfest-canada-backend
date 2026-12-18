/* =========================================================
   Apply to a roundtable or a case study (Dec 18 2026, the owner: an Apply button on those sessions; ask why they
   are a fit, name, email, phone and LinkedIn (both optional), consent to be contacted, and what else they are
   interested in; email the applicant and enquire@ with the event, the session and the applicant's details).

   It is one more website form: POST /api/forms/session (routes/forms.js), saved as a FormSubmission and listed in
   Admin › Leads › Form submissions. What is different is here:
     - the session and its event are read from the website's own source (Sanity) by the session's id, so the emails
       name what is really on the agenda, not what the browser sent;
     - only sessions whose type says roundtable or case study take applications (not the "Report Back", and not
       once the event is over);
     - consent is required; LinkedIn and the interests are checked against what we expect.
   Pure apart from makeSessionLookup's fetch (test/session-apply.test.js).

   Body: { name, email, phone?, message (why they are a fit), sessionId, eventId?, linkedin?, interests?: [keys],
           consent: true, sessionTitle?, sessionType?, eventName? (used only when the session can't be looked up) }
========================================================= */

import { SANITY_PROJECT } from "./rsvp.js";
import { cleanText } from "./brochureDownloads.js";

export const SESSION_INBOX = "enquire@thetechfestival.com";

/** A session takes applications when its type says roundtable or case study (any spelling staff use). */
export const APPLY_TYPE_RE = /round\s*-?\s*tables?|case\s*-?\s*stud(y|ies)/i;
/* Not the "Roundtable Report Back" (every table reports to the room: there is nothing to apply for). */
const NOT_APPLY_TITLE_RE = /report\s*-?\s*back/i;
export const takesApplications = (type, title = "") => APPLY_TYPE_RE.test(String(type || "")) && !NOT_APPLY_TITLE_RE.test(String(title || ""));

/** True once the event's last known day is over (a day's grace for time zones). No date = not over. */
export function eventOver(ev, now = Date.now()) {
  const t = Date.parse(`${String(ev?.endDate || ev?.startDate || "").slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(t) && now > t + 2 * 86400000;
}

/* "Also interested in": the keys the website sends and the words the emails show. */
export const APPLY_INTERESTS = {
  delegation: "Bringing a delegation",
  sponsorship: "Sponsorship",
  exhibiting: "Exhibiting",
  speaking: "Speaking",
};

export const NOT_OPEN = "Applications aren't open for this session.";
export const NEED_CONSENT = "Please tick the box so we can contact you about your application.";
export const NEED_WHY = "Tell us in a sentence or two why you are a fit.";
export const BAD_LINKEDIN = "Enter your LinkedIn profile link, or leave it empty.";

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

/** "linkedin.com/in/jane" → "https://linkedin.com/in/jane"; "" when empty; null when it isn't a LinkedIn link. */
export function cleanLinkedin(v) {
  const s = cleanText(v).slice(0, 200);
  if (!s) return "";
  const url = /^https?:\/\//i.test(s) ? s : `https://${s.replace(/^\/+/, "")}`;
  try {
    const u = new URL(url);
    if (!/(^|\.)linkedin\.com$/i.test(u.hostname) || u.pathname.length < 2) return null;
    return `https://${u.hostname.toLowerCase()}${u.pathname}`.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** The ticked interests, as their words, in the list's order. Unknown keys are dropped. */
export function interestWords(list) {
  const keys = new Set((Array.isArray(list) ? list : []).map((k) => cleanText(k).toLowerCase()));
  return Object.entries(APPLY_INTERESTS).filter(([k]) => keys.has(k)).map(([, label]) => label);
}

/* ---------- Dates and times, as the website writes them ---------- */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2027-03-29" → "March 29, 2027" ("" when it isn't a date). */
export function longDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  if (!m || +m[2] < 1 || +m[2] > 12) return "";
  return `${MONTHS[+m[2] - 1]} ${+m[3]}, ${m[1]}`;
}

/** "13:25", "14:20" → "1:25 – 2:20 PM" (the agenda table's own wording). */
export function timeRange(a, b) {
  const part = (t) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ""));
    if (!m) return null;
    const h = +m[1];
    return { t: `${h % 12 === 0 ? 12 : h % 12}:${m[2]}`, ap: h < 12 ? "AM" : "PM" };
  };
  const x = part(a), y = part(b);
  if (!x) return "";
  if (!y) return `${x.t} ${x.ap}`;
  return x.ap === y.ap ? `${x.t} – ${y.t} ${y.ap}` : `${x.t} ${x.ap} – ${y.t} ${y.ap}`;
}

/* ---------- Reading the session from the website's source ---------- */

const CDN = `https://${SANITY_PROJECT}.apicdn.sanity.io/v2021-10-21/data/query/production`;
const EVENT_FIELDS = `{_id, name, city, year, startDate, endDate}`;
export const SESSION_QUERY = `{
  "session": *[_type == "session" && _id == $id && !(_id in path("drafts.**"))][0]{_id, title, type, day, time, endTime, "events": events[]->${EVENT_FIELDS}},
  "event": *[_type == "event" && _id == $eventId && !(_id in path("drafts.**"))][0]${EVENT_FIELDS}
}`;
export const sessionUrl = (id, eventId = "") =>
  `${CDN}?query=${encodeURIComponent(SESSION_QUERY)}&${encodeURIComponent("$id")}=${encodeURIComponent(JSON.stringify(id))}&${encodeURIComponent("$eventId")}=${encodeURIComponent(JSON.stringify(eventId))}`;

/**
 * lookup(id, eventId) → { session, event } (session null when there is no such published session).
 * Throws when Sanity can't be reached, so the caller can fall back.
 */
export function makeSessionLookup({ fetchImpl = (...a) => globalThis.fetch(...a), timeoutMs = 6000 } = {}) {
  return async function lookup(id, eventId = "") {
    const res = await fetchImpl(sessionUrl(id, eventId), { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Sanity answered ${res.status}`);
    const r = (await res.json())?.result || {};
    return { session: r.session || null, event: r.event || null };
  };
}

/** The event an application is for: the page's event when the session is in it (or in every event), else the session's first. */
export function eventOf(session, pageEvent) {
  const list = (session?.events || []).filter(Boolean);
  if (!list.length) return pageEvent || null;
  return (pageEvent && list.find((e) => e._id === pageEvent._id)) || list[0];
}

/** "Vancouver 2027 · March 29, 2027" from an event record. */
export function eventLine(ev) {
  if (!ev) return "";
  const name = cleanText(ev.name) || [cleanText(ev.city), cleanText(ev.year)].filter(Boolean).join(" ");
  return [name, longDate(ev.startDate)].filter(Boolean).join(" · ").slice(0, 200);
}

/** "Day 2 · 1:25 – 2:20 PM" from a session record. */
export function whenLine(session, multiDay = false) {
  const day = Number(session?.day) || 1;
  return [multiDay || day > 1 ? `Day ${day}` : "", timeRange(session?.time, session?.endTime)].filter(Boolean).join(" · ");
}

/**
 * Check what the Apply form sent, on top of the usual form checks (name, email, message).
 * @param {object} body  the request body
 * @param {{ session: object|null, event: object|null }|null} found  makeSessionLookup's answer; null = it couldn't be read
 * @returns {{ ok: true, fields: object } | { ok: false, field: string, error: string }}
 *   fields: what is saved with the submission and shown in both emails, in this order.
 */
export function sessionApplication(body, found, now = Date.now()) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const fail = (field, error) => ({ ok: false, field, error });
  const sessionId = cleanText(b.sessionId);
  if (!ID_RE.test(sessionId)) return fail("sessionId", NOT_OPEN);
  if (b.consent !== true) return fail("consent", NEED_CONSENT);
  const linkedin = cleanLinkedin(b.linkedin);
  if (linkedin === null) return fail("linkedin", BAD_LINKEDIN);

  let title, type, when, event;
  if (found && found.session) {
    // The website's source knows this session: its words win over the browser's.
    title = cleanText(found.session.title);
    type = cleanText(found.session.type);
    when = whenLine(found.session);
    const ev = eventOf(found.session, found.event);
    if (eventOver(ev, now)) return fail("sessionId", NOT_OPEN);
    event = eventLine(ev);
  } else {
    // Not published yet (a staged agenda on the staging site), or the source couldn't be read: what the page showed.
    title = cleanText(b.sessionTitle);
    type = cleanText(b.sessionType);
    when = cleanText(b.sessionTime);
    event = (found && eventLine(found.event)) || cleanText(b.eventName);
  }
  if (!title || !takesApplications(type, title)) return fail("sessionId", NOT_OPEN);

  const interests = interestWords(b.interests);
  const fields = {
    event: event.slice(0, 200),
    session: title.slice(0, 300),
    sessionType: type.slice(0, 80),
    sessionTime: when.slice(0, 80),
    ...(linkedin ? { linkedin } : {}),
    ...(interests.length ? { alsoInterestedIn: interests.join(", ") } : {}),
    consent: "Agreed to be contacted about this application",
    sessionId,
  };
  for (const k of Object.keys(fields)) if (!fields[k]) delete fields[k];
  return { ok: true, fields };
}

/**
 * The handler's `prepare` step for the session form (services/formSubmitHandler.js).
 * @param {(id: string, eventId: string) => Promise<object>} lookup
 */
export function makeSessionPrepare({ lookup, log = console }) {
  return async function prepare(v, body) {
    const sessionId = cleanText(body?.sessionId);
    let found = null;
    if (ID_RE.test(sessionId)) {
      const eventId = ID_RE.test(cleanText(body?.eventId)) ? cleanText(body.eventId) : "";
      try { found = await lookup(sessionId, eventId); } catch (err) { log.error?.("SESSION APPLY LOOKUP ERROR:", err?.message || err); }
    }
    const r = sessionApplication(body, found);
    if (!r.ok) return r;
    return { ok: true, value: { ...v, fields: r.fields } };
  };
}
