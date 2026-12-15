import express from "express";
import { taxForEvent, taxNote } from "../services/eventTax.js";
import { HST_PERCENT } from "../services/stripeCheckout.js";
import mongoose from "mongoose";
import EventConfig from "../models/EventConfig.js";
import TicketType from "../models/TicketType.js";
import { ticketTypeKey } from "../services/ticketTypeDefaults.js";
import { isPass, sellsAt } from "../services/ticketSales.js";
import { priceBasket, cleanEventDiscount } from "../services/pricingEngine.js";
import { resolveOrderPromo } from "../services/orderPromo.js";
import { publicTicketTypes } from "../services/publicTicketTypes.js";

const router = express.Router();

/* POST /api/tickets/quote — the price of a ticket order before payment
   (plan §9.4): the full breakdown from services/pricingEngine.js, so the
   buyer sees exactly what each rule saved. Public and read-only.

   Pricing never leaks for an event whose pricing is still "to be
   announced": when the event has no EventConfig row or its
   pricingAnnounced switch is not on, the whole answer is
   { announced: false } — no prices, no inclusions, nothing (fails
   closed since Nov 2026). Amounts are integer cents before HST — Stripe adds HST on
   top at checkout, as in the single-ticket flow (routes/payments.js). */
router.post("/quote", async (req, res) => {
  try {
    const body = req.body || {};
    const eventKey = typeof body.eventKey === "string" ? body.eventKey.trim() : "";
    const ticketTypeId = typeof body.ticketTypeId === "string" ? body.ticketTypeId.trim() : "";
    const quantity = Math.floor(Number(body.quantity) || 0);

    if (!eventKey || !ticketTypeId) {
      return res.status(400).json({ error: "eventKey and ticketTypeId are required" });
    }
    if (!mongoose.isValidObjectId(ticketTypeId)) {
      return res.status(404).json({ error: "Ticket type not found" });
    }
    if (quantity < 1 || quantity > 100) {
      return res.status(400).json({ error: "quantity must be a whole number between 1 and 100" });
    }

    const event = await EventConfig.findOne({ eventKey }).lean();
    // Fails closed (Nov 2026): no EventConfig row = nothing announced.
    if (!event || event.settings?.pricingAnnounced !== true) {
      return res.json({ announced: false });
    }

    // A Briefing without its own ticket types sells the default Briefing set (services/ticketTypeDefaults.js).
    const ticketType = await TicketType.findOne({
      _id: ticketTypeId,
      active: true,
      ...sellsAt(eventKey, await ticketTypeKey(eventKey)) // + multi-event passes covering it
    });
    if (!ticketType) return res.status(404).json({ error: "Ticket type not found" });

    const { promo, code, invalid } = await resolveOrderPromo(body.promoCode, ticketType);
    // The same maths as checkout (routes/orders.js): the event's automatic
    // quantity discount and order-level codes included.
    const { lines, ...quote } = priceBasket({
      lines: [{ ticketType, quantity }],
      promo,
      eventDiscount: event.settings?.quantityDiscount
    });
    quote.unitPriceCents = lines[0].unitPriceCents;

    res.json({
      announced: true,
      eventKey,
      ticketType: {
        id: String(ticketType._id),
        name: ticketType.name,
        slug: ticketType.slug,
        inclusions: ticketType.inclusions,
        exclusions: ticketType.exclusions
      },
      currency: ticketType.currency || "CAD",
      promoCode: promo ? code : undefined,
      promoApplied: Boolean(promo),
      quantityDiscount: cleanEventDiscount(event.settings?.quantityDiscount),
      ...(invalid ? { promoInvalid: true } : {}),
      ...quote,
      // Dec 9 2026: the tax of the province the event is held in (services/eventTax.js); a multi-event pass: Ontario's HST.
      taxNote: taxNote(taxForEvent(event, { multiEvent: isPass(ticketType), hstPercent: HST_PERCENT }))
    });
  } catch (err) {
    console.error("POST tickets quote error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

/* GET /api/tickets/types?eventKey=... — the event's ticket types for the
   public ticket page (the sibling of POST /quote above, same router, same
   pricingAnnounced gate). Public and read-only.

   While the event's pricing is still "to be announced" (its EventConfig
   exists and the switch is not on), the answer is
   { announced: false, types: [] } — no prices, no tier names, nothing.
   An event with no EventConfig row is treated as unannounced, exactly
   as /quote treats it. Only ACTIVE types are
   listed, in staff's sortOrder; sales windows are exposed as fields (the
   page greys types out) rather than used to hide types, matching /quote
   and checkout, which only enforce windows at purchase time.

   No per-type soldOut flag: the capacity count (issued passes + live
   orders) exists only as a private helper inside routes/orders.js —
   there is no shared service to reuse, and checkout enforces capacity
   itself (409) regardless of what this list shows. */
router.get("/types", async (req, res) => {
  try {
    const eventKey = typeof req.query.eventKey === "string" ? req.query.eventKey.trim() : "";
    if (!eventKey) {
      return res.status(400).json({ error: "eventKey is required" });
    }

    // The list itself is services/publicTicketTypes.js (Dec 10 2026), shared with the apps' event feed
    // (GET /api/app/events/:eventKey) so the website and the apps always show the same tickets.
    res.json(await publicTicketTypes(eventKey));
  } catch (err) {
    console.error("GET tickets types error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

export default router;
