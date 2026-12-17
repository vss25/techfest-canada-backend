import express from "express";
import Attendee from "../models/Attendee.js";
import Order from "../models/Order.js";
import User from "../models/User.js";
import { requireManagementAdmin } from "../middleware/adminAuth.js";
import { recordAudit } from "../services/auditLog.js";
import { clearPassIndex } from "../services/rightsStore.js";
import { forgetDirectory } from "../services/directoryCache.js";

/* =========================================================
   /api/admin/orders — multi-attendee orders, management only (Dec 16 2026)
   ---------------------------------------------------------
   The owner, after the end-to-end test left two free test orders counting as sold: "Yes, build it"
   (a way to void an order).

   GET  /?eventKey=&status=&page=     orders, newest first (50 a page)
   POST /:id/void { confirm: "VOID", reason? }
        Voids a FREE order (total $0: a 100% code, a test). The order becomes "voided", so it no
        longer counts as sold, toward capacity or as a use of its code (services/ticketSales.js and
        routes/orders.js count only "paid" / "fulfilled"); its passes are marked refundedAt, which
        takes away app access, the directory, sign-in by pass ID and the door scan exactly as a
        Stripe refund does (services/refunds.js). Nothing is deleted and no email is sent.
        An order that took money can't be voided here (409 `paid_order`): refund it in Stripe, and
        the refund webhook does the rest. Voiding twice changes nothing (`already: true`).
   To undo a void made by mistake: set the order back to "fulfilled" and unset refundedAt on its
   passes (the same as undoing a refund).
   Tests: test/admin-orders-db.test.js.
========================================================= */

const router = express.Router();
router.use(requireManagementAdmin);

const PAGE = 50;
const STATUSES = ["pending", "paid", "fulfilled", "failed", "refunded", "voided"];
const str = (v) => (v === null || v === undefined ? "" : String(v));
const isId = (v) => /^[a-f0-9]{24}$/i.test(str(v));
const wrap = (where, fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (err) { console.error(`ADMIN ORDERS ${where} ERROR:`, err?.message || err); res.status(500).json({ error: "Server error" }); }
};

const dto = (o) => ({
  id: str(o._id),
  eventKey: o.eventKey,
  status: o.status,
  booker: { name: o.booker?.name || "", email: o.booker?.email || "" },
  items: (o.items || []).map((i) => ({ name: i.name, slug: i.slug || "", quantity: i.quantity, unitPriceCents: i.unitPriceCents })),
  tickets: (o.items || []).reduce((n, i) => n + (i.quantity || 0), 0),
  attendees: (o.attendees || []).map((a) => ({ name: `${a.firstName || ""} ${a.lastName || ""}`.trim(), email: a.email || "", ticketId: a.ticketId || "" })),
  subtotalCents: o.amounts?.subtotalCents || 0,
  totalCents: o.amounts?.totalCents || 0,
  currency: o.amounts?.currency || "CAD",
  promoCode: o.promoCode || "",
  free: (o.amounts?.totalCents || 0) === 0,
  createdAt: o.createdAt || null,
  fulfilledAt: o.fulfilledAt || null,
  refundedAt: o.refundedAt || null,
  voidedAt: o.voidedAt || null,
  voidedBy: o.voidedBy || "",
  voidReason: o.voidReason || "",
});

router.get("/", wrap("LIST", async (req, res) => {
  const filter = {};
  const eventKey = str(req.query.eventKey).trim();
  if (eventKey) filter.eventKey = eventKey;
  const status = str(req.query.status).trim();
  if (status) {
    if (!STATUSES.includes(status)) return res.status(400).json({ error: `status must be one of: ${STATUSES.join(", ")}` });
    filter.status = status;
  }
  const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
  const [total, rows] = await Promise.all([
    Order.countDocuments(filter),
    Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * PAGE).limit(PAGE).lean(),
  ]);
  res.json({ page, pageSize: PAGE, total, orders: rows.map(dto) });
}));

router.post("/:id/void", wrap("VOID", async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Order not found" });
  if (req.body?.confirm !== "VOID") return res.status(400).json({ error: 'Send confirm: "VOID" to void this order', code: "confirm_required" });
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (order.status === "voided") return res.json({ order: dto(order.toObject()), already: true, passes: 0, tickets: 0 });
  if ((order.amounts?.totalCents || 0) > 0 || order.stripePaymentIntentId) {
    return res.status(409).json({ error: "This order took a payment. Refund it in Stripe: the refund removes the passes and the sale.", code: "paid_order" });
  }
  if (!["paid", "fulfilled"].includes(order.status)) {
    return res.status(409).json({ error: `Only an issued order can be voided; this one is "${order.status}".`, code: "not_issued" });
  }

  const now = new Date();
  const reason = str(req.body?.reason).replace(/\s+/g, " ").trim().slice(0, 200);
  const by = req.user?.name || req.user?.email || "";
  // The order first: from here it sells nothing, and a late fulfilment retry skips it (services/orderFulfilment.js).
  const claimed = await Order.findOneAndUpdate(
    { _id: order._id, status: { $in: ["paid", "fulfilled"] } },
    { $set: { status: "voided", voidedAt: now, voidedBy: by, voidReason: reason } },
    { returnDocument: "after" }
  );
  if (!claimed) {
    const fresh = await Order.findById(order._id).lean();
    return res.json({ order: dto(fresh), already: fresh?.status === "voided", passes: 0, tickets: 0 });
  }

  // Its passes count for nothing, like a refund's (Attendee.refundedAt, and a claimed pass's copy on the account).
  const passFilter = { "details.orderId": str(order._id) };
  const ids = (await Attendee.find(passFilter).select("ticketId").lean()).map((a) => a.ticketId).filter(Boolean);
  const passes = await Attendee.updateMany({ ...passFilter, refundedAt: null }, { $set: { refundedAt: now } });
  let tickets = { modifiedCount: 0 };
  if (ids.length) {
    tickets = await User.updateMany(
      { tickets: { $elemMatch: { ticketId: { $in: ids }, refundedAt: null } } },
      { $set: { "tickets.$[t].refundedAt": now } },
      { arrayFilters: [{ "t.ticketId": { $in: ids }, "t.refundedAt": null }] }
    );
  }
  clearPassIndex();
  forgetDirectory();

  recordAudit(req, "update", "order", str(order._id),
    `Voided a free order for ${order.eventKey}: ${claimed.items.reduce((n, i) => n + (i.quantity || 0), 0)} ticket(s), ${passes.modifiedCount || 0} pass(es) removed${claimed.promoCode ? `, code ${claimed.promoCode}` : ""}${reason ? ` (${reason})` : ""}`);
  res.json({ order: dto(claimed.toObject()), already: false, passes: passes.modifiedCount || 0, tickets: tickets.modifiedCount || 0 });
}));

export default router;
