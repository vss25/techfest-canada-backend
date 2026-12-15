import { SANITY_PROJECT } from "./rsvp.js";
import { makeAgendaCache } from "./points.js";
import { publicTicketTypes } from "./publicTicketTypes.js";

/* =========================================================
   The apps' event feed (Dec 10 2026)
   ---------------------------------------------------------
   The owner: "Ensure all information in the app is based on the
   same source as its for the website. I want to ensure most things
   are server side so I don't have to rely on app update to
   introduce something."

   Why: the apps (iOS, Android, the web app at /app) each asked
   Sanity for EVERY session, speaker and partner with no event
   filter, and carried the 2026 dates, venue and name in their own
   code. Once the Vancouver and Montreal Briefing agendas were
   published, the app schedule showed Toronto 2026, Vancouver and
   Montreal sessions together, all labelled Oct 26 / 27 2026.

   Now the server reads the SAME documents the website reads (the
   Sanity `event`, `session`, `speaker` and `partner` documents,
   published only, from the public CDN; ticket types from MongoDB
   through services/publicTicketTypes.js, the list GET
   /api/tickets/types serves) and gives every client one answer:
     GET /api/app/events             the events + defaultEventKey
     GET /api/app/events/:eventKey   one event: details, days with
                                     real dates, sessions, speakers,
                                     partners, ticket types
   (routes/appEventFeed.js). A new event, a new date, a venue or a
   ticket change needs no app update.

   The same rules as the website (techfest-canada-frontend
   src/lib/events.js and src/lib/eventDates.js; keep them in step):
   - An event is a Sanity event with a name, a city, a year and an
     eventKey (empty Studio shells are never events).
   - Scope: a session / speaker / partner belongs to an event when
     its `events` list names it; an empty list means every event.
   - Partners: `active != false && showOnWebsite != false` (the
     website's rule). The apps' own switch, `showInApp`, is still
     honoured on top of it as "also hide from the apps": a partner
     staff switched off for the apps stays out of the feed. So the
     apps show the website's partners, minus any hidden from the
     apps; a partner hidden from the website no longer shows in the
     apps either (Dec 10 2026: no partner has either switch off).
   - Lifecycle: coming-up → live → just-ended (7 days) → past, from
     the event's dates. `status` is the short form for the apps:
     upcoming | live | past (just-ended counts as past). "Today" is
     the day in the event's own city.
   - "Next event": the soonest event that is not past; an event
     with no date yet orders by the month its statusNote names.
   An event with no sessions, speakers or partners of its own gets
   empty lists here: the feed never borrows another event's
   programme (the website's "previous edition" stand-in is a page
   decision, labelled there).

   Sanity has no timezone on an event, so it comes from the city
   (CITY_TIMEZONES; unknown city = Toronto time). A session's
   `startsAt` / `endsAt` are real instants: the event's start date
   plus (day − 1), at the session's wall-clock time in that zone.

   Cached in this process: the event list and each event's content
   for 60 seconds, each with a last-good copy (makeAgendaCache,
   services/points.js), so a Sanity hiccup serves the last answer
   instead of a blank app; ticket types the same way. Nothing here
   writes anywhere. Meeting-day information is left out for now.
   Pure helpers are unit-tested (test/app-event-feed.test.js).
========================================================= */

export const GRACE_DAYS = 7;
export const DEFAULT_TIMEZONE = "America/Toronto";
export const CITY_TIMEZONES = Object.freeze({
  vancouver: "America/Vancouver",
  calgary: "America/Edmonton",
  edmonton: "America/Edmonton",
  winnipeg: "America/Winnipeg",
  toronto: "America/Toronto",
  ottawa: "America/Toronto",
  montreal: "America/Toronto",
  halifax: "America/Halifax",
});

const str = (v) => (typeof v === "string" ? v.trim() : "");
const list = (v) => (Array.isArray(v) ? v : []);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateOf = (v) => (DATE.test(str(v).slice(0, 10)) ? str(v).slice(0, 10) : "");
const KEY = /^[a-z0-9][a-z0-9-]{1,79}$/;
export const cleanFeedKey = (v) => (KEY.test(str(v).toLowerCase()) ? str(v).toLowerCase() : "");

/** The IANA timezone of an event's city; unknown = Toronto. */
export const timezoneFor = (city) => CITY_TIMEZONES[str(city).toLowerCase().replace(/\s+/g, "-").normalize("NFD").replace(/[̀-ͯ]/g, "")] || DEFAULT_TIMEZONE;

/* ---------- dates ---------- */

/** "2027-03-30" + n days → "2027-03-31" (calendar maths, no timezone). */
export function addDays(date, n) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Today's date ("YYYY-MM-DD") in `timeZone`. */
export function todayIn(timeZone, now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

const offsetMs = (timeZone, ms) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - ms;
};

/** A wall-clock time ("2027-03-30", "09:05") in `timeZone` → the instant as an ISO string; "" when either is unreadable. */
export function zonedInstant(date, hhmm, timeZone = DEFAULT_TIMEZONE) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(str(hhmm));
  if (!DATE.test(str(date)) || !m || Number(m[1]) > 23 || Number(m[2]) > 59) return "";
  const [y, mo, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, mo - 1, d, Number(m[1]), Number(m[2]));
  let t = wall - offsetMs(timeZone, wall);
  t = wall - offsetMs(timeZone, t);   // again at the answer: right on the days the clocks change
  return new Date(t).toISOString();
}

/** "Tue, Mar 30" for a date string (the same on every machine: read at UTC noon). */
export const dayLabel = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" })
  .format(new Date(`${date}T12:00:00Z`)).replace(/\./g, "");

const longDate = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })
  .format(new Date(`${date}T12:00:00Z`)).replace(/\./g, "");

/** "Mar 30, 2027", "Oct 26, 2026 – Oct 27, 2026"; no date yet: the statusNote ("June 2027 · One day"), else the year. */
export function dateLabel(ev) {
  const start = dateOf(ev?.startDate), end = dateOf(ev?.endDate);
  if (!start) return str(ev?.statusNote) || (ev?.year ? String(ev.year) : "");
  return !end || end === start ? longDate(start) : `${longDate(start)} – ${longDate(end)}`;
}

/* ---------- lifecycle and order (the website's rules) ---------- */

/** coming-up | live | just-ended | past, from the event's dates; "today" is the day in the event's city. */
export function lifecycleOf(ev, now = new Date()) {
  const tz = timezoneFor(ev?.city);
  const today = todayIn(tz, now);
  const start = dateOf(ev?.startDate);
  if (!start) return ev && Number(ev.year) < Number(today.slice(0, 4)) ? "past" : "coming-up";
  const end = dateOf(ev?.endDate) || start;
  if (today < start) return "coming-up";
  if (today <= end) return "live";
  if (today <= addDays(end, GRACE_DAYS)) return "just-ended";
  return "past";
}

/** The apps' short form: upcoming | live | past. */
export const statusOf = (lifecycle) => (lifecycle === "coming-up" ? "upcoming" : lifecycle === "live" ? "live" : "past");

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
export function monthFromStatusNote(note) {
  const s = str(note).toLowerCase();
  const i = MONTHS.findIndex((m) => s.includes(m));
  return i >= 0 ? i + 1 : 0;
}

/** [year, month, day], or null when the event has no usable date or year. */
export function eventSortKey(ev) {
  const start = dateOf(ev?.startDate);
  if (start) return start.split("-").map(Number);
  const year = Number(ev?.year);
  if (!Number.isFinite(year) || year <= 0) return null;
  return [year, monthFromStatusNote(ev.statusNote) || 13, 1];
}

const tiebreak = (a, b) => str(a?.city).localeCompare(str(b?.city)) || str(a?.type).localeCompare(str(b?.type)) || str(a?.name).localeCompare(str(b?.name));
/** Soonest first; events with no key last. */
export function compareEvents(a, b) {
  const ka = eventSortKey(a), kb = eventSortKey(b);
  if (!ka && !kb) return tiebreak(a, b);
  if (!ka) return 1;
  if (!kb) return -1;
  return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2] || tiebreak(a, b);
}

/** "Vancouver · Briefing 2027": the website's event pill, so the apps name an event the way the website does. */
export const eventLabel = (ev) => (!ev?.city || !ev?.year ? str(ev?.name) : `${ev.city} · ${ev.type === "main-event" ? "Main Event" : "Briefing"} ${ev.year}`);

/* ---------- the event list ---------- */

/** Sanity events → the real ones (name, city, year and eventKey), soonest first. */
export function cleanEvents(rows) {
  const seen = new Set();
  return list(rows)
    .filter((e) => e && str(e.name) && str(e.city) && e.year && cleanFeedKey(e.eventKey))
    .filter((e) => (seen.has(e.eventKey) ? false : seen.add(e.eventKey)))
    .sort(compareEvents);
}

/**
 * One event as the apps get it.
 * `tickets`: publicTicketTypes' answer for the event (or null: not known) → pricingAnnounced, ticketsOnSale.
 */
export function eventSummary(ev, { now = new Date(), tickets = null } = {}) {
  const lifecycle = lifecycleOf(ev, now);
  const startDate = dateOf(ev.startDate) || null;
  const announced = tickets?.announced === true;
  return {
    eventKey: ev.eventKey,
    name: str(ev.name),
    label: eventLabel(ev),
    city: str(ev.city),
    type: ev.type === "main-event" ? "main-event" : "briefing",
    year: Number(ev.year),
    startDate,
    endDate: startDate ? dateOf(ev.endDate) || startDate : null,
    dateLabel: dateLabel(ev),
    statusNote: str(ev.statusNote),
    timezone: timezoneFor(ev.city),
    venue: { name: str(ev.venueName), address: str(ev.venueAddress) },
    status: statusOf(lifecycle),
    lifecycle,
    pricingAnnounced: announced,
    // Tickets can be bought now: the event isn't over (the website's ticketsOpen), pricing is announced, and at
    // least one ticket type is on sale today.
    ticketsOnSale: announced && (lifecycle === "coming-up" || lifecycle === "live") && list(tickets?.types).length > 0,
  };
}

/**
 * The event the app opens on: the person's next event when they hold a pass for one that isn't over,
 * else the next upcoming event, else the latest past one. `events`: eventSummary rows; `held`: the
 * eventKeys they hold a pass for (empty = signed out or no pass). "" when there are no events.
 */
export function defaultEventKey(events, held = []) {
  const rows = [...list(events)].sort(compareEvents);
  const open = rows.filter((e) => e.status !== "past" && eventSortKey(e));
  const mine = new Set(held);
  const own = open.find((e) => mine.has(e.eventKey));
  if (own) return own.eventKey;
  if (open[0]) return open[0].eventKey;
  const past = rows.filter((e) => eventSortKey(e)).reverse();
  return (past[0] || rows[0])?.eventKey || "";
}

/* ---------- one event's content ---------- */

/** The event's days: every day from its start to its end date, plus any later `day` a session carries.
    → [{ day: 1, date: "2027-03-30" | null, label: "Tue, Mar 30" | "Day 1" }] */
export function eventDays(ev, sessions = []) {
  const start = dateOf(ev?.startDate);
  const end = dateOf(ev?.endDate) || start;
  let count = 1;
  if (start && end > start) count = Math.min(14, Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1);
  for (const s of list(sessions)) if (Number.isInteger(s?.day) && s.day > count && s.day <= 14) count = s.day;
  return Array.from({ length: count }, (_, i) => {
    const date = start ? addDays(start, i) : null;
    return { day: i + 1, date, label: date ? dayLabel(date) : `Day ${i + 1}` };
  });
}

const person = (p) => (str(p?.name) ? { name: str(p.name), org: str(p.org) } : null);

/** Sanity sessions → the feed's, in day and time order. One without a day, times or a title is left out (as the apps did). */
export function mapSessions(rows, ev) {
  const tz = timezoneFor(ev?.city);
  const start = dateOf(ev?.startDate);
  const seen = new Set();
  return list(rows).map((c) => {
    const day = Number(c?.day);
    if (!c || !Number.isInteger(day) || day < 1 || !str(c.time) || !str(c.endTime) || !str(c.title)) return null;
    const id = str(c.sessionId) || str(c._id);
    if (!id || seen.has(id)) return null;
    seen.add(id);
    const date = start ? addDays(start, day - 1) : null;
    return {
      id, cmsId: str(c._id), day, date,
      time: str(c.time), endTime: str(c.endTime),
      startsAt: date ? zonedInstant(date, c.time, tz) || null : null,
      endsAt: date ? zonedInstant(date, c.endTime, tz) || null : null,
      title: str(c.title), type: str(c.type), format: str(c.format),
      pillar: str(c.pillar), sector: str(c.sector), stage: str(c.stage),
      featured: c.featured === true, isBreak: c.isBreak === true,
      description: str(c.description),
      speakers: list(c.speakers).map(person).filter(Boolean),
      moderator: person(c.moderator),
      polls: str(c.polls) || "auto", qa: str(c.qa) || "auto",
    };
  }).filter(Boolean).sort((a, b) => a.day - b.day || a.time.localeCompare(b.time) || a.endTime.localeCompare(b.endTime));
}

/** The square face crop the apps show (the image's crop and focal point from the CMS, 400 × 400). */
export function speakerPhotoUrl(c) {
  const url = str(c?.imageUrl);
  if (!/^https:\/\/cdn\.sanity\.io\/images\//.test(url)) return "";
  let params = "w=400&h=400&fit=crop&auto=format";
  const crop = c.crop, d = c.dims;
  if (crop && d?.width && d?.height) {
    const W = d.width, H = d.height;
    const l = (crop.left || 0) * W, t = (crop.top || 0) * H;
    const w = W * (1 - (crop.left || 0) - (crop.right || 0)), h = H * (1 - (crop.top || 0) - (crop.bottom || 0));
    if (w > 1 && h > 1) params = `rect=${Math.round(l)},${Math.round(t)},${Math.round(w)},${Math.round(h)}&${params}`;
  }
  if (c.hotspot?.x != null && c.hotspot?.y != null) params += `&crop=focalpoint&fp-x=${c.hotspot.x}&fp-y=${c.hotspot.y}`;
  else params += "&crop=entropy";
  return `${url}?${params}`;
}

/** Sanity speakers → the feed's, in the website's order (already ordered by the query). */
export function mapSpeakers(rows) {
  const seen = new Set();
  return list(rows).map((c) => {
    const id = str(c?._id), name = str(c?.name);
    if (!id || !name || seen.has(id)) return null;
    seen.add(id);
    return {
      id, name, title: str(c.title), company: str(c.company),
      bio: str(c.bio) || str(c.shortBio) || str(c.fullBio),
      linkedin: str(c.linkedin), speakerType: str(c.speakerType), techPillar: str(c.techPillar), sector: str(c.sector),
      featured: c.featured === true,
      imageUrl: str(c.imageUrl), photoUrl: speakerPhotoUrl(c),
    };
  }).filter(Boolean);
}

/** Is this partner in the feed? The website's rule, and not switched off for the apps (see the top of this file). */
export const partnerShown = (p) => !!p && p.active !== false && p.showOnWebsite !== false && p.showInApp !== false;

/** Sanity partners → the feed's (already ordered by the query). */
export function mapPartners(rows) {
  const seen = new Set();
  return list(rows).filter(partnerShown).map((p) => {
    const id = str(p._id), name = str(p.name);
    if (!id || !name || seen.has(id)) return null;
    seen.add(id);
    return {
      id, name, displayName: str(p.displayName), category: str(p.category) || "other",
      order: typeof p.order === "number" ? p.order : null,
      website: str(p.website), logo: str(p.logo),
      logoScale: Number.isFinite(Number(p.logoScale)) && Number(p.logoScale) > 0 ? Number(p.logoScale) : 100,
      // "featured" = the Featured Partners row (the sponsors), the same field the website reads.
      matrixGroup: str(p.matrixGroup),
      description: str(p.description),
    };
  }).filter(Boolean);
}

/** GET /api/app/events/:eventKey's body from the Sanity event, its content and its ticket types. */
export function eventDetail(ev, content, { now = new Date(), tickets = null } = {}) {
  const sessions = mapSessions(content?.sessions, ev);
  return {
    event: { ...eventSummary(ev, { now, tickets }), tagline: str(ev.tagline), theme: str(ev.theme), description: str(ev.description) },
    days: eventDays(ev, sessions),
    sessions,
    speakers: mapSpeakers(content?.speakers),
    partners: mapPartners(content?.partners),
    tickets: tickets || { announced: false, types: [] },
  };
}

/* ---------- reading Sanity (public CDN, published documents only) ---------- */

const NOT_DRAFT = `!(_id in path("drafts.**"))`;
// The website's scope rule (src/lib/events.js SCOPED): an empty `events` list means every event.
const SCOPED = `(!defined(events) || count(events) == 0 || $eventId in events[]._ref)`;

export const EVENTS_QUERY = `*[_type == "event" && ${NOT_DRAFT}]{_id, name, "eventKey": eventKey.current, city, type, year, startDate, endDate, venueName, venueAddress, statusNote, tagline, theme, description} | order(startDate asc, year asc)`;

export const CONTENT_QUERY = `{
  "sessions": *[_type == "session" && ${NOT_DRAFT} && ${SCOPED}] | order(day asc, time asc){_id, sessionId, day, time, endTime, title, type, format, featured, isBreak, pillar, sector, stage, description, speakers[]{name, org}, moderator{name, org}, polls, qa},
  "speakers": *[_type == "speaker" && ${NOT_DRAFT} && ${SCOPED}] | order(coalesce(order, 9999) asc, coalesce(rowPosition, 9999) asc){_id, name, title, company, bio, shortBio, fullBio, linkedin, speakerType, techPillar, sector, featured, "imageUrl": image.asset->url, "crop": image.crop, "hotspot": image.hotspot, "dims": image.asset->metadata.dimensions},
  "partners": *[_type == "partner" && ${NOT_DRAFT} && active != false && showOnWebsite != false && showInApp != false && ${SCOPED}] | order(order asc, name asc){_id, name, displayName, category, order, "website": coalesce(url, website), logoScale, "logo": logo.asset->url, matrixGroup, description, active, showOnWebsite, showInApp}
}`;

const CDN = `https://${SANITY_PROJECT}.apicdn.sanity.io/v2021-10-21/data/query/production`;
export const eventsUrl = () => `${CDN}?query=${encodeURIComponent(EVENTS_QUERY)}`;
export const contentUrl = (eventId) => `${CDN}?query=${encodeURIComponent(CONTENT_QUERY)}&${encodeURIComponent("$eventId")}=${encodeURIComponent(JSON.stringify(eventId))}`;

export const parseEvents = (json) => { const rows = cleanEvents(json?.result); return rows.length ? rows : null; };
export const parseContent = (json) => {
  const r = json?.result;
  if (!r || typeof r !== "object" || !Array.isArray(r.sessions) || !Array.isArray(r.speakers) || !Array.isArray(r.partners)) return null;
  return { sessions: r.sessions, speakers: r.speakers, partners: r.partners };
};

/**
 * The feed's reader: Sanity through 60-second caches with a last-good copy each, ticket types the same way.
 * Everything it needs can be replaced in tests (fetchImpl, ticketsFor, now).
 *   list({ held })   → { defaultEventKey, events: [...] } | null (Sanity has never answered)
 *   detail(eventKey) → the event's body | null (no such event) | undefined (Sanity has never answered)
 */
export function makeEventFeed({
  fetchImpl = (...a) => globalThis.fetch(...a), ticketsFor = publicTicketTypes, now = () => Date.now(), ttlMs = 60_000, retryMs = 15_000, log = console,
} = {}) {
  const events = makeAgendaCache({ url: eventsUrl(), parse: parseEvents, label: "APP EVENT FEED (events)", ttlMs, retryMs, fetchImpl, now, log });
  const content = new Map();   // event _id → its cache (only ever ids of real events, so it can't grow without bound)
  const contentFor = (ev) => {
    if (!content.has(ev._id)) {
      content.set(ev._id, makeAgendaCache({ url: contentUrl(ev._id), parse: parseContent, label: `APP EVENT FEED (${ev.eventKey})`, ttlMs, retryMs, fetchImpl, now, log }));
    }
    return content.get(ev._id);
  };
  // Ticket types (MongoDB): a minute's copy per event; a failed read keeps the last good one, and with none yet
  // the event simply shows no tickets (never an error for the whole feed).
  const tickets = new Map();   // eventKey → { at, value }
  let ticketsFailing = false;
  async function ticketsOf(eventKey) {
    const hit = tickets.get(eventKey);
    if (hit && now() - hit.at < ttlMs) return hit.value;
    try {
      const value = await ticketsFor(eventKey);
      tickets.set(eventKey, { at: now(), value });
      ticketsFailing = false;
      return value;
    } catch (err) {
      if (!ticketsFailing) log.error?.("APP EVENT FEED (tickets) ERROR:", err?.message || err);
      ticketsFailing = true;
      return hit?.value || null;
    }
  }
  return {
    async list({ held = [] } = {}) {
      const rows = await events.get();
      if (!rows) return null;
      const at = new Date(now());
      const out = await Promise.all(rows.map(async (ev) => eventSummary(ev, { now: at, tickets: await ticketsOf(ev.eventKey) })));
      return { defaultEventKey: defaultEventKey(out, held), events: out };
    },
    async detail(eventKey) {
      const rows = await events.get();
      if (!rows) return undefined;
      const ev = rows.find((e) => e.eventKey === eventKey);
      if (!ev) return null;
      const [c, t] = await Promise.all([contentFor(ev).get(), ticketsOf(eventKey)]);
      if (!c) return undefined;
      return eventDetail(ev, c, { now: new Date(now()), tickets: t });
    },
  };
}
