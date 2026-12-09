import test from "node:test";
import assert from "node:assert/strict";
import { provinceOf, taxForEvent, taxNote, taxCents } from "../services/eventTax.js";

/* Dec 9 2026: a ticket is taxed where its event is held. The two totals below are the ones printed in the
   Vancouver and Montréal prospectuses. */

test("province: from the event's city, else from its key", () => {
  assert.equal(provinceOf({ city: "Vancouver" }), "BC");
  assert.equal(provinceOf({ city: "Montréal" }), "QC");
  assert.equal(provinceOf({ city: "montreal " }), "QC");
  assert.equal(provinceOf({ city: "Calgary" }), "AB");
  assert.equal(provinceOf({ city: "Ottawa" }), "ON");
  assert.equal(provinceOf({ eventKey: "ttfc-2027-montreal-briefing" }), "QC");
  assert.equal(provinceOf({ eventKey: "ttfc-2027-toronto-main" }), "ON");
  assert.equal(provinceOf({ city: "Atlantis" }), "");
  assert.equal(provinceOf(null), "");
});

test("Vancouver: 5% GST, $349 → $366.45 and $499 → $523.95", () => {
  const tax = taxForEvent({ city: "Vancouver", eventKey: "ttfc-2027-vancouver-briefing" });
  assert.equal(tax.province, "BC");
  assert.equal(tax.totalPercent, 5);
  assert.equal(tax.label, "GST (5%)");
  assert.equal(34900 + taxCents(tax, 34900), 36645);
  assert.equal(49900 + taxCents(tax, 49900), 52395);
  assert.equal(taxNote(tax), "GST (5%) is added on top at checkout.");
});

test("Montréal: GST 5% + QST 9.975%, $349 → $401.26 and $499 → $573.73", () => {
  const tax = taxForEvent({ city: "Montreal", eventKey: "ttfc-2027-montreal-briefing" });
  assert.equal(tax.province, "QC");
  assert.deepEqual(tax.parts.map((p) => [p.name, p.percent, p.state]), [["GST", 5, "QC"], ["QST", 9.975, "QC"]]);
  assert.equal(tax.totalPercent, 14.975);
  assert.equal(tax.label, "GST and QST (14.975%)");
  assert.equal(34900 + taxCents(tax, 34900), 40126);
  assert.equal(49900 + taxCents(tax, 49900), 57373);
  assert.equal(taxNote(tax), "GST and QST (14.975%) are added on top at checkout.");
});

test("Ontario events, unknown cities and multi-event passes: HST, at the configured percentage", () => {
  assert.equal(taxForEvent({ city: "Toronto" }).label, "HST (13%)");
  assert.equal(taxForEvent({ city: "Ottawa" }).label, "HST (13%)");
  assert.equal(taxForEvent({ city: "Atlantis" }).label, "HST (13%)");
  assert.equal(taxForEvent({ city: "Montreal" }, { multiEvent: true }).label, "HST (13%)");
  assert.equal(taxForEvent({ city: "Toronto" }, { hstPercent: 15 }).totalPercent, 15);
  assert.equal(taxForEvent({ city: "Vancouver" }, { hstPercent: 15 }).totalPercent, 5); // HST_PERCENT is Ontario's only
});

test("Calgary: 5% GST", () => {
  assert.equal(taxForEvent({ city: "Calgary" }).label, "GST (5%)");
});
