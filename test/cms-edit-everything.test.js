import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanCopyLinks, cleanHref, cleanInvited, cleanPressItems, toSanityPatch, CMS_TYPES } from "../services/cmsSchema.js";

test("cleanHref takes https, mailto, tel and site pages only", () => {
  assert.equal(cleanHref("https://x.com/a"), "https://x.com/a");
  assert.equal(cleanHref("mailto:marcom@thetechfestival.com"), "mailto:marcom@thetechfestival.com");
  assert.equal(cleanHref("tel:+14165550100"), "tel:+14165550100");
  assert.equal(cleanHref("/contact"), "/contact");
  for (const bad of ["http://x.com", "javascript:alert(1)", "//evil.com", "mailto:nope", "", "https://x.com/a b"]) assert.equal(cleanHref(bad), "", bad);
});

test("cleanCopyLinks keeps one row per page and link, refuses bad targets", () => {
  const out = cleanCopyLinks([
    { match: "mailto:enquire@thetechfestival.com", url: "mailto:marcom@thetechfestival.com", page: "/contact" },
    { match: "mailto:enquire@thetechfestival.com", url: "mailto:sales@thetechfestival.com", page: "/contact" },
    { match: "/tickets", url: "/tickets" },
  ]);
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].url, "mailto:sales@thetechfestival.com");
  assert.ok(cleanCopyLinks([{ match: "/a", url: "javascript:alert(1)" }]).error);
});

test("cleanInvited keeps groups, categories and organisations, drops empties", () => {
  const out = cleanInvited([
    { title: "Government", cats: [{ title: "Federal", orgs: [{ name: "NRCan", logo: "/invited/x.svg", named: true }, { name: " " }] }, { title: "", orgs: [] }] },
    { title: "", cats: [] },
  ]);
  assert.equal(out.rows.length, 1);
  assert.deepEqual(out.rows[0].cats[0].orgs.map((o) => [o.name, o.logo, o.named]), [["NRCan", "/invited/x.svg", true]]);
  assert.ok(cleanInvited([{ title: "G", cats: [{ title: "C", orgs: [{ name: "X", logo: "javascript:1" }] }] }]).error);
  assert.ok(cleanInvited([{ title: "", cats: [{ title: "C", orgs: [{ name: "X" }] }] }]).error);
});

test("cleanPressItems needs a title, date and https link", () => {
  const out = cleanPressItems([{ date: "2026-10-27", kind: "Press release", source: "EIN", title: "T", url: "https://x.com", coverage: [{ name: "A", url: "https://a.com" }], reach: "900+ news sites" }]);
  assert.equal(out.rows[0].coverage[0].name, "A");
  assert.equal(out.rows[0].reach, "900+ news sites");
  assert.ok(cleanPressItems([{ title: "T", url: "https://x.com" }]).error);
  assert.ok(cleanPressItems([{ title: "T", date: "2026-01-01", url: "mailto:a@b.co" }]).error);
});

test("event and newsroom accept the new fields", () => {
  assert.ok(CMS_TYPES.includes("newsroom"));
  const ev = toSanityPatch("event", { exhibitOpen: true, invitedNote: "Note", invited: [{ title: "G", cats: [{ title: "C", orgs: [{ name: "X" }] }] }] }, { creating: false, draft: true });
  assert.ok(!ev.error);
  assert.equal(ev.set.exhibitOpen, true);
  assert.equal(ev.set.invited[0].cats[0].orgs[0].name, "X");
  const nr = toSanityPatch("newsroom", { items: [] }, { creating: false, draft: true });
  assert.deepEqual(nr.unset, ["items"]);
  const sc = toSanityPatch("siteCopy", { links: [{ match: "/a", url: "/b" }] }, { creating: false, draft: true });
  assert.equal(sc.set.links[0].url, "/b");
});
