/* =========================================================
   App access by pass (Dec 6 2026, the owner approved): each ticket type
   has an "App access" setting (TicketType.appAccess, Admin › Tickets &
   prices): "full" (default) or "view" ("View attendees only"). A
   view-only pass sees who's attending and can receive messages and
   connection requests, but can't start a message, send a request or
   share contact details.

   Who it applies to: people whose only type is attendee (staff,
   speakers, exhibitors, volunteers, vendors and media keep their
   column's rights). A 2026 pass counts as view-only (Dec 6 2026, the
   owner: "for 2026 attendees other than sponsors, exhibitors, allow them
   to see 2027 attendees but not send messages"; exhibitors keep theirs
   through their type). Holding several passes = the best one (one full
   2027 pass makes them full). One attendee list for every event:
   full access isn't limited to the event the pass is for.

   Pure; the index is loaded (and cached) by services/rightsStore.js.
   ========================================================= */

export const APP_ACCESS = ["full", "view"];
export const OLD_EVENT = "ttfc-2026-main";
export const MULTI_EVENT_KEY = "multi-event";
export const DEFAULT_TYPES_KEY = "default-briefing";

/** The rights a view-only pass doesn't have. */
export const VIEW_OFF = Object.freeze(["sendMessages", "sendRequests", "shareContact"]);

export const PASS_ERRORS = Object.freeze({
  sendMessages: "Your pass lets you see who's attending. Messaging comes with passes that have full app access, like the Apex Pass.",
  sendRequests: "Your pass lets you see who's attending. Connection requests come with passes that have full app access, like the Apex Pass.",
  shareContact: "Your pass lets you see who's attending. Sharing contact details comes with passes that have full app access, like the Apex Pass.",
});

export const cleanAppAccess = (v) => (v === "view" ? "view" : "full");
const isOld = (eventKey) => !eventKey || eventKey === OLD_EVENT;
const typeKey = (eventKey, slug) => `${eventKey}|${String(slug || "").toLowerCase()}`;

/** A ticket type's access for a pass at `eventKey` with ticket type `slug`: the event's own type, then a
    multi-event pass, then the default Briefing tickets. Unknown = "full" (never take away by mistake). */
export function levelFor(types, eventKey, slug) {
  return types.get(typeKey(eventKey, slug)) || types.get(typeKey(MULTI_EVENT_KEY, slug)) || types.get(typeKey(DEFAULT_TYPES_KEY, slug)) || "full";
}

/**
 * Build the index from the ticket types and the pass rows.
 *   ticketTypes: [{ eventKey, slug, appAccess }]
 *   passes:      [{ claimedBy, ticketId, ticketType, eventKey }] (Attendee rows)
 * → { types: Map, byTicket: Map ticketId → "old" | "full" | "view", byUser: Map userId → Set of those }
 */
export function buildPassIndex(ticketTypes = [], passes = []) {
  const types = new Map();
  for (const t of ticketTypes) if (t && t.slug) types.set(typeKey(t.eventKey, t.slug), cleanAppAccess(t.appAccess));
  const byTicket = new Map();
  const byUser = new Map();
  for (const p of passes) {
    if (!p) continue;
    const level = isOld(p.eventKey) ? "old" : levelFor(types, p.eventKey, p.ticketType);
    if (p.ticketId) byTicket.set(String(p.ticketId), level);
    if (p.claimedBy) {
      const id = String(p.claimedBy);
      if (!byUser.has(id)) byUser.set(id, new Set());
      byUser.get(id).add(level);
    }
  }
  return { types, byTicket, byUser };
}

/** "view" | "full" | null (no pass: not decided by passes). A 2026 pass ("old") counts as view. */
export function passLevelOf(user, index) {
  if (!user || !index) return null;
  const levels = new Set(index.byUser.get(String(user._id)) || []);
  for (const t of Array.isArray(user.tickets) ? user.tickets : []) {
    if (!t || t.hiddenByStaff) continue;
    const id = t.ticketId ? String(t.ticketId) : "";
    if (id && index.byTicket.has(id)) levels.add(index.byTicket.get(id));
    else levels.add(isOld(t.eventKey) ? "old" : levelFor(index.types, t.eventKey, t.type));
  }
  if (!levels.size) return null;
  return levels.has("full") ? "full" : "view";
}

/** Apply a view-only pass to rights already worked out (only for attendee-only people). */
export function applyPassAccess(rights, types, level) {
  const list = Array.isArray(types) ? types : [];
  const attendeeOnly = list.every((t) => t === "attendee");
  if (level !== "view" || !attendeeOnly) return rights;
  const out = { ...rights };
  for (const r of VIEW_OFF) out[r] = false;
  return out;
}
