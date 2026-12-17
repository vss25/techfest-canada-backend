/* =========================================================
   Abandoned carts (Dec 16 2026): the pure rules.
   The owner: "I want the abandoned cart session saved especially
   when someone adds their email or contact details".

   The website's ticket panel calls POST /api/orders/cart as the buyer
   picks tickets and types (routes/abandonedCarts.js); one row per
   browser cart id (models/AbandonedCart.js). Rules here:
     - everything the browser sends is cleaned and capped; prices and
       ticket names are never taken from it (the route reads them from
       the ticket types);
     - an empty field never erases a saved one (people clear a form
       before they leave; the team still wants the email they typed);
     - the step only moves forward (tickets → details → payment);
     - a card number is never accepted: there is no field for one.
   Tests: test/abandoned-carts.test.js, test/abandoned-carts-db.test.js.
========================================================= */

import { cleanText, csvCell } from "./brochureDownloads.js";

export const CART_STATUSES = ["new", "contacted", "closed"];
export const CART_STATUS_LABEL = { new: "New", contacted: "Contacted", closed: "Closed" };
export const CART_STEPS = ["tickets", "details", "payment"];
export const CART_STEP_LABEL = { tickets: "Picked tickets", details: "Typing details", payment: "Sent to payment" };
export const MAX_LINES = 20;
export const MAX_ATTENDEES = 100;

const CART_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const EVENT_KEY_RE = /^[a-z0-9][a-z0-9-]{1,79}$/;

const text = (v, max) => cleanText(v).slice(0, max);
export const cleanCartId = (v) => (typeof v === "string" && CART_ID_RE.test(v) ? v : "");
export const cleanEmail = (v) => {
  const s = text(v, 200).toLowerCase();
  return EMAIL_RE.test(s) ? s : "";
};
/** A phone as typed, when it has 7–20 digits; else "". */
export const cleanPhone = (v) => {
  const s = text(v, 40);
  const digits = s.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 20 && /^[\d\s()+.\-x]+$/i.test(s) ? s : "";
};
const stepRank = (s) => Math.max(0, CART_STEPS.indexOf(s));

/**
 * What the website sent → { ok: true, value } or { ok: false, error }.
 * value: { cartId, eventKey, items [{ticketTypeId, quantity}], promoCode, booker {name, email, phone, company},
 *          attendees [{firstName, lastName, email, company, title, ticketTypeId}], srcVisit, srcFirst, step }
 */
export function cleanCartSave(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const cartId = cleanCartId(b.cartId);
  if (!cartId) return { ok: false, error: "cartId is required" };
  const eventKey = text(b.eventKey, 80).toLowerCase();
  if (!EVENT_KEY_RE.test(eventKey)) return { ok: false, error: "eventKey is required" };

  const seen = new Map();
  for (const i of Array.isArray(b.items) ? b.items.slice(0, MAX_LINES * 2) : []) {
    const id = typeof i?.ticketTypeId === "string" && OBJECT_ID_RE.test(i.ticketTypeId) ? i.ticketTypeId.toLowerCase() : "";
    const quantity = Math.min(100, Math.floor(Number(i?.quantity) || 0));
    if (!id || quantity < 1) continue;
    seen.set(id, Math.min(100, (seen.get(id) || 0) + quantity));
  }
  const items = [...seen].slice(0, MAX_LINES).map(([ticketTypeId, quantity]) => ({ ticketTypeId, quantity }));

  const bk = b.booker && typeof b.booker === "object" ? b.booker : {};
  const booker = { name: text(bk.name, 120), email: cleanEmail(bk.email), phone: cleanPhone(bk.phone), company: text(bk.company, 160) };

  const attendees = (Array.isArray(b.attendees) ? b.attendees.slice(0, MAX_ATTENDEES) : [])
    .map((a) => ({
      firstName: text(a?.firstName, 80),
      lastName: text(a?.lastName, 80),
      email: cleanEmail(a?.email),
      company: text(a?.company, 160),
      title: text(a?.title, 120),
      ticketTypeId: typeof a?.ticketTypeId === "string" && OBJECT_ID_RE.test(a.ticketTypeId) ? a.ticketTypeId.toLowerCase() : "",
    }))
    .filter((a) => a.firstName || a.lastName || a.email || a.company || a.title);

  const step = CART_STEPS.includes(b.step) ? b.step : "tickets";
  // The website numbers its saves (a clock reading that only goes up), so a save that arrives late never
  // replaces a newer one. 0 = an older page that doesn't send it: saved as it comes.
  const n = Math.floor(Number(b.seq));
  const seq = Number.isFinite(n) && n > 0 && n < 1e15 ? n : 0;
  return {
    ok: true,
    value: {
      cartId, eventKey, items,
      promoCode: text(b.promoCode, 40).toUpperCase().replace(/[^A-Z0-9_-]/g, ""),
      booker, attendees,
      srcVisit: text(b.src_visit ?? b.srcVisit, 500),
      srcFirst: text(b.src_first ?? b.srcFirst, 500),
      step, seq,
    },
  };
}

/** Anything worth a row: a ticket picked or something typed. */
export function cartHasContent(v) {
  return v.items.length > 0 || !!(v.booker.name || v.booker.email || v.booker.phone || v.booker.company) || v.attendees.length > 0;
}

/** Tickets × list price (cents), from priced lines [{unitPriceCents, quantity}]. */
export const cartValueCents = (lines) => (lines || []).reduce((sum, l) => sum + Math.max(0, Number(l.unitPriceCents) || 0) * Math.max(0, Number(l.quantity) || 0), 0);

/**
 * The $set for one save. `existing` = the saved row (or null), `lines` = the cart's lines priced from the ticket
 * types ([] when none were sent or none exist). Empty never erases; the step never goes back.
 */
export function cartUpdate(v, { existing = null, lines = [], currency = "CAD", userAgent = "", now = new Date() } = {}) {
  const old = existing?.booker || {};
  const booker = {
    name: v.booker.name || old.name || "",
    email: v.booker.email || old.email || "",
    phone: v.booker.phone || old.phone || "",
    company: v.booker.company || old.company || "",
  };
  const set = {
    eventKey: v.eventKey,
    booker,
    hasContact: !!(booker.email || booker.phone),
    lastSeenAt: now,
    step: stepRank(v.step) >= stepRank(existing?.step) ? v.step : existing.step,
  };
  if (lines.length) {
    set.items = lines;
    set.valueCents = cartValueCents(lines);
    set.currency = currency;
  }
  if (v.attendees.length) set.attendees = v.attendees;
  if (v.promoCode) set.promoCode = v.promoCode;
  if (v.srcVisit) set.srcVisit = v.srcVisit;
  if (v.srcFirst) set.srcFirst = v.srcFirst;
  if (userAgent) set.userAgent = cleanText(userAgent).slice(0, 160);
  if (v.seq) set.clientSeq = v.seq;
  return set;
}

/** Which row a save may write to: never a converted cart, and never over a save the website made later
    (two saves can overlap and arrive out of order; each carries every answer, so the newest one is the whole cart). */
export function saveFilter(v) {
  const f = { cartId: v.cartId, converted: { $ne: true } };
  if (v.seq) f.$or = [{ clientSeq: { $exists: false } }, { clientSeq: null }, { clientSeq: { $lt: v.seq } }];
  return f;
}

/* ---------- Admin ---------- */

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The list's query. Converted carts are never listed. `show=all` adds carts with no email or phone yet. */
export function cartsFilter({ eventKey, q, status, show, step } = {}) {
  const f = { converted: { $ne: true } };
  if (show !== "all") f.hasContact = true;
  const ev = cleanText(eventKey).slice(0, 80).toLowerCase();
  if (ev) f.eventKey = ev;
  const st = cleanText(status).toLowerCase();
  if (CART_STATUSES.includes(st)) f.status = st;
  const sp = cleanText(step).toLowerCase();
  if (CART_STEPS.includes(sp)) f.step = sp;
  const term = cleanText(q).slice(0, 100);
  if (term) {
    const re = { $regex: escRe(term), $options: "i" };
    f.$or = [
      { "booker.email": re }, { "booker.name": re }, { "booker.company": re }, { "booker.phone": re },
      { "attendees.email": re }, { "attendees.lastName": re }, { "attendees.firstName": re }, { promoCode: re },
    ];
  }
  return f;
}

const iso = (d) => (d ? new Date(d).toISOString() : null);
const ticketsOf = (c) => (c.items || []).reduce((n, i) => n + (Number(i.quantity) || 0), 0);

/** One cart for the admin list. */
export function cartRow(c) {
  return {
    id: String(c._id),
    eventKey: c.eventKey || "",
    booker: { name: c.booker?.name || "", email: c.booker?.email || "", phone: c.booker?.phone || "", company: c.booker?.company || "" },
    hasContact: !!c.hasContact,
    items: (c.items || []).map((i) => ({ name: i.name || "Ticket", quantity: i.quantity || 0, unitPriceCents: i.unitPriceCents || 0 })),
    tickets: ticketsOf(c),
    valueCents: c.valueCents || 0,
    currency: c.currency || "CAD",
    promoCode: c.promoCode || "",
    attendees: (c.attendees || []).map((a) => ({
      name: [a.firstName, a.lastName].filter(Boolean).join(" "), email: a.email || "", company: a.company || "", title: a.title || "",
    })),
    srcVisit: c.srcVisit || "",
    srcFirst: c.srcFirst || "",
    step: c.step || "tickets",
    stepLabel: CART_STEP_LABEL[c.step] || CART_STEP_LABEL.tickets,
    // They pressed Pay: an order exists but was never paid.
    orderStarted: !!c.orderId,
    firstSeenAt: iso(c.firstSeenAt || c.createdAt),
    lastSeenAt: iso(c.lastSeenAt || c.updatedAt),
    status: CART_STATUSES.includes(c.status) ? c.status : "new",
    statusBy: c.statusBy || "",
    statusAt: iso(c.statusAt),
  };
}

export const cleanCartStatus = (v) => {
  const s = cleanText(v).toLowerCase();
  return CART_STATUSES.includes(s) ? s : "";
};

export const CART_CSV_HEAD = [
  "Last seen (UTC)", "First seen (UTC)", "Event", "Name", "Email", "Phone", "Company", "Tickets", "In the cart", "Value (before discounts and tax)",
  "Currency", "Code typed", "Step reached", "Attendees typed", "Came from (this visit)", "Came from (first visit)", "Follow-up", "Follow-up by",
];

/** Spreadsheet of carts. Every cell goes through csvCell (formula-escaped). */
export function cartsCsv(rows) {
  const lines = [CART_CSV_HEAD.map(csvCell).join(",")];
  for (const c of rows) {
    const r = cartRow(c);
    lines.push([
      r.lastSeenAt || "", r.firstSeenAt || "", r.eventKey, r.booker.name, r.booker.email, r.booker.phone, r.booker.company, r.tickets,
      r.items.map((i) => `${i.quantity} × ${i.name}`).join("; "), (r.valueCents / 100).toFixed(2), r.currency, r.promoCode, r.stepLabel,
      r.attendees.map((a) => [a.name, a.email].filter(Boolean).join(" ")).filter(Boolean).join("; "),
      r.srcVisit, r.srcFirst, CART_STATUS_LABEL[r.status], r.statusBy,
    ].map(csvCell).join(","));
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}

/* ---------- Converted ---------- */

/**
 * Which carts a paid order closes: its own cart, and any other unconverted cart for the same event under the
 * booker's email (they came back in another tab or on another day and bought).
 */
export function convertedFilter(order) {
  const or = [];
  const cartId = cleanCartId(order?.cartId);
  if (cartId) or.push({ cartId });
  const email = cleanEmail(order?.booker?.email);
  if (email && order?.eventKey) or.push({ "booker.email": email, eventKey: order.eventKey });
  if (order?._id) or.push({ orderId: String(order._id) });
  return or.length ? { converted: { $ne: true }, $or: or } : null;
}
