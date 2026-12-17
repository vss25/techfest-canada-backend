/* Abandoned carts: the pure rules (services/abandonedCarts.js). No database, no network. Fictional people. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CART_CSV_HEAD, saveFilter, cartHasContent, cartRow, cartUpdate, cartValueCents, cartsCsv, cartsFilter, cleanCartSave, cleanCartStatus, cleanEmail,
  cleanPhone, convertedFilter,
} from "../services/abandonedCarts.js";

const CART = "cart_AbCdEf0123456789";
const T1 = "64b000000000000000000001";
const T2 = "64b000000000000000000002";
const base = (extra = {}) => ({ cartId: CART, eventKey: "ttfc-2027-vancouver-briefing", ...extra });

test("a save needs a cart id and an event", () => {
  assert.equal(cleanCartSave(null).ok, false);
  assert.equal(cleanCartSave({ eventKey: "ttfc-2027-vancouver-briefing" }).ok, false);
  assert.equal(cleanCartSave({ cartId: "short", eventKey: "ttfc-2027-vancouver-briefing" }).ok, false);
  assert.equal(cleanCartSave({ cartId: "has spaces and $ in it!!", eventKey: "x-y" }).ok, false);
  assert.equal(cleanCartSave({ cartId: { $ne: "" }, eventKey: "x-y" }).ok, false, "an object is never a cart id");
  assert.equal(cleanCartSave({ cartId: CART }).ok, false);
  assert.equal(cleanCartSave({ cartId: CART, eventKey: { $gt: "" } }).ok, false);
  assert.equal(cleanCartSave(base()).ok, true);
});

test("what the browser sends is cleaned and capped; prices and names are never read from it", () => {
  const r = cleanCartSave(base({
    items: [
      { ticketTypeId: T1, quantity: 2, name: "Free!!", unitPriceCents: 1, priceCents: 1 },
      { ticketTypeId: T1.toUpperCase(), quantity: 1 },
      { ticketTypeId: "nope", quantity: 3 }, { ticketTypeId: T2, quantity: 0 }, { ticketTypeId: T2, quantity: 5000 }, null,
    ],
    promoCode: " spring20 <b> ",
    booker: { name: "  Jane \n Doe ", email: " Jane.Doe@Acme.Example ", phone: "+1 (416) 555-0100", company: "Acme\u0000 Inc.", card: "4242424242424242" },
    attendees: [
      { firstName: "Jane", lastName: "Doe", email: "jane.doe@acme.example", company: "Acme", title: "CTO", ticketTypeId: T1, extra: "x" },
      { firstName: "", lastName: "", email: "not-an-email" },
      { firstName: "<script>alert(1)</script>", email: "half@" },
    ],
    src_visit: "utm: linkedin / social / dec · landed /tickets", src_first: "same as this visit",
    step: "details", cardNumber: "4242 4242 4242 4242",
  }));
  assert.equal(r.ok, true);
  const v = r.value;
  assert.deepEqual(v.items, [{ ticketTypeId: T1, quantity: 3 }, { ticketTypeId: T2, quantity: 100 }]);
  assert.equal(v.promoCode, "SPRING20B");
  assert.deepEqual(v.booker, { name: "Jane Doe", email: "jane.doe@acme.example", phone: "+1 (416) 555-0100", company: "Acme Inc." });
  assert.equal(v.attendees.length, 2, "an attendee with nothing typed is dropped");
  assert.deepEqual(Object.keys(v.attendees[0]).sort(), ["company", "email", "firstName", "lastName", "ticketTypeId", "title"]);
  assert.equal(v.attendees[1].email, "", "a half-typed email isn't kept");
  assert.equal(v.attendees[1].firstName, "<script>alert(1)</script>", "stored as typed: every reader escapes it");
  assert.equal(v.step, "details");
  assert.equal(v.srcVisit, "utm: linkedin / social / dec · landed /tickets");
  assert.equal(JSON.stringify(v).includes("4242"), false, "no card data: there is no field for it");
});

test("long input is cut, lists are capped, an unknown step is the first one", () => {
  const v = cleanCartSave(base({
    booker: { name: "n".repeat(500), company: "c".repeat(500) },
    attendees: Array.from({ length: 300 }, (_, i) => ({ firstName: `P${i}` })),
    items: Array.from({ length: 80 }, (_, i) => ({ ticketTypeId: (i + 16).toString(16).padStart(24, "0"), quantity: 1 })),
    src_visit: "s".repeat(900), step: "paid",
  })).value;
  assert.equal(v.booker.name.length, 120);
  assert.equal(v.booker.company.length, 160);
  assert.equal(v.attendees.length, 100);
  assert.equal(v.items.length, 20);
  assert.equal(v.srcVisit.length, 500);
  assert.equal(v.step, "tickets");
});

test("emails and phones: only complete ones are kept", () => {
  assert.equal(cleanEmail("jo"), "");
  assert.equal(cleanEmail("jo@acme"), "");
  assert.equal(cleanEmail("Jo@Acme.Example"), "jo@acme.example");
  assert.equal(cleanEmail({ $ne: "" }), "");
  assert.equal(cleanPhone("416"), "");
  assert.equal(cleanPhone("call me maybe 4165550100"), "");
  assert.equal(cleanPhone("416-555-0100 x12"), "416-555-0100 x12");
});

test("nothing picked and nothing typed isn't worth a row", () => {
  assert.equal(cartHasContent(cleanCartSave(base()).value), false);
  assert.equal(cartHasContent(cleanCartSave(base({ items: [{ ticketTypeId: T1, quantity: 1 }] })).value), true);
  assert.equal(cartHasContent(cleanCartSave(base({ booker: { email: "a@b.example" } })).value), true);
  assert.equal(cartHasContent(cleanCartSave(base({ attendees: [{ firstName: "Sam" }] })).value), true);
});

test("an empty field never erases a saved one, and the step never goes back", () => {
  const lines = [{ ticketTypeId: T1, name: "Delegate", unitPriceCents: 34900, quantity: 2 }];
  const first = cartUpdate(cleanCartSave(base({ booker: { name: "Jane Doe", email: "jane@acme.example" }, step: "details", promoCode: "VIP10" })).value, { lines });
  assert.equal(first.hasContact, true);
  assert.equal(first.valueCents, 69800);
  assert.equal(first.step, "details");
  // They went back and cleared the form.
  const later = cartUpdate(cleanCartSave(base({ booker: { name: "", email: "" }, step: "tickets" })).value, { existing: { ...first }, lines: [] });
  assert.equal(later.booker.email, "jane@acme.example");
  assert.equal(later.booker.name, "Jane Doe");
  assert.equal(later.hasContact, true);
  assert.equal(later.step, "details");
  assert.equal("items" in later, false, "no lines sent: the saved tickets stay");
  assert.equal("promoCode" in later, false);
  assert.equal("attendees" in later, false);
  // A corrected email replaces the old one.
  const fixed = cartUpdate(cleanCartSave(base({ booker: { email: "jane@acme.com" } })).value, { existing: later });
  assert.equal(fixed.booker.email, "jane@acme.com");
  assert.equal(fixed.booker.name, "Jane Doe");
});

test("no email or phone yet: not something to follow up", () => {
  const set = cartUpdate(cleanCartSave(base({ booker: { name: "Jane" }, items: [{ ticketTypeId: T1, quantity: 1 }] })).value, {});
  assert.equal(set.hasContact, false);
  assert.equal(cartUpdate(cleanCartSave(base({ booker: { phone: "416 555 0100" } })).value, {}).hasContact, true);
});

test("value = tickets × list price", () => {
  assert.equal(cartValueCents([{ unitPriceCents: 34900, quantity: 2 }, { unitPriceCents: 0, quantity: 5 }, { unitPriceCents: -5, quantity: 1 }]), 69800);
  assert.equal(cartValueCents(null), 0);
});

test("the list: never converted carts, contact only unless show=all, search is escaped", () => {
  const f = cartsFilter({});
  assert.deepEqual(f.converted, { $ne: true });
  assert.equal(f.hasContact, true);
  assert.equal("hasContact" in cartsFilter({ show: "all" }), false);
  assert.equal(cartsFilter({ eventKey: "TTFC-2027-Vancouver-Briefing" }).eventKey, "ttfc-2027-vancouver-briefing");
  assert.equal(cartsFilter({ status: "contacted" }).status, "contacted");
  assert.equal("status" in cartsFilter({ status: "deleted" }), false);
  assert.equal(cartsFilter({ step: "payment" }).step, "payment");
  const q = cartsFilter({ q: "a.b(c" });
  assert.equal(q.$or[0]["booker.email"].$regex, "a\\.b\\(c");
  assert.equal("$or" in cartsFilter({ q: { $ne: "" } }), false);
});

test("a row for the admin list, and the CSV guards formulas", () => {
  const c = {
    _id: "64c000000000000000000009", eventKey: "ttfc-2027-vancouver-briefing",
    booker: { name: "=HYPERLINK(\"http://x\")", email: "jane@acme.example", phone: "", company: "Acme, Inc." }, hasContact: true,
    items: [{ ticketTypeId: T1, name: "Delegate", unitPriceCents: 34900, quantity: 2 }], valueCents: 69800, currency: "CAD",
    attendees: [{ firstName: "Jane", lastName: "Doe", email: "jane@acme.example" }], step: "payment", orderId: "o1", status: "weird",
    firstSeenAt: new Date("2026-12-16T15:00:00Z"), lastSeenAt: new Date("2026-12-16T15:04:00Z"),
  };
  const r = cartRow(c);
  assert.equal(r.tickets, 2);
  assert.equal(r.status, "new");
  assert.equal(r.orderStarted, true);
  assert.equal(r.stepLabel, "Sent to payment");
  assert.equal(r.attendees[0].name, "Jane Doe");
  assert.equal("cartId" in r, false, "the browser's cart id stays on the server");
  const csv = cartsCsv([c]);
  const [head, line] = csv.replace("﻿", "").trim().split("\r\n");
  assert.equal(head.split(",").length, CART_CSV_HEAD.length);
  assert.ok(line.includes("\"'=HYPERLINK(\"\"http://x\"\")\""), line);
  assert.ok(line.includes("\"Acme, Inc.\""));
  assert.ok(line.includes("698.00"));
});

test("status: new, contacted or closed only", () => {
  assert.equal(cleanCartStatus(" Contacted "), "contacted");
  assert.equal(cleanCartStatus("deleted"), "");
  assert.equal(cleanCartStatus({ $ne: 1 }), "");
});

test("a paid order closes its own cart and the booker's other carts for that event", () => {
  assert.equal(convertedFilter({}), null);
  const f = convertedFilter({ _id: "o1", cartId: CART, eventKey: "ev-1", booker: { email: "Jane@Acme.Example" } });
  assert.deepEqual(f.converted, { $ne: true });
  assert.deepEqual(f.$or, [{ cartId: CART }, { "booker.email": "jane@acme.example", eventKey: "ev-1" }, { orderId: "o1" }]);
  assert.deepEqual(convertedFilter({ cartId: "bad id" , booker: { email: "x" } }), null);
});

test("a save's number: kept when it is a sensible whole number, else 0; the filter only lets a newer save write", () => {
  const base = { cartId: "c_0123456789abcdef0123456789abcdef", eventKey: "ttfc-2027-vancouver-briefing" };
  assert.equal(cleanCartSave({ ...base }).value.seq, 0);
  assert.equal(cleanCartSave({ ...base, seq: 1797472449123 }).value.seq, 1797472449123);
  assert.equal(cleanCartSave({ ...base, seq: "12.9" }).value.seq, 12);
  for (const bad of [-1, 0, "x", {}, 1e16, Infinity, null]) assert.equal(cleanCartSave({ ...base, seq: bad }).value.seq, 0);
  const v = cleanCartSave({ ...base, seq: 7, booker: { email: "a@b.example" } }).value;
  assert.equal(cartUpdate(v).clientSeq, 7);
  assert.equal("clientSeq" in cartUpdate(cleanCartSave(base).value), false);
  assert.deepEqual(saveFilter(cleanCartSave(base).value), { cartId: base.cartId, converted: { $ne: true } });
  assert.deepEqual(saveFilter(v).$or.at(-1), { clientSeq: { $lt: 7 } });
});
