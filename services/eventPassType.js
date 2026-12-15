import TicketType from "../models/TicketType.js";
import EventConfig from "../models/EventConfig.js";
import { OLD_EVENT, MULTI_EVENT_KEY, DEFAULT_TYPES_KEY, cleanAppAccess, cleanAppReach } from "./passAccess.js";

/* =========================================================
   A staff-made pass as one of an event's ticket types (Dec 10 2026)
   ---------------------------------------------------------
   The owner, about what a staff-issued or complimentary pass may do
   in the app: "This should depend on the type of pass issued and not
   on staff issued or comp pass.", and for sponsor staff: "we will
   pick from one of the pass type". Until now Issue passes and the
   quick free pass could only make a 2026 pass (tiers connect /
   influence / power / apex / speaker, no event), which is always
   view-only. Now both accept `eventKey` + `ticketType` (the ticket
   type's slug) for a later event; the pass is stored with them, so
   services/passAccess.js reads its app access and reach exactly like
   a bought pass of that type. 2026 passes are unchanged.
   The type is found the way passAccess.levelFor finds it: the event's
   own ticket type, then a multi-event pass, then the default Briefing
   tickets. No new person type: a sponsor's staff are attendees with
   the pass their company was given.
========================================================= */

const KEY = /^[a-z0-9][a-z0-9-]{1,79}$/;

/** Is this a request / pass for an event after 2026 (so it names a ticket type, not a 2026 tier)? */
export const isEventPassKey = (eventKey) => typeof eventKey === "string" && !!eventKey && eventKey !== OLD_EVENT;
/** A stored pass (Attendee) issued as an event's ticket type. */
export const isEventPass = (a) => isEventPassKey(a?.eventKey);

/** `eventKey` + `ticketType` from a request body, shape-checked. → { ok, eventKey, slug } | { ok: false, error } */
export function cleanEventPass(body = {}) {
  const eventKey = String(body.eventKey || "").trim().toLowerCase();
  const slug = String(body.ticketType || "").trim().toLowerCase();
  if (!KEY.test(eventKey)) return { ok: false, error: "Choose the event the pass is for." };
  if (!KEY.test(slug)) return { ok: false, error: "Choose one of the event's ticket types for this pass." };
  return { ok: true, eventKey, slug };
}

/**
 * The ticket type a pass for `eventKey` with slug `slug` is. → { ok: true, type: { eventKey, slug, name,
 * inclusions, appAccess, appReach, source: "event" | "multi-event" | "default" }, eventName } | { ok: false, error }
 */
export async function resolveEventPassType(eventKey, slug, { Types = TicketType, Events = EventConfig } = {}) {
  const event = await Events.findOne({ eventKey }).select("eventKey name").lean();
  if (!event) return { ok: false, error: "That event isn't in Admin › Events." };
  const rows = await Types.find({ slug, eventKey: { $in: [eventKey, MULTI_EVENT_KEY, DEFAULT_TYPES_KEY] } })
    .select("eventKey slug name inclusions appAccess appReach covers").lean();
  const own = rows.find((t) => t.eventKey === eventKey);
  // A multi-event pass only for an event it covers.
  const multi = rows.find((t) => t.eventKey === MULTI_EVENT_KEY && (t.covers || []).includes(eventKey));
  const dflt = rows.find((t) => t.eventKey === DEFAULT_TYPES_KEY);
  const t = own || multi || dflt;
  if (!t) return { ok: false, error: "That isn't one of this event's ticket types (Admin › Tickets & prices)." };
  return {
    ok: true,
    eventName: String(event.name || "").trim(),
    type: {
      eventKey, slug: t.slug, name: String(t.name || "").trim(), inclusions: (t.inclusions || []).map((l) => String(l)).filter(Boolean),
      appAccess: cleanAppAccess(t.appAccess), appReach: cleanAppReach(t.appReach), source: own ? "event" : multi ? "multi-event" : "default",
    },
  };
}

/* What a 2027 pass includes, for the pass holder's own app (Dec 10 2026). The owner: "Ensure all information in
   the app is based on the same source as its for the website." GET /api/auth/me used to give every pass the 2026
   list in code (services/ticketInfo.js: "2x Day Conference Access", luncheons, the Gala Dinner, …), which is wrong
   for a one-day Briefing. A pass for a later event now lists its ticket type's own inclusions (Admin › Tickets &
   prices, the lines the website's ticket page shows), exactly as staff typed them. 2026 passes are unchanged. */

/** Pure: the lookup over loaded ticket types. → (eventKey, slug) => [lines] | null (not one of the event's types). */
export function inclusionsLookup(rows = []) {
  const clean = (t) => (t.inclusions || []).map((l) => String(l || "").trim()).filter(Boolean);
  return (eventKey, slug) => {
    const k = String(slug || "").trim().toLowerCase();
    const mine = rows.filter((t) => t && String(t.slug || "").toLowerCase() === k);
    // The same order as resolveEventPassType: the event's own type, a multi-event pass covering it, the default Briefing tickets.
    const t = mine.find((x) => x.eventKey === eventKey)
      || mine.find((x) => x.eventKey === MULTI_EVENT_KEY && (x.covers || []).includes(eventKey))
      || mine.find((x) => x.eventKey === DEFAULT_TYPES_KEY);
    return t ? clean(t) : null;
  };
}

/** The lookup for one account's tickets ([{ type, eventKey }]); null when none of them is for a later event
    (no database read), so 2026-only accounts cost nothing. */
export async function inclusionsForTickets(tickets = [], { Types = TicketType } = {}) {
  const mine = (Array.isArray(tickets) ? tickets : []).filter((t) => isEventPass(t) && t.type);
  if (!mine.length) return null;
  const rows = await Types.find({
    slug: { $in: [...new Set(mine.map((t) => String(t.type).trim().toLowerCase()))] },
    eventKey: { $in: [...new Set(mine.map((t) => t.eventKey)), MULTI_EVENT_KEY, DEFAULT_TYPES_KEY] },
  }).select("eventKey slug inclusions covers").lean();
  return inclusionsLookup(rows);
}
