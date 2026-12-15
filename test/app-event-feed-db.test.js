/* The apps' event feed through the real routes against a throwaway MongoDB (Dec 10 2026):
   GET /api/app/events (the list, the default event with and without a pass, the cache headers),
   GET /api/app/events/:eventKey (only that event's sessions, the same tickets GET /api/tickets/types
   gives, nothing while pricing is "to be announced"), and GET /api/auth/me (a 2027 pass lists its
   ticket type's inclusions, a 2026 pass the 2026 list).
   Starts a local mongod in a temp folder and stops it after; skipped when the binary isn't there
   (TTFC_TEST_MONGOD, else ~/.cache/mongodb-binaries/mongod-arm64-darwin-8.2.6). Nothing leaves the
   machine: Sanity is a made-up answer, everything else is blocked. Fictional people, example.com. */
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

const OLD = "ttfc-2026-main";
const VAN = "ttfc-2027-vancouver-briefing";
const MTL = "ttfc-2027-montreal-briefing";
const TOR = "ttfc-2027-toronto-main";
const year = new Date().getFullYear();
// Dates relative to today, so the test reads the same whenever it runs.
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const EVENTS = [
  { _id: "event-old", eventKey: OLD, name: "The Tech Festival Canada 2026", city: "Toronto", type: "main-event", year: year - 1, startDate: day(-400), endDate: day(-399), venueName: "The Westin Harbour Castle" },
  { _id: "event-van", eventKey: VAN, name: "The City Briefing - Vancouver", city: "Vancouver", type: "briefing", year, startDate: day(60), endDate: day(60), venueName: "JW Marriott Parq", venueAddress: "39 Smithe St" },
  { _id: "event-mtl", eventKey: MTL, name: "The City Briefing - Montreal", city: "Montreal", type: "briefing", year, startDate: day(90), endDate: day(90) },
  { _id: "event-tor", eventKey: TOR, name: "TTFC - The Flagship Event", city: "Toronto", type: "main-event", year: year + 1, startDate: day(300), endDate: day(301) },
  { _id: "shell", name: null },
];
const session = (id, d, time, title) => ({ _id: id, sessionId: id, day: d, time, endTime: "23:00", title, speakers: [] });
const CONTENT = {
  "event-old": { sessions: [session("o1", 1, "09:00", "Toronto opening"), session("o2", 2, "09:00", "Toronto day two")], speakers: [{ _id: "sp1", name: "Ana Lee" }], partners: [{ _id: "p1", name: "acme" }] },
  "event-van": { sessions: [session("v1", 1, "09:00", "Vancouver opening")], speakers: [], partners: [] },
  "event-mtl": { sessions: [session("m1", 1, "09:00", "Montreal opening")], speakers: [], partners: [] },
};
let sanityDown = false;

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, opts) => {
  const url = String(input?.url || input);
  if (/^http:\/\/127\.0\.0\.1/.test(url)) return realFetch(input, opts);
  if (url.includes(".apicdn.sanity.io/")) {
    if (sanityDown) throw new Error("Sanity is down");
    const u = new URL(url);
    const id = u.searchParams.get("$eventId");
    const q = u.searchParams.get("query") || "";
    const result = id ? CONTENT[JSON.parse(id)] || { sessions: [], speakers: [], partners: [] } : q.includes('_type == "event"') ? EVENTS : [];
    return new Response(JSON.stringify({ result }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url.includes(".sanity.io/")) return new Response(JSON.stringify({ result: [] }), { status: 200, headers: { "content-type": "application/json" } });
  throw new Error(`blocked in the test: ${url}`);
};

const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const portOpen = (port) => new Promise((ok) => { const c = net.connect(port, "127.0.0.1", () => { c.end(); ok(true); }); c.on("error", () => ok(false)); });

let mongod = null, dbDir = "", server = null, base = "", mongoose, jwt;
const M = {}, U = {};

before(async () => {
  if (!HAVE) return;
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "ttfc-app-feed-"));
  const port = await freePort();
  mongod = spawn(BIN, ["--dbpath", dbDir, "--port", String(port), "--bind_ip", "127.0.0.1", "--quiet"], { stdio: "ignore" });
  ({ default: mongoose } = await import("mongoose"));
  for (let i = 0; i < 120 && !(await portOpen(port)); i++) await pause(250);
  await mongoose.connect(`mongodb://127.0.0.1:${port}/ttfc_app_feed_test`);
  ({ default: jwt } = await import("jsonwebtoken"));
  const imp = async (p) => (await import(p)).default;
  M.User = await imp("../models/User.js");
  M.Attendee = await imp("../models/Attendee.js");
  M.TicketType = await imp("../models/TicketType.js");
  M.EventConfig = await imp("../models/EventConfig.js");
  const { publicCache } = await import("../middleware/publicCache.js");

  const { default: express } = await import("express");
  const app = express();
  app.use(express.json());
  app.use("/api/auth", await imp("../routes/auth.js"));
  app.use("/api/tickets", await imp("../routes/ticketsQuote.js"));
  app.use("/api/app", publicCache({ "/events": 60 }), await imp("../routes/appEventFeed.js"));   // as server.js mounts it
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;

  await M.EventConfig.create([
    { eventKey: OLD, name: "TTFC 2026", settings: { pricingAnnounced: true } },
    { eventKey: VAN, name: "Vancouver Briefing", settings: { pricingAnnounced: true } },
    { eventKey: MTL, name: "Montreal Briefing" },                                   // pricing to be announced
    { eventKey: TOR, name: "Toronto Main Event", settings: { pricingAnnounced: true } },
  ]);
  await M.TicketType.create([
    { eventKey: VAN, name: "Early Bird", slug: "early-bird", priceCents: 49900, priceAfterCents: 99900, capacity: 100, inclusions: ["All Briefing sessions", "Networking lunch"], sortOrder: 1 },
    { eventKey: VAN, name: "Retired", slug: "retired", priceCents: 1000, active: false },
    { eventKey: VAN, name: "Later", slug: "later", priceCents: 99900, salesStart: new Date(Date.now() + 30 * 86400000) },
    { eventKey: MTL, name: "Secret", slug: "secret", priceCents: 12300, inclusions: ["Not announced"] },
    { eventKey: "multi-event", name: "City + Toronto", slug: "pass-city-toronto", priceCents: 150000, covers: [VAN, TOR], inclusions: ["Vancouver Briefing", "Toronto Main Event"], sortOrder: 5 },
  ]);
  const person = async (key, tickets) => {
    U[key] = await M.User.create({ name: `${key} Example`, email: `${key}@example.com`, tickets, appOnboarded: true });
    for (const t of tickets) await M.Attendee.create({ name: `${key} Example`, email: `${key}@example.com`, ticketId: t.ticketId, ticketType: t.type, eventKey: t.eventKey, claimedBy: U[key]._id });
  };
  await person("nopass", []);
  await person("old", [{ ticketId: "OLD000000001", type: "power" }]);
  await person("tor", [{ ticketId: "TOR000000001", type: "pass-city-toronto", eventKey: TOR }]);
  await person("both", [{ ticketId: "BTH000000001", type: "apex", eventKey: OLD }, { ticketId: "BTH000000002", type: "early-bird", eventKey: VAN }, { ticketId: "BTH000000003", type: "pass-city-toronto", eventKey: TOR }]);
  (await import("../services/rightsStore.js")).clearPassIndex();
});

after(async () => {
  server?.close();
  if (mongoose) await mongoose.disconnect().catch(() => {});
  if (mongod) { mongod.kill("SIGTERM"); await new Promise((r) => mongod.once("exit", r)); }
  if (dbDir) fs.rmSync(dbDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const tokenFor = (u) => jwt.sign({ id: String(u._id) }, process.env.JWT_SECRET, { expiresIn: "1h" });
async function get(url, { as, auth } = {}) {
  const r = await realFetch(base + url, { headers: as ? { authorization: `Bearer ${tokenFor(as)}` } : auth ? { authorization: auth } : {} });
  let json = null;
  try { json = await r.json(); } catch { /* empty */ }
  return { status: r.status, body: json, cache: r.headers.get("cache-control") };
}

test("GET /api/app/events: the real events soonest first, the next upcoming one as the default, publicly cacheable", { skip }, async () => {
  const r = await get("/api/app/events");
  assert.equal(r.status, 200);
  assert.equal(r.cache, "public, max-age=60, stale-while-revalidate=120");
  assert.deepEqual(r.body.events.map((e) => e.eventKey), [OLD, VAN, MTL, TOR]);
  assert.equal(r.body.defaultEventKey, VAN);
  const by = Object.fromEntries(r.body.events.map((e) => [e.eventKey, e]));
  assert.deepEqual([by[OLD].status, by[VAN].status, by[VAN].timezone, by[VAN].venue.name], ["past", "upcoming", "America/Vancouver", "JW Marriott Parq"]);
  // Tickets on sale: announced, not over, something on sale today.
  assert.deepEqual([by[OLD].ticketsOnSale, by[VAN].ticketsOnSale, by[MTL].ticketsOnSale, by[TOR].ticketsOnSale], [false, true, false, true]);
  assert.deepEqual([by[MTL].pricingAnnounced, by[VAN].pricingAnnounced], [false, true]);
});

test("GET /api/app/events with a token: the person's own next event; a 2026 pass or no pass changes nothing; never a 401", { skip }, async () => {
  const tor = await get("/api/app/events", { as: U.tor });
  assert.equal(tor.body.defaultEventKey, TOR);
  assert.equal(tor.cache, "private, no-store");
  assert.equal((await get("/api/app/events", { as: U.both })).body.defaultEventKey, VAN);   // the sooner of their two
  assert.equal((await get("/api/app/events", { as: U.old })).body.defaultEventKey, VAN);
  assert.equal((await get("/api/app/events", { as: U.nopass })).body.defaultEventKey, VAN);
  const bad = await get("/api/app/events", { auth: "Bearer not-a-token" });
  assert.deepEqual([bad.status, bad.body.defaultEventKey, bad.cache], [200, VAN, "private, no-store"]);
});

test("GET /api/app/events/:eventKey: only that event's sessions with its own dates, and the website's tickets", { skip }, async () => {
  const van = await get(`/api/app/events/${VAN}`);
  assert.equal(van.status, 200);
  assert.equal(van.cache, "public, max-age=60, stale-while-revalidate=120");
  assert.deepEqual(van.body.sessions.map((s) => s.title), ["Vancouver opening"]);
  assert.equal(van.body.sessions[0].date, day(60));
  assert.equal(van.body.days.length, 1);
  assert.equal(van.body.event.label, `Vancouver · Briefing ${year}`);

  const old = await get(`/api/app/events/${OLD}`);
  assert.deepEqual(old.body.sessions.map((s) => s.title), ["Toronto opening", "Toronto day two"]);
  assert.deepEqual(old.body.days.map((d) => d.date), [day(-400), day(-399)]);
  assert.deepEqual([old.body.speakers.length, old.body.partners.length], [1, 1]);

  // The same list the website's ticket page gets.
  const site = await get(`/api/tickets/types?eventKey=${VAN}`);
  assert.deepEqual(van.body.tickets, site.body);
  assert.deepEqual(van.body.tickets.types.map((t) => t.slug), ["early-bird", "pass-city-toronto"]);   // not the retired one, not the one not on sale yet
  const eb = van.body.tickets.types[0];
  assert.deepEqual([eb.name, eb.priceCents, eb.priceAfterCents, eb.limited, eb.inclusions], ["Early Bird", 49900, 99900, true, ["All Briefing sessions", "Networking lunch"]]);
  assert.equal("capacity" in eb, false);

  // Pricing still to be announced: no names, no prices.
  const mtl = await get(`/api/app/events/${MTL}`);
  assert.deepEqual(mtl.body.tickets, { announced: false, types: [] });
  assert.equal(JSON.stringify(mtl.body).includes("Secret"), false);

  assert.equal((await get("/api/app/events/ttfc-2031-nowhere")).status, 404);
  assert.equal((await get("/api/app/events/Bad%20Key!")).status, 404);
});

test("a Sanity outage keeps answering from the copy in hand (the expiry and refresh are in test/app-event-feed.test.js)", { skip }, async () => {
  sanityDown = true;
  try {
    assert.equal((await get("/api/app/events")).body.events.length, 4);
    assert.equal((await get(`/api/app/events/${VAN}`)).body.sessions.length, 1);
  } finally { sanityDown = false; }
});

test("GET /api/auth/me: a 2027 pass lists its ticket type's inclusions, a 2026 pass the 2026 list", { skip }, async () => {
  const me = await get("/api/auth/me", { as: U.both });
  assert.equal(me.status, 200);
  const by = Object.fromEntries(me.body.tickets.map((t) => [t.ticketId, t]));
  assert.ok(by.BTH000000001.inclusions.includes("2× Luncheons"));
  assert.ok(by.BTH000000001.inclusions.includes("2× Pre-Matched Business Meetings"));
  assert.deepEqual(by.BTH000000002.inclusions, ["All Briefing sessions", "Networking lunch"]);
  assert.deepEqual(by.BTH000000003.inclusions, ["Vancouver Briefing", "Toronto Main Event"]);
  const old = await get("/api/auth/me", { as: U.old });
  assert.ok(old.body.tickets[0].inclusions.includes("1× Awards Night"));
});
