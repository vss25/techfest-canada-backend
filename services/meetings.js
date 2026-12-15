import os from "node:os";
import mongoose from "mongoose";
import { Resend } from "resend";
import User from "../models/User.js";
import EventConfig from "../models/EventConfig.js";
import JobLock from "../models/JobLock.js";
import AppNotification from "../models/AppNotification.js";
import { Block } from "../models/Admin.js";
import { Meeting, MeetingBooking } from "../models/Meeting.js";
import { pushToUsers } from "./push.js";
import { isHidden } from "./appHide.js";
import { personAccess } from "./appRights.js";
import { rightsContext, RIGHTS_SELECT } from "./rightsStore.js";
import { canRequest } from "./contactSwitches.js";
import { contactFirstName } from "./contactSwitches.js";
import { isOnApp, CARD_SELECT } from "./socialHelpers.js";
import { cardsFor } from "./cards.js";
import { prefsOf } from "./notifyPrefs.js";
import { usableEmail } from "./attendingCampaign.js";
import { cleanPlace } from "./availability.js";
import { loadMeetingConfig } from "./meetingConfig.js";
import {
  eventMeetingSettings, eventSlots, findSlot, placeUnits, personKeys, placeKeys, whenLabel, dayLabel, timeLabel, zoneLabel,
  eventDatesLabel, overlaps,
} from "./meetingSlots.js";
import { meetingAccess, capFilter, lockFor, say, expiryFor, sectionFor, actionsFor, statusLine, OPEN } from "./meetingRules.js";
import { buildMeetingEmail, buildMeetingIcs, MEETINGS_URL } from "./meetingEmail.js";

/* =========================================================
   Meetings: everything that reads or writes them (Dec 10 2026).
   The owner: "match making and meeting setup is the number one USP for
   us. People want to meet others."
   Routes: routes/meetings.js (the apps, under /api/social/meetings) and
   routes/adminMeetings.js (Admin › Meetings). Rules: meetingRules.js;
   times and places: meetingSlots.js; numbers and wording:
   meetingConfig.js; model: models/Meeting.js.
   ---------------------------------------------------------
   Flow: request (one to three of the event's slots, a short note) →
   the other person accepts one, declines, or proposes other times →
   confirmed. Either side cancels or asks to move a confirmed meeting
   (it keeps its time until the other accepts the new one).
   Nobody is ever double-booked: confirming writes one MeetingBooking
   row per person per five minutes (unique _id), and one per table when
   the event has meeting places; a clash is a 409 "slot_taken".
   Pending requests expire after config.expiryHours and always when
   their last proposed time starts (the minute job, and on every read).
   Notifications reuse what messages use: services/push.js (APNs, FCM,
   Web Push; Settings › Notifications › "Meeting requests and
   reminders"), an inbox row (AppNotification kind "meeting") and an
   email ("Email me about my meetings"), the confirmation with an .ics
   file. A person hidden from the app reaches nobody (as everywhere).
   Refusals are thrown as Refusal { status, code, message, extra } and
   answered by the routes as { error, code, ... }.
========================================================= */

export class Refusal extends Error {
  constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

const str = (v) => (v === null || v === undefined ? "" : String(v));
const oid = (v) => new mongoose.Types.ObjectId(str(v));
const isId = (v) => mongoose.isValidObjectId(str(v)) && str(v).length === 24;
const pairKey = (a, b) => [str(a), str(b)].sort().join(":");
const openKeyOf = (eventKey, a, b) => `${eventKey}|${pairKey(a, b)}`;
const isDup = (err) => err?.code === 11000 || /E11000/.test(str(err?.message)) || (err?.writeErrors || []).some((e) => (e?.code ?? e?.err?.code) === 11000);
const otherOf = (m, id) => (str(m.fromUserId) === str(id) ? m.toUserId : m.fromUserId);
const isParty = (m, id) => str(m.fromUserId) === str(id) || str(m.toUserId) === str(id);
const TARGET_SELECT = `_id ${RIGHTS_SELECT} lastActiveAt appOnboarded`;

/* ---------- events ---------- */

/** { event, settings } for an event key, or null. */
export async function loadEvent(eventKey) {
  if (!eventKey || typeof eventKey !== "string") return null;
  const event = await EventConfig.findOne({ eventKey }).lean();
  return event ? { event, settings: eventMeetingSettings(event) } : null;
}

/** Events whose meetings are switched on, soonest first. */
export async function meetingEvents() {
  const events = await EventConfig.find({ "settings.meetings.enabled": true }).sort({ startDate: 1 }).lean();
  return events.map((event) => ({ event, settings: eventMeetingSettings(event) }));
}

export const eventInfo = (event, settings) => ({
  eventKey: event.eventKey, name: event.name || event.eventKey, city: event.city || "", dates: eventDatesLabel(event),
  venue: settings.venue || "", timezone: settings.timezone, slotMinutes: settings.slotMinutes, enabled: settings.enabled,
  hasPlaces: settings.places.length > 0,
});

/* ---------- who I am, for the rules ---------- */

/** The viewer as the rules need them, from a request that went through routes/social.js requireUser. */
export const viewerOf = (req) => ({
  user: req.user, id: str(req.user._id), types: req.types, rights: req.rights, pass: req.pass, ctx: req.ctx,
  blocked: req.blocked || new Set(), shadow: req.shadow || new Set(), unseen: req.unseen || new Set(), appHidden: !!req.appHidden,
});

async function usedRequests(userId, eventKey, config) {
  return Meeting.countDocuments(capFilter(oid(userId), eventKey, config));
}

/**
 * What the apps show about my meetings at one event: may I send, how many are left, what's locked and why
 * (with the upgrade button's label), and my pre-matched meetings.
 */
export async function myAccess(me, { event, settings }, config) {
  const acc = meetingAccess(me, event.eventKey, config);
  const info = eventInfo(event, settings);
  const [used, prematched] = await Promise.all([
    acc.canSend ? usedRequests(me.id, event.eventKey, config) : 0,
    acc.prematched ? Meeting.find({ eventKey: event.eventKey, prematched: true, participants: oid(me.id), status: { $in: OPEN } }).select("status").lean() : [],
  ]);
  const remaining = Math.max(0, acc.cap - used);
  let code = acc.code;
  if (!settings.enabled) code = "meetings_off";
  else if (!eventSlots(event, settings).length) code = "no_times";
  else if (acc.canSend && remaining <= 0) code = "cap_reached";
  const values = { cap: acc.cap, remaining, event: info.name };
  return {
    ...info,
    canSend: !code, canReceive: settings.enabled && acc.canReceive,
    cap: acc.cap, used, remaining,
    remainingText: acc.canSend ? say(config.wording.remaining, values) : "",
    lock: lockFor(code, config, values),
    prematched: {
      included: acc.prematched,
      proposed: prematched.filter((m) => m.status === "pending").length,
      confirmed: prematched.filter((m) => m.status === "confirmed").length,
      text: acc.prematched ? say(config.wording.prematchedIncluded, { count: acc.prematched }) : "",
    },
  };
}

/**
 * May I ask this person for a meeting at this event? → { ok, lock, existingId, target } (target: the User, or null).
 * `access`: myAccess() for the event. Hidden and missing people are a 404 for the caller (target null).
 */
export async function targetCheck(me, toUserId, { event }, config, access) {
  const none = { ok: false, lock: null, existingId: "", target: null };
  if (!isId(toUserId) || me.shadow.has(str(toUserId))) return none;
  const target = await User.findById(toUserId).select(TARGET_SELECT);
  if (!target || target.banned) return none;
  const name = contactFirstName(target) || "This person";
  const out = (code, extra = {}) => ({ ok: false, lock: lockFor(code, config, { name, cap: access.cap, event: access.name }), existingId: "", target, ...extra });
  if (str(target._id) === me.id) return { ...none, target, lock: { code: "self", message: config.wording.errors.self, cta: null } };
  if (me.blocked.has(str(target._id))) return { ok: false, lock: { code: "blocked", message: "You can't request a meeting with this person.", cta: null }, existingId: "", target };
  const existing = await Meeting.findOne({ openKey: openKeyOf(event.eventKey, me.id, target._id) }).select("_id").lean();
  if (existing) return out("existing", { existingId: str(existing._id) });
  if (access.lock) return { ok: false, lock: access.lock, existingId: "", target };
  const them = personAccess(target, me.ctx);
  if (!meetingAccess(them, event.eventKey, config).canReceive) return out("them_no_pass");
  if (!isOnApp(target)) return out("not_on_app");
  if (!canRequest({ sender: me.user, target, senderRights: me.rights, targetRights: them.rights })) return out("them_off");
  return { ok: true, lock: null, existingId: "", target };
}

/* ---------- slots ---------- */

/** Confirmed, not over yet: [{ startMs, endMs, id }] for each of `userIds` (Map id → list). */
async function busyOf(userIds, nowMs, { except = null } = {}) {
  const rows = await Meeting.find({ participants: { $in: userIds.map(oid) }, status: "confirmed", slotEnd: { $gt: new Date(nowMs) }, ...(except ? { _id: { $ne: except } } : {}) })
    .select("participants slotStart slotEnd").lean();
  const out = new Map(userIds.map((id) => [str(id), []]));
  for (const m of rows) for (const p of m.participants) out.get(str(p))?.push({ startMs: m.slotStart.getTime(), endMs: m.slotEnd.getTime(), id: str(m._id) });
  return out;
}
const isBusy = (list, s) => (list || []).some((b) => overlaps(s.startMs, s.endMs, b.startMs, b.endMs));

/**
 * The event's future slots by day, each marked available or not for me (and for `withUserId`, without saying whose
 * calendar is full). `preferred`: inside a "Free to meet" block the other person ticked.
 */
export async function slotsFor(me, { event, settings }, config, { withUserId = "", preferredFn = null, now = new Date(), except = null } = {}) {
  const nowMs = now.getTime();
  const all = eventSlots(event, settings).filter((s) => s.startMs > nowMs);
  const ids = [me.id, ...(isId(withUserId) ? [str(withUserId)] : [])];
  const busy = await busyOf(ids, nowMs, { except });
  const days = [];
  for (const s of all) {
    let day = days[days.length - 1];
    if (!day || day.date !== s.date) { day = { date: s.date, label: dayLabel(s.startMs, settings.timezone), slots: [] }; days.push(day); }
    const mine = isBusy(busy.get(me.id), s);
    const theirs = ids[1] ? isBusy(busy.get(ids[1]), s) : false;
    day.slots.push({
      id: s.id, start: s.id, end: new Date(s.endMs).toISOString(), label: s.label,
      available: !mine && !theirs, reason: mine ? "you_busy" : theirs ? "unavailable" : "",
      preferred: preferredFn ? !!preferredFn(s.startMs) : false,
    });
  }
  return {
    eventKey: event.eventKey, timezone: settings.timezone, zone: all.length ? zoneLabel(all[0].startMs, settings.timezone) : "",
    slotMinutes: settings.slotMinutes, maxSlots: config.maxProposedSlots, noteMax: config.noteMax, days,
    emptyText: days.length ? "" : say(config.wording.locked.no_times),
  };
}

/** The slot ids a client sent → the event's slots (1..max, future, not twice), or a Refusal. */
function pickSlots(ids, event, settings, config, nowMs) {
  const max = config.maxProposedSlots;
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(str).filter(Boolean))];
  if (!list.length || list.length > max) throw new Refusal(400, "slots_required", say(config.wording.errors.slots_required, { max }));
  const all = eventSlots(event, settings);
  return list.map((id) => {
    const s = findSlot(all, id);
    if (!s) throw new Refusal(400, "slot_invalid", config.wording.errors.slot_invalid);
    if (s.startMs <= nowMs) throw new Refusal(409, "slot_past", config.wording.errors.slot_past);
    return s;
  }).sort((a, b) => a.startMs - b.startMs);
}

async function requireFree(userIds, slots, config, nowMs, except = null) {
  const busy = await busyOf(userIds.map(str), nowMs, { except });
  for (const s of slots) for (const id of userIds) if (isBusy(busy.get(str(id)), s)) throw new Refusal(409, "slot_taken", config.wording.errors.slot_taken, { slot: s.id });
}

/* ---------- booking (no double booking, tables) ---------- */

async function insertKeys(keys, meetingId, eventKey) {
  if (!keys.length) return true;
  try {
    await MeetingBooking.insertMany(keys.map((_id) => ({ _id, meetingId, eventKey })), { ordered: true });
    return true;
  } catch (err) {
    if (!isDup(err)) throw err;
    // Take back what this call wrote before the clash (rows of this meeting with these keys only).
    await MeetingBooking.deleteMany({ _id: { $in: keys }, meetingId });
    return false;
  }
}

/**
 * Book [startMs, endMs) for both people, and a table when the event has places. Keys this meeting already holds are
 * kept (a move), the rest of its old ones are released on success.
 * → { ok: true, place: { placeId, table, label } | null } or { ok: false }.
 */
export async function book(meeting, startMs, endMs, settings) {
  const id = meeting._id;
  const mine = new Set((await MeetingBooking.find({ meetingId: id }).select("_id").lean()).map((r) => r._id));
  const people = [meeting.fromUserId, meeting.toUserId].flatMap((u) => personKeys(str(u), startMs, endMs));
  const fresh = people.filter((k) => !mine.has(k));
  if (!(await insertKeys(fresh, id, meeting.eventKey))) return { ok: false };
  let place = null;
  let placeKept = [];
  const units = placeUnits(settings);
  if (units.length) {
    const first = (u) => placeKeys(meeting.eventKey, u, startMs, endMs);
    const taken = new Set((await MeetingBooking.find({ _id: { $in: units.flatMap(first) }, meetingId: { $ne: id } }).select("_id").lean()).map((r) => r._id));
    for (const u of units) {
      const keys = first(u);
      if (keys.some((k) => taken.has(k))) continue;
      if (await insertKeys(keys.filter((k) => !mine.has(k)), id, meeting.eventKey)) { place = { placeId: u.placeId, table: u.table, label: u.label }; placeKept = keys; break; }
    }
  }
  const keep = new Set([...people, ...placeKept]);
  const drop = [...mine].filter((k) => !keep.has(k));
  if (drop.length) await MeetingBooking.deleteMany({ _id: { $in: drop }, meetingId: id });
  return { ok: true, place };
}

export const release = (meetingId) => MeetingBooking.deleteMany({ meetingId });

/* ---------- notifications ---------- */

let mailer = null;
let resendClient = null;
/** Tests: every meeting email goes to `fn({ to, subject, html, text, attachments })` instead of Resend (null = Resend). */
export function setMeetingMailer(fn) { mailer = typeof fn === "function" ? fn : null; }
async function sendMail(mail) {
  if (mailer) return mailer(mail);
  if (!process.env.RESEND_API_KEY) return null;
  resendClient ||= new Resend(process.env.RESEND_API_KEY);
  const { error } = await resendClient.emails.send({ from: "The Tech Festival Canada <enquire@thetechfestival.com>", reply_to: "enquire@thetechfestival.com", ...mail });
  if (error) throw new Error(error.message || "Resend refused the email");
  return null;
}

const EMAILED = new Set(["requested", "prematched", "confirmed", "declined", "proposed", "cancelled"]);
const NOTIFY_SELECT = "name email jobTitle organization notifyPrefs banned";

const placeText = (m, config) => {
  const label = m.place?.label || m.place?.custom || "";
  return label ? say(config.wording.meetAt, { place: label }) : config.wording.meetAtUnset;
};
const whenOf = (m, settings) => {
  const tz = settings.timezone;
  if (m.status === "confirmed" && m.slotStart) return `${whenLabel(m.slotStart.getTime(), tz)} ${zoneLabel(m.slotStart.getTime(), tz)}`.trim();
  const slots = (m.change?.slots?.length ? m.change.slots : m.proposedSlots) || [];
  if (!slots.length) return m.slotStart ? whenLabel(new Date(m.slotStart).getTime(), tz) : "";
  const first = whenLabel(new Date(slots[0]).getTime(), tz);
  return slots.length > 1 ? `${first} (or ${slots.length - 1} other ${slots.length === 2 ? "time" : "times"})` : first;
};

export function icsFor(m, { event, settings }, otherName, config) {
  return buildMeetingIcs({
    id: str(m._id), start: m.slotStart, end: m.slotEnd, summary: `Meeting with ${otherName || "an attendee"} · ${event.name || "TTFC"}`,
    location: [m.place?.label || m.place?.custom, settings.venue || event.city].filter(Boolean).join(", "),
    description: [m.note, MEETINGS_URL].filter(Boolean).join("\n"),
    reminderMinutes: settings.reminderMinutes ?? config.reminderMinutes, sequence: (m.history || []).length,
  });
}

/**
 * Tell `toIds` about a meeting: a push, an inbox row and (for the kinds in EMAILED) an email. `actorId`: whose action
 * it is (null = the TTFC team or the clock); each person reads the OTHER person's name. Never throws.
 */
export async function notify(kind, m, toIds, { actorId = null, loaded = null, config = null, minutes = 0 } = {}) {
  try {
    const ids = [...new Set(toIds.map(str))];
    if (!ids.length) return;
    if (actorId && (await isHidden(actorId))) return;   // a hidden person's actions reach nobody
    const cfg = config || (await loadMeetingConfig());
    const ev = loaded || (await loadEvent(m.eventKey));
    if (!ev) return;
    const tpl = cfg.wording.notify[kind];
    if (!tpl) return;
    const people = await User.find({ _id: { $in: [m.fromUserId, m.toUserId] } }).select(NOTIFY_SELECT).lean();
    const byId = new Map(people.map((u) => [str(u._id), u]));
    const blocked = await Block.exists({ $or: [{ userId: m.fromUserId, blockedId: m.toUserId }, { userId: m.toUserId, blockedId: m.fromUserId }] });
    if (blocked) return;
    const facts = { event: ev.event.name || "", dates: eventDatesLabel(ev.event), venue: ev.settings.venue || ev.event.city || "" };
    for (const id of ids) {
      const to = byId.get(id);
      const other = byId.get(str(otherOf(m, id)));
      if (!to || to.banned) continue;
      const values = { name: other?.name || "Someone", when: whenOf(m, ev.settings), event: facts.event, place: placeText(m, cfg), minutes };
      const title = say(tpl.title, values).slice(0, 80);
      const body = say(tpl.body, values).slice(0, 400);
      pushToUsers([id], { title, body, link: "ttfc://meetings", url: "/app/meetings", thread: `meeting.${m._id}`, kind: "meeting", id: str(m._id) }, { from: actorId || undefined, pref: "meetings" });
      AppNotification.create({ userId: oid(id), title, body: body || title, link: "ttfc://meetings", kind: "meeting", batchId: `meeting:${m._id}`, ...(actorId ? { sentBy: oid(actorId), sentByName: other?.name || "" } : {}) })
        .catch((err) => console.error("MEETING INBOX ERROR:", err?.message || err));
      const email = usableEmail(to.email);
      if (EMAILED.has(kind) && email && prefsOf(to).meetingEmails) {
        const mail = buildMeetingEmail({
          firstName: contactFirstName(to), headline: title, line: body,
          facts: { ...facts, when: values.when, place: m.status === "confirmed" ? values.place : "", withName: other?.name || "", withLine: [other?.jobTitle, other?.organization].filter(Boolean).join(", "), note: kind === "requested" || kind === "proposed" ? m.change?.note || m.note : "" },
        });
        const attachments = kind === "confirmed" ? [{ filename: "meeting.ics", content: Buffer.from(icsFor(m, ev, other?.name, cfg)).toString("base64") }] : undefined;
        sendMail({ to: email, subject: mail.subject, html: mail.html, text: mail.text, ...(attachments ? { attachments } : {}) })
          .catch((err) => console.error("MEETING EMAIL ERROR:", err?.message || err));
      }
    }
  } catch (err) {
    console.error("MEETING NOTIFY ERROR:", err?.message || err);
  }
}

/* ---------- what the apps get ---------- */

const slotDTO = (d, minutes, tz) => {
  const ms = new Date(d).getTime();
  return { id: new Date(ms).toISOString(), start: new Date(ms).toISOString(), end: new Date(ms + minutes * 60000).toISOString(), label: whenLabel(ms, tz), dayLabel: dayLabel(ms, tz), timeLabel: timeLabel(ms, tz) };
};

/** One meeting as `viewerId` sees it. `cards`: Map userId → card; `events`: Map eventKey → { event, settings }. */
export function meetingDTO(m, viewerId, { cards, events, config, now = new Date() }) {
  const nowMs = now.getTime();
  const ev = events.get(m.eventKey);
  const tz = ev?.settings.timezone || "America/Toronto";
  const otherId = str(otherOf(m, viewerId));
  const card = cards.get(otherId) || { id: otherId, name: "Someone" };
  const first = str(card.name).split(" ")[0] || "them";
  const assigned = !!m.place?.placeId;
  const label = m.place?.label || m.place?.custom || "";
  return {
    id: str(m._id), eventKey: m.eventKey, eventName: ev?.event.name || m.eventKey,
    status: m.status, section: sectionFor(m, viewerId, nowMs), statusLine: statusLine(m, viewerId, first, nowMs),
    actions: actionsFor(m, viewerId, nowMs),
    direction: str(m.fromUserId) === str(viewerId) ? "sent" : "received",
    prematched: !!m.prematched, prematchedLabel: m.prematched ? config.wording.prematchedBadge : "", reason: m.reason || "",
    with: card, note: m.note || "",
    slot: m.slotStart ? slotDTO(m.slotStart, m.slotMinutes, tz) : null,
    proposed: m.status === "pending" ? (m.proposedSlots || []).map((d) => ({ ...slotDTO(d, m.slotMinutes, tz), past: new Date(d).getTime() <= nowMs })) : [],
    proposedByMe: !!m.proposedBy && str(m.proposedBy) === str(viewerId),
    change: m.status === "confirmed" && m.change?.slots?.length
      ? { slots: m.change.slots.map((d) => slotDTO(d, m.slotMinutes, tz)), byMe: str(m.change.by) === str(viewerId), note: m.change.note || "" } : null,
    place: { assigned, label, custom: m.place?.custom || "", text: m.status === "confirmed" ? (label ? say(config.wording.meetAt, { place: label }) : config.wording.meetAtUnset) : "" },
    timezone: tz, zone: zoneLabel((m.slotStart || m.proposedSlots?.[0] || now).valueOf(), tz),
    expiresAt: m.status === "pending" ? m.expiresAt : null, createdAt: m.createdAt, updatedAt: m.updatedAt,
    icsPath: m.status === "confirmed" ? `/api/social/meetings/${m._id}/ics` : "",
  };
}

async function dtoContext(meetings, viewerUser) {
  const config = await loadMeetingConfig();
  const keys = [...new Set(meetings.map((m) => m.eventKey))];
  const events = new Map((await EventConfig.find({ eventKey: { $in: keys } }).lean()).map((e) => [e.eventKey, { event: e, settings: eventMeetingSettings(e) }]));
  const ids = [...new Set(meetings.flatMap((m) => [str(m.fromUserId), str(m.toUserId)]))];
  const users = ids.length ? await User.find({ _id: { $in: ids } }).select(CARD_SELECT).lean() : [];
  const cards = new Map((await cardsFor(viewerUser, users)).map((c) => [c.id, c]));
  return { config, events, cards };
}

export async function oneDTO(m, me) {
  const ctx = await dtoContext([m], me.user);
  return meetingDTO(m.toObject ? m.toObject() : m, me.id, ctx);
}

/** Everything of mine, in the four lists the apps show. People I don't see (blocked, hidden) are left out. */
export async function myMeetings(me, { eventKey = "", now = new Date() } = {}) {
  await expireDue({ now, userId: me.id });
  const rows = (await Meeting.find({ participants: oid(me.id), ...(eventKey ? { eventKey } : {}) }).sort({ updatedAt: -1 }).limit(300).lean())
    .filter((m) => !me.unseen.has(str(otherOf(m, me.id))));
  const ctx = await dtoContext(rows, me.user);
  const items = rows.map((m) => meetingDTO(m, me.id, { ...ctx, now }));
  const by = (s) => items.filter((i) => i.section === s);
  const time = (i) => Date.parse(i.slot?.start || i.proposed[0]?.start || i.createdAt);
  return {
    incoming: by("incoming").sort((a, b) => time(a) - time(b)),
    outgoing: by("outgoing").sort((a, b) => time(a) - time(b)),
    upcoming: by("upcoming").sort((a, b) => time(a) - time(b)),
    past: by("past").sort((a, b) => time(b) - time(a)),
  };
}

/* ---------- the flow ---------- */

const log = (by, action, note = "") => ({ at: new Date(), by: str(by), action, note: str(note).slice(0, 200) });

async function mine(me, id) {
  if (!isId(id)) throw new Refusal(404, "not_found", "Meeting not found.");
  const m = await Meeting.findById(id);
  if (!m || !isParty(m, me.id) || me.unseen.has(str(otherOf(m, me.id)))) throw new Refusal(404, "not_found", "Meeting not found.");
  return m;
}

async function eventOr409(eventKey, config, { needOn = true } = {}) {
  const ev = await loadEvent(eventKey);
  if (!ev) throw new Refusal(404, "event_not_found", "Event not found.");
  if (needOn && !ev.settings.enabled) throw new Refusal(409, "meetings_off", config.wording.locked.meetings_off);
  return ev;
}

/** POST /api/social/meetings: ask someone for a meeting. → the Meeting. */
export async function createRequest(me, { toUserId, eventKey, slots, note } = {}, { now = new Date() } = {}) {
  const config = await loadMeetingConfig();
  const ev = await eventOr409(str(eventKey), config);
  const access = await myAccess(me, ev, config);
  const check = await targetCheck(me, toUserId, ev, config, access);
  if (!check.target) throw new Refusal(404, "not_found", "User not found");
  if (!check.ok) {
    const status = check.lock.code === "existing" || check.lock.code === "not_on_app" ? 409 : check.lock.code === "self" ? 400 : 403;
    throw new Refusal(status, check.lock.code, check.lock.message, { cta: check.lock.cta, ...(check.existingId ? { meetingId: check.existingId } : {}) });
  }
  const nowMs = now.getTime();
  const picked = pickSlots(slots, ev.event, ev.settings, config, nowMs);
  await requireFree([me.id, check.target._id], picked, config, nowMs);
  const starts = picked.map((s) => s.startMs);
  let m;
  try {
    m = await Meeting.create({
      eventKey: ev.event.eventKey, fromUserId: me.user._id, toUserId: check.target._id, participants: [me.user._id, check.target._id],
      status: "pending", awaiting: [check.target._id], proposedSlots: starts.map((t) => new Date(t)), proposedBy: me.user._id,
      slotMinutes: ev.settings.slotMinutes, note: str(note).replace(/\s+/g, " ").trim().slice(0, config.noteMax),
      expiresAt: expiryFor(starts, nowMs, ev.settings.expiryHours ?? config.expiryHours),
      openKey: openKeyOf(ev.event.eventKey, me.id, check.target._id), history: [log(me.id, "requested")],
    });
  } catch (err) {
    if (!isDup(err)) throw err;
    throw new Refusal(409, "existing", say(config.wording.locked.existing, { name: contactFirstName(check.target) || "this person" }));
  }
  // The cap, counted again with this one in: two requests sent at once can't both slip under it.
  if ((await usedRequests(me.id, ev.event.eventKey, config)) > access.cap) {
    await Meeting.deleteOne({ _id: m._id });
    const lock = lockFor("cap_reached", config, { cap: access.cap });
    throw new Refusal(403, "cap_reached", lock.message, { cta: lock.cta });
  }
  // A hidden person's request is saved (they see it as sent) but never reaches anyone.
  if (!me.appHidden) notify("requested", m, [check.target._id], { actorId: me.id, loaded: ev, config });
  return m;
}

/** Confirm `m` at `slotMs` (books both people and a table). Throws slot_taken. */
async function confirmAt(m, slotMs, ev, config, { by, action }) {
  const endMs = slotMs + m.slotMinutes * 60000;
  const booked = await book(m, slotMs, endMs, ev.settings);
  if (!booked.ok) throw new Refusal(409, "slot_taken", config.wording.errors.slot_taken);
  const wasConfirmed = m.status === "confirmed";
  const reminder = ev.settings.reminderMinutes ?? config.reminderMinutes;
  const set = {
    status: "confirmed", awaiting: [], proposedSlots: [], slotStart: new Date(slotMs), slotEnd: new Date(endMs), expiresAt: null,
    confirmedAt: m.confirmedAt || new Date(), respondedBy: oid(by), respondedAt: new Date(),
    remindAt: reminder > 0 ? new Date(slotMs - reminder * 60000) : null, reminderSentAt: null,
    // A table when the event has places; otherwise what the two people typed stays.
    place: booked.place ? { ...booked.place, custom: "" } : { placeId: "", table: null, label: "", custom: m.place?.custom || "" },
  };
  const done = await Meeting.findOneAndUpdate(
    { _id: m._id, status: wasConfirmed ? "confirmed" : "pending" },
    { $set: set, $unset: { change: 1 }, $push: { history: log(by, action) } }, { returnDocument: "after" });
  if (!done) { if (!wasConfirmed) await release(m._id); throw new Refusal(409, "closed", config.wording.errors.closed); }
  return done;
}

const futureOf = (dates, nowMs) => (dates || []).map((d) => new Date(d).getTime()).filter((t) => t > nowMs);

/** Accept: a pending request (one of its times), my half of a pre-matched meeting, or a proposed change. */
export async function accept(me, id, { slot } = {}, { now = new Date() } = {}) {
  const config = await loadMeetingConfig();
  const m = await mine(me, id);
  const nowMs = now.getTime();
  const ev = await eventOr409(m.eventKey, config);
  // Their pass may have been refunded since: only people who may receive at this event confirm anything.
  if (!meetingAccess(me, m.eventKey, config).canReceive) {
    const lock = lockFor(meetingAccess(me, m.eventKey, config).code || "no_pass", config);
    throw new Refusal(403, lock.code, lock.message, { cta: lock.cta });
  }
  const changing = m.status === "confirmed" && m.change?.slots?.length;
  if (m.status !== "pending" && !changing) throw new Refusal(409, "closed", config.wording.errors.closed);
  const awaiting = changing ? m.change.awaiting : m.awaiting;
  if (!awaiting.some((x) => str(x) === me.id)) throw new Refusal(409, "not_your_turn", config.wording.errors.not_your_turn);
  const offered = futureOf(changing ? m.change.slots : m.proposedSlots, nowMs);
  if (!offered.length) throw new Refusal(409, "slot_past", config.wording.errors.slot_past);
  const want = slot ? Date.parse(str(slot)) : offered.length === 1 ? offered[0] : NaN;
  if (!offered.includes(want)) throw new Refusal(400, "slot_invalid", offered.length > 1 ? "Pick one of the proposed times." : config.wording.errors.slot_invalid);
  const other = otherOf(m, me.id);
  // Pre-matched, and the other person hasn't answered yet: my yes is kept, the time is fixed, they still confirm.
  if (!changing && m.awaiting.length > 1) {
    await requireFree([me.id], [{ startMs: want, endMs: want + m.slotMinutes * 60000 }], config, nowMs);
    const done = await Meeting.findOneAndUpdate({ _id: m._id, status: "pending", awaiting: me.user._id },
      { $pull: { awaiting: me.user._id }, $set: { proposedSlots: [new Date(want)] }, $push: { history: log(me.id, "accepted") } }, { returnDocument: "after" });
    if (!done) throw new Refusal(409, "closed", config.wording.errors.closed);
    if (done.awaiting.length) return done;
    // Both said yes at the same moment.
    return confirmAt(done, want, ev, config, { by: me.id, action: "confirmed" });
  }
  const done = await confirmAt(m, want, ev, config, { by: me.id, action: changing ? "change_accepted" : "confirmed" });
  if (!me.appHidden) notify("confirmed", done, [other], { actorId: me.id, loaded: ev, config });
  return done;
}

/** Decline a request (the sender gets the credit back), or keep the original time of a confirmed meeting. */
export async function decline(me, id, { reason } = {}) {
  const config = await loadMeetingConfig();
  const m = await mine(me, id);
  const other = otherOf(m, me.id);
  if (m.status === "confirmed" && m.change?.slots?.length && m.change.awaiting.some((x) => str(x) === me.id)) {
    const done = await Meeting.findOneAndUpdate({ _id: m._id, status: "confirmed" }, { $unset: { change: 1 }, $push: { history: log(me.id, "change_declined") } }, { returnDocument: "after" });
    if (!me.appHidden) notify("changeDeclined", done, [other], { actorId: me.id, config });
    return done;
  }
  if (m.status !== "pending") throw new Refusal(409, "closed", config.wording.errors.closed);
  if (!m.awaiting.some((x) => str(x) === me.id)) throw new Refusal(409, "not_your_turn", config.wording.errors.not_your_turn);
  const done = await Meeting.findOneAndUpdate({ _id: m._id, status: "pending" },
    { $set: { status: "declined", awaiting: [], respondedBy: me.user._id, respondedAt: new Date(), cancelReason: str(reason).trim().slice(0, 300), expiresAt: null }, $unset: { openKey: 1 }, $push: { history: log(me.id, "declined") } },
    { returnDocument: "after" });
  if (!done) throw new Refusal(409, "closed", config.wording.errors.closed);
  if (!me.appHidden) notify("declined", done, [other], { actorId: me.id, config });
  return done;
}

/** "Propose other times" on a request waiting for me: now the other person answers. */
export async function propose(me, id, { slots, note } = {}, { now = new Date() } = {}) {
  const config = await loadMeetingConfig();
  const m = await mine(me, id);
  if (m.status !== "pending") throw new Refusal(409, "closed", config.wording.errors.closed);
  if (!m.awaiting.some((x) => str(x) === me.id)) throw new Refusal(409, "not_your_turn", config.wording.errors.not_your_turn);
  const ev = await eventOr409(m.eventKey, config);
  const nowMs = now.getTime();
  const other = otherOf(m, me.id);
  const picked = pickSlots(slots, ev.event, ev.settings, config, nowMs);
  await requireFree([me.id, other], picked, config, nowMs);
  const starts = picked.map((s) => s.startMs);
  const text = str(note).replace(/\s+/g, " ").trim().slice(0, config.noteMax);
  const done = await Meeting.findOneAndUpdate({ _id: m._id, status: "pending", awaiting: me.user._id },
    { $set: { awaiting: [other], proposedSlots: starts.map((t) => new Date(t)), proposedBy: me.user._id, slotMinutes: ev.settings.slotMinutes,
              expiresAt: expiryFor(starts, nowMs, ev.settings.expiryHours ?? config.expiryHours, { fixed: false }), ...(text ? { note: text } : {}) },
      $push: { history: log(me.id, "proposed", text) } }, { returnDocument: "after" });
  if (!done) throw new Refusal(409, "closed", config.wording.errors.closed);
  if (!me.appHidden) notify("proposed", done, [other], { actorId: me.id, loaded: ev, config });
  return done;
}

/** Ask to move a confirmed meeting: it keeps its time until the other person accepts one of the new ones. */
export async function reschedule(me, id, { slots, note } = {}, { now = new Date() } = {}) {
  const config = await loadMeetingConfig();
  const m = await mine(me, id);
  const nowMs = now.getTime();
  if (m.status !== "confirmed" || m.slotEnd.getTime() <= nowMs) throw new Refusal(409, "closed", config.wording.errors.closed);
  const ev = await eventOr409(m.eventKey, config);
  const other = otherOf(m, me.id);
  const picked = pickSlots(slots, ev.event, ev.settings, config, nowMs).filter((s) => s.startMs !== m.slotStart.getTime());
  if (!picked.length) throw new Refusal(400, "slot_invalid", "Pick a time other than the current one.");
  await requireFree([me.id, other], picked, config, nowMs, m._id);
  const starts = picked.map((s) => s.startMs);
  const text = str(note).replace(/\s+/g, " ").trim().slice(0, config.noteMax);
  const done = await Meeting.findOneAndUpdate({ _id: m._id, status: "confirmed" },
    { $set: { change: { slots: starts.map((t) => new Date(t)), by: me.user._id, awaiting: [other], note: text, expiresAt: expiryFor(starts, nowMs, ev.settings.expiryHours ?? config.expiryHours) } },
      $push: { history: log(me.id, "change_proposed", text) } }, { returnDocument: "after" });
  if (!done) throw new Refusal(409, "closed", config.wording.errors.closed);
  if (!me.appHidden) notify("proposed", done, [other], { actorId: me.id, loaded: ev, config });
  return done;
}

/** Cancel a confirmed meeting, or withdraw a request that is waiting for the other person. */
export async function cancel(me, id, { reason } = {}, { now = new Date() } = {}) {
  const config = await loadMeetingConfig();
  const m = await mine(me, id);
  if (!actionsFor(m, me.id, now.getTime()).includes("cancel")) {
    throw new Refusal(409, m.status === "pending" ? "not_your_turn" : "closed", m.status === "pending" ? "Decline this request instead." : config.wording.errors.closed);
  }
  const was = m.status;
  const done = await Meeting.findOneAndUpdate({ _id: m._id, status: was },
    { $set: { status: "cancelled", awaiting: [], cancelledBy: me.user._id, cancelledAt: new Date(), cancelReason: str(reason).trim().slice(0, 300), expiresAt: null },
      $unset: { openKey: 1, change: 1 }, $push: { history: log(me.id, "cancelled") } }, { returnDocument: "after" });
  if (!done) throw new Refusal(409, "closed", config.wording.errors.closed);
  await release(m._id);
  // A withdrawn request that nobody answered makes no noise; a cancelled meeting does.
  if (was === "confirmed" && !me.appHidden) {
    done.slotStart = m.slotStart;
    notify("cancelled", { ...done.toObject(), status: "confirmed" }, [otherOf(m, me.id)], { actorId: me.id, config });
  }
  return done;
}

/** Where to meet, typed by either person, while the event gave the meeting no table. */
export async function setPlace(me, id, { place } = {}, { now = new Date() } = {}) {
  const config = await loadMeetingConfig();
  const m = await mine(me, id);
  if (!actionsFor(m, me.id, now.getTime()).includes("setPlace")) throw new Refusal(409, "closed", m.place?.placeId ? "This meeting already has a place." : config.wording.errors.closed);
  const done = await Meeting.findOneAndUpdate({ _id: m._id, status: "confirmed" }, { $set: { "place.custom": cleanPlace(place) }, $push: { history: log(me.id, "place") } }, { returnDocument: "after" });
  if (!done) throw new Refusal(409, "closed", config.wording.errors.closed);
  return done;
}

/* ---------- staff ---------- */

/** Staff cancel any open meeting (Admin › Meetings): both people are told. */
export async function staffCancel(id, { by = "", reason = "" } = {}) {
  if (!isId(id)) return null;
  const m = await Meeting.findOne({ _id: id, status: { $in: OPEN } });
  if (!m) return null;
  const was = m.status;
  const done = await Meeting.findOneAndUpdate({ _id: m._id, status: was },
    { $set: { status: "cancelled", awaiting: [], cancelledByStaff: true, cancelledAt: new Date(), cancelReason: str(reason).trim().slice(0, 300), expiresAt: null },
      $unset: { openKey: 1, change: 1 }, $push: { history: log(`staff:${by}`, "cancelled") } }, { returnDocument: "after" });
  if (!done) return null;
  await release(m._id);
  if (was === "confirmed") notify("cancelled", { ...done.toObject(), status: "confirmed" }, [m.fromUserId, m.toUserId], {});
  return done;
}

/**
 * Staff's "Send" (Admin › Meetings): one pre-matched meeting between two people at a time the event offers. Both must
 * confirm (or ask for another time). `forUserId` is the person whose pass includes it. → { meeting } or { error }.
 */
export async function createPrematched({ eventKey, forUserId, withUserId, slot, reason = "", note = "", by = "" }, { now = new Date(), config = null, loaded = null, ctx = null } = {}) {
  const cfg = config || (await loadMeetingConfig());
  const ev = loaded || (await loadEvent(eventKey));
  if (!ev) return { error: "Event not found" };
  if (!ev.settings.enabled) return { error: "Meetings are switched off for this event" };
  if (!isId(forUserId) || !isId(withUserId) || str(forUserId) === str(withUserId)) return { error: "Pick two different people" };
  const nowMs = now.getTime();
  const s = findSlot(eventSlots(ev.event, ev.settings), slot);
  if (!s) return { error: "That isn't one of this event's meeting times" };
  if (s.startMs <= nowMs) return { error: "That time has passed" };
  const [a, b] = await Promise.all([forUserId, withUserId].map((id) => User.findById(id).select(TARGET_SELECT)));
  if (!a || !b || a.banned || b.banned) return { error: "One of them doesn't have an account" };
  const rights = ctx || (await rightsContext());
  for (const u of [a, b]) {
    if (!meetingAccess(personAccess(u, rights), ev.event.eventKey, cfg).canReceive) return { error: `${u.name || "Someone"} has no pass for this event` };
    if (!isOnApp(u)) return { error: `${u.name || "Someone"} hasn't joined the app yet` };
  }
  if (await Block.exists({ $or: [{ userId: a._id, blockedId: b._id }, { userId: b._id, blockedId: a._id }] })) return { error: "These two can't be matched" };
  const busy = await busyOf([str(a._id), str(b._id)], nowMs);
  for (const u of [a, b]) if (isBusy(busy.get(str(u._id)), s)) return { error: `${u.name || "Someone"} already has a meeting then` };
  try {
    const meeting = await Meeting.create({
      eventKey: ev.event.eventKey, fromUserId: a._id, toUserId: b._id, participants: [a._id, b._id], status: "pending", awaiting: [a._id, b._id],
      proposedSlots: [new Date(s.startMs)], proposedBy: null, slotMinutes: ev.settings.slotMinutes, prematched: true,
      reason: str(reason).trim().slice(0, 300), note: str(note).replace(/\s+/g, " ").trim().slice(0, cfg.noteMax), createdByStaff: str(by),
      expiresAt: expiryFor([s.startMs], nowMs, cfg.expiryHours, { fixed: true }), openKey: openKeyOf(ev.event.eventKey, a._id, b._id),
      history: [log(`staff:${by}`, "prematched")],
    });
    notify("prematched", meeting, [a._id, b._id], { loaded: ev, config: cfg });
    return { meeting };
  } catch (err) {
    if (isDup(err)) return { error: "These two already have a meeting or a request at this event" };
    throw err;
  }
}

/* ---------- the clock: expiry and reminders ---------- */

/** Pending requests past their time → expired; proposed changes past theirs → dropped (the meeting keeps its time). */
export async function expireDue({ now = new Date(), userId = null } = {}) {
  const who = userId ? { participants: oid(userId) } : {};
  const [a, b] = await Promise.all([
    Meeting.updateMany({ ...who, status: "pending", expiresAt: { $lte: now } },
      { $set: { status: "expired", awaiting: [] }, $unset: { openKey: 1 }, $push: { history: { at: now, by: "clock", action: "expired", note: "" } } }),
    Meeting.updateMany({ ...who, status: "confirmed", "change.expiresAt": { $lte: now } }, { $unset: { change: 1 } }),
  ]);
  return { expired: a.modifiedCount || 0, changesDropped: b.modifiedCount || 0 };
}

/** The reminder before each confirmed meeting, once (taken with one atomic update, so several servers send one). */
export async function sendReminders({ now = new Date() } = {}) {
  let sent = 0;
  for (let i = 0; i < 200; i++) {
    const m = await Meeting.findOneAndUpdate(
      { status: "confirmed", reminderSentAt: null, remindAt: { $ne: null, $lte: now }, slotStart: { $gt: now } },
      { $set: { reminderSentAt: now } }, { returnDocument: "after" });
    if (!m) break;
    const minutes = Math.max(1, Math.round((m.slotStart.getTime() - now.getTime()) / 60000));
    await notify("reminder", m, [m.fromUserId, m.toUserId], { minutes });
    sent++;
  }
  return sent;
}

const JOB_ID = "meetings";
const INSTANCE = `${os.hostname()}:${process.pid}:${Math.random().toString(36).slice(2, 8)}`;

/** One run of the minute job (one server at a time, JobLock "meetings"). Never throws. */
export async function runMeetingJobs({ now = new Date(), owner = INSTANCE, held = false } = {}) {
  const out = { claimed: false, expired: 0, changesDropped: 0, reminders: 0 };
  try {
    if (!held) {
      try {
        const r = await JobLock.findOneAndUpdate({ _id: JOB_ID, until: { $lte: now } }, { $set: { until: new Date(now.getTime() + 50_000), owner } },
          { upsert: true, returnDocument: "after", projection: { owner: 1 } }).lean();
        if (r?.owner !== owner) return out;
      } catch (err) { if (isDup(err)) return out; throw err; }
    }
    out.claimed = true;
    Object.assign(out, await expireDue({ now }));
    out.reminders = await sendReminders({ now });
  } catch (err) {
    console.error("MEETING JOB ERROR:", err?.message || err);
  }
  return out;
}

/** Every minute: expire what's due, send the reminders (server.js). */
export function startMeetingJobs({ everyMs = 60_000 } = {}) {
  const t = setInterval(() => { runMeetingJobs(); }, everyMs);
  t.unref?.();
  return t;
}
