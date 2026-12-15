import { attendeeOnly } from "./passAccess.js";

/* =========================================================
   Meetings: who may do what (Dec 10 2026). The owner: "match making
   and meeting setup is the number one USP for us. People want to meet
   others. Ensure all those who are paying for it and asking for it have
   the access depending on the ticket type."
   ---------------------------------------------------------
   Pure; tests in test/meeting-rules.test.js (every pass level × action).
   Per event:
   - SEND a request: a full-access pass for that event, or a full-access
     pass with all-events reach (TicketType.appReach "all") for any
     event. How many: the ticket type's meetingRequests (unset = the
     default, 10); the best of their passes. A view-only pass, a 2026
     pass and no pass send none.
   - RECEIVE (and accept, decline, propose another time): any pass for
     the event, view-only included; or a pass that could send there.
   - No pass (a sneak peek): neither, with wording that says a pass
     unlocks it.
   - Speakers, exhibitors, staff, media, volunteers and vendors: send
     (the same default cap, config.roleRequestCap) and receive. Their
     type isn't stored per event, so they count as belonging to every
     event (as canReach in services/passAccess.js treats them).
   - Event reach is this same rule: a pass limited to its event can
     only ask at that event, and only people who can receive there.
   - Refunded passes never reach here (services/passAccess.js passList).
   - If the pass index can't be read (pass null) passes decide nothing:
     everyone may receive, and sends as their account's rights say.
   Caps count the requests someone SENT that are pending or confirmed
   (and ones they withdrew themselves, unless config.selfCancelRefunds);
   declined, expired and cancelled by the other side give the credit
   back. Pre-matched meetings never count toward the cap.
========================================================= */

export const STATUSES = Object.freeze(["pending", "confirmed", "declined", "cancelled", "expired"]);
export const OPEN = Object.freeze(["pending", "confirmed"]);

const str = (v) => (v === null || v === undefined ? "" : String(v));
const capOf = (p, config) => (Number.isInteger(p.meetingRequests) ? p.meetingRequests : config.defaultRequestCap);

/**
 * What one account may do with meetings at `eventKey`.
 *   person: { types (effective), pass (passSummary or null), rights }
 * → { canReceive, canSend, cap, prematched, code }
 *   code: null (may send) | "no_pass" | "view_only" | "other_event" | "cap_zero" | "account_off"
 */
export function meetingAccess(person, eventKey, config) {
  const only = attendeeOnly(person?.types);
  const pass = person?.pass || null;
  const rightOn = person?.rights?.sendRequests !== false;
  if (!pass) {
    // No index: passes decide nothing (as everywhere else). Their account's own rights still count.
    const cap = only ? config.defaultRequestCap : config.roleRequestCap;
    const canSend = !!person?.rights?.sendRequests && cap > 0;
    return { canReceive: true, canSend, cap: canSend ? cap : 0, prematched: 0, code: canSend ? null : "account_off" };
  }
  const passes = Array.isArray(pass.passes) ? pass.passes : [];
  const here = passes.filter((p) => p.eventKey === eventKey);
  const sending = passes.filter((p) => p.level === "full" && (p.eventKey === eventKey || p.reach === "all"));
  const passCap = sending.reduce((n, p) => Math.max(n, capOf(p, config)), 0);
  const prematched = here.reduce((n, p) => Math.max(n, Number(p.prematched) || 0), 0);
  if (!only) {
    const cap = Math.max(config.roleRequestCap, passCap);
    const canSend = cap > 0 && rightOn;
    return { canReceive: true, canSend, cap: canSend ? cap : 0, prematched, code: canSend ? null : cap > 0 ? "account_off" : "cap_zero" };
  }
  const canReceive = here.length > 0 || sending.length > 0;
  let code = null;
  if (!passes.length) code = "no_pass";
  else if (!canReceive) code = "other_event";
  else if (!sending.length) code = passes.some((p) => p.level === "full") ? "other_event" : "view_only";
  else if (passCap <= 0) code = "cap_zero";
  else if (!person?.rights?.sendRequests) code = "account_off";
  return { canReceive, canSend: !code, cap: code ? 0 : passCap, prematched, code };
}

/** Does this meeting use one of `userId`'s sent requests? */
export function countsTowardCap(meeting, userId, config) {
  if (!meeting || meeting.prematched || str(meeting.fromUserId) !== str(userId)) return false;
  if (OPEN.includes(meeting.status)) return true;
  return meeting.status === "cancelled" && !config.selfCancelRefunds && str(meeting.cancelledBy) === str(userId) && !meeting.cancelledByStaff;
}

/** The Mongo filter for the meetings that count toward `userId`'s cap at `eventKey` (the same rule as countsTowardCap). */
export function capFilter(userId, eventKey, config) {
  const or = [{ status: { $in: OPEN } }];
  if (!config.selfCancelRefunds) or.push({ status: "cancelled", cancelledBy: userId, cancelledByStaff: { $ne: true } });
  return { fromUserId: userId, eventKey, prematched: { $ne: true }, $or: or };
}

/** "{name} wants to meet" with the values put in; an unknown placeholder stays out. */
export function say(template, values = {}) {
  return str(template).replace(/\{(\w+)\}/g, (_, k) => (values[k] === undefined || values[k] === null ? "" : String(values[k]))).replace(/\s+/g, " ").trim();
}

/** The locked state the apps show: { code, message, cta: { label, url } | null }. null when nothing is locked. */
export function lockFor(code, config, values = {}) {
  if (!code) return null;
  const w = config.wording;
  const cta = w.cta?.[code];
  return { code, message: say(w.locked?.[code] || w.locked?.account_off || "", values), cta: cta?.label ? { label: cta.label, url: cta.url || "" } : null };
}

/**
 * When a pending request (or a proposed change) stops waiting: after `expiryHours`, and always when its last
 * proposed time starts. `fixed`: staff-arranged meetings wait until the time itself.
 */
export function expiryFor(slotStartsMs, nowMs, expiryHours, { fixed = false } = {}) {
  const last = Math.max(...slotStartsMs);
  return new Date(fixed ? last : Math.min(nowMs + expiryHours * 3600000, last));
}

const has = (list, id) => (list || []).some((x) => str(x) === str(id));

/** Which list a meeting is in for this viewer: "incoming" | "outgoing" | "upcoming" | "past". */
export function sectionFor(meeting, viewerId, nowMs) {
  if (meeting.status === "pending") return has(meeting.awaiting, viewerId) ? "incoming" : "outgoing";
  if (meeting.status === "confirmed" && new Date(meeting.slotEnd).getTime() > nowMs) return "upcoming";
  return "past";
}

/**
 * What this viewer may do to a meeting now (the apps show a button per entry, nothing else):
 *   pending, waiting for me      accept, decline, propose
 *   pending, waiting for them    cancel (withdraw)
 *   confirmed, not over          cancel, reschedule, setPlace (only while no place was assigned);
 *                                with a change proposed: the other person gets accept / decline (keep the time) too
 */
export function actionsFor(meeting, viewerId, nowMs) {
  if (meeting.status === "pending") return has(meeting.awaiting, viewerId) ? ["accept", "decline", "propose"] : ["cancel"];
  if (meeting.status !== "confirmed" || new Date(meeting.slotEnd).getTime() <= nowMs) return [];
  const out = [];
  if (meeting.change?.slots?.length && has(meeting.change.awaiting, viewerId)) out.push("accept", "decline");
  out.push("cancel", "reschedule");
  if (!meeting.place?.placeId) out.push("setPlace");
  return out;
}

/** One line for a list row: "Waiting for your answer", "Confirmed", "Declined by Maya" … */
export function statusLine(meeting, viewerId, otherName, nowMs) {
  const them = otherName || "them";
  switch (meeting.status) {
    case "pending": return has(meeting.awaiting, viewerId) ? "Waiting for your answer" : `Waiting for ${them}`;
    case "confirmed":
      if (new Date(meeting.slotEnd).getTime() <= nowMs) return "Done";
      if (meeting.change?.slots?.length) return has(meeting.change.awaiting, viewerId) ? `${them} asked to change the time` : `Confirmed. Waiting for ${them} about the new time`;
      return "Confirmed";
    case "declined": return str(meeting.respondedBy) === str(viewerId) ? "You declined" : `Declined by ${them}`;
    case "cancelled": return meeting.cancelledByStaff ? "Cancelled by the TTFC team" : str(meeting.cancelledBy) === str(viewerId) ? "You cancelled" : `Cancelled by ${them}`;
    case "expired": return "Expired without an answer";
    default: return "";
  }
}
