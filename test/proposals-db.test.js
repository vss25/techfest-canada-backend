/* Sales › Proposals through the real routes (routes/proposals.js) and the real My work reminders
   (routes/commitments.js sendReminders), against a real throwaway MongoDB. Covers: adding a proposal
   makes its follow-up task in My work (owner = the proposal's owner, no email), logging an action
   moves the task, closing the proposal closes the task, values are management only, moving the task
   in My work moves the proposal, and the morning reminders leave proposal tasks out until management
   turns on proposals.emailReminders. Skipped without a local mongod (see abandoned-carts-db.test.js).
   Nothing leaves the machine: Resend is stubbed. Fictional people. */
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
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "ttfc-proposals-"));
  const port = await freePort();
  mongod = spawn(BIN, ["--dbpath", dbDir, "--port", String(port), "--bind_ip", "127.0.0.1", "--quiet"], { stdio: "ignore" });
  ({ default: mongoose } = await import("mongoose"));
  for (let i = 0; i < 60; i++) {
    try { await mongoose.connect(`mongodb://127.0.0.1:${port}/ttfc_proposals_test`, { serverSelectionTimeoutMS: 500 }); break; }
    catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  ({ default: jwt } = await import("jsonwebtoken"));
  M.User = (await import("../models/User.js")).default;
  M.Proposal = (await import("../models/Proposal.js")).default;
  M.Commitment = (await import("../models/Commitment.js")).default;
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

let pid;
test("adding a proposal makes its follow-up task in My work for its owner, and emails nobody", { skip }, async () => {
  const today = torontoDay();
  const sent = addDays(today, -3);
  const r = await call("POST", "/api/console/proposals", { organisation: "Northline Power", contactName: "Ana Ito", title: "Seller Seat",
    sentDay: sent, ownerId: String(bal._id), value: 15000 }, mia);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const p = r.body.item;
  pid = p.id;
  assert.equal(p.stage, "sent");
  assert.equal(p.nextFollowUp, today); // 2 days after the send is already past, so today
  assert.equal(p.ownerName, "Bal Seller");
  assert.equal(p.value, 15000);
  assert.equal(p.lastAction, "Proposal sent");
  const t = await task(p.taskId);
  assert.equal(t.source, "proposal");
  assert.equal(String(t.ownerId), String(bal._id));
  assert.equal(t.dueDate, p.nextFollowUp);
  assert.equal(t.title, "Follow up: Northline Power");
  assert.equal(outbox.length, 0);
  // Staff see the proposal but never its value, and can't set one.
  const list = await call("GET", "/api/console/proposals", undefined, sam);
  assert.equal(list.body.items.length, 1);
  assert.equal("value" in list.body.items[0], false);
  assert.equal(list.body.canSeeValue, false);
  const sneaky = await call("PATCH", `/api/console/proposals/${pid}`, { value: 1 }, sam);
  assert.equal(sneaky.status, 200);
  assert.equal((await M.Proposal.findById(pid).lean()).value, 15000);
});

test("logging a follow-up becomes the last action and moves the same task", { skip }, async () => {
  const today = torontoDay();
  const before = (await M.Proposal.findById(pid).lean()).taskId;
  const r = await call("POST", `/api/console/proposals/${pid}/log`, { kind: "call", text: "Ana wants the agreement", nextFollowUp: addDays(today, 2), nextStep: "Send the agreement" }, sam);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.item.lastAction, "Ana wants the agreement");
  assert.equal(r.body.item.lastActionDay, today);
  assert.equal(r.body.item.log[0].byName, "Sam Staff");
  assert.equal(r.body.item.taskId, String(before));
  const t = await task(before);
  assert.equal(t.dueDate, addDays(today, 2));
  assert.equal(t.title, "Send the agreement: Northline Power");
  const bad = await call("POST", `/api/console/proposals/${pid}/log`, { text: "x", nextFollowUp: addDays(today, -1) }, sam);
  assert.equal(bad.status, 400);
});

test("moving the task in My work moves the proposal's follow-up", { skip }, async () => {
  const p = await M.Proposal.findById(pid).lean();
  const day = addDays(torontoDay(), 5);
  const r = await call("PATCH", `/api/console/commitments/${p.taskId}`, { dueDate: day }, bal);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.item.proposalId, pid);
  assert.equal((await M.Proposal.findById(pid).lean()).nextFollowUp, day);
});

test("the morning task email leaves proposal tasks out; nudges email only once management turns them on", { skip }, async () => {
  const today = torontoDay();
  await M.Proposal.updateOne({ _id: pid }, { $set: { nextFollowUp: today, lastNudgeDay: "" } });
  const p = await M.Proposal.findById(pid).lean();
  await M.Commitment.updateOne({ _id: p.taskId }, { $set: { dueDate: today } });
  outbox.length = 0;
  assert.deepEqual(await commitments.sendReminders({ today }), { owners: 0, tasks: 0 });
  let out = await proposals.runNudges({ today });
  assert.deepEqual(out, { asks: 1, people: 1, emailed: 0 });
  assert.equal(outbox.length, 0);
  const no = await call("PUT", "/api/console/proposals/settings", { emailReminders: true }, sam);
  assert.equal(no.status, 403);
  const yes = await call("PUT", "/api/console/proposals/settings", { emailReminders: true }, mia);
  assert.deepEqual(yes.body, { emailReminders: true });
  assert.deepEqual(await commitments.sendReminders({ today }), { owners: 0, tasks: 0 });
  await M.Proposal.updateOne({ _id: pid }, { $set: { lastNudgeDay: "" } });
  out = await proposals.runNudges({ today });
  assert.deepEqual(out, { asks: 1, people: 1, emailed: 1 });
  assert.deepEqual(outbox.map((m) => m.to[0]), ["bal.seller@example.com"]);
  await call("PUT", "/api/console/proposals/settings", { emailReminders: false }, mia);
  await M.Proposal.updateOne({ _id: pid }, { $set: { lastNudgeDay: "", nudgeCount: 0 }, $pull: { log: { kind: "nudge" } } });
});

test("email-me sends the caller their own list only; the due list feeds Today", { skip }, async () => {
  outbox.length = 0;
  const r = await call("POST", "/api/console/proposals/email-me", {}, bal);
  assert.equal(r.status, 200);
  assert.equal(r.body.count, 1);
  assert.deepEqual(outbox[0].to, ["bal.seller@example.com"]);
  const due = await call("GET", "/api/console/proposals/due", undefined, sam);
  assert.equal(due.body.items.length, 1);
  assert.equal(due.body.counts.today, 1);
});

test("closing the proposal logs the stage, clears the follow-up and closes the task", { skip }, async () => {
  const r = await call("PATCH", `/api/console/proposals/${pid}`, { stage: "won" }, bal);
  assert.equal(r.status, 200);
  assert.equal(r.body.item.nextFollowUp, "");
  assert.equal(r.body.item.followUp, "closed");
  assert.match(r.body.item.log[0].text, /Sent → Won/);
  const t = await task(r.body.item.taskId);
  assert.equal(t.status, "done");
  const del = await call("DELETE", `/api/console/proposals/${pid}`, undefined, sam);
  assert.equal(del.status, 403);
});
