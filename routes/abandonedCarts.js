import express from "express";
import mongoose from "mongoose";
import AbandonedCart from "../models/AbandonedCart.js";
import TicketType from "../models/TicketType.js";
import { AdminAudit } from "../models/Admin.js";
import { requireAdmin, requireManagement, isManagement } from "../middleware/adminAuth.js";
import { makeLimiter } from "../services/ticketAccess.js";
import { isHoneypotFilled } from "../services/brochureDownloads.js";
import {
  CART_STATUSES, CART_STATUS_LABEL, CART_STEPS, CART_STEP_LABEL, cartHasContent, cartRow, cartUpdate, cartsCsv, cartsFilter,
  cleanCartSave, cleanCartStatus, saveFilter,
} from "../services/abandonedCarts.js";

/* =========================================================
   Abandoned carts (Dec 16 2026). The owner: "I want the abandoned cart
   session saved especially when someone adds their email or contact details".

   Public (no sign-in), mounted at /api/orders/cart (before /api/orders):
     POST /  { cartId, eventKey, items: [{ticketTypeId, quantity}], promoCode, booker: {name, email, phone, company},
               attendees: [{firstName, lastName, email, company, title, ticketTypeId}], src_visit, src_first,
               step: tickets | details | payment, _hp }
             JSON, or the same JSON as text/plain (navigator.sendBeacon when the page is closed).
             → 200 { ok: true }            saved (or nothing worth saving yet)
             → 200 { ok: true, done: true } this cart already bought: the website starts a new cart id
             → 400 { ok: false, error } · 429 { ok: false }
             One row per cartId (models/AbandonedCart.js). Ticket names and prices are read from the ticket types,
             never from the request. An empty field never erases a saved one. `seq` (optional, the website's
             save number) keeps a save that arrives late from replacing a newer one. A bot that fills `_hp` gets
             { ok: true } and nothing is saved. Nothing is emailed to anyone, ever, from here.

   The order side (services/abandonedCartStore.js, called from routes/orders.js and services/orderFulfilment.js):
     noteCheckoutStarted(order)  the buyer pressed Pay: the cart's step becomes "payment" and it remembers the order
     markCartConverted(order)    the order was paid (or was free and fulfilled): the cart leaves the list

   Admin (staff), mounted at /api/console/abandoned-carts (Admin › Sales › Abandoned carts):
     GET /?eventKey=&q=&status=new|contacted|closed&step=&show=all&page=
             → { total, page, size, counts: { new, contacted, closed, withContact, noContact, valueCents }, rows,
                 statuses, steps, canExport }   last seen first, 50 a page; carts that bought are never listed;
                 without show=all only carts with an email or a phone number
     GET /export?(same filters)   CSV (management: it holds emails and phone numbers), audited "abandoned_carts_export"
     PATCH /:id { status }        new | contacted | closed (any staff), audited "abandoned_cart_status"
========================================================= */

export const publicRouter = express.Router();
export const adminRouter = express.Router();

/* A buyer typing saves every second or two at most (the website waits for a pause), so these are generous;
   several buyers can share an office address. */
const ipLimiter = makeLimiter({ max: 240, windowMs: 15 * 60 * 1000 });
const cartLimiter = makeLimiter({ max: 300, windowMs: 60 * 60 * 1000 });
// New carts from one address: a flood of made-up cart ids can't fill the list.
const newCartLimiter = makeLimiter({ max: 30, windowMs: 60 * 60 * 1000 });

/** The cart's lines with names and prices from the ticket types (unknown or inactive types are dropped). */
async function pricedLines(items) {
  if (!items.length) return { lines: [], currency: "CAD" };
  const ids = items.map((i) => i.ticketTypeId).filter((id) => mongoose.isValidObjectId(id));
  const types = await TicketType.find({ _id: { $in: ids } }, { name: 1, priceCents: 1, currency: 1 }).lean();
  const typeOf = new Map(types.map((t) => [String(t._id), t]));
  const lines = items.filter((i) => typeOf.has(i.ticketTypeId)).map((i) => {
    const t = typeOf.get(i.ticketTypeId);
    return { ticketTypeId: i.ticketTypeId, name: String(t.name || "Ticket").slice(0, 120), unitPriceCents: Number(t.priceCents) || 0, quantity: i.quantity };
  });
  return { lines, currency: String(types[0]?.currency || "CAD").toUpperCase().slice(0, 3) };
}

/** sendBeacon posts the JSON as text/plain (no CORS preflight when the page is closing). */
function bodyOf(req) {
  if (typeof req.body === "string") {
    try { return JSON.parse(req.body); } catch { return null; }
  }
  return req.body && typeof req.body === "object" ? req.body : null;
}

publicRouter.post("/", express.text({ type: "text/plain", limit: "100kb" }), async (req, res) => {
  try {
    const body = bodyOf(req);
    if (!body) return res.status(400).json({ ok: false, error: "Nothing to save" });
    // The same answer a person gets, so a bot doesn't adapt.
    if (isHoneypotFilled(body)) return res.json({ ok: true });
    const check = cleanCartSave(body);
    if (!check.ok) return res.status(400).json({ ok: false, error: check.error });
    const v = check.value;
    const ip = String(req.ip || "unknown");
    if (!ipLimiter.hit(ip) || !cartLimiter.hit(v.cartId)) return res.status(429).json({ ok: false });

    const existing = await AbandonedCart.findOne({ cartId: v.cartId }).lean();
    if (existing?.converted) return res.json({ ok: true, done: true });
    if (!existing) {
      if (!cartHasContent(v)) return res.json({ ok: true });
      if (!newCartLimiter.hit(ip)) return res.status(429).json({ ok: false });
    }

    const { lines, currency } = await pricedLines(v.items);
    const now = new Date();
    const set = cartUpdate(v, { existing, lines, currency, userAgent: req.headers?.["user-agent"], now });
    // A save that arrives after a newer one (v.seq, see saveFilter) changes nothing: the newer one has every answer.
    if (existing && v.seq && Number(existing.clientSeq) >= v.seq) return res.json({ ok: true });
    const run = () => AbandonedCart.updateOne(
      saveFilter(v),
      { $set: set, $setOnInsert: { cartId: v.cartId, firstSeenAt: now, status: "new" }, $inc: { saves: 1 } },
      { upsert: true, setDefaultsOnInsert: true },
    );
    try {
      await run();
    } catch (err) {
      if (err?.code !== 11000) throw err;
      // Two first saves at once, the cart was converted in between, or a newer save got there first:
      // this one finds the row and writes only if it is the newer of the two (or leaves it be).
      await AbandonedCart.updateOne(saveFilter(v), { $set: set, $inc: { saves: 1 } });
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error("CART SAVE ERROR:", err?.message || err);
    // The buyer never sees this call: a failure must not get in the way of buying.
    return res.status(500).json({ ok: false });
  }
});

/* ---------- Admin ---------- */

adminRouter.use(requireAdmin);

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
  console.error("ABANDONED CARTS ADMIN ERROR:", err?.message || err);
  if (!res.headersSent) res.status(500).json({ error: "Something went wrong. Try again." });
});

const PAGE_SIZE = 50;

adminRouter.get("/", wrap(async (req, res) => {
  const filter = cartsFilter(req.query);
  const page = Math.max(0, Math.floor(Number(req.query.page)) || 0);
  // The counts ignore the status filter (they are the tabs) but follow the event.
  const scope = cartsFilter({ eventKey: req.query.eventKey });
  const [rows, total, byStatus, noContact] = await Promise.all([
    AbandonedCart.find(filter).sort({ lastSeenAt: -1 }).skip(page * PAGE_SIZE).limit(PAGE_SIZE).lean(),
    AbandonedCart.countDocuments(filter),
    AbandonedCart.aggregate([{ $match: scope }, { $group: { _id: "$status", n: { $sum: 1 }, value: { $sum: "$valueCents" } } }]),
    AbandonedCart.countDocuments({ ...cartsFilter({ eventKey: req.query.eventKey, show: "all" }), hasContact: { $ne: true } }),
  ]);
  const counts = { new: 0, contacted: 0, closed: 0, withContact: 0, noContact, valueCents: 0 };
  for (const s of byStatus) {
    if (CART_STATUSES.includes(s._id)) counts[s._id] = s.n;
    counts.withContact += s.n;
    if (s._id !== "closed") counts.valueCents += s.value || 0;
  }
  res.json({
    total, page, size: PAGE_SIZE, counts,
    rows: rows.map(cartRow),
    statuses: CART_STATUSES.map((key) => ({ key, label: CART_STATUS_LABEL[key] })),
    steps: CART_STEPS.map((key) => ({ key, label: CART_STEP_LABEL[key] })),
    canExport: isManagement(req.user),
  });
}));

// Every cart matching the filters, as a spreadsheet. Management only, like the other lists: emails and phone numbers.
adminRouter.get("/export", requireManagement, wrap(async (req, res) => {
  const rows = await AbandonedCart.find(cartsFilter(req.query)).sort({ lastSeenAt: -1 }).limit(5000).lean();
  await AdminAudit.create({
    adminId: req.user._id, adminName: req.user.name, action: "abandoned_carts_export", targetType: "abandoned_cart",
    targetId: String(req.query.eventKey || "all").slice(0, 80), detail: `${rows.length} rows`,
  }).catch(() => {});
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="ttfc-abandoned-carts-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(cartsCsv(rows));
}));

adminRouter.patch("/:id", wrap(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const status = cleanCartStatus(req.body?.status);
  if (!status) return res.status(400).json({ error: "Choose New, Contacted or Closed." });
  const before = await AbandonedCart.findById(req.params.id, { status: 1 }).lean();
  if (!before) return res.status(404).json({ error: "Not found" });
  const row = await AbandonedCart.findByIdAndUpdate(
    req.params.id,
    { $set: { status, statusBy: String(req.user.name || "Staff").slice(0, 80), statusAt: new Date() } },
    { returnDocument: "after", timestamps: false },
  ).lean();
  if (before.status !== status) {
    await AdminAudit.create({
      adminId: req.user._id, adminName: req.user.name, action: "abandoned_cart_status", targetType: "abandoned_cart",
      targetId: String(row._id), detail: `${before.status || "new"} → ${status}`,
    }).catch(() => {});
  }
  res.json({ row: cartRow(row) });
}));
