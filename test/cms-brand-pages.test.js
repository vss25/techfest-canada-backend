import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanBrandSections, toSanityPatch, CMS_TYPES } from "../services/cmsSchema.js";
import { changeTitle, TYPE_LABELS } from "../services/cmsWorkflow.js";

test("brandPage is an editable type with a readable name", () => {
  assert.ok(CMS_TYPES.includes("brandPage"));
  assert.equal(TYPE_LABELS.brandPage, "ON:SITE page");
  assert.equal(changeTitle("brandPage", { title: "FAQs" }), "ON:SITE · FAQs");
});

test("sections default to hold, so nothing shows on the other site by accident", () => {
  const { rows } = cleanBrandSections([{ id: "a-1", heading: "Hello" }, { id: "a-2", status: "live", heading: "Shown" }, { id: "a-3", status: "LIVE", heading: "Typo" }]);
  assert.deepEqual(rows.map((r) => r.status), ["hold", "live", "hold"]);
  assert.deepEqual(rows.map((r) => r._key), ["a-1", "a-2", "a-3"]);
});

test("sections keep every kind of content, as plain text, with keys", () => {
  const { rows } = cleanBrandSections([{
    id: "format-6", status: "live", note: " why ", eyebrow: "E", heading: "H", body: ["one", "", "  two  "], items: ["i"], fields: ["Full name"],
    cards: [{ kicker: "K", title: "T", text: ["x"], items: ["y"] }, {}],
    table: [["Area", "Old", "New"], ["", "", ""]], stats: [{ value: "150+", label: "buyers" }, {}],
    faqs: [{ q: "Q?", a: ["A."] }, { a: ["no question"] }],
    links: [{ label: "FAQs", href: "/faqs" }, { label: "Site", href: "https://example.com/x" }, { label: "Bad", href: "javascript:alert(1)" }, { href: "/x" }],
  }]);
  const r = rows[0];
  assert.deepEqual(r.body, ["one", "two"]);
  assert.equal(r.note, "why");
  assert.equal(r.cards.length, 1);
  assert.deepEqual(r.table.map((t) => t.cells), [["Area", "Old", "New"]]);
  assert.deepEqual(r.stats.map((s) => s.value), ["150+"]);
  assert.deepEqual(r.faqs.map((f) => f.q), ["Q?"]);
  assert.deepEqual(r.links.map((l) => l.href), ["/faqs", "https://example.com/x", undefined]);
  for (const list of [r.cards, r.table, r.stats, r.faqs, r.links]) for (const x of list) assert.ok(x._key);
});

test("empty sections are dropped; duplicate ids and non-lists are refused", () => {
  assert.deepEqual(cleanBrandSections([{ id: "x" }, { status: "live" }]).rows, []);
  assert.match(cleanBrandSections([{ id: "x", heading: "a" }, { id: "x", heading: "b" }]).error, /share the id/);
  assert.match(cleanBrandSections("nope").error, /list/);
  assert.match(cleanBrandSections(Array.from({ length: 81 }, () => ({ heading: "h" }))).error, /at most 80/);
});

test("a brand page saves through the usual patch builder", () => {
  const made = toSanityPatch("brandPage", { brand: "onsite", slug: "faqs", title: "FAQs", sections: [{ id: "faqs-1", status: "live", heading: "Questions" }], junk: 1 }, { creating: true, draft: true });
  assert.ok(!made.error);
  assert.equal(made.set.brand, "onsite");
  assert.equal(made.set.sections[0].heading, "Questions");
  assert.equal(made.set.junk, undefined);
});
