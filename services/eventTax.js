/* =========================================================
   Sales tax by event (Dec 9 2026). Until now every ticket was charged Ontario's 13% HST (services/stripeCheckout.js:
   "Every ticket is sold from Ontario"). The City Briefings are held in other provinces, and their prospectuses quote
   that province's tax: Vancouver "+ 5% GST · $366.45 total", Montréal "+ 14.975% GST and QST · $401.26 total". So a
   ticket to an event is taxed where the event is held:

     British Columbia, Alberta   GST 5%
     Québec                      GST 5% + QST 9.975%  (two lines on the receipt, 14.975% in all)
     Ontario                     HST 13%

   A multi-event pass (a City Briefing + the Flagship in Toronto) keeps Ontario's HST, as before: most of what it
   buys is the Flagship. An event whose city isn't known here also keeps HST, so nothing changes by accident.

   Only used in TAX_MODE "manual" (the default); "automatic" (Stripe Tax) and "none" are untouched.
   Pure; unit-tested in test/event-tax.test.js. The Stripe side is services/stripeCheckout.js.
========================================================= */

const GST = { name: "GST", percent: 5, type: "gst", country: "CA" };
const part = (p, state) => ({ ...p, state, jurisdiction: `CA-${state}` });

export const PROVINCE_TAX = {
  BC: [part(GST, "BC")],
  AB: [part(GST, "AB")],
  QC: [part(GST, "QC"), part({ name: "QST", percent: 9.975, type: "qst", country: "CA" }, "QC")],
  ON: [part({ name: "HST", percent: 13, type: "hst", country: "CA" }, "ON")],
};
export const DEFAULT_PROVINCE = "ON";

/* The city on the event (Admin › Events), without accents or case. */
const CITY_PROVINCE = {
  vancouver: "BC", victoria: "BC",
  calgary: "AB", edmonton: "AB",
  montreal: "QC", "quebec city": "QC", quebec: "QC",
  toronto: "ON", ottawa: "ON", waterloo: "ON",
};
const plain = (s) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();

/** The event's province from its city, else from its key ("ttfc-2027-montreal-briefing"), else "". */
export function provinceOf(event) {
  const byCity = CITY_PROVINCE[plain(event?.city)];
  if (byCity) return byCity;
  const key = plain(event?.eventKey);
  const hit = Object.keys(CITY_PROVINCE).find((c) => key.split("-").includes(c));
  return hit ? CITY_PROVINCE[hit] : "";
}

const round3 = (n) => Math.round(n * 1000) / 1000;

/**
 * The tax on a ticket to this event.
 * @param {object} event        the EventConfig row (city, eventKey)
 * @param {object} [o]
 * @param {boolean} [o.multiEvent]  a multi-event pass: Ontario's HST
 * @param {number} [o.hstPercent]   HST_PERCENT from the environment (Ontario only)
 * → { province, parts: [{ name, percent, type, country, state, jurisdiction }], totalPercent, label }
 */
export function taxForEvent(event, { multiEvent = false, hstPercent } = {}) {
  const province = (multiEvent ? "" : provinceOf(event)) || DEFAULT_PROVINCE;
  let parts = PROVINCE_TAX[province];
  if (province === "ON" && Number(hstPercent) > 0) parts = parts.map((p) => ({ ...p, percent: Number(hstPercent) }));
  const totalPercent = round3(parts.reduce((n, p) => n + p.percent, 0));
  const label = parts.length > 1
    ? `${parts.map((p) => p.name).join(" and ")} (${totalPercent}%)`
    : `${parts[0].name} (${totalPercent}%)`;
  return { province, parts, totalPercent, label };
}

/** "GST and QST (14.975%) is added on top at checkout." */
export const taxNote = (tax) => `${tax.label} ${tax.parts.length > 1 ? "are" : "is"} added on top at checkout.`;

/** Tax on an amount in cents, each part rounded on its own the way Stripe does. */
export const taxCents = (tax, cents) => tax.parts.reduce((n, p) => n + Math.round((Number(cents) || 0) * p.percent / 100), 0);
