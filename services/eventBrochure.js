/* =========================================================
   Each event's own brochure (Dec 6 2026, the owner: "Each Event will also have its own brochure that customers can
   download after providing their details from that event page"). Staff upload the PDF in Admin › Event pages ›
   Brochure (event.brochurePdf on the published event); the website's form sends brochure "event:<eventKey>" to
   POST /api/brochure/submit, and this turns that into the brochure the email sends. Pure parts unit-tested in
   test/event-brochure.test.js.
========================================================= */

import { SANITY_PROJECT } from "./rsvp.js";

export const EVENT_PREFIX = "event:";
export const INTERESTS = ["Attending", "Exhibiting", "Sponsoring", "Speaking"];
const PDF_RX = /^https:\/\/cdn\.sanity\.io\/files\/021qtoci\/production\/[A-Za-z0-9_-]{8,128}\.pdf$/;

/** "event:ttfc-2027-vancouver-briefing" → "ttfc-2027-vancouver-briefing"; anything else → "". */
export function eventKeyOf(id) {
  const s = String(id ?? "");
  if (!s.startsWith(EVENT_PREFIX)) return "";
  const k = s.slice(EVENT_PREFIX.length);
  return /^[a-z0-9-]{3,80}$/.test(k) ? k : "";
}

/* Where on the event page the form was opened (Dec 9 2026, the owner: "When you notify in email and update the admin
   panel, make sure you mark the correct source"): the page's Brochure section, the button in the event's menu bar, or
   the button under the intro text (both open the pop-up). Saved with the download; unknown or missing = "". */
export const SOURCES = {
  section: "Brochure section on the event page",
  nav: "\"Download brochure\" button in the event menu bar (pop-up)",
  why: "\"Download the brochure\" button under the intro text (pop-up)",
};
export const cleanSource = (v) => (Object.prototype.hasOwnProperty.call(SOURCES, String(v ?? "")) ? String(v) : "");
export const sourceLabel = (v) => SOURCES[String(v ?? "")] || "";

/** The interests ticked on the form, from the known list only. */
export function cleanInterests(v) {
  const list = Array.isArray(v) ? v : [];
  return INTERESTS.filter((x) => list.includes(x));
}

const fileName = (name) => `TTFC_${String(name || "Event").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}_Brochure.pdf`;

/** The published event (name, brochurePdf, brochureTitle, brochurePages) → a brochure for the emails, or null. */
export function eventBrochureFrom(ev, eventKey) {
  if (!ev || !PDF_RX.test(String(ev.brochurePdf || ""))) return null;
  const name = String(ev.name || "").trim() || "TTFC";
  const title = String(ev.brochureTitle || "").trim() || `${name} brochure`;
  const pages = Number(ev.brochurePages) > 0 ? Number(ev.brochurePages) : undefined;
  return {
    id: `${EVENT_PREFIX}${eventKey}`, eventKey, title, url: ev.brochurePdf, filename: fileName(name), pages,
    eventName: name, subject: `Your brochure: ${name}`, heading: `Your brochure for ${name}`,
  };
}

/** Reads the published event from Sanity's public API. → brochure | null (none uploaded, unknown event, unreachable). */
export async function loadEventBrochure(eventKey, { fetchImpl = globalThis.fetch } = {}) {
  if (!eventKey || typeof fetchImpl !== "function") return null;
  const q = `*[_type == "event" && eventKey.current == $k && !(_id in path("drafts.**"))][0]{ name, brochurePdf, brochureTitle, brochurePages }`;
  const url = `https://${SANITY_PROJECT}.apicdn.sanity.io/v2021-10-21/data/query/production?query=${encodeURIComponent(q)}&$k=${encodeURIComponent(JSON.stringify(eventKey))}`;
  try {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    return eventBrochureFrom((await r.json())?.result, eventKey);
  } catch {
    return null;
  }
}
