import { saleState } from "../services/saleWindow.js";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import EventConfig from "../models/EventConfig.js";
import Order from "../models/Order.js";
import TicketType from "../models/TicketType.js";
import { ticketTypeKey } from "../services/ticketTypeDefaults.js";
import { isPass, sellsAt, soldOrReserved } from "../services/ticketSales.js";
import User from "../models/User.js";
import { priceBasket } from "../services/pricingEngine.js";
import { makeLimiter } from "../services/ticketAccess.js";
import { resolveOrderPromo } from "../services/orderPromo.js";
import { fulfilOrder } from "../services/orderFulfilment.js";
import { getStripe, buildTaxConfig, lineTaxFor, HST_PERCENT, TAX_MODE } from "../services/stripeCheckout.js";
import { taxForEvent } from "../services/eventTax.js";
import {
  HOLD_MINUTES,
  LIMIT_REACHED,
  isFull,
  lockPromo,
  promoUsageNow
} from "../services/promoLimits.js";
import { appReturnUrls } from "./payments.js";
import { cleanCartId } from "../services/abandonedCarts.js";
import { noteCheckoutStarted } from "../services/abandonedCartStore.js";

const router = express.Router();

/* =========================================================
   POST /api/orders/multi-checkout — one booker buys N
   tickets for N named attendees in one session (plan §9.2).

   The additive sibling of POST /api/payments/create-checkout
   (which is untouched): the buyer sends ticket types,
   quantities and EVERY attendee's details; the server
   recomputes the price with services/pricingEngine.js
   (client totals are never trusted), writes an Order
   (models/Order.js, status "pending"), and opens a Stripe
   Checkout session carrying the order's id in its metadata.
   The webhook fulfils the order from that metadata
   (routes/webhook.js → services/orderFulfilment.js): one
   pass + ticket email per attendee, one invoice email to
   the booker. An order that prices to $0 (a $0 ticket type
   or a 100%-off code) skips Stripe and is fulfilled at once.
========================================================= */

// The buyer, when signed in (same pattern as routes/payments.js).
async function getUserFromReq(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader) throw new Error("No token");
  const token = authHeader.split(" ")[1];
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  const user = await User.findById(decoded.id);
  if (!user) throw new Error("User not found");
  return user;
}

const EMAIL_RE = /\S+@\S+\.\S+/;
const MAX_TICKETS = 100;

/* Abuse limits (Nov 2026). Checkout creates an Order and, for a $0 order,
   issues passes and sends ticket emails at once, so it is limited per address
   and, for $0 orders, per account. Several buyers share a venue / office
   address, so the address limit is generous. */
const checkoutIpLimiter = makeLimiter({ max: 60, windowMs: 15 * 60 * 1000 });
const freeOrderLimiter = makeLimiter({ max: 5, windowMs: 60 * 60 * 1000 });
const clientIp = (req) => String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim();

/** $0 orders with this code already fulfilled (no Stripe session to count). */
async function freeOrderUses(code) {
  if (!code) return 0;
  return Order.countDocuments({ promoCode: code, "amounts.totalCents": 0, status: { $in: ["paid", "fulfilled"] } });
}

/** The order's lines from the request: `items` (a list), or the
    single-type shorthand `ticketTypeId` + `quantity`. */
function normalizeItems(body) {
  if (Array.isArray(body.items) && body.items.length > 0) {
    return body.items.map((i) => ({
      ticketTypeId: String(i?.ticketTypeId || ""),
      quantity: Math.floor(Number(i?.quantity) || 0)
    }));
  }
  if (body.ticketTypeId) {
    return [
      {
        ticketTypeId: String(body.ticketTypeId),
        quantity: Math.floor(Number(body.quantity) || 0)
      }
    ];
  }
  return [];
}

router.post("/multi-checkout", async (req, res) => {
  let releasePromo = () => {}; // see the usage-limit check below
  try {
    const body = req.body || {};
    const eventKey = typeof body.eventKey === "string" ? body.eventKey.trim() : "";
    if (!eventKey) return res.status(400).json({ error: "eventKey is required" });
    if (!checkoutIpLimiter.hit(clientIp(req))) {
      return res.status(429).json({ error: "Too many checkouts from this connection. Please try again in a few minutes." });
    }

    // ---- Booker (the invoice goes to this person, and only them) ----
    let buyer = null;
    if (req.headers.authorization) {
      try { buyer = await getUserFromReq(req); } catch { buyer = null; }
    }
    const bookerEmail = String(body.booker?.email || buyer?.email || "")
      .trim()
      .toLowerCase();
    const bookerName = String(body.booker?.name || buyer?.name || "").trim();
    if (!EMAIL_RE.test(bookerEmail)) {
      return res.status(400).json({ error: "A valid booker email is required" });
    }

    // ---- Pricing gate: nothing sells while pricing is "to be announced" ----
    // Fails closed: an event with no EventConfig row (Admin › Events) sells nothing.
    const event = await EventConfig.findOne({ eventKey }).lean();
    if (!event || event.settings?.pricingAnnounced !== true) {
      return res.status(409).json({
        error: "Pricing for this event hasn't been announced yet.",
        announced: false
      });
    }

    // ---- Items ----
    const items = normalizeItems(body);
    if (!items.length) return res.status(400).json({ error: "No tickets in this order" });
    const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);
    if (items.some((i) => i.quantity < 1) || totalQuantity > MAX_TICKETS) {
      return res.status(400).json({ error: `Each line needs at least 1 ticket, and an order is at most ${MAX_TICKETS} tickets` });
    }
    if (items.some((i) => !mongoose.isValidObjectId(i.ticketTypeId))) {
      return res.status(404).json({ error: "Ticket type not found" });
    }

    const typeIds = [...new Set(items.map((i) => i.ticketTypeId))];
    // A Briefing without its own ticket types sells the default Briefing set; the order and its
    // passes keep the event's own eventKey, so capacity and sales count per event.
    // Multi-event passes covering this event sell here too (services/ticketSales.js).
    const types = await TicketType.find({
      _id: { $in: typeIds },
      active: true,
      ...sellsAt(eventKey, await ticketTypeKey(eventKey))
    });
    if (types.length !== typeIds.length) {
      return res.status(404).json({ error: "Ticket type not found" });
    }
    const typeOf = new Map(types.map((t) => [String(t._id), t]));

    const currencies = new Set(types.map((t) => (t.currency || "CAD").toUpperCase()));
    if (currencies.size > 1) {
      return res.status(400).json({ error: "All tickets in one order must be the same currency" });
    }

    // ---- Sales window + capacity ----
    const now = new Date();
    for (const item of items) {
      const type = typeOf.get(item.ticketTypeId);
      // Days picked in Admin › Tickets are whole Toronto days (services/saleWindow.js).
      const sale = saleState(type, now);
      if (sale === "early") {
        return res.status(409).json({ error: `${type.name} isn't on sale yet.` });
      }
      if (sale === "late") {
        return res.status(409).json({ error: `${type.name} is no longer on sale.` });
      }
      if (type.capacity !== undefined && type.capacity !== null) {
        const taken = await soldOrReserved(eventKey, type);
        if (taken + item.quantity > type.capacity) {
          return res.status(409).json({ error: `${type.name} is sold out.` });
        }
      }
    }

    // ---- Attendees: one named person per ticket, no exceptions ----
    const attendeesIn = Array.isArray(body.attendees) ? body.attendees : [];
    if (attendeesIn.length !== totalQuantity) {
      return res.status(400).json({
        error: `Details are needed for every attendee: ${totalQuantity} ticket(s), ${attendeesIn.length} attendee(s) given`
      });
    }
    const perType = new Map();
    const attendees = [];
    for (const a of attendeesIn) {
      const firstName = String(a?.firstName || "").trim();
      const lastName = String(a?.lastName || "").trim();
      const email = String(a?.email || "").trim().toLowerCase();
      const ticketTypeId = String(a?.ticketTypeId || "");
      if (!firstName || !lastName || !EMAIL_RE.test(email)) {
        return res.status(400).json({ error: "Every attendee needs a first name, last name and valid email" });
      }
      if (!typeOf.has(ticketTypeId)) {
        return res.status(400).json({ error: "An attendee's ticket type isn't part of this order" });
      }
      perType.set(ticketTypeId, (perType.get(ticketTypeId) || 0) + 1);
      attendees.push({
        firstName,
        lastName,
        email,
        ...(a?.title ? { title: String(a.title).trim() } : {}),
        ...(a?.company ? { company: String(a.company).trim() } : {}),
        ticketTypeId
      });
    }
    for (const item of items) {
      if ((perType.get(item.ticketTypeId) || 0) !== item.quantity) {
        return res.status(400).json({
          error: "Attendee details don't match the ticket quantities"
        });
      }
    }

    // ---- Price: recomputed here, never taken from the client ----
    const { promo, code, invalid } = await resolveOrderPromo(body.promoCode, types);
    if (body.promoCode && invalid) {
      return res.status(400).json({ error: "That promo code isn't valid for these tickets" });
    }

    const basket = priceBasket({
      lines: items.map((i) => ({ ticketType: typeOf.get(i.ticketTypeId), quantity: i.quantity })),
      promo,
      eventDiscount: event.settings?.quantityDiscount
    });
    const amounts = {
      subtotalCents: basket.subtotalCents,
      bogoDiscountCents: basket.bogoDiscountCents,
      eventDiscountCents: basket.eventDiscountCents,
      groupDiscountCents: basket.groupDiscountCents,
      codeDiscountCents: basket.codeDiscountCents,
      totalCents: basket.totalCents,
      currency: [...currencies][0] || "CAD"
    };
    const orderItems = items.map((item, i) => {
      const type = typeOf.get(item.ticketTypeId);
      return {
        ticketTypeId: type._id,
        name: type.name,
        slug: type.slug,
        unitPriceCents: type.priceCents,
        quantity: item.quantity,
        ...(isPass(type) ? { passCovers: [...type.covers] } : {}),
        totalCents: basket.lines[i].totalCents // this line's share after every discount (not stored; Stripe line amount)
      };
    });

    // ---- $0 orders issue passes and send emails at once: a signed-in buyer only ----
    if (amounts.totalCents === 0) {
      if (!buyer) {
        return res.status(401).json({ error: "Please sign in to claim free tickets.", code: "sign_in_required" });
      }
      if (!freeOrderLimiter.hit(String(buyer._id))) {
        return res.status(429).json({ error: "Too many free orders. Please contact enquire@thetechfestival.com." });
      }
    }

    // ---- Promo usage limit (mirrors routes/payments.js) ----
    // Paid uses + checkouts in progress must stay under maxUses; checkouts
    // for the same capped code are created one at a time.
    const stripe = amounts.totalCents > 0 || promo?.maxUses ? getStripe() : null;
    if (promo?.maxUses) {
      releasePromo = await lockPromo(promo.code);
      let usage;
      try {
        usage = await promoUsageNow(stripe, promo.code);
        usage = { ...usage, total: usage.total + (await freeOrderUses(promo.code)) };
      } catch (e) {
        console.error("Promo usage check failed:", e.message);
        return res.status(503).json({ error: "We couldn't check this code right now. Please try again in a minute." });
      }
      if (isFull(usage.total, promo.maxUses)) {
        return res.status(409).json({ error: LIMIT_REACHED });
      }
    }

    // ---- The order, written before payment ----
    const order = await Order.create({
      booker: {
        name: bookerName,
        email: bookerEmail,
        ...(buyer ? { userId: buyer._id } : {})
      },
      eventKey,
      items: orderItems.map(({ totalCents, ...rest }) => rest),
      attendees,
      amounts,
      promoCode: promo ? code : "",
      // The website's cart (Dec 16 2026): it stops being "abandoned" once this order is paid.
      ...(cleanCartId(body.cartId) ? { cartId: cleanCartId(body.cartId) } : {}),
      status: "pending"
    });
    // Not waited for: the cart remembers the buyer got as far as paying.
    if (order.cartId) noteCheckoutStarted(order);

    // ---- Capacity, checked again now the order holds its seats (two buyers at
    //      once could both pass the first check): the later order gives way ----
    for (const item of items) {
      const type = typeOf.get(item.ticketTypeId);
      if (type.capacity === undefined || type.capacity === null) continue;
      const taken = await soldOrReserved(eventKey, type);
      if (taken > type.capacity) {
        await Order.updateOne({ _id: order._id }, { $set: { status: "failed" } });
        return res.status(409).json({ error: `${type.name} is sold out.` });
      }
    }

    // ---- $0 orders: no payment to take, fulfil now ----
    if (amounts.totalCents === 0) {
      await fulfilOrder(order, null);
      return res.json({ url: null, orderId: String(order._id), free: true });
    }

    // ---- Stripe Checkout (the payments.js shape) ----
    const { sessionExtras } = await buildTaxConfig(stripe);
    // Dec 9 2026: taxed where the event is held (BC 5% GST, Québec GST + QST…); a multi-event pass keeps Ontario's HST.
    const eventTax = taxForEvent(event, { hstPercent: HST_PERCENT });
    const passTax = taxForEvent(event, { multiEvent: true, hstPercent: HST_PERCENT });
    const lineTax = { event: await lineTaxFor(stripe, eventTax), pass: await lineTaxFor(stripe, passTax) };
    const isMultiPass = (item) => Array.isArray(item.passCovers);   // a multi-event pass (isPass above)
    const isNativeApp = body.client === "ios" || body.client === "android";
    const firstType = typeOf.get(items[0].ticketTypeId);

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      customer_email: bookerEmail,
      line_items: orderItems.map((item) => ({
        price_data: {
          currency: (amounts.currency || "CAD").toLowerCase(),
          product_data: {
            name: `${item.name} × ${item.quantity}`,
            description: `TTFC · ${eventKey} · multi-attendee order`,
            // General tax code; used when TAX_MODE="automatic".
            tax_code: "txcd_10000000"
          },
          // The line's total after its discounts, as a single unit —
          // BOGO/group/code savings are already in this number.
          unit_amount: item.totalCents,
          tax_behavior: "exclusive" // tax is added on top of this amount
        },
        quantity: 1,
        ...(isMultiPass(item) ? lineTax.pass : lineTax.event)
      })),
      // A capped code holds a place while the buyer pays (payments.js).
      ...(promo?.maxUses
        ? { expires_at: Math.floor(Date.now() / 1000) + HOLD_MINUTES * 60 }
        : {}),
      ...sessionExtras,
      ...(isNativeApp
        ? appReturnUrls(req, { tier: firstType.slug })
        : {
            success_url: `${process.env.FRONTEND_URL}/tickets?success=true&session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${process.env.FRONTEND_URL}/tickets`
          }),
      metadata: {
        // The webhook fulfils from orderId — a key the single-ticket
        // checkout never sets, so the two flows can't see each other.
        orderId: String(order._id),
        type: "multi-ticket",
        eventKey,
        promoCode: promo ? code : "",
        taxMode: TAX_MODE,
        taxLabel: eventTax.label,
        taxPercent: String(eventTax.totalPercent)
      }
    });

    order.stripeSessionId = session.id;
    await order.save();

    res.json({ url: session.url, orderId: String(order._id) });
  } catch (err) {
    console.error("Multi-checkout error:", err);
    res.status(500).json({ error: "Checkout failed. Please try again." });
  } finally {
    releasePromo();
  }
});

export default router;
