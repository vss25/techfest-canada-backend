import Attendee from "../models/Attendee.js";
import Order from "../models/Order.js";
import User from "../models/User.js";
import { AdminAudit } from "../models/Admin.js";
import { clearPassIndex } from "./rightsStore.js";
import { forgetDirectory } from "./directoryCache.js";

/* =========================================================
   Refunds remove access (Dec 10 2026)
   ---------------------------------------------------------
   The owner, asked whether a refund should take the pass away:
   "enable it". Refunds are made in the Stripe dashboard (there is
   no refund button in the admin panel); until now the app only
   read them back from Stripe for staff lists, auto-link and connect
   by pass (services/stripeSales.js, a per-server cache), and a
   refunded pass kept its app access.

   Now the Stripe webhook (routes/webhook.js) hears `charge.refunded`
   and calls refundFromCharge here:
     - a FULL refund (the charge says `refunded`, or amount_refunded
       has reached amount) marks the order `refunded` (models/Order.js)
       and every pass it paid for `refundedAt` (Attendee rows, and the
       ticket on an account for a single-ticket checkout). A pass with
       refundedAt counts for nothing: pass level and event reach
       (services/passAccess.js), attendee visibility and the directory
       (services/attendeeVisibility.js, directoryCache.js), auto-link
       (passAutoLink.js), claim-ticket and ticket sign-in
       (routes/ticketAuth.js), connect by pass (passConnect.js) and
       the door scan (routes/checkin.js). The pass index and the
       directory rows are cleared on this server (others follow within
       their minute / 15 s).
     - a PARTIAL refund removes nothing: the amount is noted on the
       order (refundedCents) and audited, so staff can see it. Taking
       one pass of a multi-ticket order away after a partial refund is
       staff's call (hide the pass), not automatic.
   Idempotent: Stripe may deliver the event again; rows already
   marked keep their first refundedAt. Nothing is deleted, and no
   email is sent. To undo a refund marked by mistake, unset
   refundedAt on the passes and set the order back to "fulfilled".
   Tests: test/refunds-db.test.js.
========================================================= */

/** Is this Stripe charge fully refunded? */
export const fullyRefunded = (charge) =>
  !!charge && (charge.refunded === true || (Number(charge.amount) > 0 && Number(charge.amount_refunded) >= Number(charge.amount)));

/* The Checkout Session a PaymentIntent paid, for orders and tickets from before the order kept its PaymentIntent.
   routes/webhook.js sets it (one read from Stripe); unset = only orders that carry stripePaymentIntentId are found. */
let sessionLookup = null;
export function setRefundSessionLookup(fn) { sessionLookup = typeof fn === "function" ? fn : null; }

async function audit(action, targetId, detail) {
  await AdminAudit.create({
    adminId: null, adminName: "Stripe", action, targetType: "order", targetId: String(targetId || ""), detail: String(detail).slice(0, 500),
  }).catch(() => {});
}

/**
 * Apply a Stripe `charge.refunded` event's charge.
 * → { matched: false } (not a ticket payment we know: a booth, a deposit, something else)
 *   { matched: true, full: false, refundedCents }            a partial refund: noted, nothing removed
 *   { matched: true, full: true, orderId, passes, tickets }  passes / account tickets marked refunded now
 */
export async function refundFromCharge(charge, { now = new Date() } = {}) {
  const pi = typeof charge?.payment_intent === "string" ? charge.payment_intent : charge?.payment_intent?.id || "";
  if (!pi) return { matched: false };
  let order = await Order.findOne({ stripePaymentIntentId: pi });
  let sessionId = order?.stripeSessionId || "";
  if (!order && sessionLookup) {
    const session = await sessionLookup(pi);
    sessionId = session?.id || "";
    const orderId = session?.metadata?.orderId;
    if (orderId && /^[a-f0-9]{24}$/i.test(String(orderId))) order = await Order.findById(orderId);
    if (!order && sessionId) order = await Order.findOne({ stripeSessionId: sessionId });
  }
  const passFilter = [
    ...(order ? [{ "details.orderId": String(order._id) }] : []),
    ...(sessionId ? [{ stripeSessionId: sessionId }] : []),
  ];
  if (!passFilter.length) return { matched: false };
  const refundedCents = Number(charge.amount_refunded) || 0;

  if (!fullyRefunded(charge)) {
    // Partial: no access removed. Noted on the order for staff.
    if (order && order.refundedCents !== refundedCents) {
      await Order.updateOne({ _id: order._id }, { $set: { refundedCents } });
      await audit("order_refund_partial", order._id, `Stripe refunded ${(refundedCents / 100).toFixed(2)} of ${(Number(charge.amount) / 100).toFixed(2)} ${String(charge.currency || "").toUpperCase()}: a partial refund, no pass removed`);
    }
    return { matched: !!order || !!(await Attendee.exists({ $or: passFilter })), full: false, refundedCents };
  }

  const passes = await Attendee.updateMany({ $or: passFilter, refundedAt: null }, { $set: { refundedAt: now } });
  // A single-ticket checkout by a signed-in buyer has no pass record: the ticket on the account is marked.
  // A claimed pass's copy on the account is dropped by its ticket ID (the index marks it "refunded") and marked too.
  const ids = (await Attendee.find({ $or: passFilter }).select("ticketId").lean()).map((a) => a.ticketId).filter(Boolean);
  const ticketMatch = { refundedAt: null, $or: [...(sessionId ? [{ stripeSessionId: sessionId }] : []), ...(ids.length ? [{ ticketId: { $in: ids } }] : [])] };
  let tickets = { modifiedCount: 0 };
  if (ticketMatch.$or.length) {
    tickets = await User.updateMany({ tickets: { $elemMatch: ticketMatch } }, { $set: { "tickets.$[t].refundedAt": now } },
      { arrayFilters: [{ "t.refundedAt": null, $or: ticketMatch.$or.map((c) => Object.fromEntries(Object.entries(c).map(([k, v]) => [`t.${k}`, v]))) }] });
  }
  if (order && order.status !== "refunded") {
    await Order.updateOne({ _id: order._id }, { $set: { status: "refunded", refundedAt: now, refundedCents } });
  }
  const changed = (passes.modifiedCount || 0) + (tickets.modifiedCount || 0);
  if (changed || (order && order.status !== "refunded")) {
    await audit("order_refunded", order?._id || sessionId, `Stripe refunded the payment in full: ${passes.modifiedCount || 0} pass(es)${tickets.modifiedCount ? ` and ${tickets.modifiedCount} account ticket(s)` : ""} marked refunded; they no longer count in the app, the directory or at the door`);
  }
  // Rights and the directory read it at once on this server.
  clearPassIndex();
  forgetDirectory();
  return { matched: !!order || changed > 0 || ids.length > 0, full: true, orderId: order ? String(order._id) : "", passes: passes.modifiedCount || 0, tickets: tickets.modifiedCount || 0 };
}
