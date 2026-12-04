/* Complimentary tickets: staff-issued passes for speakers, guests and App Review.
   Pure validation here; routes/console.js stores the Attendee. */

// The four passes on sale (Oct 19 2026); Discover and Session are retired. Speaker Passes come from Admin › Speaker passes.
export const COMP_TIERS = ["connect", "influence", "power", "apex"];
export const COMP_PROMO = "COMP";

// These tiers are the 2026 main event's passes; the pass is always saved as one.
const COMP_EVENT_KEY = "ttfc-2026-main";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Checks a request body. Returns { ok, value } or { ok: false, error }. */
export function validateComplimentary(body = {}) {
  const name = String(body.name || "").trim().replace(/\s+/g, " ").slice(0, 120);
  const email = String(body.email || "").trim().toLowerCase();
  const tier = String(body.tier || "").trim().toLowerCase();
  // The panel sends the event chosen in its top bar: another event must never quietly get a 2026 pass.
  const eventKey = String(body.eventKey || "").trim().toLowerCase();
  if (eventKey && eventKey !== COMP_EVENT_KEY) return { ok: false, error: "A quick free pass is always a TTFC 2026 pass. Choose TTFC 2026 in the top bar to make one." };
  if (name.split(" ").length < 2) return { ok: false, error: "Enter a first and last name (sign-in uses the last name)." };
  if (!EMAIL.test(email)) return { ok: false, error: "Enter a valid email address." };
  if (!COMP_TIERS.includes(tier)) return { ok: false, error: `Pass must be one of: ${COMP_TIERS.join(", ")}.` };
  return { ok: true, value: { name, email, tier } };
}
