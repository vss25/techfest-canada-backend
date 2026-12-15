/* Scan-to-connect needs proof (Dec 10 2026, the owner: "Scan-to-connect still accepts any person's ID"), through the
   real routes against a throwaway MongoDB: POST /api/social/connections/in-person with a bare user id (what every
   installed app sends) is an ordinary connection request now (pending, nothing shared, no messaging unlocked, the
   request rules); with the scanned person's own signed code (GET /api/social/connect-code, services/connectCode.js)
   it connects at once as before; forged, expired, rotated and other people's codes, blocked, hidden and suspended
   people, view-only passes and accounts with no pass.
   Starts a local mongod in a temp folder and stops it after; skipped when the binary isn't there (TTFC_TEST_MONGOD,
   else ~/.cache/mongodb-binaries/mongod-arm64-darwin-8.2.6). Nothing leaves the machine: fetch is stubbed.
   Fictional people, example.com. */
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
delete process.env.CONNECT_CODE_SECRET;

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

let mongod = null;
let dbDir = "";
let server = null;
let base = "";
let mongoose;
let jwt;
let code;       // services/connectCode.js
let qr;         // services/connectQr.js
let PASS;       // services/passAccess.js
const M = {};
const U = {};

const onApp = { appOnboarded: true, lastActiveAt: new Date("2026-12-01T12:00:00Z") };
let seq = 0;
const tid = (p) => `${p}${String(++seq).padStart(12 - p.length, "0")}`;
async function person(key, name, extra = {}, passes = []) {
  const email = extra.email || `${key}@example.com`;
  const tickets = passes.map(([type, eventKey]) => ({ ticketId: tid("p"), type, eventKey, purchaseDate: new Date("2026-12-01") }));
  const u = await M.User.create({ name, email, tickets, ...onApp, ...extra });
  for (const t of tickets) await M.Attendee.create({ name, email, ticketId: t.ticketId, ticketType: t.type, eventKey: t.eventKey, claimedBy: u._id });
  U[key] = u;
  return u;
}
const power = [["power-pass", TOR]];
/** Shares their account email with whoever scans their connect QR. */
const sharesEmail = { contactQrShare: ["account"] };

before(async () => {
  if (!HAVE) return;
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "ttfc-connect-proof-"));
  const port = await freePort();
  mongod = spawn(BIN, ["--dbpath", dbDir, "--port", String(port), "--bind_ip", "127.0.0.1", "--quiet"], { stdio: "ignore" });
  ({ default: mongoose } = await import("mongoose"));
  for (let i = 0; i < 120 && !(await portOpen(port)); i++) await pause(250);
  await mongoose.connect(`mongodb://127.0.0.1:${port}/ttfc_connect_proof_test`);
  ({ default: jwt } = await import("jsonwebtoken"));
  const imp = async (p) => (await import(p)).default;
  M.User = await imp("../models/User.js");
  M.Attendee = await imp("../models/Attendee.js");
  M.TicketType = await imp("../models/TicketType.js");
  M.EventConfig = await imp("../models/EventConfig.js");
  Object.assign(M, await import("../models/Admin.js"), await import("../models/Social.js"));
  const { clearPassIndex } = await import("../services/rightsStore.js");
  code = await import("../services/connectCode.js");
  qr = await import("../services/connectQr.js");
  PASS = await import("../services/passAccess.js");

  const { default: express } = await import("express");
  const app = express();
  app.use(express.json());
  app.use("/api/social", await imp("../routes/social.js"));
  app.use("/api/checkin", await imp("../routes/checkin.js"));
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;

  await M.EventConfig.create([
    { eventKey: TOR, name: "TTFC 2027 Toronto", attendeeVisibility: { mode: "profiles", audience: "all-events" } },
    { eventKey: VAN, name: "Vancouver Briefing 2027", attendeeVisibility: { mode: "profiles", audience: "own-event" } },
  ]);
  await M.TicketType.create([
    { eventKey: TOR, name: "Influence Pass", slug: "influence-pass", priceCents: 50000, appAccess: "view" },
    { eventKey: TOR, name: "Power Pass", slug: "power-pass", priceCents: 90000, appAccess: "full" },
    { eventKey: VAN, name: "Briefing Pass", slug: "briefing-pass", priceCents: 30000, appAccess: "full" },
  ]);
  await person("finn", "Finn Full", {}, power);                                       // the scanner
  await person("vip", "Vera Vip", { messagesOff: true, ...sharesEmail }, power);      // no messages unless connected
  await person("tess", "Tess Toronto", sharesEmail, power);
  await person("tara", "Tara Toronto", sharesEmail, power);
  await person("quiet", "Quinn Quiet", { requestsOff: true, ...sharesEmail }, power); // takes no requests
  await person("van", "Vik Vancouver", sharesEmail, [["briefing-pass", VAN]]);        // another event: out of Finn's reach
  await person("view", "Vee Viewonly", sharesEmail, [["influence-pass", TOR]]);
  await person("none", "Ned Nopass", sharesEmail);
  await person("speaker", "Sol Speaker", { types: ["speaker"], ...sharesEmail });     // no pass, not pass-limited
  await person("foe", "Fay Foe", sharesEmail, power);                                 // Finn blocked her
  await person("ghost", "Gus Ghost", { ...sharesEmail, appHidden: { at: new Date(), byName: "Mia Manager", reason: "test" } }, power);
  await person("banned", "Bo Banned", { banned: true, ...sharesEmail }, power);
  await person("away", "Ana Away", { appOnboarded: false, lastActiveAt: null, ...sharesEmail }, power);
  await person("rita", "Rita Rotate", sharesEmail, power);
  await person("dana", "Dana Double", sharesEmail, power);
  await M.Block.create({ userId: U.finn._id, blockedId: U.foe._id });
  clearPassIndex();
});

after(async () => {
  server?.close();
  if (mongoose) await mongoose.disconnect().catch(() => {});
  if (mongod) { mongod.kill("SIGTERM"); await new Promise((r) => mongod.once("exit", r)); }
  if (dbDir) fs.rmSync(dbDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const idOf = (u) => String(u._id);
const tokenFor = (u) => jwt.sign({ id: idOf(u) }, process.env.JWT_SECRET, { expiresIn: "1h" });
async function call(method, url, { as, body } = {}) {
  const r = await realFetch(base + url, {
    method, headers: { "content-type": "application/json", ...(as ? { authorization: `Bearer ${tokenFor(as)}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await r.json(); } catch { /* empty */ }
  return { status: r.status, body: json };
}
const scan = (as, body) => call("POST", "/api/social/connections/in-person", { as, body });
/** What every app installed before this sends after a scan: the user id from the QR, nothing else. */
const rawScan = (as, target, extra = {}) => scan(as, { toUserId: idOf(target), ...extra });
const message = (from, to) => call("POST", `/api/social/messages/${to._id}`, { as: from, body: { body: "Hello from the test" } });
const myCode = async (u) => {
  const r = await call("GET", "/api/social/connect-code", { as: u });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.code;
};
const rowBetween = (a, b) => M.SocialConnection.findOne({ $or: [{ fromUserId: a._id, toUserId: b._id }, { fromUserId: b._id, toUserId: a._id }] }).lean();
const connections = async (u) => (await call("GET", "/api/social/connections", { as: u })).body;
/** A code with one field changed and the apps' public check digit redone, as anyone with the app's source could. */
const edited = (text, index, value) => {
  const fields = text.split("|").slice(0, -1);
  fields[index] = typeof value === "function" ? value(fields[index]) : value;
  return [...fields, qr.connectCheck(fields)].join("|");
};
/** The code an installed app draws today: the user id and the public check digit, no proof. */
const oldAppCode = (u) => {
  const fields = ["TTFC2026", "C", u.name, "", "", "", "", idOf(u)];
  return [...fields, qr.connectCheck(fields)].join("|");
};

test("a bare user id (no scan needed to know it) is a pending request now: nothing shared, no messaging unlocked", { skip }, async () => {
  const { finn, vip } = U;
  // Vera takes no messages from people she isn't connected with.
  assert.equal((await message(finn, vip)).status, 403);
  const r = await rawScan(finn, vip, { share: ["account"] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, "pending");
  assert.equal(r.body.direction, "outgoing");
  assert.equal(r.body.proof, false);
  assert.notEqual(r.body.kind, "inPerson");
  assert.equal(r.body.user.id, idOf(vip));       // the shape the installed apps decode
  assert.ok(r.body.id);
  assert.deepEqual(r.body.sharedContact, []);
  assert.ok(!JSON.stringify(r.body).includes("vip@example.com"), "her email is nowhere in the answer");
  const row = await rowBetween(finn, vip);
  assert.equal(row.status, "pending");
  assert.notEqual(row.kind, "inPerson");
  assert.ok(!row.toShare?.length, "her QR-share items weren't copied onto it");
  assert.equal((await message(finn, vip)).status, 403, "still can't message her");
  // It is an ordinary request: under Sent for him, to answer for her.
  assert.ok((await connections(finn)).outgoing.some((c) => c.id === r.body.id));
  assert.ok(!(await connections(finn)).accepted.length);
  assert.ok((await connections(vip)).incoming.some((c) => c.id === r.body.id));
  // The same call again changes nothing.
  const again = await rawScan(finn, vip);
  assert.deepEqual([again.status, again.body.status, again.body.proof], [200, "pending", false]);
  // The code an installed app draws (user id + the public check digit) proves nothing either.
  const drawn = await scan(finn, { code: oldAppCode(U.tara) });
  assert.deepEqual([drawn.status, drawn.body.status, drawn.body.proof], [201, "pending", false]);
  assert.equal((await rowBetween(finn, U.tara)).status, "pending");
});

test("without proof the request rules apply: the sender's pass, event reach, requestsOff, blocks, hidden people", { skip }, async () => {
  const { finn, view, none, tess, quiet, van, foe, ghost } = U;
  const viewOnly = await rawScan(view, tess);
  assert.deepEqual([viewOnly.status, viewOnly.body.error], [403, PASS.PASS_ERRORS.sendRequests]);
  const noPass = await rawScan(none, tess);
  assert.deepEqual([noPass.status, noPass.body.error], [403, PASS.NO_PASS_ERRORS.sendRequests]);
  const off = await rawScan(finn, quiet);
  assert.deepEqual([off.status, off.body.error], [403, "Quinn isn't taking connection requests in the app."]);
  const far = await rawScan(finn, van);
  assert.deepEqual([far.status, far.body.code], [403, "out_of_reach"]);
  const blocked = await rawScan(finn, foe);
  assert.deepEqual([blocked.status, blocked.body.error], [403, "You can't connect with this person."]);
  const hidden = await rawScan(finn, ghost);
  assert.deepEqual([hidden.status, hidden.body.error], [404, "User not found"]);
  assert.equal((await rawScan(finn, finn)).status, 400);
  assert.equal((await scan(finn, {})).status, 400);
  assert.deepEqual([(await scan(finn, { code: "not a code" })).status, (await scan(finn, { code: "not a code" })).body.code], [400, "bad_code"]);
  for (const t of [tess, quiet, van, foe, ghost]) assert.equal(await rowBetween(finn, t), null, t.name);
  assert.equal(await M.SocialConnection.countDocuments({ fromUserId: { $in: [view._id, none._id] } }), 0);
});

test("my code: signed by the server, readable by the installed apps and the door, none for an account with no pass", { skip }, async () => {
  const { tess, none, speaker } = U;
  const r = await call("GET", "/api/social/connect-code", { as: tess });
  assert.equal(r.status, 200);
  assert.deepEqual(qr.parseConnectQr(r.body.code), { ok: true, userId: idOf(tess), email: "", legacy: false });
  assert.ok(!r.body.code.includes("tess@example.com"));
  assert.equal(r.body.ttlSeconds, 86400);
  assert.ok(Date.parse(r.body.expiresAt) > Date.now() + 23 * 3600 * 1000);
  assert.ok(Date.parse(r.body.refreshAfter) < Date.parse(r.body.expiresAt));
  const no = await call("GET", "/api/social/connect-code", { as: none });
  assert.deepEqual([no.status, no.body.code], [403, "no_pass"]);
  assert.equal((await call("POST", "/api/social/connect-code/rotate", { as: none })).status, 403);
  // A speaker has no pass and isn't pass-limited.
  assert.equal((await call("GET", "/api/social/connect-code", { as: speaker })).status, 200);
  assert.equal((await call("GET", "/api/social/connect-code")).status, 401);
});

test("with the scanned person's own code: connected at once, their QR-share items shared, messaging unlocked", { skip }, async () => {
  const { finn, vip, van, quiet } = U;
  // Vera shows her QR; Finn scans it. The pending request from the first test becomes the in-person connection.
  const r = await scan(finn, { code: await myCode(vip), share: ["account"] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.status, r.body.kind, r.body.proof], ["accepted", "inPerson", true]);
  assert.equal(r.body.user.id, idOf(vip));
  assert.deepEqual(r.body.sharedContact.map((i) => i.value), ["vip@example.com"]);
  assert.deepEqual(r.body.myShare, ["account"]);
  assert.equal(r.body.email, "vip@example.com");   // older builds read this on in-person rows
  assert.equal((await message(finn, vip)).status, 201);
  assert.ok((await connections(vip)).accepted.some((c) => c.user.id === idOf(finn) && c.sharedContact.some((i) => i.value === "finn@example.com")));
  assert.equal(await M.SocialConnection.countDocuments({ $or: [{ fromUserId: finn._id }, { toUserId: finn._id }], status: "accepted" }), 1);
  // The id sent with it (an app may send both) must be the code's own.
  const both = await scan(finn, { code: await myCode(van), toUserId: idOf(van) });
  // In person, the event reach rule and requestsOff don't apply (as for a pass scan).
  assert.deepEqual([both.status, both.body.status, both.body.proof], [200, "accepted", true]);
  const q = await scan(finn, { code: await myCode(quiet) });
  assert.deepEqual([q.status, q.body.status], [200, "accepted"]);
  // Scanning again: still one row.
  assert.equal((await scan(finn, { code: await myCode(quiet) })).status, 200);
  assert.equal(await M.SocialConnection.countDocuments({ $or: [{ fromUserId: quiet._id }, { toUserId: quiet._id }] }), 1);
});

test("forged, expired, rotated and other people's codes are refused: nothing is made", { skip }, async () => {
  const { finn, tess, tara, rita, dana } = U;
  const tessCode = await myCode(tess);
  // Tess's proof pasted onto Dana's id (the public check digit redone).
  const pasted = await scan(finn, { code: edited(tessCode, 7, idOf(dana)) });
  assert.deepEqual([pasted.status, pasted.body.code], [400, "bad_code"]);
  // Tess's real code sent with Dana's id.
  const other = await scan(finn, { code: tessCode, toUserId: idOf(dana) });
  assert.deepEqual([other.status, other.body.code], [400, "bad_code"]);
  // A made-up signature; a signature from another key.
  const made = await scan(finn, { code: edited(tessCode, 5, (slot) => `${slot.split(".")[0]}.AAAAAAAAAAAAAAAAAAAAAA`) });
  assert.deepEqual([made.status, made.body.code], [400, "bad_code"]);
  const wrongKey = await scan(finn, { code: code.issueConnectCode(dana, { secret: "someone else's key" }).code });
  assert.deepEqual([wrongKey.status, wrongKey.body.code], [400, "bad_code"]);
  // Yesterday's code; and one whose expiry was pushed out by hand.
  const stale = code.issueConnectCode(dana, { now: Date.now() - code.CONNECT_CODE_TTL_MS - 60000 }).code;
  const expired = await scan(finn, { code: stale });
  assert.deepEqual([expired.status, expired.body.code], [400, "expired_code"]);
  const stretched = await scan(finn, { code: edited(stale, 5, (slot) => `ttfc-proof:${Math.floor(Date.now() / 1000 + 3600).toString(36)}.${slot.split(".")[1]}`) });
  assert.deepEqual([stretched.status, stretched.body.code], [400, "bad_code"]);
  assert.equal(await rowBetween(finn, dana), null);
  assert.equal(await rowBetween(finn, tess), null);
  // An account that isn't there.
  const gone = await scan(finn, { code: code.issueConnectCode({ _id: new mongoose.Types.ObjectId(), name: "Nobody" }).code });
  assert.deepEqual([gone.status, gone.body.error], [404, "User not found"]);
  // Your own code.
  const self = await scan(finn, { code: await myCode(finn) });
  assert.deepEqual([self.status, self.body.code], [400, "self"]);
  // Rita's screenshot got around: she rotates, the old code stops, the new one works.
  const before = await myCode(rita);
  const rotated = await call("POST", "/api/social/connect-code/rotate", { as: rita });
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.body.code, before);
  const old = await scan(finn, { code: before });
  assert.deepEqual([old.status, old.body.code], [400, "bad_code"]);
  assert.equal(await rowBetween(finn, rita), null);
  assert.equal((await scan(tara, { code: rotated.body.code })).body.status, "accepted");
  assert.equal((await scan(finn, { code: await myCode(rita) })).body.status, "accepted");
});

test("a proven scan: blocked, hidden, suspended and not-on-the-app people", { skip }, async () => {
  const { finn, foe, ghost, banned, away } = U;
  const blocked = await scan(finn, { code: code.issueConnectCode(foe).code });
  assert.deepEqual([blocked.status, blocked.body.error], [403, "You can't connect with this person."]);
  // The block works both ways.
  assert.equal((await scan(foe, { code: await myCode(finn) })).status, 403);
  const hidden = await scan(finn, { code: code.issueConnectCode(ghost).code });
  assert.deepEqual([hidden.status, hidden.body.error], [404, "User not found"]);
  const suspended = await scan(finn, { code: code.issueConnectCode(banned).code });
  assert.deepEqual([suspended.status, suspended.body.error], [404, "User not found"]);
  const notYet = await scan(finn, { code: code.issueConnectCode(away).code });
  assert.equal(notYet.status, 409);
  for (const t of [foe, ghost, banned, away]) assert.equal(await rowBetween(finn, t), null, t.name);
});

test("a proven scan by pass level: a view-only pass may, an account with no pass may not (either side), a speaker may", { skip }, async () => {
  const { view, none, tess, speaker, dana } = U;
  // View-only: can't send requests or share contact details, but two people standing together connect.
  const v = await scan(view, { code: await myCode(tess), share: ["account"] });
  assert.deepEqual([v.status, v.body.status, v.body.kind, v.body.proof], [200, "accepted", "inPerson", true]);
  assert.deepEqual(v.body.sharedContact.map((i) => i.value), ["tess@example.com"]);
  // A view-only pass shares nothing of its own (no shareContact right), as everywhere.
  assert.ok(!(await connections(tess)).accepted.find((c) => c.user.id === idOf(view)).sharedContact.length);
  // And a full pass may scan a view-only person's code.
  assert.equal((await scan(dana, { code: await myCode(view) })).body.status, "accepted");
  // No pass: a sneak peek only.
  const n = await scan(none, { code: await myCode(tess) });
  assert.deepEqual([n.status, n.body.code], [403, "no_pass"]);
  assert.equal(await rowBetween(none, tess), null);
  // Nor can their code be scanned (they get none from the server; one made for them anyway is refused).
  const t = await scan(tess, { code: code.issueConnectCode(none).code });
  assert.deepEqual([t.status, t.body.code], [403, "no_pass_target"]);
  assert.equal(await rowBetween(none, tess), null);
  // Speakers hold no pass and aren't pass-limited: both ways.
  assert.equal((await scan(speaker, { code: await myCode(tess) })).body.status, "accepted");
  assert.equal((await scan(dana, { code: await myCode(speaker) })).body.status, "accepted");
});

test("the door still reads the new code as that person's networking QR", { skip }, async () => {
  const { tess } = U;
  const staff = await person("sam", "Sam Staff", { role: "admin", staffRole: "staff" });
  const r = await call("POST", "/api/checkin/scan", { as: staff, body: { ticketId: await myCode(tess), qr: await myCode(tess) } });
  assert.ok([200, 404].includes(r.status), JSON.stringify(r.body));
  assert.notEqual(r.body?.code, "bad_qr");
});
