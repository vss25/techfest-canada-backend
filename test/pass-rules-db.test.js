/* Pass access rules, Dec 10 2026 (the owner's decisions), through the real routes against a throwaway MongoDB:
   every kind of account (no pass, a pass not linked yet, view, full with event reach, full with all reach, a 2026
   pass, staff-issued and complimentary passes as an event's ticket type, a colleague on a multi-ticket order before
   and after linking, a refunded order, a partial refund, speaker / exhibitor / staff) against every action (see the
   directory, start a message, reply, send a request, share contact details, write across events).
   Starts a local mongod in a temp folder and stops it after; skipped when the binary isn't there (TTFC_TEST_MONGOD,
   else ~/.cache/mongodb-binaries/mongod-arm64-darwin-8.2.6). Nothing leaves the machine: fetch is stubbed (emails
   fail quietly), Stripe is never called (no key is set; a made-up one only signs the test's own webhook payloads,
   locally; the refund's session lookup is replaced). Fictional people, example.com. */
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
delete process.env.STRIPE_SECRET_KEY;   // no key: nothing here can reach Stripe
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_only";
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

const TOR = "ttfc-2027-toronto-main";      // open to "all-events"
const VAN = "ttfc-2027-vancouver-briefing"; // its own attendees only
const OLD = "ttfc-2026-main";

let mongod = null;
let dbDir = "";
let server = null;
let base = "";
let mongoose;
let jwt;
let stripe;
let clearPassIndex;
let fulfilOrder;
let autoLinkPasses;
let setRefundSessionLookup;
const M = {};
const U = {};
const T = {};

const onApp = { appOnboarded: true, lastActiveAt: new Date("2026-12-01T12:00:00Z") };
let seq = 0;
const tid = (p) => `${p}${String(++seq).padStart(12 - p.length, "0")}`;
/** An account, optionally holding (claimed) passes: [[slug, eventKey]]. */
async function person(key, name, extra = {}, passes = []) {
  const email = extra.email || `${key}@example.com`;
  const tickets = passes.map(([type, eventKey]) => ({ ticketId: tid("p"), type, eventKey, purchaseDate: new Date("2026-12-01") }));
  const u = await M.User.create({ name, email, tickets, ...onApp, ...extra });
  for (const t of tickets) await M.Attendee.create({ name, email, ticketId: t.ticketId, ticketType: t.type, eventKey: t.eventKey, claimedBy: u._id });
  U[key] = u;
  return u;
}

before(async () => {
  if (!HAVE) return;
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "ttfc-pass-rules-"));
  const port = await freePort();
  mongod = spawn(BIN, ["--dbpath", dbDir, "--port", String(port), "--bind_ip", "127.0.0.1", "--quiet"], { stdio: "ignore" });
  ({ default: mongoose } = await import("mongoose"));
  for (let i = 0; i < 120 && !(await portOpen(port)); i++) await pause(250);
  await mongoose.connect(`mongodb://127.0.0.1:${port}/ttfc_pass_rules_test`);
  ({ default: jwt } = await import("jsonwebtoken"));
  const { default: Stripe } = await import("stripe");
  stripe = new Stripe("sk_test_signs_local_payloads_only");
  const imp = async (p) => (await import(p)).default;
  M.User = await imp("../models/User.js");
  M.Attendee = await imp("../models/Attendee.js");
  M.TicketType = await imp("../models/TicketType.js");
  M.EventConfig = await imp("../models/EventConfig.js");
  M.Order = await imp("../models/Order.js");
  Object.assign(M, await import("../models/Admin.js"), await import("../models/Social.js"));
  ({ clearPassIndex } = await import("../services/rightsStore.js"));
  ({ fulfilOrder } = await import("../services/orderFulfilment.js"));
  ({ autoLinkPasses } = await import("../services/passAutoLink.js"));
  const { setDeskClock } = await import("../services/checkinDeskLog.js");
  setDeskClock?.(() => new Date("2026-10-26T14:00:00Z"));

  const { default: express } = await import("express");
  const app = express();
  // The webhook route makes its Stripe client when it loads: a made-up key for that moment only (as in
  // test/purchase-alert-db.test.js), taken away again so nothing else here can reach Stripe.
  process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
  const webhookRoute = await imp("../routes/webhook.js");
  delete process.env.STRIPE_SECRET_KEY;
  app.use("/api/webhook", express.raw({ type: "application/json" }), webhookRoute);
  // After the webhook route set its own: the test's lookup, so Stripe is never asked.
  ({ setRefundSessionLookup } = await import("../services/refunds.js"));
  setRefundSessionLookup(async () => null);
  app.use(express.json());
  app.use("/api/social", await imp("../routes/social.js"));
  app.use("/api/auth", await imp("../routes/ticketAuth.js"));
  app.use("/api/checkin", await imp("../routes/checkin.js"));
  app.use("/api/admin/ticket-types", await imp("../routes/adminTicketTypes.js"));
  app.use("/api/console/issued-passes", await imp("../routes/issuedPasses.js"));
  app.use("/api/console", await imp("../routes/console.js"));
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;

  await M.EventConfig.create([
    { eventKey: OLD, name: "TTFC 2026", attendeeVisibility: { mode: "profiles", audience: "own-event" } },
    { eventKey: TOR, name: "TTFC 2027 Toronto", attendeeVisibility: { mode: "profiles", audience: "all-events" } },
    { eventKey: VAN, name: "Vancouver Briefing 2027", attendeeVisibility: { mode: "profiles", audience: "own-event" } },
  ]);
  const types = await M.TicketType.create([
    { eventKey: TOR, name: "Influence Pass", slug: "influence-pass", priceCents: 50000, appAccess: "view", inclusions: ["All sessions"] },
    { eventKey: TOR, name: "Power Pass", slug: "power-pass", priceCents: 90000, appAccess: "full", inclusions: ["All sessions", "Gala dinner"] },
    { eventKey: TOR, name: "Apex Pass", slug: "apex-pass", priceCents: 150000, appAccess: "full", appReach: "all", inclusions: ["Everything"] },
    { eventKey: VAN, name: "Briefing Pass", slug: "briefing-pass", priceCents: 30000, appAccess: "full" },
    { eventKey: VAN, name: "Flex Pass", slug: "flex-pass", priceCents: 30000, appAccess: "full" },
    { eventKey: VAN, name: "Summit Pass", slug: "summit-pass", priceCents: 60000, appAccess: "full", appReach: "all" },
  ]);
  for (const t of types) T[`${t.eventKey}|${t.slug}`] = t;

  await person("mia", "Mia Manager", { role: "admin", staffRole: "management" });
  await person("sam", "Sam Staff", { role: "admin", staffRole: "staff" });
  // The people being written to.
  await person("tTor", "Tara Toronto", {}, [["power-pass", TOR]]);
  await person("tTor2", "Tess Toronto", {}, [["power-pass", TOR]]);
  await person("tVan", "Vik Vancouver", {}, [["briefing-pass", VAN]]);
  await person("tVan2", "Val Vancouver", {}, [["summit-pass", VAN]]);   // may write to any event
  await person("tVan3", "Vera Vancouver", {}, [["summit-pass", VAN]]);   // may write to any event
  await person("tNone", "Nia Nopass");
  await person("tSpeaker", "Sol Speaker", { types: ["speaker"] });
  // The senders.
  await person("none", "Ned Nopass");
  await person("view", "Vee Viewonly", {}, [["influence-pass", TOR]]);
  await person("full", "Finn Full", {}, [["power-pass", TOR]]);
  await person("apex", "Ava Apex", {}, [["apex-pass", TOR]]);
  await person("old", "Olga Old", { tickets: [{ ticketId: tid("o"), type: "apex", purchaseDate: new Date("2026-09-01") }] });
  await person("speaker", "Sia Speaker", { types: ["speaker"] });
  await person("exhibitor", "Eli Exhibitor", { types: ["exhibitor"] });
  // Passes bought but not linked yet: an account with the pass's email.
  await person("unlinked", "Una Unlinked");
  await M.Attendee.create({ name: "Una Unlinked", email: "unlinked@example.com", ticketId: tid("u"), ticketType: "power-pass", eventKey: TOR });
  await person("unlinkedView", "Uma Unlinkedview");
  await M.Attendee.create({ name: "Uma Unlinkedview", email: "unlinkedview@example.com", ticketId: tid("u"), ticketType: "influence-pass", eventKey: TOR });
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
  let json = null;
  try { json = await r.json(); } catch { /* empty */ }
  return { status: r.status, body: json };
}
const me = async (u) => (await call("GET", "/api/social/me", { as: u })).body;
const message = (from, to) => call("POST", `/api/social/messages/${to._id}`, { as: from, body: { body: "Hello from the test" } });
const request = (from, to) => call("POST", "/api/social/connections/request", { as: from, body: { toUserId: String(to._id) } });
const directory = async (u, eventKey) => (await call("GET", `/api/social/attendees?eventKey=${eventKey}`, { as: u })).body;
const names = (list) => (Array.isArray(list) ? list.map((p) => p.name) : []);
/** A Stripe webhook delivery, signed like Stripe signs it. */
async function webhook(event, { signed = true } = {}) {
  const payload = JSON.stringify(event);
  const sig = signed ? stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET }) : "t=1,v1=bad";
  const r = await realFetch(`${base}/api/webhook/stripe`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": sig }, body: payload });
  return { status: r.status };
}
const refundEvent = (pi, amount, refunded) => ({
  id: `evt_${pi}_${refunded}`, object: "event", type: "charge.refunded", created: 1797000000,
  data: { object: { id: `ch_${pi}`, object: "charge", payment_intent: pi, amount, amount_refunded: refunded, refunded: refunded >= amount, currency: "cad" } },
});
const levelOf = async (u) => { const m = await me(u); return { passAccess: m.passAccess, hasPass: m.hasPass, passReach: m.passReach, share: m.rights.shareContact, msg: m.rights.sendMessages, req: m.rights.sendRequests }; };

test("no pass: a sneak peek. They see what a view-only pass sees and can't message, ask to connect or share", { skip }, async () => {
  assert.deepEqual(await levelOf(U.none), { passAccess: "view", hasPass: false, passReach: null, share: false, msg: false, req: false });
  const m = await message(U.none, U.tTor);
  assert.equal(m.status, 403);
  assert.match(m.body.error, /don't have a pass yet/);
  const r = await request(U.none, U.tTor);
  assert.equal(r.status, 403);
  assert.match(r.body.error, /don't have a pass yet/);
  const scan = await call("POST", "/api/social/connections/by-pass", { as: U.none, body: { ticketId: U.tTor.tickets[0].ticketId } });
  assert.equal(scan.status, 403);
  assert.equal(scan.body.code, "share_off");
  assert.match(scan.body.error, /don't have a pass yet/);
  // The directory: an event open to all events (as a view-only pass for another event sees it), the 2026 list as
  // before, and never an event that shows its list to its own attendees only.
  assert.ok(names(await directory(U.none, TOR)).includes("Tara Toronto"), "a sneak peek at an event open to all events");
  assert.deepEqual(await directory(U.none, VAN), [], "not an own-attendees-only event");
  assert.ok(Array.isArray(await directory(U.none, OLD)));
  // The same as a 2026 pass holder (view-only) sees.
  assert.ok(names(await directory(U.old, TOR)).includes("Tara Toronto"));
  assert.deepEqual(await directory(U.old, VAN), []);
  // They can still be written to, and still can't answer (a view-only pass can't either).
  assert.equal((await message(U.apex, U.none)).status, 201);
  assert.equal((await message(U.none, U.apex)).status, 403);
});

test("a view-only pass and a 2026 pass: look, receive, never start, reply, ask or share; the refusal names no pass", { skip }, async () => {
  for (const who of ["view", "old"]) {
    const u = U[who];
    assert.deepEqual(await levelOf(u), { passAccess: "view", hasPass: true, passReach: null, share: false, msg: false, req: false }, who);
    const m = await message(u, U.tTor);
    assert.equal(m.status, 403, who);
    assert.match(m.body.error, /^Your pass lets you see who's attending/, who);
    assert.doesNotMatch(m.body.error, /Apex/, who);
    assert.equal((await request(u, U.tTor)).status, 403, who);
    // Someone writes to them: it arrives, and they still can't reply (unchanged since Dec 6 2026).
    assert.equal((await message(U.apex, u)).status, 201, who);
    assert.equal((await message(u, U.apex)).status, 403, who);
    // They can accept a request sent to them.
    const asked = await request(U.apex, u);
    assert.equal(asked.status, 201, who);
    const accepted = await call("POST", `/api/social/connections/${asked.body.id}/respond`, { as: u, body: { accept: true } });
    assert.equal(accepted.body.status, "accepted", who);
    const share = await call("PUT", `/api/social/users/${U.apex._id}/share`, { as: u, body: { share: [] } });
    assert.equal(share.status, 403, who);
  }
  assert.ok(names(await directory(U.view, TOR)).includes("Tara Toronto"), "their own event's list");
});

test("a full pass with event reach: its own event, people who aren't attendee-only, connections and replies; not other events", { skip }, async () => {
  assert.deepEqual(await levelOf(U.full), { passAccess: "full", hasPass: true, passReach: "event", share: true, msg: true, req: true });
  assert.equal((await message(U.full, U.tTor)).status, 201, "the same event");
  assert.equal((await request(U.full, U.tTor)).status, 201, "the same event");
  assert.equal((await message(U.full, U.view)).status, 201, "a view-only pass for the same event");
  assert.equal((await message(U.full, U.tSpeaker)).status, 201, "a speaker, whatever the event");
  assert.equal((await message(U.full, U.sam)).status, 201, "staff");
  assert.equal((await request(U.full, U.tSpeaker)).status, 201);
  for (const [target, why] of [[U.tVan, "another event"], [U.tNone, "no pass"], [U.old, "a 2026 pass"]]) {
    const m = await message(U.full, target);
    assert.equal(m.status, 403, why);
    assert.equal(m.body.code, "out_of_reach", why);
    assert.match(m.body.error, /same event/, why);
    const r = await request(U.full, target);
    assert.equal(r.status, 403, why);
    assert.equal(r.body.code, "out_of_reach", why);
  }
  assert.equal(await M.SocialMessage.countDocuments({ fromUserId: U.full._id, toUserId: U.tVan._id }), 0, "nothing was saved");
  // Someone at another event writes first: replying works, and so does asking them to connect.
  assert.equal((await message(U.tVan2, U.full)).status, 201);
  assert.equal((await message(U.full, U.tVan2)).status, 201, "a reply");
  assert.equal((await request(U.full, U.tVan2)).status, 201, "they wrote first");
  // An accepted connection (they asked, the full pass accepted): then messages work.
  const asked = await request(U.tVan3, U.full);
  assert.equal(asked.status, 201);
  assert.equal((await message(U.full, U.tVan3)).status, 403, "a pending request isn't a connection");
  await call("POST", `/api/social/connections/${asked.body.id}/respond`, { as: U.full, body: { accept: true } });
  assert.equal((await message(U.full, U.tVan3)).status, 201, "connected");
  // The directory still follows the event's own rule.
  assert.deepEqual(await directory(U.full, VAN), []);
});

test("a full pass with all reach, and speakers, exhibitors and staff: anyone at any event", { skip }, async () => {
  assert.deepEqual(await levelOf(U.apex), { passAccess: "full", hasPass: true, passReach: "all", share: true, msg: true, req: true });
  for (const who of ["apex", "speaker", "exhibitor", "sam"]) {
    for (const target of [U.tVan, U.tNone, U.tTor2]) {
      assert.equal((await message(U[who], target)).status, 201, `${who} → ${target.name}`);
    }
    assert.equal((await request(U[who], U.tVan)).status, 201, `${who} asks someone at another event`);
  }
  for (const who of ["speaker", "exhibitor", "sam"]) {
    const l = await levelOf(U[who]);
    assert.equal(l.passAccess, null, `${who}: passes decide nothing`);
    assert.equal(l.passReach, null, who);
    assert.equal(l.share, true, who);
  }
});

test("a pass not linked yet counts for the account with its email: full stays full, view stays a pass", { skip }, async () => {
  assert.deepEqual(await levelOf(U.unlinked), { passAccess: "full", hasPass: true, passReach: "event", share: true, msg: true, req: true });
  assert.equal((await message(U.unlinked, U.tTor)).status, 201);
  assert.equal((await message(U.unlinked, U.tVan)).status, 403, "its event only");
  assert.equal((await message(U.full, U.unlinked)).status, 201, "and others at the event reach them");
  const v = await levelOf(U.unlinkedView);
  assert.equal(v.passAccess, "view");
  assert.equal(v.hasPass, true, "an unclaimed view-only pass is a pass");
  assert.match((await message(U.unlinkedView, U.tTor)).body.error, /^Your pass /, "the pass's sentence, not the no-pass one");
});

test("ticket types: appReach is saved by management next to appAccess, audited, and read at once", { skip }, async () => {
  const flex = T[`${VAN}|flex-pass`];
  await person("flex", "Fay Flex", {}, [["flex-pass", VAN]]);
  clearPassIndex();
  assert.equal((await levelOf(U.flex)).passReach, "event", "the default");
  assert.equal((await message(U.flex, U.tTor)).status, 403);
  assert.equal((await call("PATCH", `/api/admin/ticket-types/${flex._id}`, { as: U.sam, body: { appReach: "all" } })).status, 403, "staff can't");
  assert.equal((await call("PATCH", `/api/admin/ticket-types/${flex._id}`, { as: U.mia, body: { appReach: "everyone" } })).status, 400);
  const saved = await call("PATCH", `/api/admin/ticket-types/${flex._id}`, { as: U.mia, body: { appReach: "all" } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.ticketType.appReach, "all");
  assert.equal((await levelOf(U.flex)).passReach, "all", "no wait for the cache");
  assert.equal((await message(U.flex, U.tTor)).status, 201);
  const made = await call("POST", "/api/admin/ticket-types", { as: U.mia, body: { eventKey: VAN, name: "Plain Pass", priceCents: 100 } });
  assert.equal(made.status, 201);
  assert.equal(made.body.ticketType.appReach, "event", "a new type starts at event");
  assert.equal(made.body.ticketType.appAccess, "full");
  const back = await call("PATCH", `/api/admin/ticket-types/${flex._id}`, { as: U.mia, body: { appReach: "event", appAccess: "view" } });
  assert.equal(back.body.ticketType.appAccess, "view");
  assert.equal((await levelOf(U.flex)).passAccess, "view");
});

test("Issue passes: a pass as an event's ticket type follows that type; a 2026 tier is as before", { skip }, async () => {
  await person("iView", "Ivy Issuedview");
  await person("iFull", "Ian Issuedfull");
  await person("iOld", "Ida Issuedold");
  const mk = (body) => call("POST", "/api/console/issued-passes", { as: U.mia, body });
  assert.equal((await mk({ name: "Ivy Issuedview", email: "iview@example.com", eventKey: TOR })).status, 400, "needs a ticket type");
  const bad = await mk({ name: "Ivy Issuedview", email: "iview@example.com", eventKey: TOR, ticketType: "briefing-pass" });
  assert.equal(bad.status, 400, "another event's type");
  assert.match(bad.body.error, /ticket types/);
  assert.equal((await mk({ name: "Ivy Issuedview", email: "iview@example.com", eventKey: "ttfc-2027-nowhere", ticketType: "power-pass" })).status, 400, "an unknown event");

  const v = await mk({ name: "Ivy Issuedview", email: "iview@example.com", eventKey: TOR, ticketType: "influence-pass" });
  assert.equal(v.status, 201);
  assert.equal(v.body.row.eventKey, TOR);
  assert.equal(v.body.row.ticketType, "influence-pass");
  assert.equal(v.body.row.tierLabel, "Influence Pass");
  const f = await mk({ name: "Ian Issuedfull", email: "ifull@example.com", eventKey: TOR, ticketType: "power-pass" });
  assert.equal(f.status, 201);
  const o = await mk({ name: "Ida Issuedold", email: "iold@example.com", tier: "apex" });
  assert.equal(o.status, 201);
  assert.equal(o.body.row.eventKey, OLD);
  assert.equal(o.body.row.tier, "apex");

  const stored = await M.Attendee.findOne({ ticketId: f.body.row.ticketId }).lean();
  assert.equal(stored.eventKey, TOR);
  assert.equal(stored.ticketType, "power-pass");
  assert.equal(stored.promoCode, "ISSUED");
  assert.equal(stored.issuedPass.typeName, "Power Pass");
  assert.deepEqual(stored.issuedPass.inclusions, ["All sessions", "Gala dinner"]);
  // Linked to the account with that email and name at once, with its event.
  const linked = (await M.User.findById(U.iFull._id).lean()).tickets[0];
  assert.equal(linked.eventKey, TOR);
  assert.equal(linked.type, "power-pass");
  const storedOld = await M.Attendee.findOne({ ticketId: o.body.row.ticketId }).lean();
  assert.equal(storedOld.ticketType, "apex");
  assert.equal(storedOld.eventKey, OLD, "2026 exactly as before");

  assert.equal((await levelOf(U.iView)).passAccess, "view", "issued as a view type");
  assert.equal((await message(U.iView, U.tTor)).status, 403);
  assert.deepEqual(await levelOf(U.iFull), { passAccess: "full", hasPass: true, passReach: "event", share: true, msg: true, req: true });
  assert.equal((await message(U.iFull, U.tTor)).status, 201);
  assert.equal((await message(U.iFull, U.tVan)).status, 403, "its type's reach");
  assert.equal((await levelOf(U.iOld)).passAccess, "view", "a 2026 Apex given by staff is still view-only");

  // The list for one event, the preview (with a warning) and the send (held back: the email is TTFC 2026's).
  const list = await call("GET", `/api/console/issued-passes?event=${TOR}`, { as: U.mia });
  assert.deepEqual(list.body.rows.map((r) => r.name).sort(), ["Ian Issuedfull", "Ivy Issuedview"]);
  const preview = await call("GET", `/api/console/issued-passes/${f.body.row.id}/preview`, { as: U.mia });
  assert.equal(preview.status, 200);
  assert.match(preview.body.subject, /Power Pass for TTFC 2027 Toronto/);
  assert.deepEqual(preview.body.includes, ["All sessions", "Gala dinner"]);
  assert.ok(preview.body.warning);
  const send = await call("POST", `/api/console/issued-passes/${f.body.row.id}/send`, { as: U.mia, body: {} });
  assert.equal(send.status, 409);
  assert.equal(send.body.code, "event_email_not_ready");

  // Management changes the type, and turns a 2026 pass into an event's: the account follows at once.
  const up = await call("PATCH", `/api/console/issued-passes/${v.body.row.id}`, { as: U.mia, body: { ticketType: "apex-pass" } });
  assert.equal(up.status, 200);
  assert.equal(up.body.row.tierLabel, "Apex Pass");
  assert.equal((await levelOf(U.iView)).passReach, "all");
  assert.equal((await call("PATCH", `/api/console/issued-passes/${v.body.row.id}`, { as: U.mia, body: { tier: "connect" } })).status, 400, "no 2026 tier on an event's pass");
  assert.equal((await call("PATCH", `/api/console/issued-passes/${o.body.row.id}`, { as: U.mia, body: { ticketType: "power-pass" } })).status, 400, "needs the event");
  const conv = await call("PATCH", `/api/console/issued-passes/${o.body.row.id}`, { as: U.mia, body: { eventKey: TOR, ticketType: "power-pass" } });
  assert.equal(conv.status, 200);
  assert.equal(conv.body.row.eventKey, TOR);
  assert.equal((await levelOf(U.iOld)).passAccess, "full");
  assert.equal((await M.User.findById(U.iOld._id).lean()).tickets[0].eventKey, TOR);
});

test("a quick free pass: for another event it is one of that event's ticket types; 2026 as before", { skip }, async () => {
  await person("comp", "Cam Comp");
  await person("compOld", "Cleo Compold");
  const mk = (body) => call("POST", "/api/console/tickets/complimentary", { as: U.mia, body });
  assert.equal((await mk({ name: "Cam Comp", email: "comp@example.com", tier: "apex", eventKey: TOR })).status, 400, "never a 2026 pass for another event");
  assert.equal((await mk({ name: "Cam Comp", email: "comp@example.com", eventKey: TOR, ticketType: "briefing-pass" })).status, 400);
  const c = await mk({ name: "Cam Comp", email: "comp@example.com", eventKey: TOR, ticketType: "apex-pass" });
  assert.equal(c.status, 201);
  assert.equal(c.body.eventKey, TOR);
  assert.equal(c.body.ticketType, "apex-pass");
  assert.equal(c.body.appAccess, "full");
  assert.equal(c.body.appReach, "all");
  const stored = await M.Attendee.findOne({ ticketId: c.body.ticketId }).lean();
  assert.equal(stored.promoCode, "COMP");
  assert.equal(stored.eventKey, TOR);
  assert.deepEqual(await levelOf(U.comp), { passAccess: "full", hasPass: true, passReach: "all", share: true, msg: true, req: true });
  assert.equal((await message(U.comp, U.tVan)).status, 201);
  const o = await mk({ name: "Cleo Compold", email: "compold@example.com", tier: "apex" });
  assert.equal(o.status, 201);
  assert.equal((await M.Attendee.findOne({ ticketId: o.body.ticketId }).lean()).eventKey, OLD);
  assert.equal((await levelOf(U.compOld)).passAccess, "view", "a 2026 complimentary pass is still view-only");
  assert.equal((await mk({ name: "Cam Comp", email: "comp@example.com", eventKey: TOR, ticketType: "apex-pass" }).then((r) => r.status)), 201);
  assert.equal((await call("POST", "/api/console/tickets/complimentary", { as: U.sam, body: { name: "Cam Comp", email: "comp@example.com", tier: "apex" } })).status, 403);
});

/** A paid multi-ticket order for Toronto Power Passes, fulfilled as the webhook does. */
async function paidOrder(booker, people, pi) {
  const type = T[`${TOR}|power-pass`];
  const order = await M.Order.create({
    booker: { name: booker.name, email: booker.email, userId: booker._id }, eventKey: TOR,
    items: [{ ticketTypeId: type._id, name: type.name, slug: type.slug, unitPriceCents: type.priceCents, quantity: people.length }],
    attendees: people.map((p) => ({ firstName: p.name.split(" ")[0], lastName: p.name.split(" ")[1], email: p.email, ticketTypeId: type._id })),
    amounts: { subtotalCents: type.priceCents * people.length, totalCents: type.priceCents * people.length },
    stripeSessionId: `cs_test_${pi}`, status: "pending",
  });
  const r = await fulfilOrder(order, { id: `cs_test_${pi}`, payment_intent: pi, amount_total: type.priceCents * people.length });
  assert.equal(r.fulfilled, true);
  clearPassIndex();
  return M.Order.findById(order._id);
}

test("a multi-ticket order: the colleague before and after linking, under their own email or another", { skip }, async () => {
  await person("booker", "Bo Booker");
  await person("col", "Cora Colleague");
  // Dee's account is under another email than the one on her pass.
  await person("dee", "Dee Different", { email: "dee.personal@example.com" });
  const order = await paidOrder(U.booker, [U.booker, U.col, { name: "Dee Different", email: "dee.work@example.com" }], "pi_order_one");
  assert.equal(order.status, "fulfilled");
  assert.equal(order.stripePaymentIntentId, "pi_order_one");
  assert.equal(await M.Attendee.countDocuments({ "details.orderId": String(order._id), eventKey: TOR, ticketType: "power-pass" }), 3);

  assert.equal((await levelOf(U.booker)).passAccess, "full", "the booker's own pass is theirs at once");
  // Before linking: the pass under her own email already counts.
  assert.equal((await M.User.findById(U.col._id).lean()).tickets.length, 0);
  assert.deepEqual(await levelOf(U.col), { passAccess: "full", hasPass: true, passReach: "event", share: true, msg: true, req: true });
  assert.equal((await message(U.col, U.tTor)).status, 201);
  assert.equal((await message(U.col, U.tVan)).status, 403);
  assert.ok(names(await directory(U.tTor, TOR)).some((n) => n === "Cora Colleague"), "and she is on the event's list");
  // After linking (the app's refresh does it): the same.
  const linked = await autoLinkPasses(U.col._id, { trigger: "test" });
  assert.equal(linked.length, 1);
  clearPassIndex();
  assert.equal((await M.User.findById(U.col._id).lean()).tickets[0].eventKey, TOR);
  assert.deepEqual(await levelOf(U.col), { passAccess: "full", hasPass: true, passReach: "event", share: true, msg: true, req: true });
  assert.equal((await message(U.col, U.tTor2)).status, 201);

  // Another email on the pass: nothing tells us it's hers until she links it with the ticket ID.
  assert.deepEqual(await levelOf(U.dee), { passAccess: "view", hasPass: false, passReach: null, share: false, msg: false, req: false });
  const hers = await M.Attendee.findOne({ email: "dee.work@example.com" }).lean();
  const claim = await call("POST", "/api/auth/claim-ticket", { as: U.dee, body: { lastName: "Different", ticketId: hers.ticketId } });
  assert.equal(claim.status, 200);
  clearPassIndex();
  assert.deepEqual(await levelOf(U.dee), { passAccess: "full", hasPass: true, passReach: "event", share: true, msg: true, req: true });
  assert.equal((await M.User.findById(U.dee._id).lean()).tickets[0].eventKey, TOR);
  assert.equal((await message(U.dee, U.tTor)).status, 201);
});

test("refunds: a full refund takes the order's passes away everywhere; a partial one takes nothing", { skip }, async () => {
  await person("rb", "Rob Refund");
  await person("rc", "Ria Refund");
  await person("rz", "Roz Refund", { email: "roz.personal@example.com" });
  const order = await paidOrder(U.rb, [U.rb, U.rc, { name: "Roz Refund", email: "roz.work@example.com" }], "pi_refund_me");
  await autoLinkPasses(U.rc._id, { trigger: "test" });
  clearPassIndex();
  const total = order.amounts.totalCents;
  const rcPass = await M.Attendee.findOne({ "details.orderId": String(order._id), email: U.rc.email }).lean();
  const rzPass = await M.Attendee.findOne({ "details.orderId": String(order._id), email: "roz.work@example.com" }).lean();
  assert.equal((await levelOf(U.rb)).passAccess, "full");
  assert.equal((await message(U.rb, U.tTor)).status, 201);

  // A delivery that isn't Stripe's changes nothing.
  assert.equal((await webhook(refundEvent("pi_refund_me", total, total), { signed: false })).status, 400);
  assert.equal((await M.Order.findById(order._id).lean()).status, "fulfilled");

  // Partial: noted on the order, nobody loses anything.
  assert.equal((await webhook(refundEvent("pi_refund_me", total, 30000))).status, 200);
  let o = await M.Order.findById(order._id).lean();
  assert.equal(o.status, "fulfilled");
  assert.equal(o.refundedCents, 30000);
  assert.equal(await M.Attendee.countDocuments({ "details.orderId": String(order._id), refundedAt: { $ne: null } }), 0);
  assert.equal((await levelOf(U.rb)).passAccess, "full", "a partial refund removes no access");
  assert.equal((await levelOf(U.rc)).passAccess, "full");
  assert.equal(await M.AdminAudit.countDocuments({ action: "order_refund_partial", targetId: String(order._id) }), 1);

  // A refund of something that isn't a ticket order: ignored.
  assert.equal((await webhook(refundEvent("pi_unknown_booth", 5000, 5000))).status, 200);

  // Full (the rest refunded): the order and its three passes, no wait for any cache.
  assert.equal((await webhook(refundEvent("pi_refund_me", total, total))).status, 200);
  o = await M.Order.findById(order._id).lean();
  assert.equal(o.status, "refunded");
  assert.ok(o.refundedAt);
  assert.equal(await M.Attendee.countDocuments({ "details.orderId": String(order._id), refundedAt: { $ne: null } }), 3);
  assert.ok((await M.User.findById(U.rc._id).lean()).tickets[0].refundedAt, "the copy on the account is marked too");
  assert.equal(await M.AdminAudit.countDocuments({ action: "order_refunded", targetId: String(order._id) }), 1);
  for (const who of ["rb", "rc"]) {
    assert.deepEqual(await levelOf(U[who]), { passAccess: "view", hasPass: false, passReach: null, share: false, msg: false, req: false }, who);
    const m = await message(U[who], U.tTor2);
    assert.equal(m.status, 403, who);
    assert.match(m.body.error, /don't have a pass yet/, who);
  }
  // Off the event's list, and no longer "at the same event" for others.
  const list = names(await directory(U.tTor, TOR));
  for (const n of ["Rob Refund", "Ria Refund", "Roz Refund"]) assert.ok(!list.includes(n), `${n} is off the list`);
  assert.equal((await message(U.full, U.rb)).status, 403, "a full pass's reach no longer includes them");
  const search = await call("GET", `/api/social/users?eventKey=${TOR}&q=Refund`, { as: U.tTor });
  assert.deepEqual(names(search.body), []);
  // Claim, ticket sign-in, auto-link, connect by pass and the door all refuse it.
  const claim = await call("POST", "/api/auth/claim-ticket", { as: U.rz, body: { lastName: "Refund", ticketId: rzPass.ticketId } });
  assert.equal(claim.status, 403);
  assert.equal(claim.body.code, "refunded");
  assert.equal((await M.User.findById(U.rz._id).lean()).tickets.length, 0);
  const login = await call("POST", "/api/auth/ticket-login", { body: { lastName: "Refund", ticketId: rzPass.ticketId } });
  assert.equal(login.status, 403);
  assert.equal(login.body.code, "refunded");
  const loginHeld = await call("POST", "/api/auth/ticket-login", { body: { lastName: "Refund", ticketId: rcPass.ticketId } });
  assert.equal(loginHeld.status, 403, "also a ticket already on an account");
  await M.User.updateOne({ _id: U.rz._id }, { $set: { email: "roz.work@example.com" } });
  assert.deepEqual(await autoLinkPasses(U.rz._id, { trigger: "test" }), [], "never linked");
  const scan = await call("POST", "/api/social/connections/by-pass", { as: U.apex, body: { ticketId: rcPass.ticketId } });
  assert.equal(scan.status, 404);
  assert.equal(scan.body.code, "not_found");
  for (const id of [rcPass.ticketId, rzPass.ticketId]) {
    const door = await call("POST", "/api/checkin/scan", { as: U.sam, body: { ticketId: id } });
    assert.equal(door.status, 404, "the door");
    assert.equal(door.body.status, "invalid");
    assert.equal(door.body.code, "refunded");
  }
  assert.equal(await M.Attendee.countDocuments({ "details.orderId": String(order._id), checkedIn: true }), 0);

  // Stripe delivers it again: nothing changes, nothing is audited twice.
  const firstAt = o.refundedAt;
  assert.equal((await webhook(refundEvent("pi_refund_me", total, total))).status, 200);
  assert.equal(String((await M.Order.findById(order._id).lean()).refundedAt), String(firstAt));
  assert.equal(await M.AdminAudit.countDocuments({ action: "order_refunded", targetId: String(order._id) }), 1);
  // A late payment event for the refunded order issues nothing.
  const again = await fulfilOrder(await M.Order.findById(order._id), { id: "cs_test_pi_refund_me" });
  assert.equal(again.skipped, "refunded");
  assert.equal(await M.Attendee.countDocuments({ "details.orderId": String(order._id) }), 3);
});

test("refunds: an order from before the order kept its PaymentIntent, and a single ticket on an account", { skip }, async () => {
  await person("lg", "Lou Legacy");
  const order = await paidOrder(U.lg, [U.lg], "pi_legacy_order");
  await M.Order.updateOne({ _id: order._id }, { $unset: { stripePaymentIntentId: 1 } });
  // A 2026 ticket bought signed in: on the account only, no pass record.
  await person("solo", "Sol Single", { tickets: [{ ticketId: tid("s"), type: "power", stripeSessionId: "cs_test_solo", purchaseDate: new Date("2026-09-01") }] });
  clearPassIndex();
  setRefundSessionLookup(async (pi) => (pi === "pi_legacy_order" ? { id: "cs_test_pi_legacy_order", metadata: { orderId: String(order._id) } }
    : pi === "pi_solo" ? { id: "cs_test_solo", metadata: { tier: "power" } } : null));
  assert.equal((await levelOf(U.lg)).passAccess, "full");
  assert.equal((await levelOf(U.solo)).hasPass, true);

  assert.equal((await webhook(refundEvent("pi_legacy_order", 90000, 90000))).status, 200);
  assert.equal((await M.Order.findById(order._id).lean()).status, "refunded");
  assert.equal((await levelOf(U.lg)).hasPass, false);

  assert.equal((await webhook(refundEvent("pi_solo", 11300, 11300))).status, 200);
  assert.ok((await M.User.findById(U.solo._id).lean()).tickets[0].refundedAt);
  assert.equal((await levelOf(U.solo)).hasPass, false);
  const door = await call("POST", "/api/checkin/scan", { as: U.sam, body: { ticketId: U.solo.tickets[0].ticketId } });
  assert.equal(door.status, 404);
  assert.equal(door.body.code, "refunded");
  setRefundSessionLookup(async () => null);
});

test("the pass index can't be read: nobody is downgraded (fail open)", { skip }, async () => {
  const find = M.TicketType.find;
  M.TicketType.find = () => { throw new Error("database hiccup (test)"); };
  clearPassIndex();
  try {
    const l = await levelOf(U.none);
    assert.equal(l.passAccess, null);
    assert.equal(l.hasPass, null);
    assert.equal(l.msg, true);
    assert.equal(l.share, true);
  } finally {
    M.TicketType.find = find;
    clearPassIndex();
  }
  assert.equal((await levelOf(U.none)).passAccess, "view");
});
