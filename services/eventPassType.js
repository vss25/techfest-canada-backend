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
