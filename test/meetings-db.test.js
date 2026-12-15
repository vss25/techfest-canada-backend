/* Meetings and matchmaking, Dec 10 2026, through the real routes against a throwaway MongoDB: every pass level ×
   action (send, receive, accept), caps, event reach, double booking, expiry, cancel and reschedule, table assignment,
   a refunded pass, the pre-matched flow, recommendations, Free to meet by event, and the admin routes.
   Starts a local mongod in a temp folder and stops it after; skipped when the binary isn't there (TTFC_TEST_MONGOD,
   else ~/.cache/mongodb-binaries/mongod-arm64-darwin-8.2.6). Nothing leaves the machine: fetch is stubbed, pushes are
   only observed, emails go to the test's own list. Fictional people, example.com. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";

const BIN = process.env.TTFC_TEST_MONGOD || path.join(os.homedir(), ".cache/mongodb-binaries/mongod-arm64-darwin-8.2.6");
const HAVE = fs.existsSync(BIN);
const skip = HAVE ? false : `no local mongod at ${BIN}`;

process.env.JWT_SECRET ||= "local-test-only";
process.env.RESEND_API_KEY ||= "re_dummy";
delete process.env.STRIPE_SECRET_KEY;
delete process.env.FCM_SERVICE_ACCOUNT;
delete process.env.DEEPCLEER_ACCESS_KEY;

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, opts) => {
  const url = String(input?.url || input);
  if (/^http:\/\/127\.0\.0\.1/.test(url)) return realFetch(input, opts);
  if (url.includes(".sanity.io/")) return new Response(JSON.stringify({ result: [] }), { status: 200, headers: { "content-type": "application/json" } });
  throw new Error(`blocked in the test: ${url}`);
};

const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const portOpen = (port) => new Promise((ok) => { const c = net.connect(port, "127.0.0.1", () => { c.end(); ok(true); }); c.on("error", () => ok(false)); });

const TOR = "ttfc-2027-toronto-main";
const VAN = "ttfc-2027-vancouver-briefing";
const OLD = "ttfc-2026-main";
const DAY1 = Date.parse("2027-10-25T12:00:00Z");   // 08:00 in Toronto
/** Toronto's n-th 20-minute slot: 0–29 on the first day (08:00–18:00), 30–59 on the second. */
const S = (n) => new Date(DAY1 + (n < 30 ? n : n - 30) * 20 * 60000 + (n < 30 ? 0 : 86400000)).toISOString();
const VAN_DAY = Date.parse("2027-11-20T16:00:00Z"); // 08:00 in Vancouver
const SV = (n) => new Date(VAN_DAY + n * 20 * 60000).toISOString();

let mongod = null, dbDir = "", server = null, base = "", mongoose, jwt, clearPassIndex, svc, setHidden;
const M = {}, U = {};
const pushes = [];
const mails = [];

const onApp = { appOnboarded: true, lastActiveAt: new Date("2026-12-01T12:00:00Z") };
let seq = 0;
const tid = (p) => `${p}${String(++seq).padStart(12 - p.length, "0")}`;
async function person(key, name, extra = {}, passes = []) {
  const email = extra.email || `${key.toLowerCase()}@example.com`;
  const tickets = passes.map(([type, eventKey]) => ({ ticketId: tid("p"), type, eventKey, purchaseDate: new Date("2026-12-01") }));
  const u = await M.User.create({ name, email, tickets, ...onApp, ...extra });
  for (const t of tickets) await M.Attendee.create({ name, email, ticketId: t.ticketId, ticketType: t.type, eventKey: t.eventKey, claimedBy: u._id });
  U[key] = u;
  return u;
}

before(async () => {
  if (!HAVE) return;
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "ttfc-meetings-"));
  const port = await freePort();
  mongod = spawn(BIN, ["--dbpath", dbDir, "--port", String(port), "--bind_ip", "127.0.0.1", "--quiet"], { stdio: "ignore" });
  ({ default: mongoose } = await import("mongoose"));
  for (let i = 0; i < 120 && !(await portOpen(port)); i++) await pause(250);
  await mongoose.connect(`mongodb://127.0.0.1:${port}/ttfc_meetings_test`);
  ({ default: jwt } = await import("jsonwebtoken"));
  const imp = async (p) => (await import(p)).default;
  M.User = await imp("../models/User.js");
  M.Attendee = await imp("../models/Attendee.js");
  M.TicketType = await imp("../models/TicketType.js");
  M.EventConfig = await imp("../models/EventConfig.js");
  M.AppNotification = await imp("../models/AppNotification.js");
  Object.assign(M, await import("../models/Admin.js"), await import("../models/Meeting.js"));
  ({ clearPassIndex } = await import("../services/rightsStore.js"));
  svc = await import("../services/meetings.js");
  ({ setHidden } = await import("../services/appHide.js"));
  svc.setMeetingMailer(async (mail) => { mails.push(mail); });
  (await import("../services/push.js")).observePushes((ids, note) => pushes.push({ ids, note }));
  await M.Meeting.init(); await M.MeetingBooking.init();

  const { default: express } = await import("express");
  const app = express();
  app.use(express.json());
  app.use("/api/social", await imp("../routes/social.js"));
  app.use("/api/admin/meetings", await imp("../routes/adminMeetings.js"));
  app.use("/api/admin/ticket-types", await imp("../routes/adminTicketTypes.js"));
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;

  await M.EventConfig.create([
    { eventKey: OLD, name: "TTFC 2026", attendeeVisibility: { mode: "profiles", audience: "own-event" } },
    { eventKey: TOR, name: "TTFC 2027 Toronto", city: "Toronto", startDate: new Date("2027-10-25"), endDate: new Date("2027-10-26"), attendeeVisibility: { mode: "profiles", audience: "all-events" } },
    { eventKey: VAN, name: "Vancouver Briefing 2027", city: "Vancouver", startDate: new Date("2027-11-20"), endDate: new Date("2027-11-20"), attendeeVisibility: { mode: "profiles", audience: "own-event" } },
  ]);
  await M.TicketType.create([
    { eventKey: TOR, name: "Influence Pass", slug: "influence-pass", priceCents: 50000, appAccess: "view", meetingRequests: 0 },
    { eventKey: TOR, name: "Power Pass", slug: "power-pass", priceCents: 90000, appAccess: "full" },
    { eventKey: TOR, name: "Duo Pass", slug: "duo-pass", priceCents: 90000, appAccess: "full", meetingRequests: 2 },
    { eventKey: TOR, name: "Apex Pass", slug: "apex-pass", priceCents: 150000, appAccess: "full", appReach: "all", meetingRequests: 25, prematchedMeetings: 2 },
    { eventKey: VAN, name: "Briefing Pass", slug: "briefing-pass", priceCents: 30000, appAccess: "full" },
  ]);
  await person("mia", "Mia Manager", { role: "admin", staffRole: "management" });
  await person("sam", "Sam Staff", { role: "admin", staffRole: "staff" });
  await person("none", "Ned Nopass");
  await person("view", "Vee Viewonly", { topics: ["Energy & Utilities"] }, [["influence-pass", TOR]]);
  await person("full", "Finn Full", { topics: ["Energy & Utilities", "Artificial Intelligence"], objectives: ["Meet investors"], jobTitle: "Founder", organization: "GridSpark" }, [["power-pass", TOR]]);
  await person("duo", "Dee Duo", {}, [["duo-pass", TOR]]);
  await person("apex", "Ava Apex", { topics: ["Energy & Utilities"], objectives: ["Find partners"], jobTitle: "CEO", organization: "Apex Energy" }, [["apex-pass", TOR]]);
  await person("van", "Vik Vancouver", { topics: ["Energy & Utilities"] }, [["briefing-pass", VAN]]);
  await person("old", "Olga Old", { tickets: [{ ticketId: tid("o"), type: "apex", purchaseDate: new Date("2026-09-01") }] });
  await person("speaker", "Sia Speaker", { types: ["speaker"] });
  await person("refunded", "Rex Refunded", {}, [["power-pass", TOR]]);
  await person("off", "Olive Off", { requestsOff: true, topics: ["Energy & Utilities"] }, [["power-pass", TOR]]);
  await person("blocker", "Bea Blocker", { topics: ["Energy & Utilities"] }, [["power-pass", TOR]]);
  await person("notOnApp", "Noa Notonapp", { appOnboarded: false, lastActiveAt: undefined }, [["power-pass", TOR]]);
  // People to meet.
  await person("t1", "Tara One", { topics: ["Energy & Utilities"], jobTitle: "Partner", organization: "Northern Venture Capital" }, [["power-pass", TOR]]);
  await person("t2", "Tess Two", { topics: ["Artificial Intelligence"], jobTitle: "Head of Partnerships", organization: "Volt" }, [["power-pass", TOR]]);
  for (const n of [3, 4, 5, 6]) await person(`t${n}`, `Target ${n}`, {}, [["power-pass", TOR]]);
  await M.Block.create({ userId: U.blocker._id, blockedId: U.full._id });
  clearPassIndex();
});

after(async () => {
  server?.close();
  if (mongoose) await mongoose.disconnect().catch(() => {});
  if (mongod) { mongod.kill("SIGTERM"); await new Promise((r) => mongod.once("exit", r)); }
  if (dbDir) fs.rmSync(dbDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const tokenFor = (u) => jwt.sign({ id: String(u._id) }, process.env.JWT_SECRET, { expiresIn: "1h" });
async function call(method, url, { as, body } = {}) {
  const r = await realFetch(base + url, {
    method, headers: { "content-type": "application/json", ...(as ? { authorization: `Bearer ${tokenFor(as)}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, body: json, text, headers: r.headers };
}
const ask = (from, to, slots, extra = {}) => call("POST", "/api/social/meetings", { as: from, body: { toUserId: String(to._id), eventKey: TOR, slots, ...extra } });
const act = (who, id, action, body = {}) => call("POST", `/api/social/meetings/${id}/${action}`, { as: who, body });
const access = async (who, eventKey = TOR, withUser = null) => (await call("GET", `/api/social/meetings/access?eventKey=${eventKey}${withUser ? `&with=${withUser._id}` : ""}`, { as: who })).body;
const lists = async (who) => (await call("GET", "/api/social/meetings", { as: who })).body;
const settle = () => pause(200);
const pushesTo = (u, since = 0) => pushes.slice(since).filter((p) => p.ids.includes(String(u._id))).map((p) => p.note);
const settings = (as, body) => call("PUT", "/api/admin/meetings/settings", { as, body });

test("Admin › Tickets & prices: the two meeting fields (management only), view-only forced to 0", { skip }, async () => {
  const power = await M.TicketType.findOne({ eventKey: TOR, slug: "power-pass" });
  const url = `/api/admin/ticket-types/${power._id}`;
  assert.equal((await call("PATCH", url, { as: U.sam, body: { meetingRequests: 4 } })).status, 403, "staff can't");
  assert.equal((await call("PATCH", url, { as: U.mia, body: { meetingRequests: -1 } })).status, 400);
  assert.equal((await call("PATCH", url, { as: U.mia, body: { prematchedMeetings: 99 } })).status, 400);
  let r = await call("PATCH", url, { as: U.mia, body: { meetingRequests: 4, prematchedMeetings: 1 } });
  assert.deepEqual([r.status, r.body.ticketType.meetingRequests, r.body.ticketType.prematchedMeetings], [200, 4, 1]);
  r = await call("PATCH", url, { as: U.mia, body: { meetingRequests: null, prematchedMeetings: 0 } });
  assert.equal(r.body.ticketType.meetingRequests, undefined, "null = back to the default");
  const view = await M.TicketType.findOne({ eventKey: TOR, slug: "influence-pass" });
  r = await call("PATCH", `/api/admin/ticket-types/${view._id}`, { as: U.mia, body: { meetingRequests: 7 } });
  assert.equal(r.body.ticketType.meetingRequests, 0, "a view-only type never sends");
});

test("meetings are off until staff switch them on; settings come with defaults from the event's own dates", { skip }, async () => {
  let a = await access(U.full);
  assert.deepEqual([a.canSend, a.lock.code], [false, "meetings_off"]);
  assert.equal((await ask(U.full, U.t1, [S(3)])).status, 409);
  const got = await call("GET", `/api/admin/meetings/settings?eventKey=${TOR}`, { as: U.sam });
  assert.deepEqual([got.status, got.body.settings.enabled, got.body.settings.slotMinutes, got.body.slotCount], [200, false, 20, 60]);
  assert.deepEqual(got.body.days.map((d) => [d.date, d.start, d.end]), [["2027-10-25", "08:00", "18:00"], ["2027-10-26", "08:00", "18:00"]]);
  assert.equal((await settings(U.full, { eventKey: TOR, enabled: true })).status, 403, "not staff");
  assert.equal((await settings(U.sam, { eventKey: TOR, slotMinutes: 7 })).status, 400);
  // Staff (not management) may edit.
  const on = await settings(U.sam, { eventKey: TOR, enabled: true, venue: "Metro Toronto Convention Centre", places: [{ name: "Meeting lounge", capacity: 2 }] });
  assert.deepEqual([on.status, on.body.settings.enabled, on.body.tableCount], [200, true, 2]);
  assert.equal((await settings(U.mia, { eventKey: VAN, enabled: true, timezone: "America/Vancouver" })).status, 200);
  a = await access(U.full);
  assert.deepEqual([a.canSend, a.lock, a.cap, a.remaining, a.remainingText], [true, null, 10, 10, "10 of 10 meeting requests left for TTFC 2027 Toronto"]);
});

test("every kind of account: may they send, may they receive, and the wording the apps show", { skip }, async () => {
  const rows = [
    // [who, event, canSend, canReceive, lock code, button]
    ["none", TOR, false, false, "no_pass", "Get a pass"],
    ["view", TOR, false, true, "view_only", "Upgrade your pass"],
    ["full", TOR, true, true, null, null],
    ["duo", TOR, true, true, null, null],
    ["apex", TOR, true, true, null, null],
    ["apex", VAN, true, true, null, null],            // an all-events pass asks anywhere
    ["van", TOR, false, false, "other_event", "See passes"],
    ["van", VAN, true, true, null, null],
    ["old", TOR, false, false, "other_event", "See passes"],
    ["speaker", TOR, true, true, null, null],
    ["speaker", VAN, true, true, null, null],
    ["sam", TOR, true, true, null, null],
  ];
  for (const [who, eventKey, canSend, canReceive, code, button] of rows) {
    const a = await access(U[who], eventKey);
    assert.deepEqual([a.canSend, a.canReceive, a.lock?.code ?? null, a.lock?.cta?.label ?? null], [canSend, canReceive, code, button], `${who} at ${eventKey}`);
  }
  assert.match((await access(U.none)).lock.message, /pass unlocks meetings/i);
  assert.equal((await access(U.apex)).cap, 25);
  assert.equal((await access(U.duo)).cap, 2);
  assert.equal((await access(U.apex)).prematched.included, 2);
  assert.match((await access(U.apex)).prematched.text, /includes 2 pre-matched/);
  // The 2026 event: meetings were never switched on for it.
  assert.equal((await access(U.old, OLD)).lock.code, "meetings_off");
  // No event named: the first with meetings on.
  const best = (await call("GET", `/api/social/meetings/access?with=${U.t1._id}`, { as: U.full })).body;
  assert.deepEqual([best.eventKey, best.canRequest, best.options.length], [TOR, true, 2]);
});

test("a request: 201, the other person gets a push, an inbox row and an email with the event's own details", { skip }, async () => {
  const before = pushes.length;
  const r = await ask(U.full, U.t1, [S(3), S(4), S(5)], { note: "  Would love to   talk grids " });
  assert.equal(r.status, 201);
  const m = r.body;
  assert.deepEqual([m.status, m.section, m.direction, m.statusLine, m.actions, m.note], ["pending", "outgoing", "sent", "Waiting for Tara", ["cancel"], "Would love to talk grids"]);
  assert.deepEqual(m.proposed.map((s) => s.label), ["Mon, Oct 25, 9:00 AM", "Mon, Oct 25, 9:20 AM", "Mon, Oct 25, 9:40 AM"]);
  assert.equal(m.with.name, "Tara One");
  assert.equal(m.with.email, undefined, "never an email");
  await settle();
  const note = pushesTo(U.t1, before)[0];
  assert.deepEqual([note.title, note.kind, note.url, note.link], ["Finn Full wants to meet", "meeting", "/app/meetings", "ttfc://meetings"]);
  assert.equal(pushesTo(U.full, before).length, 0);
  const inbox = await M.AppNotification.find({ userId: U.t1._id, kind: "meeting" }).lean();
  assert.equal(inbox.length, 1);
  const mail = mails.find((x) => x.to === "t1@example.com");
  assert.match(mail.subject, /Finn Full wants to meet · TTFC 2027 Toronto/);
  for (const s of ["TTFC 2027 Toronto", "Oct 25–26, 2027", "Metro Toronto Convention Centre"]) assert.ok(mail.html.includes(s), s);
  assert.ok(!/2026|Westin/.test(mail.text));
  // Both lists.
  assert.deepEqual((await lists(U.full)).outgoing.map((x) => x.id), [m.id]);
  const theirs = (await lists(U.t1)).incoming[0];
  assert.deepEqual([theirs.id, theirs.statusLine, theirs.actions, theirs.direction], [m.id, "Waiting for your answer", ["accept", "decline", "propose"], "received"]);
  assert.equal((await access(U.full)).remaining, 9);
  // The other person can't see someone else's meeting.
  assert.equal((await call("GET", `/api/social/meetings/${m.id}`, { as: U.t2 })).status, 404);
  U.m1 = m.id;
});

test("who can't ask, and whom: every refusal with its code", { skip }, async () => {
  const rows = [
    ["none → t2", () => ask(U.none, U.t2, [S(3)]), 403, "no_pass"],
    ["view → t2", () => ask(U.view, U.t2, [S(3)]), 403, "view_only"],
    ["van → t2 (event reach)", () => ask(U.van, U.t2, [S(3)]), 403, "other_event"],
    ["old → t2", () => ask(U.old, U.t2, [S(3)]), 403, "other_event"],
    ["refunded later, see below", () => ask(U.full, U.van, [S(3)]), 403, "them_no_pass"],
    ["full → no pass", () => ask(U.full, U.none, [S(3)]), 403, "them_no_pass"],
    ["full → requests off", () => ask(U.full, U.off, [S(3)]), 403, "them_off"],
    ["full → blocked them", () => ask(U.full, U.blocker, [S(3)]), 403, "blocked"],
    ["blocker → full", () => ask(U.blocker, U.full, [S(3)]), 403, "blocked"],
    ["full → not on the app", () => ask(U.full, U.notOnApp, [S(3)]), 409, "not_on_app"],
    ["self", () => ask(U.full, U.full, [S(3)]), 400, "self"],
    ["twice", () => ask(U.full, U.t1, [S(6)]), 409, "existing"],
    ["no slots", () => ask(U.full, U.t2, []), 400, "slots_required"],
    ["four slots", () => ask(U.full, U.t2, [S(3), S(4), S(5), S(6)]), 400, "slots_required"],
    ["not a slot", () => ask(U.full, U.t2, ["2027-10-25T12:10:00.000Z"]), 400, "slot_invalid"],
    ["another day's time", () => ask(U.full, U.t2, ["2027-12-01T12:00:00.000Z"]), 400, "slot_invalid"],
    ["2026: meetings never on", () => call("POST", "/api/social/meetings", { as: U.full, body: { toUserId: String(U.old._id), eventKey: OLD, slots: [S(3)] } }), 409, "meetings_off"],
    ["unknown event", () => call("POST", "/api/social/meetings", { as: U.full, body: { toUserId: String(U.t2._id), eventKey: "nope", slots: [S(3)] } }), 404, "event_not_found"],
    ["unknown person", () => call("POST", "/api/social/meetings", { as: U.full, body: { toUserId: "0".repeat(24), eventKey: TOR, slots: [S(3)] } }), 404, "not_found"],
  ];
  for (const [what, fn, status, code] of rows) {
    const r = await fn();
    assert.deepEqual([r.status, r.body.code], [status, code], what);
    assert.ok(r.body.error, what);
  }
  assert.equal((await ask(U.view, U.t2, [S(3)])).body.cta.label, "Upgrade your pass");
  assert.equal((await call("GET", "/api/social/meetings")).status, 401);
  assert.equal(await M.Meeting.countDocuments({}), 1, "nothing was created by a refusal");
});

test("a view-only pass and a speaker receive and accept; a speaker and an all-events pass send", { skip }, async () => {
  let r = await ask(U.full, U.view, [S(9)]);
  assert.equal(r.status, 201);
  r = await act(U.view, r.body.id, "accept");
  assert.deepEqual([r.status, r.body.status, r.body.place.text], [200, "confirmed", "Meet at: Meeting lounge, table 1"]);
  r = await ask(U.speaker, U.t2, [S(9)]);
  assert.equal(r.status, 201);
  r = await act(U.t2, r.body.id, "accept");
  // The same time for another pair: the second table.
  assert.deepEqual([r.body.status, r.body.place.text], ["confirmed", "Meet at: Meeting lounge, table 2"]);
  r = await ask(U.apex, U.speaker, [S(12)]);
  assert.equal(r.status, 201);
  assert.equal((await act(U.speaker, r.body.id, "accept")).body.status, "confirmed");
  // Apex at Vancouver, with a Vancouver attendee; and the Vancouver attendee can't ask back at Toronto.
  r = await call("POST", "/api/social/meetings", { as: U.apex, body: { toUserId: String(U.van._id), eventKey: VAN, slots: [SV(2)] } });
  assert.equal(r.status, 201);
  r = await act(U.van, r.body.id, "accept");
  assert.deepEqual([r.body.status, r.body.place.text, r.body.slot.label], ["confirmed", "Meet at: to be agreed", "Sat, Nov 20, 8:40 AM"]);
  // No places at that event: the two people type one.
  assert.ok(r.body.actions.includes("setPlace"));
  r = await act(U.van, r.body.id, "place", { place: "  Hotel   lobby " });
  assert.deepEqual([r.body.place.text, r.body.place.assigned], ["Meet at: Hotel lobby", false]);
  // A meeting with a table can't be given a typed place.
  const withTable = (await lists(U.view)).upcoming[0];
  assert.ok(!withTable.actions.includes("setPlace"));
  assert.equal((await act(U.view, withTable.id, "place", { place: "Bar" })).status, 409);
});

test("a third meeting at a full time is confirmed with no table: to be agreed", { skip }, async () => {
  let r = await ask(U.t3, U.t4, [S(9)]);
  r = await act(U.t4, r.body.id, "accept");
  assert.deepEqual([r.body.status, r.body.place.text, r.body.place.assigned], ["confirmed", "Meet at: to be agreed", false]);
  await act(U.t3, r.body.id, "cancel");
});

test("nobody is double-booked: busy times are refused, hidden from the picker, and a race ends in one confirmation", { skip }, async () => {
  // t2 is confirmed at S(9) (with the speaker).
  let r = await ask(U.full, U.t2, [S(9)]);
  assert.deepEqual([r.status, r.body.code], [409, "slot_taken"]);
  const picker = (await call("GET", `/api/social/meetings/slots?eventKey=${TOR}&with=${U.t2._id}`, { as: U.duo })).body;
  const day = picker.days[0];
  assert.deepEqual([picker.slotMinutes, picker.maxSlots, picker.timezone, picker.days.length, day.label, day.slots.length], [20, 3, "America/Toronto", 2, "Mon, Oct 25", 30]);
  assert.deepEqual([day.slots[9].available, day.slots[9].reason, day.slots[8].available], [false, "unavailable", true]);
  // My own confirmed time reads "you_busy".
  const own = (await call("GET", `/api/social/meetings/slots?eventKey=${TOR}`, { as: U.t2 })).body.days[0].slots[9];
  assert.deepEqual([own.available, own.reason], [false, "you_busy"]);
  // Two people ask t5 for the same time before t5 answers: the first yes wins, the second is refused.
  const a = await ask(U.t3, U.t5, [S(20)]);
  const b = await ask(U.t4, U.t5, [S(20), S(21)]);
  assert.deepEqual([a.status, b.status], [201, 201]);
  assert.equal((await act(U.t5, a.body.id, "accept")).body.status, "confirmed");
  r = await act(U.t5, b.body.id, "accept", { slot: S(20) });
  assert.deepEqual([r.status, r.body.code], [409, "slot_taken"]);
  // Both at once on two different requests for one time: exactly one is confirmed.
  const c = await ask(U.t3, U.t6, [S(25)]);
  const d = await ask(U.t4, U.t6, [S(25)]);
  const both = await Promise.all([act(U.t6, c.body.id, "accept"), act(U.t6, d.body.id, "accept")]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  assert.equal(await M.Meeting.countDocuments({ participants: U.t6._id, status: "confirmed" }), 1);
  // The other time still works; with several on the table one must be picked.
  assert.equal((await act(U.t5, b.body.id, "accept")).status, 400);
  r = await act(U.t5, b.body.id, "accept", { slot: S(21) });
  assert.equal(r.body.status, "confirmed");
  // Not their turn, not their meeting.
  assert.equal((await act(U.t4, b.body.id, "accept")).status, 409);
  assert.equal((await act(U.duo, b.body.id, "accept")).status, 404);
});

test("caps: pending and confirmed count; declined, expired and cancelled by the other side give the request back", { skip }, async () => {
  const left = async () => (await access(U.duo)).remaining;
  assert.equal(await left(), 2);
  const a = await ask(U.duo, U.t3, [S(30)]);
  const b = await ask(U.duo, U.t4, [S(31)]);
  assert.deepEqual([a.status, b.status, await left()], [201, 201, 0]);
  let r = await ask(U.duo, U.t5, [S(32)]);
  assert.deepEqual([r.status, r.body.code, r.body.cta.label], [403, "cap_reached", "Upgrade your pass"]);
  assert.match(r.body.error, /all 2 of your meeting requests/);
  assert.equal((await access(U.duo)).lock.code, "cap_reached");
  // Declined → one back.
  const before = pushes.length;
  r = await act(U.t3, a.body.id, "decline");
  assert.deepEqual([r.body.status, r.body.statusLine, await left()], ["declined", "You declined", 1]);
  await settle();
  assert.equal(pushesTo(U.duo, before)[0].title, "Target 3 can't meet");
  // Confirmed still counts; cancelled by the other side → back.
  await act(U.t4, b.body.id, "accept");
  assert.equal(await left(), 1);
  r = await act(U.t4, b.body.id, "cancel", { reason: "Flight moved" });
  assert.deepEqual([r.body.status, r.body.statusLine, await left()], ["cancelled", "You cancelled", 2]);
  // Expired → back. (The clock: its expiry moved into the past.)
  const c = await ask(U.duo, U.t5, [S(33)]);
  assert.equal(await left(), 1);
  await M.Meeting.updateOne({ _id: c.body.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  const mine = await lists(U.duo);
  assert.equal(mine.past.find((x) => x.id === c.body.id).status, "expired");
  assert.equal(await left(), 2);
  assert.equal((await act(U.t5, c.body.id, "accept")).status, 409, "too late");
  // Withdrawn by the sender: it still counts (so the cap can't be used to spam), unless the config says otherwise.
  const d = await ask(U.duo, U.t5, [S(34)]);
  assert.equal((await act(U.t5, d.body.id, "cancel")).status, 409, "the person asked declines instead");
  assert.equal((await act(U.duo, d.body.id, "cancel")).body.status, "cancelled");
  assert.equal(await left(), 1);
  // The owner changes the rule without a release.
  assert.equal((await call("PUT", "/api/admin/meetings/config", { as: U.sam, body: { selfCancelRefunds: true } })).status, 403, "management only");
  assert.equal((await call("PUT", "/api/admin/meetings/config", { as: U.mia, body: { selfCancelRefunds: true, defaultRequestCap: 12 } })).status, 200);
  assert.equal(await left(), 2);
  assert.equal((await access(U.full)).cap, 12);
  await call("PUT", "/api/admin/meetings/config", { as: U.mia, body: { selfCancelRefunds: false, defaultRequestCap: 10 } });
  // Received requests never count.
  assert.equal((await access(U.t5)).used, 0);
});

test("expiry is 48 hours, or the last proposed time when that is sooner; the job expires and drops stale changes", { skip }, async () => {
  const soon = new Date(Date.now() + 30 * 60000);
  const r = await ask(U.t3, U.t4, [S(40)]);
  const m = await M.Meeting.findById(r.body.id);
  assert.ok(Math.abs(m.expiresAt.getTime() - (Date.now() + 48 * 3600000)) < 60000);
  await M.Meeting.updateOne({ _id: m._id }, { $set: { expiresAt: soon } });
  assert.deepEqual((await svc.runMeetingJobs({ now: new Date(), held: true })).expired, 0);
  const out = await svc.runMeetingJobs({ now: new Date(soon.getTime() + 1000), held: true });
  assert.equal(out.expired, 1);
  const done = await M.Meeting.findById(m._id).lean();
  assert.deepEqual([done.status, done.openKey], ["expired", undefined]);
  // They can ask again after it expired.
  assert.equal((await ask(U.t3, U.t4, [S(40)])).status, 201);
  // Only one server runs a minute's job.
  assert.equal((await svc.runMeetingJobs({ owner: "a" })).claimed, true);
  assert.equal((await svc.runMeetingJobs({ owner: "b" })).claimed, false);
});

test("propose other times → the requester accepts → confirmed", { skip }, async () => {
  const before = pushes.length;
  let r = await act(U.t1, U.m1, "propose", { slots: [S(50), S(51)], note: "Mornings are full" });
  assert.deepEqual([r.status, r.body.status, r.body.section, r.body.proposedByMe, r.body.proposed.length], [200, "pending", "outgoing", true, 2]);
  assert.equal((await act(U.t1, U.m1, "accept", { slot: S(50) })).status, 409, "now it's Finn's turn");
  await settle();
  assert.equal(pushesTo(U.full, before)[0].title, "Tara One suggested another time");
  const mine = (await lists(U.full)).incoming.find((x) => x.id === U.m1);
  assert.deepEqual([mine.actions, mine.note], [["accept", "decline", "propose"], "Mornings are full"]);
  assert.equal((await act(U.full, U.m1, "accept", { slot: S(3) })).status, 400, "the first times are off the table");
  const mailsBefore = mails.length;
  r = await act(U.full, U.m1, "accept", { slot: S(51) });
  assert.deepEqual([r.body.status, r.body.slot.label, r.body.section, r.body.statusLine], ["confirmed", "Tue, Oct 26, 3:00 PM", "upcoming", "Confirmed"]);
  assert.equal(r.body.slot.start, S(51));
  await settle();
  // The confirmation email carries the calendar file.
  const mail = mails.slice(mailsBefore).find((x) => x.to === "t1@example.com");
  assert.match(mail.subject, /Meeting confirmed with Finn Full/);
  assert.equal(mail.attachments[0].filename, "meeting.ics");
  assert.match(Buffer.from(mail.attachments[0].content, "base64").toString(), /BEGIN:VEVENT/);
  const ics = await call("GET", `/api/social/meetings/${U.m1}/ics`, { as: U.full });
  assert.equal(ics.status, 200);
  assert.match(ics.headers.get("content-type"), /text\/calendar/);
  assert.ok(ics.text.includes("SUMMARY:Meeting with Tara One · TTFC 2027 Toronto") && ics.text.includes("LOCATION:Meeting lounge\\, table 1\\, Metro Toronto Convention Centre"));
  assert.equal((await call("GET", `/api/social/meetings/${U.m1}/ics`, { as: U.duo })).status, 404);
});

test("reschedule: the meeting keeps its time until the other accepts; declining keeps it; accepting moves it and frees the old time", { skip }, async () => {
  const bookings = () => M.MeetingBooking.countDocuments({ meetingId: U.m1 });
  assert.equal(await bookings(), 12, "two people and a table, four five-minute rows each");
  let r = await act(U.full, U.m1, "reschedule", { slots: [S(51)] });
  assert.equal(r.status, 400, "the same time isn't a change");
  r = await act(U.full, U.m1, "reschedule", { slots: [S(9)] });
  assert.deepEqual([r.status, r.body.code], [409, "slot_taken"], "Finn already meets Vee then");
  r = await act(U.full, U.m1, "reschedule", { slots: [S(52), S(53)], note: "Running late" });
  assert.deepEqual([r.status, r.body.status, r.body.slot.start, r.body.change.byMe, r.body.change.slots.length], [200, "confirmed", S(51), true, 2]);
  let theirs = (await lists(U.t1)).upcoming.find((x) => x.id === U.m1);
  assert.deepEqual([theirs.statusLine, theirs.actions], ["Finn asked to change the time", ["accept", "decline", "cancel", "reschedule"]]);
  assert.equal((await act(U.full, U.m1, "accept", { slot: S(52) })).status, 409, "not the proposer's to accept");
  r = await act(U.t1, U.m1, "decline");
  assert.deepEqual([r.body.status, r.body.change, r.body.slot.start], ["confirmed", null, S(51)]);
  await act(U.full, U.m1, "reschedule", { slots: [S(52), S(53)] });
  r = await act(U.t1, U.m1, "accept", { slot: S(53) });
  assert.deepEqual([r.body.status, r.body.slot.start, r.body.change, r.body.place.text], ["confirmed", S(53), null, "Meet at: Meeting lounge, table 1"]);
  assert.equal(await bookings(), 12);
  // The old time is free again for both.
  const slot = (await call("GET", `/api/social/meetings/slots?eventKey=${TOR}&with=${U.t1._id}`, { as: U.full })).body.days.flatMap((d) => d.slots);
  assert.equal(slot.find((s) => s.id === S(51)).available, true);
  assert.equal(slot.find((s) => s.id === S(53)).available, false);
  // A change nobody answered is dropped by the clock; the meeting stays.
  await act(U.t1, U.m1, "reschedule", { slots: [S(54)] });
  await M.Meeting.updateOne({ _id: U.m1 }, { $set: { "change.expiresAt": new Date(Date.now() - 1000) } });
  assert.equal((await svc.runMeetingJobs({ held: true })).changesDropped, 1);
  const kept = await M.Meeting.findById(U.m1).lean();
  assert.deepEqual([kept.status, kept.change, kept.slotStart.toISOString()], ["confirmed", undefined, S(53)]);
});

test("the reminder goes out once to both, the configured minutes before", { skip }, async () => {
  const m = await M.Meeting.findById(U.m1).lean();
  assert.equal(m.remindAt.getTime(), m.slotStart.getTime() - 15 * 60000);
  const before = pushes.length;
  assert.equal(await svc.sendReminders({ now: new Date(m.remindAt.getTime() - 60000) }), 0);
  assert.ok((await svc.sendReminders({ now: new Date(m.remindAt.getTime() + 5000) })) >= 1);
  await settle();
  const mine = pushesTo(U.full, before).find((n) => n.id === U.m1);
  assert.equal(mine.title, "Meeting with Tara One in 15 minutes");
  assert.match(mine.body, /Meeting lounge, table 1/);
  assert.equal(pushesTo(U.t1, before).find((n) => n.id === U.m1).title, "Meeting with Finn Full in 15 minutes");
  assert.equal(await svc.sendReminders({ now: new Date(m.remindAt.getTime() + 60000) }), 0, "never twice");
});

test("cancel: either side, the other is told, the time and the table are free again", { skip }, async () => {
  const before = pushes.length;
  const r = await act(U.t1, U.m1, "cancel", { reason: "Something came up" });
  assert.deepEqual([r.status, r.body.status, r.body.section, r.body.actions], [200, "cancelled", "past", []]);
  assert.equal(await M.MeetingBooking.countDocuments({ meetingId: U.m1 }), 0);
  await settle();
  assert.equal(pushesTo(U.full, before)[0].title, "Tara One cancelled your meeting");
  assert.equal((await lists(U.full)).past.find((x) => x.id === U.m1).statusLine, "Cancelled by Tara");
  assert.equal((await act(U.full, U.m1, "cancel")).status, 409);
  // They can meet again.
  assert.equal((await access(U.full, TOR, U.t1)).canRequest, true);
});

test("a refunded pass counts for nothing: can't send, can't receive, can't confirm what was pending", { skip }, async () => {
  const r = await ask(U.t3, U.refunded, [S(44)]);
  assert.equal(r.status, 201);
  await M.Attendee.updateMany({ claimedBy: U.refunded._id }, { $set: { refundedAt: new Date() } });
  await M.User.updateOne({ _id: U.refunded._id }, { $set: { "tickets.$[].refundedAt": new Date() } });
  clearPassIndex();
  const a = await access(U.refunded);
  assert.deepEqual([a.canSend, a.canReceive, a.lock.code], [false, false, "no_pass"]);
  assert.deepEqual([(await ask(U.refunded, U.t2, [S(45)])).body.code, (await ask(U.full, U.refunded, [S(45)])).body.code], ["no_pass", "them_no_pass"]);
  const yes = await act(U.refunded, r.body.id, "accept");
  assert.deepEqual([yes.status, yes.body.code], [403, "no_pass"]);
  assert.equal((await act(U.refunded, r.body.id, "decline")).body.status, "declined", "they can still say no");
});

test("someone hidden from the app: their request is saved for them and reaches nobody", { skip }, async () => {
  await setHidden({ userIds: [String(U.t6._id)], hide: { byName: "Test", reason: "test" } });
  const before = pushes.length, mailsBefore = mails.length;
  const r = await ask(U.t6, U.t2, [S(46)]);
  assert.equal(r.status, 201);
  await settle();
  assert.equal(pushes.length, before);
  assert.equal(mails.length, mailsBefore);
  assert.ok(!(await lists(U.t2)).incoming.some((x) => x.id === r.body.id), "not in the other person's list");
  assert.equal((await ask(U.full, U.t6, [S(46)])).status, 404, "and nobody can ask them");
  await setHidden({ userIds: [String(U.t6._id)], hide: null });
});

test("recommendations: ranked on the server with a reason each; blocks, requests off, hidden people and other events honoured", { skip }, async () => {
  const r = await call("GET", `/api/social/meetings/recommendations?eventKey=${TOR}`, { as: U.full });
  assert.equal(r.status, 200);
  const names = r.body.people.map((p) => p.person.name);
  assert.equal(names[0], "Tara One");
  assert.equal(r.body.people[0].reason, "Both in Energy; you are looking for investors, they are one");
  assert.ok(names.includes("Ava Apex") && names.includes("Tess Two"));
  for (const gone of ["Finn Full", "Olive Off", "Bea Blocker", "Vik Vancouver", "Ned Nopass", "Vee Viewonly"]) assert.ok(!names.includes(gone), gone);
  assert.ok(r.body.people.every((p) => p.canRequest === true && p.reason && p.person.id && p.person.email === undefined));
  assert.deepEqual([r.body.canSend, r.body.lock], [true, null]);
  // Vee (view-only) was left out only because Finn already meets them; someone else sees Vee.
  const forApex = (await call("GET", `/api/social/meetings/recommendations?eventKey=${TOR}`, { as: U.apex })).body;
  assert.ok(forApex.people.some((p) => p.person.name === "Vee Viewonly"));
  // A view-only pass and no pass see the feature, locked, with the server's words.
  const forView = (await call("GET", `/api/social/meetings/recommendations?eventKey=${TOR}`, { as: U.view })).body;
  assert.deepEqual([forView.canSend, forView.lock.code, forView.people.every((p) => p.canRequest === false), forView.people.length > 0], [false, "view_only", true, true]);
  const forNone = (await call("GET", `/api/social/meetings/recommendations?eventKey=${TOR}`, { as: U.none })).body;
  assert.deepEqual([forNone.lock.code, forNone.lock.cta.label], ["no_pass", "Get a pass"]);
  // Vancouver shows its people to its own attendees only: a Toronto pass gets none.
  assert.equal((await call("GET", `/api/social/meetings/recommendations?eventKey=${VAN}`, { as: U.full })).body.people.length, 0);
  // The weights are tuned on the server.
  await call("PUT", "/api/admin/meetings/config", { as: U.mia, body: { weights: { sharedTopic: 0, complement: 0, topicFromText: 0, inferredTopic: 0 } } });
  const tuned = (await call("GET", `/api/social/meetings/recommendations?eventKey=${TOR}`, { as: U.full })).body;
  assert.ok(!tuned.people.some((p) => p.person.name === "Tara One"));
  await call("PUT", "/api/admin/meetings/config", { as: U.mia, body: { weights: { sharedTopic: 6, complement: 8, topicFromText: 2, inferredTopic: 2 } } });
});

test("Free to meet by event: blocks from the server; the 2026 fields stay what they were", { skip }, async () => {
  let r = await call("GET", `/api/social/meetings/availability?eventKey=${TOR}`, { as: U.full });
  assert.deepEqual([r.status, r.body.blocks.length, r.body.blocks[0].id, r.body.blocks[0].dayLabel, r.body.slots], [200, 10, "d1-08", "Mon, Oct 25", []]);
  assert.deepEqual(r.body.suggestedPlaces, ["Meeting lounge"]);
  r = await call("PUT", `/api/social/meetings/availability?eventKey=${TOR}`, { as: U.full, body: { slots: ["d2-10", "d1-08", "d7-08"], spots: { "d1-08": "Coffee bar" }, spot: "Lounge" } });
  assert.deepEqual([r.body.slots, r.body.spots, r.body.spot], [["d1-08", "d2-10"], { "d1-08": "Coffee bar" }, "Lounge"]);
  // The picker marks the times inside the blocks they ticked.
  const day = (await call("GET", `/api/social/meetings/slots?eventKey=${TOR}&with=${U.full._id}`, { as: U.t2 })).body.days[0].slots;
  assert.deepEqual([day[0].preferred, day[5].preferred, day[6].preferred], [true, true, false]);
  // 2026: the old fields, untouched by the above, and still writable.
  await M.User.updateOne({ _id: U.old._id }, { $set: { availabilitySlots: ["d1-12", "d2-18"], meetingSpot: "Expo floor" } });
  r = await call("GET", `/api/social/meetings/availability?eventKey=${OLD}`, { as: U.old });
  assert.deepEqual([r.body.blocks.length, r.body.slots, r.body.spot], [12, ["d1-12", "d2-18"], "Expo floor"]);
  const me = await M.User.findById(U.full._id).lean();
  assert.deepEqual([me.availabilitySlots, Object.keys(me.eventAvailability)], [[], [TOR]]);
});

test("pre-matched: Suggest creates and sends nothing; Send creates; both confirm; counts per person", { skip }, async () => {
  const url = "/api/admin/meetings/prematched";
  assert.equal((await call("GET", `${url}?eventKey=${TOR}`, { as: U.full })).status, 403);
  let r = await call("GET", `${url}?eventKey=${TOR}`, { as: U.sam });
  assert.deepEqual(r.body.people.map((p) => [p.person.name, p.included, p.proposed, p.confirmed, p.remaining]), [["Ava Apex", 2, 0, 0, 2]]);
  const count = await M.Meeting.countDocuments({});
  const before = pushes.length, mailsBefore = mails.length;
  r = await call("POST", `${url}/suggest`, { as: U.sam, body: { eventKey: TOR } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.sent, r.body.suggestions.length], [false, 2]);
  assert.ok(r.body.suggestions.every((s) => s.for.name === "Ava Apex" && s.with.id && s.slot.id && s.reason));
  assert.notEqual(r.body.suggestions[0].with.id, r.body.suggestions[1].with.id);
  assert.notEqual(r.body.suggestions[0].slot.id, r.body.suggestions[1].slot.id, "never two at one time");
  // Ava already meets the speaker; they aren't suggested again.
  assert.ok(!r.body.suggestions.some((s) => s.with.name === "Sia Speaker"));
  await settle();
  assert.deepEqual([await M.Meeting.countDocuments({}), pushes.length, mails.length], [count, before, mailsBefore], "nothing saved, nothing sent");
  // Staff edit the pairs and click Send.
  const first = r.body.suggestions[0];
  r = await call("POST", `${url}/send`, { as: U.sam, body: { eventKey: TOR, pairs: [
    { forUserId: first.for.id, withUserId: String(U.t2._id), slot: S(55), reason: "Both in energy" },
    { forUserId: first.for.id, withUserId: String(U.view._id), slot: S(56), reason: "Both in energy" },
    { forUserId: first.for.id, withUserId: String(U.none._id), slot: S(57) },            // no pass
    { forUserId: first.for.id, withUserId: String(U.t3._id), slot: S(55) },              // Ava is taken then? not confirmed yet: allowed to hold
    { forUserId: first.for.id, withUserId: String(U.t2._id), slot: S(58) },              // the same pair twice
    { forUserId: first.for.id, withUserId: String(U.t4._id), slot: "2027-10-25T12:10:00.000Z" },
  ] } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.results.map((x) => x.ok), [true, true, false, true, false, false]);
  assert.match(r.body.results[2].error, /no pass/);
  assert.match(r.body.results[4].error, /already/);
  assert.deepEqual(r.body.people.map((p) => [p.proposed, p.confirmed, p.remaining]), [[3, 0, 0]]);
  await settle();
  assert.equal(pushesTo(U.apex, before).filter((n) => n.title === "A meeting we matched for you").length, 3);
  assert.equal(pushesTo(U.t2, before)[0].title, "A meeting we matched for you");
  // Both must confirm.
  const id = r.body.results[0].id;
  let mine = (await lists(U.apex)).incoming.find((x) => x.id === id);
  assert.deepEqual([mine.prematched, mine.prematchedLabel, mine.reason, mine.actions], [true, "Pre-matched by the TTFC team", "Both in energy", ["accept", "decline", "propose"]]);
  let a = await act(U.apex, id, "accept");
  assert.deepEqual([a.body.status, a.body.section, a.body.statusLine], ["pending", "outgoing", "Waiting for Tess"]);
  a = await act(U.t2, id, "accept");
  assert.deepEqual([a.body.status, a.body.slot.start, a.body.place.assigned], ["confirmed", S(55), true]);
  // The other pre-matched meeting at that time can't be confirmed by Ava any more.
  const clash = await act(U.apex, r.body.results[3].id, "accept");
  assert.deepEqual([clash.status, clash.body.code], [409, "slot_taken"]);
  // Asking to change: the usual flow from there.
  const second = r.body.results[1].id;
  a = await act(U.view, second, "propose", { slots: [S(59)] });
  assert.deepEqual([a.body.status, a.body.section], ["pending", "outgoing"]);
  a = await act(U.apex, second, "accept");
  assert.equal(a.body.status, "confirmed");
  // Pre-matched meetings never use the sender's own requests.
  assert.equal((await access(U.apex)).used, 1, "only Ava's own request to the speaker");
  const people = (await call("GET", `${url}?eventKey=${TOR}`, { as: U.mia })).body.people;
  assert.deepEqual(people.map((p) => [p.proposed, p.confirmed, p.remaining]), [[1, 2, 0]]);
  assert.deepEqual((await access(U.apex)).prematched, { included: 2, proposed: 1, confirmed: 2, text: (await access(U.apex)).prematched.text });
  // With nothing left, Suggest proposes nothing more.
  assert.equal((await call("POST", `${url}/suggest`, { as: U.sam, body: { eventKey: TOR } })).body.suggestions.length, 0);
  // Never for 2026: meetings are off there, so there is nothing to suggest or send.
  assert.equal((await call("POST", `${url}/suggest`, { as: U.sam, body: { eventKey: OLD } })).status, 409);
  assert.equal((await call("POST", `${url}/send`, { as: U.sam, body: { eventKey: OLD, pairs: [{ forUserId: String(U.old._id), withUserId: String(U.full._id), slot: S(1) }] } })).status, 400);
  assert.equal(await M.Meeting.countDocuments({ eventKey: OLD }), 0);
});

test("Admin › Meetings: every meeting with filters and counts; staff cancel tells both people", { skip }, async () => {
  assert.equal((await call("GET", "/api/admin/meetings", { as: U.full })).status, 403);
  let r = await call("GET", `/api/admin/meetings?eventKey=${TOR}`, { as: U.sam });
  assert.equal(r.status, 200);
  assert.equal(r.body.total, await M.Meeting.countDocuments({ eventKey: TOR }));
  assert.ok(r.body.counts.confirmed > 0 && r.body.counts.cancelled > 0);
  const row = r.body.meetings[0];
  assert.ok(row.from.email && row.to.name && row.eventName === "TTFC 2027 Toronto" && typeof row.when === "string");
  r = await call("GET", `/api/admin/meetings?eventKey=${TOR}&status=confirmed&prematched=true`, { as: U.sam });
  assert.ok(r.body.meetings.length === 2 && r.body.meetings.every((m) => m.status === "confirmed" && m.prematched));
  r = await call("GET", "/api/admin/meetings?q=vik", { as: U.sam });
  assert.deepEqual(r.body.meetings.map((m) => m.eventKey), [VAN]);
  const before = pushes.length;
  const id = r.body.meetings[0].id;
  assert.equal((await call("POST", `/api/admin/meetings/${id}/cancel`, { as: U.sam, body: { reason: "Room closed" } })).status, 200);
  assert.equal((await call("POST", `/api/admin/meetings/${id}/cancel`, { as: U.sam })).status, 409);
  await settle();
  assert.equal(pushesTo(U.van, before).length, 1);
  assert.equal(pushesTo(U.apex, before).length, 1);
  assert.equal((await lists(U.van)).past.find((x) => x.id === id).statusLine, "Cancelled by the TTFC team");
  const events = (await call("GET", "/api/admin/meetings/events", { as: U.sam })).body.events;
  assert.deepEqual(events.map((e) => [e.eventKey, e.settings.enabled]), [[OLD, false], [TOR, true], [VAN, true]]);
  const cfg = (await call("GET", "/api/admin/meetings/config", { as: U.sam })).body;
  assert.deepEqual([cfg.config.defaultRequestCap, cfg.config.expiryHours, cfg.config.reminderMinutes, cfg.defaults.weights.complement], [10, 48, 15, 8]);
});

test("My meetings: the four lists, the events with what I may do, the notification switches", { skip }, async () => {
  const r = await lists(U.full);
  assert.deepEqual(Object.keys(r).sort(), ["emptyText", "events", "incoming", "outgoing", "past", "requestButton", "title", "upcoming"]);
  assert.deepEqual([r.title, r.requestButton, r.events.map((e) => e.eventKey)], ["Meetings", "Request a meeting", [TOR, VAN]]);
  assert.ok(r.upcoming.every((m) => m.status === "confirmed") && r.past.length > 0);
  const prefs = (await call("GET", "/api/social/notify/prefs", { as: U.full })).body;
  assert.ok(prefs.options.some((o) => o.key === "meetings") && prefs.prefs.meetings === true && prefs.prefs.meetingEmails === true);
  // Switched off: no push, no email.
  await call("PATCH", "/api/social/notify/prefs", { as: U.t5, body: { meetings: false, meetingEmails: false } });
  const before = pushes.length, mailsBefore = mails.length;
  assert.equal((await ask(U.full, U.t5, [S(47)])).status, 201);
  await settle();
  assert.equal(pushesTo(U.t5, before).length, 0);
  assert.equal(mails.slice(mailsBefore).filter((m) => m.to === "t5@example.com").length, 0);
  assert.equal((await lists(U.t5)).incoming.length, 1, "it's still in their list");
});
