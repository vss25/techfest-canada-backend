/* Sales › Prospects and the ask lifecycle through the real routes (routes/prospects.js,
   routes/proposals.js), against a real throwaway MongoDB. Covers: proposals made before prospects
   existed are linked to one prospect per company (name variants join); a new ask makes or finds its
   prospect; nudges come on the due day, then every 2 days, and stop for an action, a snooze or a
   close; a reply moves it to "in discussion" with the ball in our court; close and reopen; ownerless
   asks are never nudged; staff see only their own asks while management sees everything, including
   the nudge log. Skipped without a local mongod. Nothing leaves the machine: Resend is stubbed. */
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

const realFetch = globalThis.fetch;
const outbox = [];
const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });

let mongod = null, dbDir = "", server = null, base = "", jwt, mongoose;
const M = {};
let mia, sam, bal, commitments, proposals, torontoDay, addDays;

before(async () => {
  if (!HAVE) return;
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "ttfc-prospects-"));
  const port = await freePort();
  mongod = spawn(BIN, ["--dbpath", dbDir, "--port", String(port), "--bind_ip", "127.0.0.1", "--quiet"], { stdio: "ignore" });
  ({ default: mongoose } = await import("mongoose"));
  for (let i = 0; i < 60; i++) {
    try { await mongoose.connect(`mongodb://127.0.0.1:${port}/ttfc_prospects_test`, { serverSelectionTimeoutMS: 500 }); break; }
    catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  ({ default: jwt } = await import("jsonwebtoken"));
  M.User = (await import("../models/User.js")).default;
  M.Proposal = (await import("../models/Proposal.js")).default;
  M.Commitment = (await import("../models/Commitment.js")).default;
  M.Prospect = (await import("../models/Prospect.js")).default;
  ({ torontoDay, addDays } = await import("../services/commitments.js"));
  commitments = await import("../routes/commitments.js");
  proposals = await import("../routes/proposals.js");
  const send = async (m) => { outbox.push({ to: [].concat(m.to), subject: m.subject }); };
  commitments.commitmentDeps.send = send;
  proposals.proposalDeps.send = send;
  const { default: express } = await import("express");
  const app = express();
  app.use(express.json());
  app.use("/api/console/proposals", proposals.default);
  app.use("/api/console/prospects", (await import("../routes/prospects.js")).default);
  app.use("/api/console/commitments", commitments.default);
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  mia = await M.User.create({ name: "Mia Manager", email: "mia.manager@example.com", role: "admin", staffRole: "management" });
  sam = await M.User.create({ name: "Sam Staff", email: "sam.staff@example.com", role: "admin", staffRole: "staff" });
  bal = await M.User.create({ name: "Bal Seller", email: "bal.seller@example.com", role: "admin", staffRole: "management" });
});

after(async () => {
  if (!HAVE) return;
  server?.close();
  await mongoose?.disconnect().catch(() => {});
  if (mongod && mongod.exitCode === null) {
    const exited = new Promise((r) => mongod.once("exit", r));
    mongod.kill("SIGTERM");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
  }
  fs.rmSync(dbDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const tok = (u) => jwt.sign({ id: String(u._id) }, process.env.JWT_SECRET);
async function call(method, url, body, as) {
  const r = await realFetch(base + url, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tok(as)}` },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
const task = (id) => M.Commitment.findById(id).lean();


test("proposals made before prospects existed get one prospect per company; a new ask finds it", { skip }, async () => {
  const today = torontoDay();
  // Old rows: no prospectId, written straight to the collection like the 8 entered on Dec 29.
  await M.Proposal.create([
    { organisation: "D-Wave (D-Wave Commercial Inc.)", contactName: "Sue Day", stage: "verbal", ownerId: bal._id, ownerName: "Bal Seller", nextFollowUp: addDays(today, 1) },
    { organisation: "Terra AI", stage: "discussing", ownerId: bal._id, ownerName: "Bal Seller", nextFollowUp: addDays(today, 20) },
  ]);
  const r = await call("GET", "/api/console/prospects", undefined, mia);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.items.map((p) => p.name).sort(), ["D-Wave (D-Wave Commercial Inc.)", "Terra AI"]);
  const dwave = r.body.items.find((p) => p.name.startsWith("D-Wave"));
  assert.equal(dwave.people[0].name, "Sue Day");
  assert.equal(dwave.asks[0].askType, "proposal");
  // A deck for "D-wave Inc." joins the same prospect.
  const deck = await call("POST", "/api/console/proposals", { organisation: "D-wave Inc.", askType: "deck", stage: "requested",
    ownerId: String(bal._id), checklist: [{ text: "Quantum track slots", source: "meeting" }] }, mia);
  assert.equal(deck.status, 201, JSON.stringify(deck.body));
  assert.equal(deck.body.item.prospectId, dwave.id);
  assert.equal(deck.body.item.organisation, "D-Wave (D-Wave Commercial Inc.)");
  assert.equal(deck.body.item.lastAction, "Asked for a deck");
  assert.equal(deck.body.item.waitingOn, "us");
  assert.equal(deck.body.item.nextFollowUp, addDays(today, 2));
  assert.equal(deck.body.item.sentDay, "");
  assert.equal((await M.Commitment.findById(deck.body.item.taskId).lean()).title, "Send the deck: D-Wave (D-Wave Commercial Inc.)");
  const again = await call("GET", "/api/console/prospects", undefined, mia);
  assert.equal(again.body.items.find((p) => p.id === dwave.id).openAsks, 2);
  assert.equal(await M.Prospect.countDocuments(), 2);
});

test("nudges: the due day, then every 2 days; an action, a snooze or a close stops them", { skip }, async () => {
  const today = torontoDay();
  const a = await call("POST", "/api/console/proposals", { organisation: "Northwind Labs", stage: "sent", sentDay: addDays(today, -5), ownerId: String(bal._id) }, mia);
  const id = a.body.item.id;
  assert.equal(a.body.item.nextFollowUp, today);
  let out = await proposals.runNudges({ today });
  const mine = async () => M.Proposal.findById(id).lean();
  assert.ok(out.asks >= 1);
  let p = await mine();
  assert.equal(p.lastNudgeDay, today);
  assert.equal(p.nudgeCount, 1);
  const n = p.log.find((l) => l.kind === "nudge");
  assert.equal(n.toName, "Bal Seller");
  assert.deepEqual(n.channels, ["my_work", "today"]);
  await proposals.runNudges({ today: addDays(today, 1) });
  assert.equal((await mine()).nudgeCount, 1);              // not the next day
  await proposals.runNudges({ today: addDays(today, 2) });
  assert.equal((await mine()).nudgeCount, 2);              // 2 days later, again
  // They replied: in discussion, our move, nudges reset, due in 2 days.
  const rep = await call("POST", `/api/console/proposals/${id}/log`, { kind: "reply", text: "They want two options" }, bal);
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  assert.equal(rep.body.item.stage, "discussing");
  assert.equal(rep.body.item.waitingOn, "us");
  assert.equal(rep.body.item.nudgeCount, 0);
  assert.equal(rep.body.item.nextFollowUp, addDays(today, 2));
  // Snoozed: no nudges before the day.
  const sn = await call("POST", `/api/console/proposals/${id}/snooze`, { until: addDays(today, 10) }, bal);
  assert.equal(sn.body.item.followUp, "snoozed");
  out = await proposals.runNudges({ today: addDays(today, 5) });
  assert.equal((await mine()).nudgeCount, 0);
  const bad = await call("POST", `/api/console/proposals/${id}/snooze`, { until: today }, bal);
  assert.equal(bad.status, 400);
  // Closed: lost; nudges stop and the task closes. Reopened: back to in discussion.
  const cl = await call("POST", `/api/console/proposals/${id}/close`, { stage: "not_pursuing", reason: "Budget gone" }, bal);
  assert.equal(cl.status, 200);
  assert.equal(cl.body.item.open, false);
  assert.equal(cl.body.item.nextFollowUp, "");
  assert.equal((await M.Commitment.findById(cl.body.item.taskId).lean()).status, "done");
  await proposals.runNudges({ today: addDays(today, 30) });
  assert.equal((await mine()).nudgeCount, 0);
  const re = await call("POST", `/api/console/proposals/${id}/reopen`, {}, bal);
  assert.equal(re.body.item.stage, "discussing");
  assert.equal(re.body.item.nextFollowUp, addDays(today, 2));
  assert.equal((await M.Commitment.findById(re.body.item.taskId).lean()).status, "open");
  const badClose = await call("POST", `/api/console/proposals/${id}/close`, { stage: "sent" }, bal);
  assert.equal(badClose.status, 400);
});

test("an ask with nobody yet is never nudged and shows under Nobody yet", { skip }, async () => {
  const today = torontoDay();
  const a = await call("POST", "/api/console/proposals", { organisation: "Orphan Co", stage: "requested", ownerId: "none" }, mia);
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.item.ownerId, "");
  assert.equal(a.body.item.taskId, "");
  await M.Proposal.updateOne({ _id: a.body.item.id }, { $set: { nextFollowUp: today } });
  await proposals.runNudges({ today });
  assert.equal((await M.Proposal.findById(a.body.item.id).lean()).nudgeCount, 0);
  const r = await call("GET", "/api/console/prospects?owner=none", undefined, mia);
  assert.deepEqual(r.body.items.map((p) => p.name), ["Orphan Co"]);
});

test("staff see only their own asks; management sees everything and the nudge log", { skip }, async () => {
  await call("POST", "/api/console/proposals", { organisation: "Sam's Lead Ltd", ownerId: String(sam._id) }, mia);
  const staffView = await call("GET", "/api/console/prospects", undefined, sam);
  assert.deepEqual(staffView.body.items.map((p) => p.name), ["Sam's Lead Ltd"]);
  assert.ok(staffView.body.items.every((p) => p.asks.every((a) => a.ownerName === "Sam Staff")));
  const all = await call("GET", "/api/console/prospects", undefined, mia);
  assert.ok(all.body.items.length >= 5);
  const no = await call("GET", "/api/console/prospects/nudges", undefined, sam);
  assert.equal(no.status, 403);
  const log = await call("GET", `/api/console/prospects/nudges?person=${bal._id}`, undefined, mia);
  assert.equal(log.status, 200);
  assert.ok(log.body.items.length >= 2);
  assert.ok(log.body.items.every((x) => x.toName === "Bal Seller" && x.prospect));
  // Renaming a prospect renames its asks.
  const nw = all.body.items.find((p) => p.name === "Northwind Labs");
  const ren = await call("PATCH", `/api/console/prospects/${nw.id}`, { name: "Northwind Labs Canada", domains: "https://www.northwind.example/x, bad" }, mia);
  assert.equal(ren.status, 200, JSON.stringify(ren.body));
  assert.deepEqual(ren.body.item.domains, ["northwind.example"]);
  assert.equal(ren.body.item.asks[0].organisation, "Northwind Labs Canada");
  const del = await call("DELETE", `/api/console/prospects/${nw.id}`, undefined, mia);
  assert.equal(del.status, 400);
});
