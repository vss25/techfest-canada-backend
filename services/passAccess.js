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

   Dec 10 2026, the owner's decisions (they replace the lines above where
   they differ):
   - No pass: "This shouldn't happen. they should get a sneak peak into
     everything just to be enticed enough". An attendee-only account with
     no pass is view-only too (level "none"); it used to keep full rights.
   - Not linked yet: an unclaimed pass whose email is the account's own
     counts (as services/attendeeVisibility.js counts guest passes), so a
     buyer who hasn't linked their pass isn't view-only, and an unclaimed
     view-only pass never reads as "no pass".
   - Staff-issued and complimentary passes: "This should depend on the
     type of pass issued and not on staff issued or comp pass." One issued
     for a 2027 event carries that event's key and ticket type, so it is
     read here exactly like a bought pass.
   - Refunds: "enable it". A refunded pass (Attendee.refundedAt, or
     refundedAt on an account's ticket; services/refunds.js) counts for
     nothing.
   - Event reach: "depends on the type of pass. apex folks can do that."
     TicketType.appReach: "event" (default) or "all". With full access but
     no reach-"all" pass, someone may START a message or a connection
     request only with people at one of their own events, people who are
     not attendee-only, their connections, and people who wrote first
     (canReach here + routes/social.js).
   If the index can't be loaded (null), passes decide nothing, as before.
   ========================================================= */


export const APP_ACCESS = ["full", "view"];
export const APP_REACH = ["event", "all"];
export const OLD_EVENT = "ttfc-2026-main";
export const MULTI_EVENT_KEY = "multi-event";
export const DEFAULT_TYPES_KEY = "default-briefing";

/** The rights a view-only pass doesn't have. */
export const VIEW_OFF = Object.freeze(["sendMessages", "sendRequests", "shareContact"]);

/* Dec 10 2026: these used to end "like the Apex Pass". A 2026 Apex Pass is view-only, so that was wrong;
   the limit comes from the person's own pass, and passes with full app access can message. */
export const PASS_ERRORS = Object.freeze({
  sendMessages: "Your pass lets you see who's attending, but not start a message. Messaging comes with passes that have full app access.",
  sendRequests: "Your pass lets you see who's attending, but not send connection requests. Connection requests come with passes that have full app access.",
  shareContact: "Your pass lets you see who's attending, but not share contact details. Sharing contact details comes with passes that have full app access.",
});
/** The same refusals for an account with no pass at all (Dec 10 2026: a sneak peek only). */
export const NO_PASS_ERRORS = Object.freeze({
  sendMessages: "You don't have a pass yet, so you can look around but not message. Messaging comes with passes that have full app access.",
  sendRequests: "You don't have a pass yet, so you can look around but not send connection requests. Connection requests come with passes that have full app access.",
  shareContact: "You don't have a pass yet, so you can look around but not share contact details. Sharing contact details comes with passes that have full app access.",
});
/** Event reach (Dec 10 2026): a full-access pass without reach "all" starting a chat or a request with an attendee of another event. */
export const REACH_ERRORS = Object.freeze({
  sendMessages: "Your pass lets you message people attending the same event as you. They're attending a different event. Passes with all-events access can message anyone.",
  sendRequests: "Your pass lets you connect with people attending the same event as you. They're attending a different event. Passes with all-events access can connect with anyone.",
});

export const cleanAppAccess = (v) => (v === "view" ? "view" : "full");
export const cleanAppReach = (v) => (v === "all" ? "all" : "event");
const isOld = (eventKey) => !eventKey || eventKey === OLD_EVENT;
const typeKey = (eventKey, slug) => `${eventKey}|${String(slug || "").toLowerCase()}`;
const PLACEHOLDER = /@ticket\.thetechfestival\.com$/i;
const realEmail = (v) => { const e = String(v || "").trim().toLowerCase(); return e && !PLACEHOLDER.test(e) ? e : ""; };
const eventOf = (eventKey) => (typeof eventKey === "string" && eventKey ? eventKey : OLD_EVENT);

/** A ticket type's access for a pass at `eventKey` with ticket type `slug`: the event's own type, then a
    multi-event pass, then the default Briefing tickets. Unknown = "full" (never take away by mistake). */
export function levelFor(types, eventKey, slug) {
  return types.get(typeKey(eventKey, slug)) || types.get(typeKey(MULTI_EVENT_KEY, slug)) || types.get(typeKey(DEFAULT_TYPES_KEY, slug)) || "full";
}

/** The same lookup for the ticket type's reach. Unknown = "event" (the default; never widen by mistake). */
export function reachFor(reach, eventKey, slug) {
  return reach?.get(typeKey(eventKey, slug)) || reach?.get(typeKey(MULTI_EVENT_KEY, slug)) || reach?.get(typeKey(DEFAULT_TYPES_KEY, slug)) || "event";
}

/** The same lookup for the ticket type's meetings (Dec 10 2026): { meetingRequests: number | null (null = the default
    for a full-access pass), prematched }. Unknown type = the default and no pre-matched meetings. */
const NO_MEETINGS = Object.freeze({ meetingRequests: 0, prematched: 0 });
export function meetingsFor(meetings, eventKey, slug) {
  const m = meetings?.get(typeKey(eventKey, slug)) || meetings?.get(typeKey(MULTI_EVENT_KEY, slug)) || meetings?.get(typeKey(DEFAULT_TYPES_KEY, slug));
  return { meetingRequests: m ? m.requests : null, prematched: m ? m.prematched : 0 };
}

/** Is `slug` one of `eventKey`'s ticket types (own, a multi-event pass, or the default Briefing set)? For issuing a pass. */
export function knownType(types, eventKey, slug) {
  return [eventKey, MULTI_EVENT_KEY, DEFAULT_TYPES_KEY].some((k) => types.has(typeKey(k, slug)));
}

/**
 * Build the index from the ticket types and the pass rows.
 *   ticketTypes: [{ eventKey, slug, appAccess, appReach }]
 *   passes:      [{ claimedBy, ticketId, ticketType, eventKey, email, refundedAt, hiddenByStaff, syncDuplicate }] (Attendee rows)
 * → { types: Map, reach: Map, byTicket: Map ticketId → "old" | "full" | "view" | "refunded",
 *     byUser: Map userId → Set of levels (claimed passes), infoByTicket: Map ticketId → { level, reach, eventKey },
 *     passesByUser / passesByEmail: Map → [{ ticketId, level, reach, eventKey }] (claimed / not claimed yet) }
 * A refunded pass is in byTicket only (so the copy on an account's tickets is dropped too).
 */
export function buildPassIndex(ticketTypes = [], passes = []) {
  const types = new Map();
  const reach = new Map();
  // Meetings (Dec 10 2026, services/meetingRules.js): typeKey → { requests: number | null (the default), prematched }.
  const meetings = new Map();
  for (const t of ticketTypes) {
    if (!t || !t.slug) continue;
    types.set(typeKey(t.eventKey, t.slug), cleanAppAccess(t.appAccess));
    reach.set(typeKey(t.eventKey, t.slug), cleanAppReach(t.appReach));
    meetings.set(typeKey(t.eventKey, t.slug), {
      requests: Number.isInteger(t.meetingRequests) && t.meetingRequests >= 0 ? t.meetingRequests : null,
      prematched: Number.isInteger(t.prematchedMeetings) && t.prematchedMeetings > 0 ? t.prematchedMeetings : 0,
    });
  }
  const byTicket = new Map();
  const byUser = new Map();
  const infoByTicket = new Map();
  const passesByUser = new Map();
  const passesByEmail = new Map();
  const add = (map, key, v) => { if (!map.has(key)) map.set(key, []); map.get(key).push(v); };
  for (const p of passes) {
    if (!p) continue;
    const id = p.ticketId ? String(p.ticketId) : "";
    if (p.refundedAt) { if (id) byTicket.set(id, "refunded"); continue; }
    const old = isOld(p.eventKey);
    const level = old ? "old" : levelFor(types, p.eventKey, p.ticketType);
    const info = { ticketId: id, level, reach: old ? "event" : reachFor(reach, p.eventKey, p.ticketType), eventKey: eventOf(p.eventKey), ...(old ? NO_MEETINGS : meetingsFor(meetings, p.eventKey, p.ticketType)) };
    if (id) { byTicket.set(id, level); infoByTicket.set(id, info); }
    if (p.claimedBy) {
      const uid = String(p.claimedBy);
      if (!byUser.has(uid)) byUser.set(uid, new Set());
      byUser.get(uid).add(level);
      add(passesByUser, uid, info);
    } else if (!p.hiddenByStaff && !p.syncDuplicate) {
      // Not linked to an account yet: it counts for the account with its email.
      const email = realEmail(p.email);
      if (email) add(passesByEmail, email, info);
    }
  }
  return { types, reach, meetings, byTicket, byUser, infoByTicket, passesByUser, passesByEmail };
}

/**
 * Everything the passes say about one account ({ _id, email, tickets }): its claimed passes, the unclaimed ones
 * under its own email, and the tickets on the account (staff-hidden and refunded ones don't count).
 * → null (no index: passes decide nothing) or
 *   { level: "full" | "view" | "none", reach: "all" | "event" | null (null unless level is "full"),
 *     events: Set of the event keys they hold a pass for, hasPass }
 */
export function passSummary(user, index) {
  const list = passList(user, index);
  if (!list) return null;
  const level = !list.length ? "none" : list.some((p) => p.level === "full") ? "full" : "view";
  const reach = level !== "full" ? null : list.some((p) => p.level === "full" && p.reach === "all") ? "all" : "event";
  // `passes` (Dec 10 2026): each pass that counts, for the per-event meeting rules (services/meetingRules.js).
  return { level, reach, events: new Set(list.map((p) => p.eventKey).filter(Boolean)), hasPass: list.length > 0, passes: list };
}

/** Every pass that counts for one account, one entry each: [{ ticketId, level: "old" | "full" | "view", reach, eventKey,
    meetingRequests, prematched }] (null with no index). Claimed passes, unclaimed ones under their own email, and the
    tickets on the account; staff-hidden and refunded ones left out. */
export function passList(user, index) {
  if (!user || !index) return null;
  const seen = new Map();   // ticketId (or a made-up key) → info
  const take = (info, key) => { if (info && info.level !== "refunded" && !seen.has(key)) seen.set(key, info); };
  for (const info of index.passesByUser?.get(String(user._id)) || []) take(info, info.ticketId || `u${seen.size}`);
  // Older indexes (and tests) carry byUser only.
  if (!index.passesByUser) for (const level of index.byUser?.get(String(user._id)) || []) take({ level, reach: "event", eventKey: "" }, `l-${level}`);
  const email = realEmail(user.email);
  if (email) for (const info of index.passesByEmail?.get(email) || []) take(info, info.ticketId || `e${seen.size}`);
  const tickets = Array.isArray(user.tickets) ? user.tickets : [];
  tickets.forEach((t, i) => {
    if (!t || t.hiddenByStaff || t.refundedAt) return;
    const id = t.ticketId ? String(t.ticketId) : "";
    if (id && index.byTicket.get(id) === "refunded") return;
    if (id && index.infoByTicket?.has(id)) return take(index.infoByTicket.get(id), id);
    if (id && index.byTicket.has(id)) return take({ level: index.byTicket.get(id), reach: "event", eventKey: eventOf(t.eventKey) }, id);
    const old = isOld(t.eventKey);
    take({
      ticketId: id, level: old ? "old" : levelFor(index.types, t.eventKey, t.type),
      reach: old ? "event" : reachFor(index.reach, t.eventKey, t.type), eventKey: eventOf(t.eventKey),
      ...(old ? NO_MEETINGS : meetingsFor(index.meetings, t.eventKey, t.type)),
    }, id || `t${i}`);
  });
  return [...seen.values()];
}

/** "view" | "full" | "none" (no pass; Dec 10 2026: treated like view) | null (no index: not decided by passes).
    A 2026 pass ("old") counts as view. */
export function passLevelOf(user, index) {
  return passSummary(user, index)?.level ?? null;
}

/** Apply a view-only pass, or no pass at all, to rights already worked out (only for attendee-only people). */
export function applyPassAccess(rights, types, level) {
  if ((level !== "view" && level !== "none") || !attendeeOnly(types)) return rights;
  const out = { ...rights };
  for (const r of VIEW_OFF) out[r] = false;
  return out;
}

/** Only an attendee (no types = attendee): the people pass rules apply to. */
export const attendeeOnly = (types) => (Array.isArray(types) ? types : []).every((t) => t === "attendee");

/**
 * Event reach (Dec 10 2026), the part that needs no database: may `sender` START a message or a request with
 * `target`? Each side: { types (effective), pass (passSummary, or null) }.
 * true: the sender isn't limited (not attendee-only, no index, or a reach-"all" pass), the target isn't
 * attendee-only (speakers, exhibitors, staff, media, volunteers, vendors), or they share an event.
 * false: the route then still lets through an accepted connection and a reply to someone who wrote first.
 */
export function canReach(sender, target) {
  if (!attendeeOnly(sender?.types) || !sender?.pass || sender.pass.reach !== "event") return true;
  if (!attendeeOnly(target?.types)) return true;
  const theirs = target?.pass?.events;
  if (!theirs) return true;   // no index for them: never refuse by mistake
  for (const k of sender.pass.events) if (theirs.has(k)) return true;
  return false;
}
