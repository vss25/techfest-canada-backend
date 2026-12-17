/* Admin: list orders and void a free one (routes/adminOrders.js, Dec 16 2026), through the real routes against a
   throwaway MongoDB: who may, what can be voided, what a void takes away (the sale, the code's use, the passes'
   access and pass-ID sign-in), and that a second void changes nothing.
   Starts a local mongod in a temp folder and stops it after; skipped when the binary isn't there (TTFC_TEST_MONGOD,
   else ~/.cache/mongodb-binaries/mongod-arm64-darwin-8.2.6). Nothing leaves the machine. Fictional people, example.com. */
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

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, opts) => {
  const url = String(input?.url || input);
  if (/^http:\/\/127\.0\.0\.1/.test(url)) return realFetch(input, opts);
  throw new Error(`blocked in the test: ${url}`);
};

const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const portOpen = (port) => new Promise((ok) => { const c = net.connect(port, "127.0.0.1", () => { c.end(); ok(true); }); c.on("error", () => ok(false)); });

const VAN = "ttfc-2027-vancouver-briefing";
let mongod = null, dbDir = "", server = null, base = "", mongoose, jwt, soldOrReserved;
const M = {}, U = {}, O = {};
let type;

before(async () => {
  if (!HAVE) return;
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "ttfc-orders-"));
  const port = await freePort();
  mongod = spawn(BIN, ["--dbpath", dbDir, "--port", String(port), "--bind_ip", "127.0.0.1", "--quiet"], { stdio: "ignore" });
  ({ default: mongoose } = await import("mongoose"));
  for (let i = 0; i < 120 && !(await portOpen(port)); i++) await pause(250);
  await mongoose.connect(`mongodb://127.0.0.1:${port}/ttfc_orders_test`);
  ({ default: jwt } = await import("jsonwebtoken"));
  const imp = async (p) => (await import(p)).default;
  M.User = await imp("../models/User.js");
  M.Attendee = await imp("../models/Attendee.js");
  M.Order = await imp("../models/Order.js");
  M.TicketType = await imp("../models/TicketType.js");
  M.AdminAuditLog = await imp("../models/AdminAuditLog.js");
  ({ soldOrReserved } = await import("../services/ticketSales.js"));

  const { default: express } = await import("express");
  const app = express();
  app.use(express.json());
  app.use("/api/admin/orders", await imp("../routes/adminOrders.js"));
  app.use("/api/auth", await imp("../routes/ticketAuth.js"));
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;

  U.mia = await M.User.create({ name: "Mia Manager", email: "mia@example.com", role: "admin", staffRole: "management" });
  U.sam = await M.User.create({ name: "Sam Staff", email: "sam@example.com", role: "admin", staffRole: "staff" });
  U.ann = await M.User.create({ name: "Ann Attendee", email: "ann@example.com" });
  type = await M.TicketType.create({ eventKey: VAN, name: "Connect Pass", slug: "connect-pass", priceCents: 34900 });

  const order = (extra = {}) => M.Order.create({
    booker: { name: "Test Booker", email: "booker@example.com" }, eventKey: VAN,
    items: [{ ticketTypeId: type._id, name: type.name, slug: type.slug, unitPriceCents: 34900, quantity: 2 }],
    attendees: [], amounts: { subtotalCents: 69800, codeDiscountCents: 69800, totalCents: 0 }, promoCode: "FREE100", status: "fulfilled", ...extra,
  });
  O.free = await order();
  O.paid = await order({ amounts: { subtotalCents: 69800, totalCents: 69800 }, promoCode: "", stripePaymentIntentId: "pi_test_1" });
  O.pending = await order({ status: "pending" });
  O.other = await order();   // another free order that stays

  // The free order's two passes: one still a guest pass, one claimed onto Ann's account.
  await M.Attendee.create({ name: "Gus Guest", email: "gus@example.com", ticketId: "aaaaaaaa0001", ticketType: "connect-pass", eventKey: VAN, details: { lastName: "Guest", orderId: String(O.free._id) } });
  await M.Attendee.create({ name: "Ann Attendee", email: "ann@example.com", ticketId: "aaaaaaaa0002", ticketType: "connect-pass", eventKey: VAN, claimedBy: U.ann._id, details: { lastName: "Attendee", orderId: String(O.free._id) } });
  await M.User.updateOne({ _id: U.ann._id }, { $set: { tickets: [{ ticketId: "aaaaaaaa0002", type: "connect-pass", eventKey: VAN, purchaseDate: new Date() }] } });
  await M.Attendee.create({ name: "Otto Other", email: "otto@example.com", ticketId: "aaaaaaaa0003", ticketType: "connect-pass", eventKey: VAN, details: { lastName: "Other", orderId: String(O.other._id) } });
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
  return { status: r.status, body: json };
}
const voidIt = (as, id, body = { confirm: "VOID" }) => call("POST", `/api/admin/orders/${id}/void`, { as, body });
const freeUses = (code) => M.Order.countDocuments({ promoCode: code, "amounts.totalCents": 0, status: { $in: ["paid", "fulfilled"] } }); // routes/orders.js freeOrderUses
const login = (lastName, ticketId) => call("POST", "/api/auth/ticket-login", { body: { lastName, ticketId } });

test("management only: nobody else lists or voids", { skip }, async () => {
  assert.equal((await call("GET", "/api/admin/orders")).status, 401);
  assert.equal((await call("GET", "/api/admin/orders", { as: U.sam })).status, 403, "staff can't");
  assert.equal((await call("GET", "/api/admin/orders", { as: U.ann })).status, 403);
  assert.equal((await voidIt(U.sam, O.free._id)).status, 403);
  assert.equal((await voidIt(U.ann, O.free._id)).status, 403);
  assert.equal((await M.Order.findById(O.free._id)).status, "fulfilled", "untouched");
});

test("the list: newest first, filters, never more than asked", { skip }, async () => {
  let r = await call("GET", `/api/admin/orders?eventKey=${VAN}`, { as: U.mia });
  assert.deepEqual([r.status, r.body.total, r.body.orders.length], [200, 4, 4]);
  const free = r.body.orders.find((o) => o.id === String(O.free._id));
  assert.deepEqual([free.free, free.tickets, free.totalCents, free.promoCode, free.status], [true, 2, 0, "FREE100", "fulfilled"]);
  r = await call("GET", "/api/admin/orders?status=pending", { as: U.mia });
  assert.deepEqual(r.body.orders.map((o) => o.id), [String(O.pending._id)]);
  assert.equal((await call("GET", "/api/admin/orders?status=nope", { as: U.mia })).status, 400);
  assert.equal((await call("GET", "/api/admin/orders?eventKey=ttfc-2027-nowhere", { as: U.mia })).body.total, 0);
});

test("what can't be voided: unknown, unconfirmed, paid, not issued", { skip }, async () => {
  assert.equal((await voidIt(U.mia, "not-an-id")).status, 404);
  assert.equal((await voidIt(U.mia, "6b20c5e5ea74cfbc00f40000")).status, 404);
  let r = await voidIt(U.mia, O.free._id, {});
  assert.deepEqual([r.status, r.body.code], [400, "confirm_required"]);
  r = await voidIt(U.mia, O.paid._id);
  assert.deepEqual([r.status, r.body.code], [409, "paid_order"]);
  r = await voidIt(U.mia, O.pending._id);
  assert.deepEqual([r.status, r.body.code], [409, "not_issued"]);
  for (const o of [O.free, O.paid, O.pending]) assert.notEqual((await M.Order.findById(o._id)).status, "voided");
});

test("voiding a free order: the sale, the code's use and the passes' access all go; a second void changes nothing", { skip }, async () => {
  assert.equal(await soldOrReserved(VAN, type), 8, "four orders of two");
  assert.equal(await freeUses("FREE100"), 2);
  assert.equal((await login("Guest", "aaaaaaaa0001")).status, 200, "the guest pass signs in before");

  const r = await voidIt(U.mia, O.free._id, { confirm: "VOID", reason: "end-to-end   test" });
  // Two account copies: Ann's claimed pass, and the one Gus's sign-in just put on his new account.
  assert.deepEqual([r.status, r.body.already, r.body.passes, r.body.tickets], [200, false, 2, 2]);
  assert.deepEqual([r.body.order.status, r.body.order.voidedBy, r.body.order.voidReason], ["voided", "Mia Manager", "end-to-end test"]);
  assert.ok(r.body.order.voidedAt);

  assert.equal(await soldOrReserved(VAN, type), 6, "no longer sold");
  assert.equal(await freeUses("FREE100"), 1, "no longer a use of the code");
  const passes = await M.Attendee.find({ "details.orderId": String(O.free._id) }).lean();
  assert.ok(passes.length === 2 && passes.every((p) => p.refundedAt), "both passes marked");
  const ann = await M.User.findById(U.ann._id).lean();
  assert.ok(ann.tickets[0].refundedAt, "the copy on the account too");
  assert.equal((await M.Attendee.findOne({ ticketId: "aaaaaaaa0003" }).lean()).refundedAt ?? null, null, "another order's pass is untouched");
  assert.equal((await M.Order.findById(O.other._id)).status, "fulfilled");

  await pause(150);
  const log = await M.AdminAuditLog.findOne({ resource: "order", resourceId: String(O.free._id) }).lean();
  assert.ok(log && /Voided a free order/.test(log.summary) && log.actorEmail === "mia@example.com", "audited");

  let l = await login("Guest", "aaaaaaaa0001");
  assert.deepEqual([l.status, l.body.code], [403, "refunded"], "a voided guest pass signs nobody in");
  l = await login("Attendee", "aaaaaaaa0002");
  assert.deepEqual([l.status, l.body.code], [403, "refunded"], "nor does a claimed one");
  assert.equal((await login("Other", "aaaaaaaa0003")).status, 200);

  const first = (await M.Order.findById(O.free._id)).voidedAt.getTime();
  const again = await voidIt(U.mia, O.free._id);
  assert.deepEqual([again.status, again.body.already, again.body.passes], [200, true, 0]);
  assert.equal((await M.Order.findById(O.free._id)).voidedAt.getTime(), first, "the first void's time is kept");
  assert.equal((await call("GET", "/api/admin/orders?status=voided", { as: U.mia })).body.total, 1);
});

test("a voided order is never fulfilled again", { skip }, async () => {
  const { fulfilOrder } = await import("../services/orderFulfilment.js");
  const r = await fulfilOrder(await M.Order.findById(O.free._id), null);
  assert.deepEqual(r, { alreadyFulfilled: false, skipped: "voided" });
});
