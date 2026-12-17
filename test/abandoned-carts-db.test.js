/* Abandoned carts through the real routes (routes/abandonedCarts.js: POST /api/orders/cart and Admin's
   /api/console/abandoned-carts), the real checkout (routes/orders.js) and fulfilment (services/orderFulfilment.js),
   the real models, against a real (throwaway) MongoDB. Covers: one row per cart id, prices and names from the ticket
   types (never the browser), an empty field never erasing a saved one, the sendBeacon text/plain body, the
   honeypot, the limits, a cart becoming "payment" when the buyer presses Pay and "converted" once the order is
   paid or free and fulfilled (also the booker's other carts for that event), the staff list, filters, status and
   the management-only CSV, and that nobody is ever emailed.
   Starts a local mongod in a temp folder on a free port and stops it after; skipped when the binary isn't
   there (TTFC_TEST_MONGOD, else ~/.cache/mongodb-binaries/mongod-arm64-darwin-8.2.6). Nothing leaves the
   machine: Resend and Sanity are stubbed, there is no Stripe key. Fictional people. */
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

const outbox = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, opts) => {
  const url = String(input?.url || input);
  if (/^http:\/\/127\.0\.0\.1/.test(url)) return realFetch(input, opts);
  if (url.startsWith("https://api.resend.com/")) {
    const body = JSON.parse(opts?.body || "{}");
    outbox.push({ to: [].concat(body.to || []), subject: body.subject || "" });
    return new Response(JSON.stringify({ id: `stub_${outbox.length}` }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url.includes(".sanity.io/")) return new Response(JSON.stringify({ result: [] }), { status: 200, headers: { "content-type": "application/json" } });
  throw new Error(`blocked in the test: ${url}`);
};

const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });

let mongod = null;
let dbDir = "";
let server = null;
let base = "";
const M = {};
let jwt;
let mongoose;
let fulfilOrder;
let mia, sam, pat, buyer;
let delegate, free;
const EV = "ttfc-2027-vancouver-briefing";
const OTHER = "ttfc-2027-montreal-briefing";

before(async () => {
  if (!HAVE) return;
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "ttfc-carts-"));
  const port = await freePort();
  mongod = spawn(BIN, ["--dbpath", dbDir, "--port", String(port), "--bind_ip", "127.0.0.1", "--quiet"], { stdio: "ignore" });
  ({ default: mongoose } = await import("mongoose"));
  for (let i = 0; i < 60; i++) {
    try { await mongoose.connect(`mongodb://127.0.0.1:${port}/ttfc_carts_test`, { serverSelectionTimeoutMS: 500 }); break; }
    catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  ({ default: jwt } = await import("jsonwebtoken"));
  const imp = async (p) => (await import(p)).default;
  M.User = await imp("../models/User.js");
  M.Attendee = await imp("../models/Attendee.js");
  M.EventConfig = await imp("../models/EventConfig.js");
  M.TicketType = await imp("../models/TicketType.js");
  M.Order = await imp("../models/Order.js");
  M.AbandonedCart = await imp("../models/AbandonedCart.js");
  ({ AdminAudit: M.AdminAudit } = await import("../models/Admin.js"));
  await M.AbandonedCart.init();
  ({ fulfilOrder } = await import("../services/orderFulfilment.js"));
  const { default: express } = await import("express");
  const carts = await import("../routes/abandonedCarts.js");
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "1mb" }));
  // As server.js mounts them.
  app.use("/api/orders/cart", carts.publicRouter);
  app.use("/api/orders", await imp("../routes/orders.js"));
  app.use("/api/console/abandoned-carts", carts.adminRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;

  mia = await M.User.create({ name: "Mia Manager", email: "mia.manager@example.com", role: "admin", staffRole: "management" });
  sam = await M.User.create({ name: "Sam Staff", email: "sam.staff@example.com", role: "admin", staffRole: "staff" });
  pat = await M.User.create({ name: "Pat Rowe", email: "pat.rowe@example.com" });
  buyer = await M.User.create({ name: "Bea Buyer", email: "bea.buyer@example.com", role: "user" });
  await M.EventConfig.create({ eventKey: EV, name: "Vancouver Briefing 2027", settings: { pricingAnnounced: true } });
  delegate = await M.TicketType.create({ eventKey: EV, name: "Delegate", slug: "delegate", priceCents: 34900, currency: "CAD", active: true });
  free = await M.TicketType.create({ eventKey: EV, name: "Community", slug: "community", priceCents: 0, currency: "CAD", active: true });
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
let ipN = 10;
async function call(method, url, body, { as = null, ip = `10.1.0.${ipN++}`, type = "application/json" } = {}) {
  const r = await realFetch(base + url, {
    method,
    headers: { "content-type": type, "x-forwarded-for": ip, "user-agent": "Mozilla/5.0 (iPhone) test", ...(as ? { authorization: `Bearer ${tok(as)}` } : {}) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json, headers: r.headers };
}
const waitFor = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); }
  return null;
};
const id = (n) => `cart_test_${String(n).padStart(12, "0")}`;
const one = (cartId) => M.AbandonedCart.findOne({ cartId }).lean();
const save = (body, opts) => call("POST", "/api/orders/cart", body, opts);

test("picking tickets saves a cart: the name and price come from the ticket type, not the browser", { skip }, async () => {
  const r = await save({ cartId: id(1), eventKey: EV, items: [{ ticketTypeId: String(delegate._id), quantity: 2, name: "Hacked", unitPriceCents: 1 }], step: "tickets", src_visit: "utm: linkedin / social / dec", _hp: "" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { ok: true });
  const c = await one(id(1));
  assert.equal(c.items.length, 1);
  assert.equal(c.items[0].name, "Delegate");
  assert.equal(c.items[0].unitPriceCents, 34900);
  assert.equal(c.valueCents, 69800);
  assert.equal(c.hasContact, false);
  assert.equal(c.step, "tickets");
  assert.equal(c.status, "new");
  assert.equal(c.srcVisit, "utm: linkedin / social / dec");
  assert.equal(c.userAgent, "Mozilla/5.0 (iPhone) test");
  assert.ok(c.firstSeenAt && c.lastSeenAt);
});

test("typing an email updates the same row; clearing the form later erases nothing", { skip }, async () => {
  const first = await one(id(1));
  await save({ cartId: id(1), eventKey: EV, items: [{ ticketTypeId: String(delegate._id), quantity: 2 }], step: "details", promoCode: "vip10",
    booker: { name: "Jane Doe", email: "Jane.Doe@Acme.Example", company: "Acme Inc." },
    attendees: [{ firstName: "Jane", lastName: "Doe", email: "jane.doe@acme.example", company: "Acme Inc.", title: "CTO", ticketTypeId: String(delegate._id) }, { firstName: "Raj", lastName: "", email: "raj@" }] });
  let c = await one(id(1));
  assert.equal(await M.AbandonedCart.countDocuments({ cartId: id(1) }), 1);
  assert.equal(c.booker.email, "jane.doe@acme.example");
  assert.equal(c.hasContact, true);
  assert.equal(c.step, "details");
  assert.equal(c.promoCode, "VIP10");
  assert.equal(c.attendees.length, 2);
  assert.equal(c.attendees[1].email, "");
  assert.equal(c.saves, 2);
  assert.equal(new Date(c.firstSeenAt).getTime(), new Date(first.firstSeenAt).getTime());
  assert.ok(new Date(c.lastSeenAt) >= new Date(first.lastSeenAt));

  await save({ cartId: id(1), eventKey: EV, items: [], step: "tickets", booker: { name: "", email: "" }, attendees: [] });
  c = await one(id(1));
  assert.equal(c.booker.email, "jane.doe@acme.example");
  assert.equal(c.booker.company, "Acme Inc.");
  assert.equal(c.items.length, 1);
  assert.equal(c.attendees.length, 2);
  assert.equal(c.step, "details");
});

test("saves that overlap and arrive out of order: the newest one stays, a late older one changes nothing", { skip }, async () => {
  const items = [{ ticketTypeId: String(delegate._id), quantity: 1 }];
  const typed = (seq, first, last, email) => ({ cartId: id(77), eventKey: EV, items, step: "details", seq,
    booker: { name: [first, last].filter(Boolean).join(" "), email },
    attendees: [{ firstName: first, lastName: last, email }] });
  // What the website sends while someone types first name, last name, email: three saves, each with every answer so far.
  const a = typed(1000, "Staging", "", "");
  const b = typed(1001, "Staging", "Tester", "");
  const c3 = typed(1002, "Staging", "Tester", "staging.tester@example.test");
  // The newest lands first, the older two after it.
  await save(c3);
  await save(b);
  await save(a);
  let c = await one(id(77));
  assert.equal(c.booker.name, "Staging Tester");
  assert.equal(c.booker.email, "staging.tester@example.test");
  assert.equal(c.hasContact, true);
  assert.equal(c.attendees[0].lastName, "Tester");
  assert.equal(c.clientSeq, 1002);
  assert.equal(c.saves, 1);

  // All at once, many times over: whatever order they are handled in, the newest is what is kept.
  for (let round = 0; round < 5; round++) {
    const n = 2000 + round * 10;
    await Promise.all([
      save(typed(n, "Staging", "", "")),
      save(typed(n + 2, "Staging", "Tester", `round${round}@example.test`)),
      save(typed(n + 1, "Staging", "Tester", "")),
    ]);
    c = await one(id(77));
    assert.equal(c.booker.email, `round${round}@example.test`);
    assert.equal(c.clientSeq, n + 2);
    assert.equal(await M.AbandonedCart.countDocuments({ cartId: id(77) }), 1);
  }

  // Three first saves of a brand-new cart at once.
  await Promise.all([
    save({ ...typed(10, "New", "", ""), cartId: id(78) }),
    save({ ...typed(12, "New", "Cart", "new.cart@example.test"), cartId: id(78) }),
    save({ ...typed(11, "New", "Cart", ""), cartId: id(78) }),
  ]);
  c = await one(id(78));
  assert.equal(c.booker.email, "new.cart@example.test");
  assert.equal(await M.AbandonedCart.countDocuments({ cartId: id(78) }), 1);

  // A page that sends no number (an older copy of the website) still saves, as before.
  await save({ cartId: id(77), eventKey: EV, items, step: "details", booker: { name: "Staging Tester", email: "later@example.test" }, attendees: [] });
  c = await one(id(77));
  assert.equal(c.booker.email, "later@example.test");
  await M.AbandonedCart.deleteMany({ cartId: { $in: [id(77), id(78)] } });
});

test("the page closing: sendBeacon's text/plain body is saved too", { skip }, async () => {
  const r = await save(JSON.stringify({ cartId: id(2), eventKey: EV, items: [{ ticketTypeId: String(delegate._id), quantity: 1 }], booker: { email: "omar@globex.example", phone: "+1 604 555 0101" }, step: "details" }), { type: "text/plain;charset=UTF-8" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c = await one(id(2));
  assert.equal(c.booker.email, "omar@globex.example");
  assert.equal(c.booker.phone, "+1 604 555 0101");
  assert.equal((await save("not json", { type: "text/plain" })).status, 400);
});

test("bad input is refused, bots are thanked and not saved, an empty cart makes no row, unknown ticket types are dropped", { skip }, async () => {
  assert.equal((await save({ eventKey: EV })).status, 400);
  assert.equal((await save({ cartId: "x", eventKey: EV })).status, 400);
  assert.equal((await save({ cartId: { $ne: "" }, eventKey: EV, booker: { email: "a@b.example" } })).status, 400);
  const bot = await save({ cartId: id(3), eventKey: EV, booker: { email: "bot@spam.example" }, _hp: "http://spam.example" });
  assert.deepEqual(bot.body, { ok: true });
  assert.equal(await one(id(3)), null);
  const empty = await save({ cartId: id(4), eventKey: EV, items: [], step: "tickets" });
  assert.deepEqual(empty.body, { ok: true });
  assert.equal(await one(id(4)), null);
  await save({ cartId: id(5), eventKey: EV, items: [{ ticketTypeId: "64b0000000000000000000ff", quantity: 3 }], booker: { email: "kim@initech.example" } });
  const c = await one(id(5));
  assert.equal(c.items.length, 0);
  assert.equal(c.valueCents, 0);
});

test("limits: one address can't flood the list with made-up carts", { skip }, async () => {
  const ip = "10.9.9.9";
  let refused = 0;
  for (let i = 0; i < 34; i++) {
    const r = await save({ cartId: id(1000 + i), eventKey: EV, booker: { email: `flood${i}@spam.example` } }, { ip });
    if (r.status === 429) refused++;
  }
  assert.equal(refused, 4);
  assert.equal(await M.AbandonedCart.countDocuments({ "booker.email": /^flood/ }), 30);
  await M.AbandonedCart.deleteMany({ "booker.email": /^flood/ });
});

test("pressing Pay: the cart remembers the order and reaches \"payment\"; still abandoned until it is paid", { skip }, async () => {
  // No Stripe key in the test, so the paid checkout can't run here: this is what routes/orders.js does once the
  // order is written (the free order below goes through the route itself).
  const { noteCheckoutStarted } = await import("../services/abandonedCartStore.js");
  const order = await M.Order.create({
    booker: { name: "Jane Doe", email: "jane.doe@acme.example" }, eventKey: EV, cartId: id(1), status: "pending",
    items: [{ ticketTypeId: delegate._id, name: "Delegate", slug: "delegate", unitPriceCents: 34900, quantity: 1 }],
    attendees: [{ firstName: "Jane", lastName: "Doe", email: "jane.doe@acme.example", ticketTypeId: delegate._id }],
    amounts: { subtotalCents: 34900, totalCents: 34900, currency: "CAD" },
  });
  await noteCheckoutStarted(order);
  const c = await waitFor(async () => { const x = await one(id(1)); return x.step === "payment" ? x : null; });
  assert.ok(c, "the cart reached payment");
  assert.equal(c.orderId, String(order._id));
  assert.equal(c.converted, false);
  const list = await call("GET", "/api/console/abandoned-carts", undefined, { as: sam });
  const row = list.body.rows.find((x) => x.booker.email === "jane.doe@acme.example");
  assert.equal(row.orderStarted, true);
  assert.equal(row.stepLabel, "Sent to payment");
});

test("paid: the cart is converted, with the booker's other cart for that event; another event's cart stays", { skip }, async () => {
  // Jane also started on another device (its own cart id), and looked at Montreal.
  await save({ cartId: id(6), eventKey: EV, items: [{ ticketTypeId: String(delegate._id), quantity: 1 }], booker: { email: "jane.doe@acme.example" } });
  await save({ cartId: id(7), eventKey: OTHER, booker: { email: "jane.doe@acme.example" } });
  const order = await M.Order.findOne({ cartId: id(1) });
  const out = await fulfilOrder(order, { id: "cs_test_1", payment_intent: "pi_test_1", amount_total: 36645 });
  assert.equal(out.fulfilled, true, JSON.stringify(out));
  const [a, b, other] = await Promise.all([one(id(1)), one(id(6)), one(id(7))]);
  assert.equal(a.converted, true);
  assert.ok(a.convertedAt);
  assert.equal(b.converted, true);
  assert.equal(other.converted, false);
  // A late save from the tab they left open changes nothing and tells the website to start a new cart.
  const late = await save({ cartId: id(1), eventKey: EV, booker: { email: "someone.else@acme.example" } });
  assert.deepEqual(late.body, { ok: true, done: true });
  assert.equal((await one(id(1))).booker.email, "jane.doe@acme.example");
  // A second delivery of the same payment is harmless.
  assert.equal((await fulfilOrder(await M.Order.findById(order._id), null)).alreadyFulfilled, true);
});

test("a free order is fulfilled at once and its cart is converted", { skip }, async () => {
  await save({ cartId: id(8), eventKey: EV, items: [{ ticketTypeId: String(free._id), quantity: 1 }], booker: { email: "bea.buyer@example.com" }, step: "details" });
  const r = await call("POST", "/api/orders/multi-checkout", {
    eventKey: EV, cartId: id(8), booker: { name: "Bea Buyer", email: "bea.buyer@example.com" },
    items: [{ ticketTypeId: String(free._id), quantity: 1 }],
    attendees: [{ firstName: "Bea", lastName: "Buyer", email: "bea.buyer@example.com", ticketTypeId: String(free._id) }],
  }, { as: buyer });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.free, true);
  const c = await one(id(8));
  assert.equal(c.converted, true);
  assert.equal(c.orderId, r.body.orderId);
});

test("a checkout without a cart id (the apps, older pages) works as before", { skip }, async () => {
  const r = await call("POST", "/api/orders/multi-checkout", {
    eventKey: EV, cartId: "not a cart id", booker: { name: "Bea Buyer", email: "bea.buyer@example.com" },
    items: [{ ticketTypeId: String(free._id), quantity: 1 }],
    attendees: [{ firstName: "Bea", lastName: "Buyer", email: "bea.buyer@example.com", ticketTypeId: String(free._id) }],
  }, { as: buyer });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await M.Order.findById(r.body.orderId).lean()).cartId, undefined);
});

test("the staff list: staff only, never converted carts, contact only unless asked, filters and counts", { skip }, async () => {
  assert.equal((await call("GET", "/api/console/abandoned-carts")).status, 401);
  assert.equal((await call("GET", "/api/console/abandoned-carts", undefined, { as: pat })).status, 403);
  // An anonymous cart (tickets, no contact).
  await save({ cartId: id(9), eventKey: EV, items: [{ ticketTypeId: String(delegate._id), quantity: 3 }] });

  const r = await call("GET", `/api/console/abandoned-carts?eventKey=${EV}`, undefined, { as: sam });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const emails = r.body.rows.map((x) => x.booker.email).sort();
  assert.deepEqual(emails, ["kim@initech.example", "omar@globex.example"], "Jane and Bea bought; the anonymous cart is not listed");
  assert.equal(r.body.total, 2);
  assert.equal(r.body.counts.new, 2);
  assert.equal(r.body.counts.noContact, 1);
  assert.equal(r.body.counts.valueCents, 34900);
  assert.equal(r.body.canExport, false);
  assert.deepEqual(r.body.statuses.map((s) => s.key), ["new", "contacted", "closed"]);
  assert.equal(JSON.stringify(r.body).includes("cart_test_"), false, "cart ids stay on the server");
  const omar = r.body.rows.find((x) => x.booker.email === "omar@globex.example");
  assert.deepEqual(omar.items, [{ name: "Delegate", quantity: 1, unitPriceCents: 34900 }]);
  assert.equal(omar.booker.phone, "+1 604 555 0101");

  const all = await call("GET", `/api/console/abandoned-carts?eventKey=${EV}&show=all`, undefined, { as: mia });
  assert.equal(all.body.total, 3);
  assert.equal(all.body.canExport, true);
  const q = await call("GET", "/api/console/abandoned-carts?q=globex", undefined, { as: sam });
  assert.deepEqual(q.body.rows.map((x) => x.booker.email), ["omar@globex.example"]);
  const montreal = await call("GET", `/api/console/abandoned-carts?eventKey=${OTHER}`, undefined, { as: sam });
  assert.deepEqual(montreal.body.rows.map((x) => x.booker.email), ["jane.doe@acme.example"]);
});

test("follow-up status: any staff sets it, it is audited, and it filters", { skip }, async () => {
  const list = await call("GET", "/api/console/abandoned-carts?q=globex", undefined, { as: sam });
  const row = list.body.rows[0];
  assert.equal((await call("PATCH", `/api/console/abandoned-carts/${row.id}`, { status: "contacted" })).status, 401);
  assert.equal((await call("PATCH", `/api/console/abandoned-carts/${row.id}`, { status: "contacted" }, { as: pat })).status, 403);
  assert.equal((await call("PATCH", `/api/console/abandoned-carts/${row.id}`, { status: "deleted" }, { as: sam })).status, 400);
  assert.equal((await call("PATCH", "/api/console/abandoned-carts/nope", { status: "closed" }, { as: sam })).status, 404);
  const r = await call("PATCH", `/api/console/abandoned-carts/${row.id}`, { status: "contacted" }, { as: sam });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.row.status, "contacted");
  assert.equal(r.body.row.statusBy, "Sam Staff");
  const audit = await M.AdminAudit.findOne({ action: "abandoned_cart_status" }).lean();
  assert.equal(audit.detail, "new → contacted");
  assert.equal(JSON.stringify(audit).includes("globex"), false, "no contact details in the audit log");
  const contacted = await call("GET", "/api/console/abandoned-carts?status=contacted", undefined, { as: sam });
  assert.deepEqual(contacted.body.rows.map((x) => x.booker.email), ["omar@globex.example"]);
  assert.equal(contacted.body.counts.contacted, 1);
  // The buyer coming back keeps staff's status.
  await save({ cartId: id(2), eventKey: EV, booker: { name: "Omar Haddad" } });
  const c = await one(id(2));
  assert.equal(c.status, "contacted");
  assert.equal(c.booker.name, "Omar Haddad");
});

test("the CSV: management only, audited, formula-safe", { skip }, async () => {
  assert.equal((await call("GET", "/api/console/abandoned-carts/export", undefined, { as: sam })).status, 403);
  await save({ cartId: id(10), eventKey: EV, booker: { name: "=cmd|' /C calc'!A0", email: "eve@initech.example" } });
  const r = await call("GET", `/api/console/abandoned-carts/export?eventKey=${EV}`, undefined, { as: mia });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /text\/csv/);
  assert.match(r.headers.get("content-disposition"), /ttfc-abandoned-carts-\d{4}-\d{2}-\d{2}\.csv/);
  const lines = String(r.body).replace("﻿", "").trim().split("\r\n");
  assert.equal(lines.length, 4, "header + Omar, Kim, Eve");
  assert.ok(lines.some((l) => l.includes("omar@globex.example") && l.includes("Contacted")));
  assert.ok(lines.some((l) => l.includes("'=cmd")));
  assert.equal(String(r.body).includes("jane.doe@acme.example"), false);
  const audit = await M.AdminAudit.findOne({ action: "abandoned_carts_export" }).lean();
  assert.equal(audit.detail, "3 rows");
});

test("nobody is emailed about a cart: only the two orders' own emails went out", { skip }, async () => {
  const about = outbox.filter((m) => /cart|abandon|forgot|still thinking/i.test(m.subject));
  assert.deepEqual(about, []);
  for (const m of outbox) for (const to of m.to) assert.ok(["jane.doe@acme.example", "bea.buyer@example.com"].includes(to), `unexpected email to ${to}`);
});

test("rows are removed 180 days after the buyer last touched the cart (TTL index)", { skip }, async () => {
  const idx = await M.AbandonedCart.collection.indexes();
  const ttl = idx.find((i) => i.key?.lastSeenAt === 1);
  assert.equal(ttl?.expireAfterSeconds, 180 * 86400);
});
