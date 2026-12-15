/* Meetings, Dec 10 2026: the pure rules. Every pass level × action (services/meetingRules.js), an event's days,
   slots, blocks and places (services/meetingSlots.js), the config document (services/meetingConfig.js) and the email
   and calendar file (services/meetingEmail.js). No database, no network. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPassIndex, passSummary } from "../services/passAccess.js";
import { DEFAULT_CONFIG, mergeConfig, cleanConfig } from "../services/meetingConfig.js";
import { meetingAccess, countsTowardCap, capFilter, lockFor, say, expiryFor, sectionFor, actionsFor, statusLine } from "../services/meetingRules.js";
import {
  cleanMeetingSettings, eventMeetingSettings, eventDates, meetingDays, eventSlots, findSlot, availabilityBlocks, inPickedBlock,
  placeUnits, personKeys, placeKeys, zonedToUtcMs, eventDatesLabel, whenLabel,
} from "../services/meetingSlots.js";
import { buildMeetingEmail, buildMeetingIcs } from "../services/meetingEmail.js";
import { cleanEventAvailability, eventAvailabilityOf } from "../services/availability.js";

const TOR = "ttfc-2027-toronto-main";
const VAN = "ttfc-2027-vancouver-briefing";
const OLD = "ttfc-2026-main";
const config = mergeConfig(null);

const TYPES = [
  { eventKey: TOR, slug: "influence", appAccess: "view", meetingRequests: 0 },
  { eventKey: TOR, slug: "power", appAccess: "full" },                                              // default cap
  { eventKey: TOR, slug: "power-5", appAccess: "full", meetingRequests: 5 },
  { eventKey: TOR, slug: "power-0", appAccess: "full", meetingRequests: 0 },
  { eventKey: TOR, slug: "apex", appAccess: "full", appReach: "all", meetingRequests: 25, prematchedMeetings: 2 },
  { eventKey: VAN, slug: "briefing", appAccess: "full" },
];
let n = 0;
const U = (id) => ({ _id: id, email: `${id}@example.com`, tickets: [] });
function index(rows) { return buildPassIndex(TYPES, rows.map((r) => ({ ticketId: `t${++n}`, ...r }))); }
const person = (id, rows, { types = ["attendee"], sendRequests = undefined } = {}) => {
  const pass = passSummary(U(id), index(rows.map((r) => ({ claimedBy: id, ...r }))));
  const attendeeOnly = types.every((t) => t === "attendee");
  const full = pass.level === "full";
  return { types, pass, rights: { sendRequests: sendRequests ?? (attendeeOnly ? full : true) } };
};

test("every pass level × send / receive, per event", () => {
  const cases = [
    // [who, passes, event, canSend, canReceive, cap, code]
    ["no pass", [], TOR, false, false, 0, "no_pass"],
    ["view-only pass", [{ eventKey: TOR, ticketType: "influence" }], TOR, false, true, 0, "view_only"],
    ["2026 pass at the 2026 event", [{ eventKey: OLD, ticketType: "power" }], OLD, false, true, 0, "view_only"],
    ["2026 pass at a 2027 event", [{ eventKey: OLD, ticketType: "power" }], TOR, false, false, 0, "other_event"],
    ["full pass, default cap", [{ eventKey: TOR, ticketType: "power" }], TOR, true, true, 10, null],
    ["full pass, its own cap", [{ eventKey: TOR, ticketType: "power-5" }], TOR, true, true, 5, null],
    ["full pass set to 0", [{ eventKey: TOR, ticketType: "power-0" }], TOR, false, true, 0, "cap_zero"],
    ["full pass for another event (event reach)", [{ eventKey: VAN, ticketType: "briefing" }], TOR, false, false, 0, "other_event"],
    ["view here, full elsewhere (event reach)", [{ eventKey: TOR, ticketType: "influence" }, { eventKey: VAN, ticketType: "briefing" }], TOR, false, true, 0, "other_event"],
    ["all-events pass at its own event", [{ eventKey: TOR, ticketType: "apex" }], TOR, true, true, 25, null],
    ["all-events pass at another event", [{ eventKey: TOR, ticketType: "apex" }], VAN, true, true, 25, null],
    ["two passes: the best cap", [{ eventKey: TOR, ticketType: "power-5" }, { eventKey: TOR, ticketType: "apex" }], TOR, true, true, 25, null],
    ["refunded pass = no pass", [{ eventKey: TOR, ticketType: "apex", refundedAt: new Date() }], TOR, false, false, 0, "no_pass"],
  ];
  for (const [who, passes, eventKey, canSend, canReceive, cap, code] of cases) {
    const a = meetingAccess(person("u1", passes), eventKey, config);
    assert.deepEqual([a.canSend, a.canReceive, a.cap, a.code], [canSend, canReceive, cap, code], who);
  }
});

test("pre-matched meetings come from the pass for that event only", () => {
  assert.equal(meetingAccess(person("u1", [{ eventKey: TOR, ticketType: "apex" }]), TOR, config).prematched, 2);
  assert.equal(meetingAccess(person("u1", [{ eventKey: TOR, ticketType: "apex" }]), VAN, config).prematched, 0);
  assert.equal(meetingAccess(person("u1", [{ eventKey: TOR, ticketType: "power" }]), TOR, config).prematched, 0);
  assert.equal(meetingAccess(person("u1", [{ eventKey: OLD, ticketType: "apex" }]), OLD, config).prematched, 0, "nothing for TTFC 2026");
});

test("speakers, exhibitors, staff, media, volunteers and vendors send and receive at any event", () => {
  for (const type of ["speaker", "exhibitor", "staff", "media", "volunteer", "vendor"]) {
    const a = meetingAccess(person("u1", [], { types: ["attendee", type] }), TOR, config);
    assert.deepEqual([a.canSend, a.canReceive, a.cap, a.code], [true, true, 10, null], type);
  }
  // Their own pass can raise the cap; the staff matrix can switch sending off.
  assert.equal(meetingAccess(person("u1", [{ eventKey: TOR, ticketType: "apex" }], { types: ["speaker"] }), TOR, config).cap, 25);
  const off = meetingAccess(person("u1", [], { types: ["vendor"], sendRequests: false }), TOR, config);
  assert.deepEqual([off.canSend, off.canReceive, off.code], [false, true, "account_off"]);
  const zero = meetingAccess(person("u1", [], { types: ["speaker"] }), TOR, { ...config, roleRequestCap: 0 });
  assert.deepEqual([zero.canSend, zero.code], [false, "cap_zero"]);
});

test("the default cap is the config's, and an attendee whose account can't send requests can't", () => {
  assert.equal(meetingAccess(person("u1", [{ eventKey: TOR, ticketType: "power" }]), TOR, { ...config, defaultRequestCap: 3 }).cap, 3);
  const a = meetingAccess(person("u1", [{ eventKey: TOR, ticketType: "power" }], { sendRequests: false }), TOR, config);
  assert.deepEqual([a.canSend, a.canReceive, a.code], [false, true, "account_off"]);
});

test("no pass index: passes decide nothing (fail open)", () => {
  const a = meetingAccess({ types: ["attendee"], pass: null, rights: { sendRequests: true } }, TOR, config);
  assert.deepEqual([a.canSend, a.canReceive, a.cap], [true, true, 10]);
  assert.equal(meetingAccess({ types: ["attendee"], pass: null, rights: { sendRequests: false } }, TOR, config).canSend, false);
});

test("caps: pending and confirmed count; declined, expired and cancelled by the other side give the credit back", () => {
  const m = (o) => ({ fromUserId: "a", toUserId: "b", ...o });
  assert.equal(countsTowardCap(m({ status: "pending" }), "a", config), true);
  assert.equal(countsTowardCap(m({ status: "confirmed" }), "a", config), true);
  assert.equal(countsTowardCap(m({ status: "confirmed" }), "b", config), false, "received ones never count");
  assert.equal(countsTowardCap(m({ status: "declined" }), "a", config), false);
  assert.equal(countsTowardCap(m({ status: "expired" }), "a", config), false);
  assert.equal(countsTowardCap(m({ status: "cancelled", cancelledBy: "b" }), "a", config), false);
  assert.equal(countsTowardCap(m({ status: "cancelled", cancelledBy: "a" }), "a", config), true, "their own withdrawal still counts");
  assert.equal(countsTowardCap(m({ status: "cancelled", cancelledBy: "a" }), "a", { ...config, selfCancelRefunds: true }), false);
  assert.equal(countsTowardCap(m({ status: "cancelled", cancelledByStaff: true }), "a", config), false);
  assert.equal(countsTowardCap(m({ status: "confirmed", prematched: true }), "a", config), false, "pre-matched never counts");
  assert.equal(capFilter("a", TOR, config).$or.length, 2);
  assert.equal(capFilter("a", TOR, { ...config, selfCancelRefunds: true }).$or.length, 1);
});

test("wording: placeholders, locks and the upgrade button come from the config", () => {
  assert.equal(say("{remaining} of {cap} left for {event}", { remaining: 3, cap: 10, event: "TTFC" }), "3 of 10 left for TTFC");
  assert.equal(say("Hi {missing}!"), "Hi !");
  assert.equal(lockFor(null, config), null);
  const l = lockFor("no_pass", config);
  assert.match(l.message, /pass unlocks meetings/i);
  assert.deepEqual(l.cta, { label: "Get a pass", url: "/tickets" });
  assert.match(lockFor("cap_reached", config, { cap: 10 }).message, /all 10/);
  assert.equal(lockFor("meetings_off", config).cta, null);
  const mine = mergeConfig({ wording: { locked: { no_pass: "Buy one." } } });
  assert.equal(lockFor("no_pass", mine).message, "Buy one.");
  assert.equal(mine.wording.locked.view_only, DEFAULT_CONFIG.wording.locked.view_only, "the rest stays the default");
});

test("config: stored values over the defaults; bad values refused", () => {
  assert.equal(mergeConfig({ defaultRequestCap: 4 }).defaultRequestCap, 4);
  assert.equal(mergeConfig({ defaultRequestCap: "many" }).defaultRequestCap, 10);
  assert.equal(mergeConfig({ weights: { sharedTopic: 9 } }).weights.complement, DEFAULT_CONFIG.weights.complement);
  assert.equal(cleanConfig({ expiryHours: 24, weights: { sharedTopic: 9 } }).config.expiryHours, 24);
  assert.equal(cleanConfig({ weights: { sharedTopic: 9 } }).config.weights.sharedTopic, 9);
  assert.match(cleanConfig({ expiryHours: 0 }).error, /expiryHours/);
  assert.match(cleanConfig({ weights: { sharedTopic: 1000 } }).error, /weight/);
  assert.match(cleanConfig({ complements: [{ label: "", want: [], is: [] }] }).error, /complement/);
  assert.match(cleanConfig("x").error, /object/);
});

test("expiry: after the hours, and always when the last proposed time starts", () => {
  const now = Date.parse("2027-10-20T12:00:00Z");
  const far = Date.parse("2027-10-25T13:00:00Z");
  assert.equal(expiryFor([far], now, 48).getTime(), now + 48 * 3600000);
  const soon = now + 3 * 3600000;
  assert.equal(expiryFor([soon - 3600000, soon], now, 48).getTime(), soon);
  assert.equal(expiryFor([far], now, 48, { fixed: true }).getTime(), far, "staff-arranged: until the time itself");
});

test("sections, actions and the status line, for each side", () => {
  const now = Date.parse("2027-10-25T12:00:00Z");
  const base = { fromUserId: "a", toUserId: "b" };
  const pending = { ...base, status: "pending", awaiting: ["b"] };
  assert.equal(sectionFor(pending, "b", now), "incoming");
  assert.equal(sectionFor(pending, "a", now), "outgoing");
  assert.deepEqual(actionsFor(pending, "b", now), ["accept", "decline", "propose"]);
  assert.deepEqual(actionsFor(pending, "a", now), ["cancel"]);
  assert.equal(statusLine(pending, "a", "Maya", now), "Waiting for Maya");
  const both = { ...base, status: "pending", awaiting: ["a", "b"], prematched: true };
  assert.deepEqual(actionsFor(both, "a", now), ["accept", "decline", "propose"]);
  const confirmed = { ...base, status: "confirmed", slotEnd: new Date(now + 3600000), place: { placeId: "lounge" } };
  assert.equal(sectionFor(confirmed, "a", now), "upcoming");
  assert.deepEqual(actionsFor(confirmed, "a", now), ["cancel", "reschedule"]);
  assert.deepEqual(actionsFor({ ...confirmed, place: {} }, "b", now), ["cancel", "reschedule", "setPlace"]);
  const moving = { ...confirmed, change: { slots: [new Date()], by: "a", awaiting: ["b"] } };
  assert.deepEqual(actionsFor(moving, "b", now), ["accept", "decline", "cancel", "reschedule"]);
  assert.deepEqual(actionsFor(moving, "a", now), ["cancel", "reschedule"]);
  assert.equal(statusLine(moving, "b", "Maya", now), "Maya asked to change the time");
  const over = { ...confirmed, slotEnd: new Date(now - 1) };
  assert.equal(sectionFor(over, "a", now), "past");
  assert.deepEqual(actionsFor(over, "a", now), []);
  for (const status of ["declined", "cancelled", "expired"]) {
    assert.equal(sectionFor({ ...base, status }, "a", now), "past");
    assert.deepEqual(actionsFor({ ...base, status }, "a", now), []);
  }
  assert.equal(statusLine({ ...base, status: "cancelled", cancelledBy: "b" }, "a", "Maya", now), "Cancelled by Maya");
  assert.equal(statusLine({ ...base, status: "cancelled", cancelledByStaff: true }, "a", "Maya", now), "Cancelled by the TTFC team");
});

/* ---------- an event's settings, days, slots, places ---------- */

const event = (extra = {}, meetings = undefined) => ({ eventKey: TOR, name: "TTFC 2027 Toronto", startDate: new Date("2027-10-25T00:00:00Z"), endDate: new Date("2027-10-26T00:00:00Z"), settings: { meetings }, ...extra });

test("defaults: off, 20 minutes, 08:00–18:00 local on each of the event's own days, no places", () => {
  const s = eventMeetingSettings(event());
  assert.deepEqual([s.enabled, s.slotMinutes, s.dayStart, s.dayEnd, s.places.length, s.timezone], [false, 20, "08:00", "18:00", 0, "America/Toronto"]);
  assert.deepEqual(eventDates(event()), ["2027-10-25", "2027-10-26"]);
  const days = meetingDays(event());
  assert.equal(days.length, 2);
  // 08:00 in Toronto on Oct 25 2027 (EDT, UTC−4) is 12:00 UTC.
  assert.equal(new Date(days[0].startMs).toISOString(), "2027-10-25T12:00:00.000Z");
  const slots = eventSlots(event());
  assert.equal(slots.length, 2 * 30);
  assert.equal(slots[0].id, "2027-10-25T12:00:00.000Z");
  assert.equal(slots[0].label, "8:00 AM");
  assert.equal(slots[29].label, "5:40 PM");
  assert.equal(eventDatesLabel(event()), "Oct 25–26, 2027");
  assert.equal(whenLabel(slots[1].startMs, "America/Toronto"), "Mon, Oct 25, 8:20 AM");
});

test("an event with no dates has no slots; a one-day event has one day; winter time is handled", () => {
  assert.deepEqual(eventSlots({ eventKey: "x", settings: {} }), []);
  assert.equal(meetingDays(event({ endDate: undefined })).length, 1);
  // Nov 20 2027 in Vancouver is PST (UTC−8): 08:00 = 16:00 UTC.
  assert.equal(new Date(zonedToUtcMs("2027-11-20", 8 * 60, "America/Vancouver")).toISOString(), "2027-11-20T16:00:00.000Z");
});

test("settings staff save: validated, per-day windows, closed days, places with tables", () => {
  const ok = cleanMeetingSettings({
    enabled: true, slotMinutes: 30, dayStart: "09:00", dayEnd: "17:00", timezone: "America/Vancouver", venue: "  Vancouver   Convention Centre ",
    days: [{ date: "2027-10-26", start: "10:00", end: "12:00" }, { date: "2027-10-24", closed: true }],
    places: [{ name: "Meeting lounge", capacity: 3 }, { name: "Coffee bar" }, { name: "Meeting lounge" }], expiryHours: 24, reminderMinutes: "",
  });
  assert.equal(ok.error, undefined);
  const s = ok.settings;
  assert.equal(s.venue, "Vancouver Convention Centre");
  assert.deepEqual(s.places.map((p) => [p.id, p.capacity]), [["meeting-lounge", 3], ["coffee-bar", 1], ["meeting-lounge-2", 1]]);
  assert.deepEqual([s.expiryHours, s.reminderMinutes], [24, null]);
  const ev = event({}, s);
  const days = meetingDays(ev);
  assert.deepEqual(days.map((d) => [d.date, d.start, d.end, d.closed]), [["2027-10-24", "09:00", "17:00", true], ["2027-10-25", "09:00", "17:00", false], ["2027-10-26", "10:00", "12:00", false]]);
  assert.equal(eventSlots(ev).length, 16 + 4);
  assert.deepEqual(placeUnits(s).map((u) => u.label), ["Meeting lounge, table 1", "Meeting lounge, table 2", "Meeting lounge, table 3", "Coffee bar", "Meeting lounge"]);
  // Only the keys sent change.
  assert.equal(cleanMeetingSettings({ enabled: false }, s).settings.slotMinutes, 30);
  for (const [body, rx] of [
    [{ slotMinutes: 7 }, /slot length/], [{ slotMinutes: 200 }, /slot length/], [{ dayStart: "8am" }, /dayStart/], [{ dayStart: "19:00" }, /end after/],
    [{ timezone: "Mars/Olympus" }, /timezone/], [{ places: [{ name: "" }] }, /name/], [{ places: [{ name: "A", capacity: 0 }] }, /tables/],
    [{ days: [{ date: "soon" }] }, /date/], [{ days: [{ date: "2027-10-25" }, { date: "2027-10-25" }] }, /twice/], [{ enabled: "yes" }, /true or false/],
    [{ expiryHours: 0 }, /expiryHours/],
  ]) assert.match(cleanMeetingSettings(body).error, rx, JSON.stringify(body));
});

test("slot ids: only the event's own slots are accepted", () => {
  const slots = eventSlots(event());
  assert.equal(findSlot(slots, "2027-10-25T12:20:00.000Z").label, "8:20 AM");
  assert.equal(findSlot(slots, "2027-10-25T12:20:00Z").label, "8:20 AM");
  assert.equal(findSlot(slots, "2027-10-25T12:10:00.000Z"), null);
  assert.equal(findSlot(slots, "2027-10-27T12:00:00.000Z"), null);
  assert.equal(findSlot(slots, "nonsense"), null);
});

test("no double booking: one key per person and per table per five minutes", () => {
  const start = Date.parse("2027-10-25T12:00:00Z");
  assert.equal(personKeys("u1", start, start + 20 * 60000).length, 4);
  const a = new Set(personKeys("u1", start, start + 20 * 60000));
  assert.ok(personKeys("u1", start + 10 * 60000, start + 30 * 60000).some((k) => a.has(k)), "overlapping times share a key");
  assert.ok(!personKeys("u1", start + 20 * 60000, start + 40 * 60000).some((k) => a.has(k)), "back-to-back slots don't");
  assert.ok(!personKeys("u2", start, start + 20 * 60000).some((k) => a.has(k)));
  const unit = { placeId: "lounge", table: 2 };
  assert.equal(placeKeys(TOR, unit, start, start + 20 * 60000)[0], `p:${TOR}:lounge:2:${Math.floor(start / 300000)}`);
});

test("Free to meet: blocks from the event's settings; the 2026 ids stay what they were", () => {
  const blocks = availabilityBlocks(event());
  assert.deepEqual(blocks.map((b) => b.id), ["d1-08", "d1-10", "d1-12", "d1-14", "d1-16", "d2-08", "d2-10", "d2-12", "d2-14", "d2-16"]);
  assert.equal(blocks[0].label, "8:00 AM – 10:00 AM");
  const three = availabilityBlocks(event({ endDate: new Date("2027-10-27T00:00:00Z") }, { dayStart: "09:30", dayEnd: "12:30" }));
  assert.deepEqual(three.map((b) => b.id), ["d1-0930", "d1-1130", "d2-0930", "d2-1130", "d3-0930", "d3-1130"]);
  // The 2026 main event (no dates in its record): exactly the twelve blocks the apps have always had.
  const old = availabilityBlocks({ eventKey: OLD, settings: {} });
  assert.deepEqual(old.map((b) => b.id), ["1", "2"].flatMap((d) => ["08", "10", "12", "14", "16", "18"].map((h) => `d${d}-${h}`)));
  assert.equal(new Date(old[0].startMs).toISOString(), "2026-10-26T12:00:00.000Z");
  assert.equal(inPickedBlock(blocks, ["d1-10"], Date.parse("2027-10-25T14:20:00Z")), true);
  assert.equal(inPickedBlock(blocks, ["d1-10"], Date.parse("2027-10-25T12:20:00Z")), false);
  assert.equal(inPickedBlock(blocks, new Set(["d1-10"]), Date.parse("2027-10-25T14:20:00Z")), true);
  assert.equal(inPickedBlock(blocks, new Set(), Date.parse("2027-10-25T14:20:00Z")), false);
  // What one account stores per event.
  const clean = cleanEventAvailability({ slots: ["d2-08", "d1-08", "d9-08", "d1-08", 7], spots: { "d1-08": " Lounge ", "d2-10": "x" }, spot: " Lobby " }, blocks.map((b) => b.id));
  assert.deepEqual(clean, { slots: ["d1-08", "d2-08"], spots: { "d1-08": "Lounge" }, spot: "Lobby" });
  const user = { availabilitySlots: ["d1-12"], meetingSpot: "Expo floor", eventAvailability: { [TOR]: clean } };
  assert.deepEqual(eventAvailabilityOf(user, TOR).slots, ["d1-08", "d2-08"]);
  assert.deepEqual(eventAvailabilityOf(user, VAN), { slots: [], spots: {}, spot: "" });
  assert.deepEqual(eventAvailabilityOf(user, OLD, { legacy: true }), { slots: ["d1-12"], spots: {}, spot: "Expo floor" });
});

test("the email carries the event's own name, dates and venue; nothing from 2026", () => {
  const mail = buildMeetingEmail({
    firstName: "Maya", headline: "Jon Park wants to meet", line: "Mon, Oct 25, 9:20 AM at TTFC 2027 Toronto.",
    facts: { event: "TTFC 2027 Toronto", dates: "Oct 25–26, 2027", venue: "Metro Toronto Convention Centre", when: "Mon, Oct 25, 9:20 AM EDT", place: "Meet at: Meeting lounge, table 2", withName: "Jon <Park>", withLine: "CTO, Acme", note: "Let's talk & plan" },
  });
  assert.equal(mail.subject, "Jon Park wants to meet · TTFC 2027 Toronto");
  for (const s of ["TTFC 2027 Toronto", "Oct 25–26, 2027", "Metro Toronto Convention Centre", "Meeting lounge, table 2"]) { assert.ok(mail.html.includes(s), s); assert.ok(mail.text.includes(s), s); }
  assert.ok(mail.html.includes("Jon &lt;Park&gt;") && !mail.html.includes("Jon <Park>"), "values are escaped");
  for (const s of ["2026", "Westin", "Harbour Castle", "Oct 26"]) assert.ok(!mail.html.includes(s) && !mail.text.includes(s), s);
});

test("the calendar file: UTC times, a reminder, escaped text, folded lines", () => {
  const ics = buildMeetingIcs({ id: "abc", start: new Date("2027-10-25T13:20:00Z"), end: new Date("2027-10-25T13:40:00Z"), summary: "Meeting with Jon Park, CTO; TTFC", location: "Meeting lounge, table 2", description: "x".repeat(200), reminderMinutes: 15, now: new Date("2027-10-01T00:00:00Z") });
  assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n") && ics.endsWith("END:VCALENDAR\r\n"));
  assert.ok(ics.includes("DTSTART:20271025T132000Z") && ics.includes("DTEND:20271025T134000Z"));
  assert.ok(ics.includes("UID:meeting-abc@thetechfestival.com"));
  assert.ok(ics.includes(String.raw`SUMMARY:Meeting with Jon Park\, CTO\; TTFC`));
  assert.ok(ics.includes("TRIGGER:-PT15M"));
  assert.ok(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75));
  assert.ok(!buildMeetingIcs({ id: "a", start: new Date(), end: new Date(), summary: "s", reminderMinutes: 0 }).includes("VALARM"));
});
