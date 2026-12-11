/* Complimentary tickets: staff-issued passes for speakers, guests and App Review.
   Pure validation here; routes/console.js stores the Attendee. */

// The four passes on sale (Oct 19 2026); Discover and Session are retired. Speaker Passes come from Admin › Speaker passes.
export const COMP_TIERS = ["connect", "influence", "power", "apex"];
export const COMP_PROMO = "COMP";

// These tiers are the 2026 main event's passes; the pass is always saved as one.
const COMP_EVENT_KEY = "ttfc-2026-main";
// Dec 10 2026 (the owner: "This should depend on the type of pass issued and not on staff issued or comp pass."): a
// quick free pass for a later event is one of THAT event's ticket types: body { eventKey, ticketType: <slug> }. Its
// app access then follows the ticket type like a bought pass (services/eventPassType.js, passAccess.js). It used to
// be refused ("always a TTFC 2026 pass"). With no event, or TTFC 2026, nothing changes: a 2026 tier.
const SLUG = /^[a-z0-9][a-z0-9-]{1,79}$/;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Checks a request body. Returns { ok, value } or { ok: false, error }. */
export function validateComplimentary(body = {}) {
  const name = String(body.name || "").trim().replace(/\s+/g, " ").slice(0, 120);
  const email = String(body.email || "").trim().toLowerCase();
  const tier = String(body.tier || "").trim().toLowerCase();
  // The panel sends the event chosen in its top bar: another event must never quietly get a 2026 pass.
  const eventKey = String(body.eventKey || "").trim().toLowerCase();
  if (name.split(" ").length < 2) return { ok: false, error: "Enter a first and last name (sign-in uses the last name)." };
  if (!EMAIL.test(email)) return { ok: false, error: "Enter a valid email address." };
  if (eventKey && eventKey !== COMP_EVENT_KEY) {
    // Another event never quietly gets a 2026 pass: it needs one of its own ticket types (the route checks it exists).
    const ticketType = String(body.ticketType || "").trim().toLowerCase();
    if (!SLUG.test(eventKey)) return { ok: false, error: "Choose the event the pass is for." };
    if (!SLUG.test(ticketType)) return { ok: false, error: "Choose one of this event's ticket types for the pass (a TTFC 2026 pass needs TTFC 2026 in the top bar)." };
    return { ok: true, value: { name, email, eventKey, ticketType } };
  }
  if (!COMP_TIERS.includes(tier)) return { ok: false, error: `Pass must be one of: ${COMP_TIERS.join(", ")}.` };
  return { ok: true, value: { name, email, tier } };
}
