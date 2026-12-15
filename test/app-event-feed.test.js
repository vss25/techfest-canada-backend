/* The apps' event feed (Dec 10 2026, services/appEventFeed.js): the pure rules and the cached reader.
   No database and no network: Sanity is a made-up fetch, ticket types a made-up function. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  timezoneFor, addDays, todayIn, zonedInstant, dayLabel, dateLabel, lifecycleOf, statusOf, eventSortKey, compareEvents,
  eventLabel, cleanEvents, eventSummary, defaultEventKey, eventDays, mapSessions, mapSpeakers, mapPartners, partnerShown,
  eventDetail, makeEventFeed, parseContent, parseEvents, cleanFeedKey, CONTENT_QUERY, EVENTS_QUERY, contentUrl,
} from "../services/appEventFeed.js";
import { inclusionsLookup } from "../services/eventPassType.js";
import { ticketsWithExtras } from "../services/passExtras.js";

const TOR26 = { _id: "event-ttfc-2026-main", eventKey: "ttfc-2026-main", name: "The Tech Festival Canada 2026", city: "Toronto", type: "main-event", year: 2026, startDate: "2026-10-26", endDate: "2026-10-27", venueName: "The Westin Harbour Castle" };
const VAN = { _id: "event-ttfc-2027-vancouver-briefing", eventKey: "ttfc-2027-vancouver-briefing", name: "The City Briefing - Vancouver", city: "Vancouver", type: "briefing", year: 2027, startDate: "2027-03-30", endDate: "2027-03-30", venueName: "JW Marriott Parq", venueAddress: "39 Smithe St, Vancouver", statusNote: "March 2027 · One day" };
const MTL = { _id: "event-ttfc-2027-montreal-briefing", eventKey: "ttfc-2027-montreal-briefing", name: "The City Briefing - Montreal", city: "Montreal", type: "briefing", year: 2027, startDate: "2027-04-14", endDate: "2027-04-14" };
const CAL = { _id: "event-ttfc-2027-calgary-briefing", eventKey: "ttfc-2027-calgary-briefing", name: "The City Briefing - Calgary", city: "Calgary", type: "briefing", year: 2027, statusNote: "June 2027 · One day" };
const TOR27 = { _id: "event-ttfc-2027-toronto-main", eventKey: "ttfc-2027-toronto-main", name: "TTFC 2027", city: "Toronto", type: "main-event", year: 2027, startDate: "2027-11-09", endDate: "2027-11-10" };
const SHELL = { _id: "a3176378", name: null, city: null, year: null, eventKey: null };
const ALL = [TOR26, VAN, MTL, TOR27, SHELL, CAL];
const DEC10 = new Date("2026-12-10T15:00:00Z");

test("timezones come from the city; an unknown city is Toronto time", () => {
  assert.equal(timezoneFor("Vancouver"), "America/Vancouver");
  assert.equal(timezoneFor("Calgary"), "America/Edmonton");
  assert.equal(timezoneFor("Montréal"), "America/Toronto");
  assert.equal(timezoneFor("Ottawa"), "America/Toronto");
  assert.equal(timezoneFor("Lisbon"), "America/Toronto");
  assert.equal(timezoneFor(null), "America/Toronto");
});

test("dates: adding days, today in a city, wall clock to instant across daylight time", () => {
  assert.equal(addDays("2027-03-30", 1), "2027-03-31");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  // 05:30 UTC on Oct 27 is still Oct 26 in Vancouver, already Oct 27 in Toronto.
  assert.equal(todayIn("America/Vancouver", new Date("2026-10-27T05:30:00Z")), "2026-10-26");
  assert.equal(todayIn("America/Toronto", new Date("2026-10-27T05:30:00Z")), "2026-10-27");
  assert.equal(zonedInstant("2026-10-26", "09:00", "America/Toronto"), "2026-10-26T13:00:00.000Z");   // EDT
  assert.equal(zonedInstant("2026-12-10", "09:00", "America/Toronto"), "2026-12-10T14:00:00.000Z");   // EST
  assert.equal(zonedInstant("2027-03-30", "09:05", "America/Vancouver"), "2027-03-30T16:05:00.000Z"); // PDT
  assert.equal(zonedInstant("2027-11-09", "18:30", "America/Toronto"), "2027-11-09T23:30:00.000Z");   // EST again
  assert.equal(zonedInstant("2027-03-30", "25:00", "America/Vancouver"), "");
  assert.equal(zonedInstant("", "09:00"), "");
  assert.equal(dayLabel("2027-03-30"), "Tue, Mar 30");
  assert.equal(dayLabel("2026-10-26"), "Mon, Oct 26");
});

test("date label: one day, a range, the status note while there is no date", () => {
  assert.equal(dateLabel(VAN), "Mar 30, 2027");
  assert.equal(dateLabel(TOR26), "Oct 26, 2026 – Oct 27, 2026");
  assert.equal(dateLabel(CAL), "June 2027 · One day");
  assert.equal(dateLabel({ year: 2028 }), "2028");
});

test("lifecycle follows the website: coming-up, live, just-ended for 7 days, past; the apps' status is the short form", () => {
  assert.equal(lifecycleOf(TOR26, new Date("2026-10-25T12:00:00Z")), "coming-up");
  assert.equal(lifecycleOf(TOR26, new Date("2026-10-26T12:00:00Z")), "live");
  assert.equal(lifecycleOf(TOR26, new Date("2026-10-28T03:00:00Z")), "live");          // still Oct 27 in Toronto
  assert.equal(lifecycleOf(TOR26, new Date("2026-11-03T12:00:00Z")), "just-ended");
  assert.equal(lifecycleOf(TOR26, new Date("2026-11-05T12:00:00Z")), "past");
  assert.equal(lifecycleOf(CAL, DEC10), "coming-up");                                  // no date yet, a later year
  assert.equal(lifecycleOf({ city: "Toronto", year: 2025 }, DEC10), "past");
  assert.deepEqual(["coming-up", "live", "just-ended", "past"].map(statusOf), ["upcoming", "live", "past", "past"]);
});

test("events: shells and keyless documents are dropped, soonest first, dateless ones by the month in their note", () => {
  const rows = cleanEvents([...ALL, { ...VAN }, { name: "No key", city: "Toronto", year: 2027 }]);
  assert.deepEqual(rows.map((e) => e.eventKey), ["ttfc-2026-main", "ttfc-2027-vancouver-briefing", "ttfc-2027-montreal-briefing", "ttfc-2027-calgary-briefing", "ttfc-2027-toronto-main"]);
  assert.deepEqual(eventSortKey(CAL), [2027, 6, 1]);
  assert.equal(eventSortKey({}), null);
  assert.ok(compareEvents(CAL, TOR27) < 0);
  assert.equal(eventLabel(VAN), "Vancouver · Briefing 2027");
  assert.equal(eventLabel(TOR27), "Toronto · Main Event 2027");
  assert.equal(parseEvents({ result: [SHELL] }), null);
});

test("event summary: the fields the apps read, and tickets on sale only when announced, not over, and something is on sale", () => {
  const types = { announced: true, types: [{ id: "1" }] };
  const van = eventSummary(VAN, { now: DEC10, tickets: types });
  assert.deepEqual(van, {
    eventKey: "ttfc-2027-vancouver-briefing", name: "The City Briefing - Vancouver", label: "Vancouver · Briefing 2027", city: "Vancouver",
    type: "briefing", year: 2027, startDate: "2027-03-30", endDate: "2027-03-30", dateLabel: "Mar 30, 2027", statusNote: "March 2027 · One day",
    timezone: "America/Vancouver", venue: { name: "JW Marriott Parq", address: "39 Smithe St, Vancouver" }, status: "upcoming", lifecycle: "coming-up",
    pricingAnnounced: true, ticketsOnSale: true,
  });
  assert.equal(eventSummary(VAN, { now: DEC10, tickets: { announced: false, types: [] } }).ticketsOnSale, false);
  assert.equal(eventSummary(VAN, { now: DEC10, tickets: { announced: true, types: [] } }).ticketsOnSale, false);
  assert.equal(eventSummary(VAN, { now: DEC10, tickets: null }).pricingAnnounced, false);
  const past = eventSummary(TOR26, { now: DEC10, tickets: types });
  assert.deepEqual([past.status, past.ticketsOnSale, past.endDate], ["past", false, "2026-10-27"]);
  const cal = eventSummary(CAL, { now: DEC10 });
  assert.deepEqual([cal.startDate, cal.endDate, cal.dateLabel, cal.timezone], [null, null, "June 2027 · One day", "America/Edmonton"]);
});

test("default event: the person's next event with a pass, else the next upcoming, else the latest past one", () => {
  const rows = cleanEvents(ALL).map((e) => eventSummary(e, { now: DEC10 }));
  assert.equal(defaultEventKey(rows), "ttfc-2027-vancouver-briefing");
  assert.equal(defaultEventKey(rows, ["ttfc-2027-toronto-main"]), "ttfc-2027-toronto-main");
  assert.equal(defaultEventKey(rows, ["ttfc-2027-toronto-main", "ttfc-2027-montreal-briefing"]), "ttfc-2027-montreal-briefing");
  // A pass only for an event that's over doesn't hold them there.
  assert.equal(defaultEventKey(rows, ["ttfc-2026-main"]), "ttfc-2027-vancouver-briefing");
  const allPast = [TOR26, { ...VAN, startDate: "2026-03-30", endDate: "2026-03-30", year: 2026 }].map((e) => eventSummary(e, { now: DEC10 }));
  assert.equal(defaultEventKey(allPast), "ttfc-2026-main");
  assert.equal(defaultEventKey([]), "");
  // On the day itself the live event is the default.
  const live = cleanEvents(ALL).map((e) => eventSummary(e, { now: new Date("2027-03-30T18:00:00Z") }));
  assert.equal(defaultEventKey(live), "ttfc-2027-vancouver-briefing");
});

test("days: real dates from the event's dates and each session's day", () => {
  assert.deepEqual(eventDays(TOR26), [{ day: 1, date: "2026-10-26", label: "Mon, Oct 26" }, { day: 2, date: "2026-10-27", label: "Tue, Oct 27" }]);
  assert.deepEqual(eventDays(VAN), [{ day: 1, date: "2027-03-30", label: "Tue, Mar 30" }]);
  // A session on a day past the end date still gets its day.
  assert.deepEqual(eventDays(VAN, [{ day: 2 }]).map((d) => d.date), ["2027-03-30", "2027-03-31"]);
  assert.deepEqual(eventDays(CAL, [{ day: 1 }]), [{ day: 1, date: null, label: "Day 1" }]);
});

const RAW_SESSIONS = [
  { _id: "s-b", sessionId: "d1-b", day: 1, time: "10:25", endTime: "10:55", title: "Second", format: "panel", speakers: [{ name: "Ana Lee", org: "Acme" }, { name: " " }], moderator: { name: "Mo Derator", org: "CBC" }, polls: "on" },
  { _id: "s-a", day: 1, time: "09:00", endTime: "09:30", title: "First", isBreak: true },
  { _id: "s-x", day: 1, time: "", endTime: "09:30", title: "No start" },
  { _id: "s-y", day: 1, time: "11:00", endTime: "11:30", title: "" },
  { _id: "s-b2", sessionId: "d1-b", day: 1, time: "12:00", endTime: "12:30", title: "Same id again" },
];

test("sessions: real dates and instants in the event's own city, ordered, incomplete ones left out", () => {
  const out = mapSessions(RAW_SESSIONS, VAN);
  assert.deepEqual(out.map((s) => s.id), ["s-a", "d1-b"]);
  assert.deepEqual(out[1], {
    id: "d1-b", cmsId: "s-b", day: 1, date: "2027-03-30", time: "10:25", endTime: "10:55",
    startsAt: "2027-03-30T17:25:00.000Z", endsAt: "2027-03-30T17:55:00.000Z",
    title: "Second", type: "", format: "panel", pillar: "", sector: "", stage: "", featured: false, isBreak: false, description: "",
    speakers: [{ name: "Ana Lee", org: "Acme" }], moderator: { name: "Mo Derator", org: "CBC" }, polls: "on", qa: "auto",
  });
  // The live bug: the same day-1 session is Oct 26 2026 only at the 2026 event, never at Vancouver.
  assert.equal(mapSessions(RAW_SESSIONS, TOR26)[0].startsAt, "2026-10-26T13:00:00.000Z");
  assert.equal(mapSessions([{ _id: "d2", day: 2, time: "09:00", endTime: "10:00", title: "Day two" }], TOR26)[0].date, "2026-10-27");
  // No date yet: the times stay, the instants are null.
  const cal = mapSessions(RAW_SESSIONS, CAL)[0];
  assert.deepEqual([cal.date, cal.startsAt, cal.time], [null, null, "09:00"]);
});

test("speakers and partners: the website's visibility, the apps' own switch still hides", () => {
  const sp = mapSpeakers([
    { _id: "a", name: "Ana Lee", title: "CTO", company: "Acme", shortBio: "Short.", imageUrl: "https://cdn.sanity.io/images/021qtoci/production/a-800x1000.jpg", dims: { width: 800, height: 1000 }, crop: { top: 0.1, bottom: 0.1, left: 0, right: 0 }, hotspot: { x: 0.5, y: 0.4 } },
    { _id: "a", name: "Ana again" }, { _id: "b", name: " " }, { _id: "c", name: "No Photo", featured: true },
  ]);
  assert.deepEqual(sp.map((s) => s.id), ["a", "c"]);
  assert.equal(sp[0].bio, "Short.");
  assert.equal(sp[0].photoUrl, "https://cdn.sanity.io/images/021qtoci/production/a-800x1000.jpg?rect=0,100,800,800&w=400&h=400&fit=crop&auto=format&crop=focalpoint&fp-x=0.5&fp-y=0.4");
  assert.deepEqual([sp[1].photoUrl, sp[1].featured], ["", true]);

  assert.equal(partnerShown({ name: "x" }), true);
  assert.equal(partnerShown({ active: false }), false);
  assert.equal(partnerShown({ showOnWebsite: false }), false);
  assert.equal(partnerShown({ showInApp: false }), false);
  const pa = mapPartners([
    { _id: "p1", name: "dell", displayName: "Dell Technologies", category: "corporateEnterprisePartners", order: 2, website: "https://dell.com", logo: "https://cdn.sanity.io/images/x/y/dell.png", logoScale: 120, matrixGroup: "featured" },
    { _id: "p2", name: "hidden from app", showInApp: false }, { _id: "p3", name: "hidden from site", showOnWebsite: false }, { _id: "p4", name: "off", active: false },
    { _id: "p5", name: "plain" },
  ]);
  assert.deepEqual(pa.map((p) => p.id), ["p1", "p5"]);
  assert.deepEqual(pa[1], { id: "p5", name: "plain", displayName: "", category: "other", order: null, website: "", logo: "", logoScale: 100, matrixGroup: "", description: "" });
  // The queries carry the website's scope rule and both partner switches.
  assert.match(CONTENT_QUERY, /\$eventId in events\[\]\._ref/);
  assert.match(CONTENT_QUERY, /active != false && showOnWebsite != false && showInApp != false/);
  assert.match(EVENTS_QUERY, /"eventKey": eventKey\.current/);
  assert.match(contentUrl("event-x"), /&%24eventId=%22event-x%22$/);
});

test("event detail: one body with the event, its days, content and tickets", () => {
  const body = eventDetail(VAN, { sessions: RAW_SESSIONS, speakers: [], partners: [] }, { now: DEC10, tickets: { announced: false, types: [] } });
  assert.deepEqual(Object.keys(body), ["event", "days", "sessions", "speakers", "partners", "tickets"]);
  assert.equal(body.event.eventKey, VAN.eventKey);
  assert.equal(body.days[0].date, "2027-03-30");
  assert.equal(body.sessions.length, 2);
  assert.deepEqual(body.tickets, { announced: false, types: [] });
  assert.deepEqual(eventDetail(VAN, null, { now: DEC10 }).tickets, { announced: false, types: [] });
  assert.equal(parseContent({ result: { sessions: [], speakers: [] } }), null);
  assert.equal(cleanFeedKey("TTFC-2027-Vancouver-Briefing"), "ttfc-2027-vancouver-briefing");
  assert.equal(cleanFeedKey("../etc"), "");
});

/* ---------- the cached reader ---------- */

function fakeSanity() {
  const state = { down: false, calls: [], events: ALL, content: { [VAN._id]: { sessions: RAW_SESSIONS, speakers: [], partners: [] } } };
  const fetchImpl = async (url) => {
    state.calls.push(url);
    if (state.down) throw new Error("Sanity is down");
    const u = new URL(url);
    const id = u.searchParams.get("$eventId");
    const result = id ? state.content[JSON.parse(id)] || { sessions: [], speakers: [], partners: [] } : state.events;
    return { ok: true, json: async () => ({ result }) };
  };
  return { state, fetchImpl };
}
const quiet = { error() {} };

test("the feed: each event only its own sessions, cached for a minute, last good copy when Sanity is down", async () => {
  const { state, fetchImpl } = fakeSanity();
  let t = DEC10.getTime();
  const ticketCalls = [];
  const feed = makeEventFeed({
    fetchImpl, now: () => t, log: quiet,
    ticketsFor: async (k) => { ticketCalls.push(k); return k === VAN.eventKey ? { announced: true, types: [{ id: "t1", name: "Briefing Pass" }] } : { announced: false, types: [] }; },
  });
  const list = await feed.list();
  assert.equal(list.defaultEventKey, VAN.eventKey);
  assert.equal(list.events.length, 5);
  assert.equal(list.events.find((e) => e.eventKey === VAN.eventKey).ticketsOnSale, true);
  assert.equal((await feed.list({ held: [TOR27.eventKey] })).defaultEventKey, TOR27.eventKey);

  const van = await feed.detail(VAN.eventKey);
  assert.equal(van.sessions.length, 2);
  assert.equal(van.tickets.types[0].name, "Briefing Pass");
  assert.equal((await feed.detail(MTL.eventKey)).sessions.length, 0);   // never another event's sessions
  assert.equal(await feed.detail("ttfc-2031-nowhere"), null);

  // Within the minute nothing is read again.
  const reads = state.calls.length, tReads = ticketCalls.length;
  await feed.list(); await feed.detail(VAN.eventKey);
  assert.equal(state.calls.length, reads);
  assert.equal(ticketCalls.length, tReads);

  // Sanity goes down after the minute: the last good copy is served.
  state.down = true;
  t += 61_000;
  assert.equal((await feed.list()).events.length, 5);
  assert.equal((await feed.detail(VAN.eventKey)).sessions.length, 2);

  // Back up with a change: picked up at the next read.
  state.down = false;
  state.content[VAN._id] = { sessions: [RAW_SESSIONS[1]], speakers: [], partners: [] };
  t += 61_000;
  assert.equal((await feed.detail(VAN.eventKey)).sessions.length, 1);
});

test("the feed: nothing to serve until Sanity has answered once; a failed ticket read never breaks it", async () => {
  const { state, fetchImpl } = fakeSanity();
  state.down = true;
  let t = DEC10.getTime();
  let ticketsDown = true;
  const feed = makeEventFeed({ fetchImpl, now: () => t, log: quiet, ticketsFor: async () => { if (ticketsDown) throw new Error("mongo"); return { announced: true, types: [{ id: "1" }] }; } });
  assert.equal(await feed.list(), null);
  assert.equal(await feed.detail(VAN.eventKey), undefined);
  state.down = false;
  t += 16_000;
  const list = await feed.list();
  assert.equal(list.events.length, 5);
  assert.equal(list.events[1].ticketsOnSale, false);
  assert.deepEqual((await feed.detail(VAN.eventKey)).tickets, { announced: false, types: [] });
  ticketsDown = false;
  assert.equal((await feed.detail(VAN.eventKey)).tickets.announced, true);
});

/* ---------- what a pass includes (GET /api/auth/me) ---------- */

test("a 2027 pass lists its ticket type's own inclusions; a 2026 pass keeps the 2026 list", () => {
  const lookup = inclusionsLookup([
    { eventKey: "ttfc-2027-vancouver-briefing", slug: "briefing-pass", inclusions: ["All sessions", " Networking lunch ", ""] },
    { eventKey: "multi-event", slug: "pass-city-toronto", covers: ["ttfc-2027-vancouver-briefing", "ttfc-2027-toronto-main"], inclusions: ["Vancouver Briefing", "Toronto Main Event"] },
    { eventKey: "default-briefing", slug: "early-bird", inclusions: ["Early bird seat"] },
  ]);
  assert.deepEqual(lookup("ttfc-2027-vancouver-briefing", "Briefing-Pass"), ["All sessions", "Networking lunch"]);
  assert.deepEqual(lookup("ttfc-2027-toronto-main", "pass-city-toronto"), ["Vancouver Briefing", "Toronto Main Event"]);
  assert.equal(lookup("ttfc-2027-montreal-briefing", "pass-city-toronto"), null);   // a pass only for the events it covers
  assert.deepEqual(lookup("ttfc-2027-montreal-briefing", "early-bird"), ["Early bird seat"]);
  assert.equal(lookup("ttfc-2027-montreal-briefing", "gone"), null);

  const tickets = [
    { ticketId: "AAAA00000001", type: "power" },
    { ticketId: "AAAA00000002", type: "apex", eventKey: "ttfc-2026-main" },
    { ticketId: "AAAA00000003", type: "briefing-pass", eventKey: "ttfc-2027-vancouver-briefing" },
    { ticketId: "AAAA00000004", type: "gone", eventKey: "ttfc-2027-vancouver-briefing" },
  ];
  const before = ticketsWithExtras(tickets);
  const out = ticketsWithExtras(tickets, { typeInclusions: lookup });
  assert.deepEqual(out[0], before[0]);
  assert.deepEqual(out[1], before[1]);
  assert.ok(out[0].inclusions.includes("2× Luncheons"));
  assert.deepEqual(out[2].inclusions, ["All sessions", "Networking lunch"]);
  assert.deepEqual(out[3].inclusions, []);                                   // never the 2026 wording for a later event
  assert.ok(before[2].inclusions.length > 0);                                // without the lookup: as it was
});
