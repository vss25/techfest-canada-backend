import express from "express";
import Stripe from "stripe";
import User from "../models/User.js";
import Attendee from "../models/Attendee.js";
import TicketInventory from "../models/TicketInventory.js";
import Promo from "../models/Promo.js";
import Order from "../models/Order.js";
import { fulfilOrder } from "../services/orderFulfilment.js";
import crypto from "crypto";

import { sendTicketEmail } from "../services/emailService.js";
import { detailsFromMetadata, displayName } from "../services/attendeeDetails.js";
import { sendResetPasswordEmail } from "../services/emailService.js";
import { depositFromSession } from "../services/pavilionApplications.js";
import { recordDeposit, linkDeposits } from "../services/pavilionDeposits.js";
import { effectiveExtras, extrasOverride, EXTRA_SELECT } from "../services/passExtras.js";
import { isSpeakerPass, typeInfo } from "../services/teamRoles.js";
import { loadExhibitors } from "../services/exhibitorCache.js";
import CampaignSend from "../models/CampaignSend.js";
import { makePurchaseAlerter, alertStore, lazyResend } from "../services/purchaseAlert.js";
import { refundFromCharge, setRefundSessionLookup } from "../services/refunds.js";

/** The buyer's person types and VIP flag as the apps see them (a pass marked VIP or Media counts), for the
    pass extras on a new or upgraded pass (services/passExtras.js: the CxO Breakfasts for speakers and VIPs, all four for Media). */
async function holderOf(user) {
  const { types, vip } = typeInfo(user, await loadExhibitors().catch(() => null));
  return { types, vip };
}

const router = express.Router();

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// The organisers' "New ticket" email (services/purchaseAlert.js): once per paid ticket or booth checkout,
// in the background after the buyer's own email. It never throws, so it can't hold up or fail anything here.
const alertPurchase = makePurchaseAlerter({
  store: alertStore(CampaignSend),
  resend: lazyResend(),
  accountFor: async ({ userId, email }) => {
    if (/^[a-f0-9]{24}$/i.test(userId) && await User.exists({ _id: userId })) return "signed-in";
    if (email && await User.exists({ email })) return "exists";
    return "none";
  },
});

/* A booth leaves no ticket to look up, so each booth checkout claims one CampaignSend row first
   (campaign BOOTH_CLAIM, the session id in `email`; the unique index in models/CampaignSend.js).
   Stripe delivering the same event again, or twice at once, finds the row and stops before the code,
   the booth count and the buyer's email are counted a second time. */
export const BOOTH_CLAIM = "booth-purchase-2026";
const boothKey = (session) => String(session.id).toLowerCase();

/** True when this delivery is the first for the booth checkout (it made the claim row). */
export async function claimBoothSession(session, model = CampaignSend) {
  try {
    await model.create({
      campaign: BOOTH_CLAIM, email: boothKey(session), name: String(session.metadata?.tier || ""),
      status: "sending", attempts: 1, lastTriedAt: new Date(),
    });
    return true;
  } catch (err) {
    if (err?.code === 11000) return false;
    throw err;
  }
}

// Refunds (Dec 10 2026, services/refunds.js): the Checkout Session a refunded PaymentIntent paid, for orders and
// tickets from before the order kept its PaymentIntent. One read from Stripe, only when a refund arrives.
setRefundSessionLookup(async (paymentIntent) => {
  const list = await stripe.checkout.sessions.list({ payment_intent: paymentIntent, limit: 1 });
  return list?.data?.[0] || null;
});

// ⚠️ raw body required for Stripe - handle both Buffer and string
router.post("/stripe", async (req, res) => {

  // Handle both Buffer (from express.raw) and string
  const rawBody = req.body;
  const bodyString = Buffer.isBuffer(rawBody) ? rawBody.toString('utf-8') : rawBody;
  
  const sig = req.headers["stripe-signature"];

  let event;

  try {
    event = stripe.webhooks.constructEvent(
      bodyString,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error("❌ Webhook signature failed:", err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  // ====================================================
  // REFUND (Dec 10 2026, the owner: "enable it")
  // ====================================================
  // `charge.refunded` arrives for every refund of a charge, with the running total. A full refund marks the order
  // and its passes refunded (they count for nothing from then on); a partial one is noted and removes nothing
  // (services/refunds.js). The event must be switched on for this endpoint in the Stripe dashboard. Same
  // signature check as every other event (above). A failure answers 500 so Stripe delivers it again (safe to repeat).
  if (event.type === "charge.refunded") {
    try {
      const r = await refundFromCharge(event.data.object);
      if (r.matched) console.log(r.full ? "↩️  Refund: order / passes marked refunded" : "↩️  Partial refund noted (no pass removed)", r.orderId || "");
      return res.json({ received: true });
    } catch (err) {
      console.error("❌ Refund handling failed:", err);
      return res.status(500).json({ retry: true });
    }
  }

  // ====================================================
  // PAYMENT SUCCESS
  // ====================================================
  // Multi-attendee orders paid later (bank debits and other delayed methods):
  // fulfilled when the money actually arrives (Nov 2026).
  if (event.type === "checkout.session.async_payment_succeeded" && event.data?.object?.metadata?.orderId) {
    try {
      const order = await Order.findById(event.data.object.metadata.orderId);
      if (!order) return res.json({ received: true });
      const r = await fulfilOrder(order, event.data.object);
      if (r?.inProgress) return res.status(503).json({ retry: true });
      return res.json({ received: true });
    } catch (err) {
      console.error("❌ Order fulfilment failed (async payment):", err);
      return res.status(500).json({ retry: true });
    }
  }

  if (event.type === "checkout.session.completed") {

    try {

      const session = event.data.object;

      // India Pavilion $500 deposit: no ticket or booth. Record it and mark the
      // matching application as paid (services/pavilionDeposits.js). If this
      // fails, Admin → India Pavilion reads it back from Stripe anyway.
      if (session.metadata?.type === "pavilion-deposit") {
        const dep = depositFromSession(session);
        if (dep) {
          await recordDeposit(dep, "webhook");
          await linkDeposits();
          console.log("✅ Pavilion deposit recorded:", session.id);
        }
        return res.json({ received: true });
      }

      // Multi-attendee orders (routes/orders.js): the session carries the
      // order's id in its metadata — a key the single-ticket checkout never
      // sets, so this branch can only ever fire for an order checkout.
      // Fulfil the order (one pass per attendee, a ticket email to each,
      // one invoice to the booker; services/orderFulfilment.js is
      // idempotent) and stop: nothing below applies — there is no single
      // tier, no TicketInventory row and no legacy ticket for an order.
      if (session.metadata?.orderId) {
        // Not paid yet (a delayed payment method): wait for
        // checkout.session.async_payment_succeeded above.
        if (session.payment_status && session.payment_status !== "paid" && session.payment_status !== "no_payment_required") {
          console.log("⏳ Order awaiting payment:", session.metadata.orderId);
          return res.json({ received: true });
        }
        const order = await Order.findById(session.metadata.orderId);
        if (order) {
          const r = await fulfilOrder(order, session);
          // Another delivery is fulfilling it right now: ask Stripe to try
          // again later, so a delivery that dies midway is resumed (Nov 2026;
          // this used to answer 200 and nothing ever retried).
          if (r?.inProgress) return res.status(503).json({ retry: true });
          console.log("✅ Multi-attendee order fulfilled:", session.metadata.orderId);
        } else {
          console.error("❌ Webhook orderId not found:", session.metadata.orderId);
        }
        return res.json({ received: true });
      }

      const tier = session.metadata.tier;
      const userId = session.metadata.userId;
      const purchaseType = session.metadata.type || "ticket";

      const email = session.customer_details?.email;
      // The checkout form's answers (job, company, topics…) ride along as metadata
      const details = detailsFromMetadata(session.metadata);
      const name = displayName(details, session.customer_details?.name) || "Guest";

      const isBooth = purchaseType === "booth";
      const paidAt = event.created ? new Date(event.created * 1000) : new Date();

      if (!tier) {
        console.error("❌ Missing tier metadata");
        return res.json({ received: true });
      }

      // ================= ONCE PER SESSION =================
      // Stripe can deliver the same event more than once. One paid session
      // = one ticket (or one upgrade), and it's counted in inventory once.
      if (!isBooth && purchaseType !== "upgrade") {
        const alreadyIssued = await Attendee.exists({ stripeSessionId: session.id })
          || await User.exists({ "tickets.stripeSessionId": session.id });
        if (alreadyIssued) {
          console.log("↩️  Ticket already issued for session", session.id);
          return res.json({ received: true });
        }
      }
      if (isBooth && !(await claimBoothSession(session))) {
        console.log("↩️  Booth already confirmed for session", session.id);
        return res.json({ received: true });
      }
      if (purchaseType === "upgrade") {
        const owner = userId ? await User.findById(userId).select("tickets").lean() : null;
        const t = owner?.tickets?.find((x) => x.ticketId === session.metadata.upgradeFrom);
        if (t && t.type === tier) {
          console.log("↩️  Upgrade already applied for session", session.id);
          return res.json({ received: true });
        }
      }

      // ================= PROMO CODE: count a use only once it's paid =================
      if (session.metadata.promoCode) {
        await Promo.updateOne({ code: String(session.metadata.promoCode).toUpperCase() }, { $inc: { timesUsed: 1 } });
      }

      // ================= INVENTORY UPDATE =================

      const inventory = await TicketInventory.findOne({ tier });

      if (!inventory) {

        console.error("❌ Inventory not found for tier:", tier);

      } else {

        if (inventory.sold >= inventory.total) {

          console.error("❌ Attempted oversell for tier:", tier);

        } else {

          inventory.sold += 1;
          await inventory.save();

          console.log("📦 Inventory updated:", tier);

        }

      }

      // ================= CREATE TICKET (only for tickets, not booths) =================

      if (purchaseType === "upgrade") {
        // ================= PASS UPGRADE: same ticketId, new type =================
        const fromTier = session.metadata.fromTier;
        const ticketId = session.metadata.upgradeFrom;
        const user = userId ? await User.findById(userId) : null;
        const ticket = user?.tickets?.find((t) => t.ticketId === ticketId);
        // A Speaker Pass (internal, never sold) never took a seat from the inventory: none to give back.
        if (fromTier && !(ticket && isSpeakerPass(ticket))) {
          await TicketInventory.updateOne({ tier: fromTier, sold: { $gt: 0 } }, { $inc: { sold: -1 } });
        }
        if (ticket) {
          ticket.upgradedFrom = ticket.type;
          ticket.type = tier;
          await user.save();
          await Attendee.updateMany({ ticketId }, { $set: { ticketType: tier } });
          console.log("⬆️ Ticket upgraded:", ticketId, fromTier, "→", tier);
          if (email || user.email) {
            // The upgraded pass's extras (CxO Breakfasts, luncheons, Gala, Awards): staff's switches on this ticket
            // where set, else the new pass's rules (services/passExtras.js).
            const holder = await holderOf(user);
            const extras = await Attendee.findOne({ ticketId }).select(EXTRA_SELECT).lean()
              .then((a) => effectiveExtras({ ticketType: tier, ...holder, override: extrasOverride(ticket, a) }))
              .catch(() => undefined);
            await sendTicketEmail({
              email: email || user.email,
              name: displayName(ticket.details, user.name) || name,
              firstName: ticket.details?.firstName || details?.firstName,
              ticketId,
              tier,
              purchaseDate: ticket.purchaseDate,
              cxoBreakfast: extras?.cxo,
              extras,
            });
          }
        } else {
          console.error("❌ Upgrade paid but ticket not found:", ticketId, userId);
        }
      } else if (!isBooth) {
        const ticketId = crypto.randomBytes(6).toString("hex");
        // A speaker or VIP buyer gets the CxO Breakfasts with it, a Media buyer all four extras (services/passExtras.js); else the pass's rules.
        let buyerTypes = [];
        let buyerVip = false;
        let onAccount = false;

        // If user purchased while logged in → attach ticket to account
        if (userId && userId !== "guest") {

          const user = await User.findById(userId);

          if (user) {
            ({ types: buyerTypes, vip: buyerVip } = await holderOf(user));

            user.tickets.push({
              ticketId,
              type: tier,
              stripeSessionId: session.id,
              promoCode: session.metadata.promoCode || "",
              ...(details ? { details } : {}),
              purchaseDate: new Date()
            });

            await user.save();
            onAccount = true;

            console.log("🎟 Ticket attached to user:", userId);

          }

        } else {
          // Guest purchase - create Attendee record
          const attendee = new Attendee({
            name: name || "Guest",
            email: email,
            ticketId,
            ticketType: tier,
            stripeSessionId: session.id,
            promoCode: session.metadata.promoCode || "",
            ...(details ? { details } : {}),
            purchaseDate: new Date()
          });

          await attendee.save();

          console.log("🎟 Guest attendee created:", email);
        }

        // ================= SEND TICKET EMAIL =================

        if (email) {

          await sendTicketEmail({
            email,
            name,
            firstName: details?.firstName,
            ticketId,
            tier,
            cxoBreakfast: effectiveExtras({ ticketType: tier, types: buyerTypes, vip: buyerVip }).cxo,
            extras: effectiveExtras({ ticketType: tier, types: buyerTypes, vip: buyerVip }),
          });

          console.log("📧 Ticket email sent to:", email);

        } else {

          console.error("❌ Email missing from Stripe session");

        }

        console.log("✅ Ticket created:", ticketId);
        alertPurchase({ session, ticketIds: [ticketId], signedIn: onAccount, paidAt });
      } else {
        // ================= SEND BOOTH PURCHASE EMAIL =================
        
        if (email) {

          await sendTicketEmail({
            email,
            name,
            firstName: details?.firstName,
            ticketId: "BOOTH-" + tier.toUpperCase(),
            tier: tier
          });

          console.log("📧 Booth confirmation email sent to:", email);

        } else {

          console.error("❌ Email missing from Stripe session");

        }

        console.log("✅ Booth purchase confirmed:", tier);
        await CampaignSend.updateOne({ campaign: BOOTH_CLAIM, email: boothKey(session) },
          { $set: { status: "sent", sentAt: new Date(), sends: 1 } }).catch(() => {});
        alertPurchase({ session, paidAt });
      }

    } catch (err) {

      console.error("❌ Webhook processing failed:", err);
      // Ask Stripe to deliver it again (Nov 2026; this answered 200 and the
      // event was lost). Every branch above is safe to re-run: orders resume,
      // tickets / booths / upgrades are once per session.
      return res.status(500).json({ retry: true });

    }

  }

  res.json({ received: true });

});

export default router;

