import EventConfig from "../models/EventConfig.js";
import TicketType from "../models/TicketType.js";
import { ticketTypeKey } from "./ticketTypeDefaults.js";
import { MULTI_EVENT_KEY } from "./ticketSales.js";
import { cleanEventDiscount } from "./pricingEngine.js";
import { saleState } from "./saleWindow.js";

/* =========================================================
   An event's public ticket types, in one place (Dec 10 2026).
   The owner: "Ensure all information in the app is based on the
   same source as its for the website." The website's ticket page
   (GET /api/tickets/types, routes/ticketsQuote.js) and the apps'
   event feed (GET /api/app/events/:eventKey, services/appEventFeed.js)
   both answer with what this returns, so they can never disagree.

   The rules are the ones GET /api/tickets/types has had since Nov
   2026 (moved here unchanged):
   - Nothing while pricing is "to be announced": no EventConfig row,
     or its pricingAnnounced switch not on → { announced: false, types: [] }.
   - Only ACTIVE types, in staff's sortOrder; multi-event passes that
     cover the event come after the event's own tickets.
   - Only tickets on sale today (Dec 6 2026): one whose "On sale from"
     day is still ahead stays hidden, one past its last day drops off.
   - Never the capacity number, only `limited` (Dec 6 2026, the owner:
     "don't tell the number to visitors").
========================================================= */

/** → { announced: false, types: [] } | { announced: true, eventKey, defaults, quantityDiscount, types: [...] } */
export async function publicTicketTypes(eventKey, { Events = EventConfig, Types = TicketType, now = Date.now() } = {}) {
  const event = await Events.findOne({ eventKey }).lean();
  if (!event || event.settings?.pricingAnnounced !== true) return { announced: false, types: [] };

  const typesKey = await ticketTypeKey(eventKey, Types);
  const types = await Types.find({ eventKey: typesKey, active: true }).sort({ sortOrder: 1, createdAt: 1 }).lean();
  // Multi-event passes covering this event (Nov 22 2026), after the event's own tickets, with the
  // names of the events each one covers (only events in Admin › Events).
  const passes = await Types.find({ eventKey: MULTI_EVENT_KEY, covers: eventKey, active: true }).sort({ sortOrder: 1, createdAt: 1 }).lean();
  const coverKeys = [...new Set(passes.flatMap((p) => p.covers || []))];
  const names = new Map((coverKeys.length ? await Events.find({ eventKey: { $in: coverKeys } }, { eventKey: 1, name: 1 }).lean() : [])
    .map((e) => [e.eventKey, e.name || e.eventKey]));

  return {
    announced: true,
    eventKey,
    defaults: typesKey !== eventKey,   // the default Briefing tickets
    quantityDiscount: cleanEventDiscount(event.settings?.quantityDiscount),
    // Only tickets on sale today (Dec 6 2026): one whose "On sale from" day is still ahead stays hidden
    // until that day (the Power Pass after the Early Bird), and one past its last day drops off.
    // Checkout refuses both anyway (routes/orders.js).
    types: [...types, ...passes].filter((t) => saleState(t, now) === "").map((t) => ({
      id: String(t._id),
      name: t.name,
      slug: t.slug,
      description: t.description || "",
      inclusions: t.inclusions || [],
      exclusions: t.exclusions || [],
      priceCents: t.priceCents,
      // The price after this early-bird price (shown as "Goes to $999 after …"), only when higher.
      priceAfterCents: Number.isInteger(t.priceAfterCents) && t.priceAfterCents > t.priceCents ? t.priceAfterCents : null,
      currency: t.currency || "CAD",
      // Never the number (Dec 6 2026, the owner, of the Early Bird's 100: "don't tell the number to visitors"):
      // only whether the ticket is limited. Checkout still enforces the count (routes/orders.js).
      limited: t.capacity !== undefined && t.capacity !== null,
      salesStart: t.salesStart ? new Date(t.salesStart).toISOString() : null,
      salesEnd: t.salesEnd ? new Date(t.salesEnd).toISOString() : null,
      ...(t.eventKey === MULTI_EVENT_KEY
        ? { pass: true, covers: (t.covers || []).filter((k) => names.has(k)).map((k) => ({ eventKey: k, name: names.get(k) })) }
        : {})
    }))
  };
}
