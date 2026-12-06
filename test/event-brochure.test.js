import test from "node:test";
import assert from "node:assert/strict";
import { eventKeyOf, cleanInterests, eventBrochureFrom } from "../services/eventBrochure.js";
import { validateBrochureRequest, brochureUrl } from "../services/brochureDownloads.js";
import { buildBrochureEmail } from "../services/brochureEmail.js";

const PDF = "https://cdn.sanity.io/files/021qtoci/production/abcdefgh1234.pdf";

test("eventKeyOf and cleanInterests", () => {
  assert.equal(eventKeyOf("event:ttfc-2027-vancouver-briefing"), "ttfc-2027-vancouver-briefing");
  for (const bad of ["sponsorship", "event:", "event:Bad Key", "event:../x"]) assert.equal(eventKeyOf(bad), "", bad);
  assert.deepEqual(cleanInterests(["Speaking", "Hacking", "Attending"]), ["Attending", "Speaking"]);
  assert.deepEqual(cleanInterests("Attending"), []);
});

test("eventBrochureFrom: only this project's uploaded PDF; names the event", () => {
  const b = eventBrochureFrom({ name: "The City Briefing - Vancouver", brochurePdf: PDF, brochurePages: 12 }, "ttfc-2027-vancouver-briefing");
  assert.equal(b.id, "event:ttfc-2027-vancouver-briefing");
  assert.equal(b.url, PDF);
  assert.equal(b.pages, 12);
  assert.equal(b.subject, "Your brochure: The City Briefing - Vancouver");
  assert.equal(b.filename, "TTFC_The_City_Briefing_Vancouver_Brochure.pdf");
  assert.equal(brochureUrl(b, "https://www.thetechfestival.com"), PDF);
  for (const pdf of ["", "https://evil.com/a.pdf", "https://cdn.sanity.io/files/other/production/abcdefgh1234.pdf"]) {
    assert.equal(eventBrochureFrom({ name: "X", brochurePdf: pdf }, "k"), null, pdf);
  }
});

test("validateBrochureRequest: event brochures carry the event, interests and news consent", () => {
  const ok = validateBrochureRequest({ firstName: "Priya", lastName: "N", email: "P@Company.com", brochure: "event:ttfc-2027-vancouver-briefing", interests: ["Exhibiting"], newsConsent: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.eventKey, "ttfc-2027-vancouver-briefing");
  assert.deepEqual(ok.value.interests, ["Exhibiting"]);
  assert.equal(ok.value.newsConsent, true);
  const plain = validateBrochureRequest({ firstName: "A", lastName: "B", email: "a@b.co", brochure: "sponsorship", interests: ["Exhibiting"] });
  assert.equal(plain.ok, true);
  assert.equal(plain.value.eventKey, undefined);
  assert.equal(validateBrochureRequest({ firstName: "A", lastName: "B", email: "a@b.co", brochure: "event:Bad Key" }).ok, false);
  assert.equal(validateBrochureRequest({ firstName: "A", lastName: "B", email: "a@b.co", brochure: "event:k1k", newsConsent: "yes" }).value.newsConsent, false);
});

test("the email names the event, not Toronto 2026", () => {
  const b = eventBrochureFrom({ name: "The City Briefing - Vancouver", brochurePdf: PDF }, "ttfc-2027-vancouver-briefing");
  const e = buildBrochureEmail({ firstName: "Priya", brochure: b, link: PDF });
  assert.equal(e.subject, "Your brochure: The City Briefing - Vancouver");
  assert.match(e.html, /Your brochure for The City Briefing - Vancouver/);
  assert.doesNotMatch(e.text, /Westin|October 26/);
  const old = buildBrochureEmail({ firstName: "Priya", brochure: { id: "sponsorship", title: "TTFC 2026 Sponsorship Brochure" }, link: "x" });
  assert.equal(old.subject, "Your TTFC 2026 brochure");
  assert.match(old.text, /Westin/);
});

test("CMS: gallery photos and the brochure PDF are checked", async () => {
  const { toSanityPatch } = await import("../services/cmsSchema.js");
  const img = "image-abc123def456-1200x800-jpg";
  const ok = toSanityPatch("event", { galleryPhotos: [{ asset: img, tag: " Day 1 ", alt: "Keynote" }, img], brochurePdf: PDF, galleryShow: "auto" }, { creating: false, draft: true });
  assert.equal(ok.error, null);
  assert.equal(ok.set.galleryPhotos.length, 1); // the same photo twice is kept once
  assert.equal(ok.set.galleryPhotos[0].tag, "Day 1");
  assert.equal(ok.set.brochurePdf, PDF);
  assert.match(toSanityPatch("event", { brochurePdf: "https://evil.com/x.pdf" }, { creating: false, draft: true }).error, /upload the PDF/);
  assert.match(toSanityPatch("event", { galleryPhotos: ["not-an-image"] }, { creating: false, draft: true }).error, /upload each photo/);
});
