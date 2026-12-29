/* StartupStory (Dec 29 2026, docs/startupstory.md): the pure rules. Roles and the guard's decisions, the 5x5,
   quote checking, placements (appliesTo, dates, maxPerTarget, live), Markdown → Portable Text, the portableText
   field kind, the public whitelists, what writers see of leads and placement types, and the Get featured form
   (submission → Startup + Lead) with fake storage. No database, no network. Fictional people, example.com. */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.RESEND_API_KEY ||= "re_dummy";

import { BRANDS, PAGE_BRANDS, brandAllows, cleanBrand, cleanSsRole, ownsPage, ssRank, ssRoleOfBrandUser, brandConfig } from "../services/brandAccess.js";
import { ssAccessOf } from "../middleware/ssAuth.js";
import { CELL_IDS, DEFAULT_TAXONOMY, cleanTaxonomyPatch, isCellId, loadTaxonomy, splitCellId, taxonomyView } from "../services/ssTaxonomy.js";
import { checkQuotes, extractQuotes, normaliseQuoteText } from "../services/ssQuotes.js";
import { PLACEMENT_TYPE_SEED, cleanPlacement, cleanPlacementType, isLive, labelFor, placementProblem, placementPublic, placementTypeView, targetIdProblem } from "../services/ssPlacements.js";
import { cleanLinkHref, cleanPortableText, markdownToPortableText, portableTextToPlain } from "../services/portableText.js";
import { ssPatch, ssMissingRequired } from "../services/ssCmsSchema.js";
import { toSanityPatch } from "../services/cmsSchema.js";
import { citySlug, publicStartupFilter, roundPublic, sortCards, startupCard, startupPublic } from "../services/ssPublic.js";
import { cleanLeadPatch, cleanRound, cleanStartupInput, emailMatchesWebsite, leadView, matchStartup, parseCsv, planImport, slugify, validateFeatureSubmission } from "../services/ssStartups.js";
import { makeSsFeatureHandler } from "../services/ssFeatureForm.js";
import { toSegments } from "../services/assemblyai.js";
import { cleanDraft } from "../services/ssWriter.js";
import { originAllowed } from "../services/corsOrigins.js";
import { readClaim, signClaim } from "../routes/ssPublic.js";
import { liveStoryPlacement } from "../services/ssPlacementSync.js";

process.env.JWT_SECRET ||= "local-test-only";
const TYPES = new Map(PLACEMENT_TYPE_SEED.map((t) => [t.key, t]));
const T = (k) => TYPES.get(k);
const day = (s) => new Date(`${s}T12:00:00Z`);

/* ---------- brand and roles ---------- */

test("startupstory is a brand with its own config; TTFC's brandPage rights stay ON:SITE's", () => {
  assert.deepEqual(BRANDS, ["onsite", "startupstory"]);
  assert.deepEqual(PAGE_BRANDS, ["onsite"]);
  assert.equal(cleanBrand("StartupStory"), "startupstory");
  const c = brandConfig({}).startupstory;
  assert.equal(c.sanity.projectId, "jqlny6yt");
  assert.equal(c.sanity.dataset, "production");
  assert.equal(c.sanity.tokenEnv, "SS_SANITY_WRITE_TOKEN");
  assert.equal(c.inbox, "hello@startupstory.ca");
  assert.equal(brandConfig({ SS_SANITY_PROJECT_ID: "abc", SS_INBOX: "x@example.com" }).startupstory.sanity.projectId, "abc");
  assert.ok(!JSON.stringify(brandConfig({ SS_SANITY_WRITE_TOKEN: "secret-token" })).includes("secret-token"), "the config never holds the token");
  // A StartupStory account gets nothing on TTFC's /api/cms, not even "its own" pages.
  for (const [m, p, extra] of [["GET", "/status"], ["GET", "/brandPage"], ["POST", "/brandPage", { query: { draft: "1" }, body: { brand: "startupstory" } }],
    ["PATCH", "/brandPage/brandPage-startupstory-home", { query: { draft: "1" } }]]) {
    assert.equal(brandAllows("startupstory", { method: m, path: p, query: {}, body: {}, ...(extra || {}) }), false, `${m} ${p}`);
  }
  assert.equal(ownsPage("startupstory", "brandPage-startupstory-home"), false);
  assert.ok(brandAllows("onsite", { method: "GET", path: "/brandPage" }), "ON:SITE unchanged");
});

test("roles rank writer < editor < admin; a StartupStory account without a role is a writer", () => {
  assert.ok(ssRank("writer") < ssRank("editor") && ssRank("editor") < ssRank("admin"));
  assert.equal(ssRank("nobody"), -1);
  assert.equal(cleanSsRole(" Editor "), "editor");
  assert.equal(cleanSsRole("owner"), "");
  assert.equal(ssRoleOfBrandUser({ role: "brand", brand: "startupstory" }), "writer");
  assert.equal(ssRoleOfBrandUser({ role: "brand", brand: "startupstory", brandRole: "admin" }), "admin");
  assert.equal(ssRoleOfBrandUser({ role: "brand", brand: "onsite", brandRole: "admin" }), "");
  assert.equal(ssRoleOfBrandUser({ role: "admin", brandRole: "admin" }), "");
});

test("the guard's decisions: TTFC staff are admins (password only); ON:SITE, volunteers and attendees are refused", () => {
  const pw = {}; // a token with no `via` claim = a password sign-in
  const staff = { _id: "a", role: "admin", password: "h" };
  assert.deepEqual(ssAccessOf(pw, staff), { role: "admin", user: staff, isTtfcStaff: true });
  assert.equal(ssAccessOf({ via: "email" }, staff).body.code, "password_required");
  const writer = { _id: "w", role: "brand", brand: "startupstory", password: "h" };
  assert.equal(ssAccessOf(pw, writer).role, "writer");
  assert.equal(ssAccessOf(pw, { ...writer, brandRole: "editor" }).role, "editor");
  assert.equal(ssAccessOf({ via: "google" }, writer).body.code, "password_required");
  assert.equal(ssAccessOf(pw, { ...writer, password: undefined }).body.code, "password_required");
  assert.equal(ssAccessOf(pw, { ...writer, banned: true }).body.code, "suspended");
  const onsite = ssAccessOf(pw, { _id: "o", role: "brand", brand: "onsite", password: "h", brandRole: "admin" });
  assert.equal(onsite.status, 403);
  assert.equal(onsite.body, null); // answered with brand_forbidden
  assert.equal(ssAccessOf(pw, { _id: "v", role: "volunteer", password: "h" }).body.code, "volunteer_forbidden");
  assert.equal(ssAccessOf(pw, { _id: "u", role: "user", password: "h" }).status, 403);
  assert.equal(ssAccessOf(pw, null).status, 403);
});

test("CORS: startupstory.ca and its previews; nothing else new", () => {
  for (const o of ["https://startupstory.ca", "https://www.startupstory.ca", "http://localhost:3000", "https://startupstory-web-git-main-x.vercel.app"]) assert.ok(originAllowed(o, {}), o);
  for (const o of ["https://startupstory.ca.evil.com", "https://evilstartupstory.ca", "https://startupstory.vercel.app.evil.com", "https://x-startupstory-web.vercel.app"]) assert.ok(!originAllowed(o, {}), o);
});

/* ---------- the 5x5 ---------- */

test("taxonomy: 25 cells, the seed on first read, labels change but keys don't", async () => {
  assert.equal(CELL_IDS.length, 25);
  assert.ok(isCellId("ai-health") && isCellId("cyber-finance") && isCellId("cleantech-manufacturing"));
  assert.ok(!isCellId("ai-") && !isCellId("health-ai") && !isCellId("ai-health ") && !isCellId(null));
  assert.deepEqual(splitCellId("quantum-defence"), { pillar: "quantum", sector: "defence" });
  assert.deepEqual(taxonomyView(null), { pillars: DEFAULT_TAXONOMY.pillars, sectors: DEFAULT_TAXONOMY.sectors });
  assert.equal(DEFAULT_TAXONOMY.pillars[3].labelFr, "Technologies propres et durabilité");
  assert.equal(DEFAULT_TAXONOMY.sectors[1].label, "Manufacturing, Supply Chain & Infrastructure");

  // Seeded once, on the first read.
  const store = { doc: null, upserts: 0 };
  const Fake = {
    findOne: () => ({ lean: async () => store.doc }),
    findOneAndUpdate: (filter, update) => ({ lean: async () => { store.upserts++; store.doc ||= { key: "5x5", ...update.$setOnInsert }; return store.doc; } }),
  };
  const first = await loadTaxonomy(Fake);
  assert.equal(first.pillars[0].key, "ai");
  assert.equal(store.upserts, 1);
  await loadTaxonomy(Fake);
  assert.equal(store.upserts, 1, "no second seed");

  const renamed = structuredClone(DEFAULT_TAXONOMY);
  renamed.pillars[0].label = "  AI  ";
  renamed.sectors[4].labelFr = "";
  const ok = cleanTaxonomyPatch(renamed);
  assert.ok(ok.ok);
  assert.equal(ok.value.pillars[0].label, "AI");
  assert.equal(ok.value.sectors[4].labelFr, DEFAULT_TAXONOMY.sectors[4].labelFr, "an empty label keeps the default");
  const moved = structuredClone(DEFAULT_TAXONOMY);
  moved.pillars[0].key = "ml";
  assert.equal(cleanTaxonomyPatch(moved).ok, false);
  const fewer = structuredClone(DEFAULT_TAXONOMY);
  fewer.sectors.pop();
  assert.equal(cleanTaxonomyPatch(fewer).ok, false);
  assert.equal(cleanTaxonomyPatch({}).ok, false);
});

/* ---------- quotes ---------- */

const SEGMENTS = [
  { start: 0, end: 9, speaker: "Speaker A", text: "So tell me how it started." },
  { start: 9.4, end: 30, speaker: "Speaker B", text: "We built the first prototype in my parents’ garage in Waterloo — it   barely worked." },
  { start: 30, end: 41, speaker: "Speaker B", text: "Honestly, hospitals were our first customers. They needed it" },
  { start: 41, end: 50, speaker: "Speaker B", text: "more than anyone." },
];

test("checkQuotes: exact words only, normalising quotes, dashes, case and spaces", () => {
  const text = `She said “we built the first prototype in my parents' garage in Waterloo - it barely worked.” Then: "Hospitals were our first customers." `
    + `And "they needed it more than anyone". But "We built the second prototype in a garage" and "hospitals were our only customers". `
    + `A «  so-called » label and "barely" aren't quotes.`;
  const out = checkQuotes(text, SEGMENTS);
  assert.deepEqual(out.map((q) => [q.found, q.start]), [[true, 9.4], [true, 30], [true, 30], [false, null], [false, null]]);
  assert.equal(out[0].quote, "we built the first prototype in my parents' garage in Waterloo - it barely worked.");
  // A changed word, a dropped word or a word cut in half is not found.
  assert.equal(checkQuotes(`"we built the first prototypes in my"`, SEGMENTS)[0].found, false);
  assert.equal(checkQuotes(`"built the first prototype in"`, SEGMENTS)[0].found, true);
  assert.equal(checkQuotes(`"uilt the first prototype"`, SEGMENTS)[0].found, false);
  assert.equal(checkQuotes(`"we built the prototype in my parents' garage"`, SEGMENTS)[0].found, false);
  assert.deepEqual(checkQuotes("no quotes here", SEGMENTS), []);
  assert.deepEqual(checkQuotes(`"one two three"`, []), [{ quote: "one two three", found: false, start: null }]);
  assert.equal(normaliseQuoteText("It’s  “Fine” — OK"), `it's "fine" - ok`);
  assert.deepEqual(extractQuotes(`« Nous avons tout construit » et “two words”`), ["Nous avons tout construit"]);
});

/* ---------- placements ---------- */

test("the seed: six types with their labels and prices; hub sponsors one per cell", () => {
  assert.deepEqual(PLACEMENT_TYPE_SEED.map((t) => [t.key, t.appliesTo, t.priceCad, t.priceUnit]), [
    ["featured-profile", "startup", 49, "month"], ["partner-content", "story", 1250, "once"], ["sponsored-story", "story", 1250, "once"],
    ["hub-sponsor", "hub", 2500, "quarter"], ["homepage-slot", "homepage", 300, "once"], ["newsletter-sponsor", "newsletter", 300, "send"]]);
  assert.equal(T("hub-sponsor").maxPerTarget, 1);
  assert.deepEqual(labelFor(T("partner-content"), "Acme Bank"), { en: "Partner content · Acme Bank", fr: "Contenu partenaire · Acme Bank" });
  assert.deepEqual(labelFor(T("hub-sponsor"), "Acme"), { en: "Presented by Acme", fr: "Présenté par Acme" });
  assert.deepEqual(labelFor(T("featured-profile")), { en: "Featured", fr: "En vedette" });
  assert.deepEqual(labelFor(T("newsletter-sponsor"), ""), { en: "Sponsored", fr: "Commandité" });
});

test("placementProblem: appliesTo must match, targets must fit, dates must make sense", () => {
  const base = { typeKey: "hub-sponsor", targetType: "hub", targetId: "ai-health", sponsorName: "Acme", startsAt: day("2027-01-01"), endsAt: day("2027-04-01"), status: "scheduled" };
  assert.equal(placementProblem(base, T("hub-sponsor"), []), "");
  assert.match(placementProblem({ ...base, targetType: "story", targetId: "x" }, T("hub-sponsor")), /goes on a hub/);
  assert.match(placementProblem({ ...base, targetId: "ai-nothing" }, T("hub-sponsor")), /5x5 cell/);
  assert.match(placementProblem({ ...base, endsAt: day("2026-12-01") }, T("hub-sponsor")), /after the start/);
  assert.match(placementProblem({ ...base, sponsorName: " " }, T("hub-sponsor")), /sponsor's name/);
  assert.match(placementProblem(base, undefined), /Unknown placement type/);
  assert.match(placementProblem({ typeKey: "featured-profile", targetType: "startup", targetId: "Acme Inc", status: "scheduled" }, T("featured-profile")), /slug/);
  assert.equal(targetIdProblem("newsletter", "2027-01-15"), "");
  assert.match(targetIdProblem("newsletter", "next week"), /send date/);
  assert.match(targetIdProblem("story", ""), /Choose/);
});

test("maxPerTarget: overlapping bookings on the same target are refused; cancelled, ended, other targets and later dates aren't", () => {
  const type = T("hub-sponsor");
  const p = { typeKey: "hub-sponsor", targetType: "hub", targetId: "ai-health", sponsorName: "New Co", startsAt: day("2027-02-01"), endsAt: day("2027-03-01"), status: "scheduled" };
  const other = (x) => ({ _id: `o${Math.random()}`, typeKey: "hub-sponsor", targetType: "hub", targetId: "ai-health", sponsorName: "Old Co", status: "live", ...x });
  assert.match(placementProblem(p, type, [other({ startsAt: day("2027-01-01"), endsAt: day("2027-02-15") })]), /already a Hub sponsor/);
  assert.match(placementProblem(p, type, [other({ startsAt: null, endsAt: null })]), /already/, "an open-ended booking covers every date");
  assert.equal(placementProblem(p, type, [other({ startsAt: day("2027-03-01"), endsAt: day("2027-06-01") })]), "", "back to back is fine");
  assert.equal(placementProblem(p, type, [other({ startsAt: day("2027-01-01"), endsAt: day("2027-06-01"), status: "cancelled" })]), "");
  assert.equal(placementProblem(p, type, [other({ startsAt: day("2027-01-01"), endsAt: day("2027-06-01"), status: "ended" })]), "");
  assert.equal(placementProblem(p, type, [other({ targetId: "ai-finance", startsAt: day("2027-01-01"), endsAt: day("2027-06-01") })]), "");
  // Editing a booking doesn't clash with itself.
  const self = other({ _id: "same", startsAt: day("2027-02-01"), endsAt: day("2027-03-01") });
  assert.equal(placementProblem({ ...p, _id: "same" }, type, [self]), "");
  // A limit of 2 lets a second in, not a third; 0 = no limit.
  const two = { ...type, maxPerTarget: 2 };
  const clash = other({ startsAt: day("2027-01-01"), endsAt: day("2027-06-01") });
  assert.equal(placementProblem(p, two, [clash]), "");
  assert.match(placementProblem(p, two, [clash, { ...clash, _id: "c2" }]), /already 2/);
  assert.equal(placementProblem(p, { ...type, maxPerTarget: 0 }, [clash, clash, clash]), "");
});

test("isLive: live, or scheduled and between its dates; never awaiting payment, ended, cancelled or past its end", () => {
  const now = day("2027-02-10");
  const type = T("featured-profile");
  const p = (x) => ({ typeKey: "featured-profile", targetType: "startup", targetId: "acme", ...x });
  assert.equal(isLive(p({ status: "live" }), type, now), true);
  assert.equal(isLive(p({ status: "live", endsAt: day("2027-02-01") }), type, now), false);
  assert.equal(isLive(p({ status: "scheduled", startsAt: day("2027-02-01"), endsAt: day("2027-03-01") }), type, now), true);
  assert.equal(isLive(p({ status: "scheduled", startsAt: day("2027-02-01") }), type, now), true, "no end = until it's ended");
  assert.equal(isLive(p({ status: "scheduled", startsAt: day("2027-02-11") }), type, now), false);
  assert.equal(isLive(p({ status: "scheduled", startsAt: day("2027-01-01"), endsAt: day("2027-02-10") }), type, now), false, "the end is exclusive");
  assert.equal(isLive(p({ status: "scheduled" }), type, now), false, "scheduled with no start isn't live");
  assert.equal(isLive(p({ status: "awaiting-payment", startsAt: day("2027-01-01") }), type, now), false);
  assert.equal(isLive(p({ status: "awaiting-payment", startsAt: day("2027-01-01") }), { ...type, requiresPayment: false }, now), false);
  assert.equal(isLive(p({ status: "cancelled", startsAt: day("2027-01-01") }), type, now), false);
  assert.equal(isLive(p({ status: "ended" }), type, now), false);
  assert.equal(isLive(p({ status: "live" }), { ...type, active: false }, now), false, "a switched-off type shows nothing");
  assert.equal(isLive(null, type, now), false);
  // The story label follows the live one only.
  const rows = [p({ typeKey: "partner-content", targetType: "story", status: "cancelled" }), p({ _id: "b", typeKey: "sponsored-story", targetType: "story", status: "live" })];
  assert.equal(liveStoryPlacement(rows, TYPES, now).p._id, "b");
  assert.equal(liveStoryPlacement(rows.slice(0, 1), TYPES, now), null);
});

test("cleanPlacement / cleanPlacementType: shapes, keys fixed after creation", () => {
  assert.equal(cleanPlacement({ typeKey: "x" }, { creating: true }).ok, false);
  const c = cleanPlacement({ typeKey: "hub-sponsor", targetType: "hub", targetId: "ai-health", startsAt: "2027-01-01", leadId: "64b000000000000000000001" }, { creating: true });
  assert.ok(c.ok);
  assert.equal(c.value.status, "scheduled");
  assert.ok(c.value.startsAt instanceof Date);
  assert.equal(cleanPlacement({ startsAt: "soon" }).ok, false);
  assert.equal(cleanPlacement({ status: "maybe" }).ok, false);
  assert.equal(cleanPlacement({ leadId: "nope" }).ok, false);
  assert.ok(cleanPlacementType({ key: "city-sponsor", name: "City sponsor", appliesTo: "city", priceCad: "500" }, { creating: true }).ok);
  assert.equal(cleanPlacementType({ key: "City Sponsor", name: "x", appliesTo: "city" }, { creating: true }).ok, false);
  assert.equal(cleanPlacementType({ key: "x", name: "x", appliesTo: "podcast" }, { creating: true }).ok, false);
  assert.equal(cleanPlacementType({ key: "other" }).ok, false, "a key can't change");
  assert.equal(cleanPlacementType({ priceUnit: "day" }).ok, false);
});

test("writers never see prices; the public placement shape has no lead, notes or dates", () => {
  const t = { ...T("hub-sponsor") };
  assert.equal("priceCad" in placementTypeView(t, "writer"), false);
  assert.equal(placementTypeView(t, "editor").priceCad, 2500);
  const pub = placementPublic({ typeKey: "hub-sponsor", targetType: "hub", targetId: "ai-health", sponsorName: "Acme", leadId: "64b000000000000000000001",
    notes: "paid $2,500 by card", createdBy: "Sam", startsAt: day("2027-01-01") }, t);
  assert.deepEqual(pub, { typeKey: "hub-sponsor", targetType: "hub", targetId: "ai-health", sponsorName: "Acme", label: { en: "Presented by Acme", fr: "Présenté par Acme" } });
});

/* ---------- Portable Text ---------- */

test("markdown → Portable Text: headings, quotes, bold, italics, links; unsafe links lose the link, keep the text", () => {
  const md = `# Big idea\n\nThe **first** line\ncontinues *here* and _there_.\n\n## Why it matters\n\n> "We built it" — the founder\n\n### Detail\n\n- one\n- two\n\nSee [the site](https://acme.example.com/a?b=1) or [mail](mailto:hi@acme.example.com) but not [this](javascript:alert(1)).\n\n---\n`;
  const blocks = markdownToPortableText(md);
  assert.deepEqual(blocks.map((b) => b.style), ["h2", "normal", "h2", "blockquote", "h3", "normal", "normal", "normal"]);
  assert.equal(blocks[0].children[0].text, "Big idea");
  const p = blocks[1];
  assert.deepEqual(p.children.map((c) => [c.text, c.marks]), [["The ", []], ["first", ["strong"]], [" line continues ", []], ["here", ["em"]], [" and ", []], ["there", ["em"]], [".", []]]);
  assert.equal(blocks[5].children[0].text, "• one");
  const links = blocks[7];
  assert.deepEqual(links.markDefs.map((d) => d.href), ["https://acme.example.com/a?b=1", "mailto:hi@acme.example.com"]);
  assert.ok(links.children.find((c) => c.text === "this").marks.length === 0, "javascript: is not a link");
  assert.ok(!JSON.stringify(blocks).includes("javascript:"));
  for (const b of blocks) { assert.equal(b._type, "block"); assert.ok(b._key); for (const c of b.children) assert.ok(c._key); }
  // The output passes the portableText field kind unchanged in shape.
  const clean = cleanPortableText(blocks);
  assert.equal(clean.error, undefined);
  assert.equal(clean.rows.length, blocks.length);
  assert.equal(portableTextToPlain(blocks).split("\n\n")[0], "Big idea");
  assert.deepEqual(markdownToPortableText(""), []);
  assert.equal(markdownToPortableText("snake_case_words stay").at(0).children.length, 1);
});

test("the portableText field kind: block shape, allowed styles and blocks, link hrefs sanitised", () => {
  const body = [
    { _type: "block", _key: "a1", style: "normal", markDefs: [{ _key: "l1", _type: "link", href: "javascript:alert(1)" }, { _key: "l2", _type: "link", href: "https://ok.example.com" },
      { _key: "l3", _type: "internalLink", ref: "x" }],
    children: [{ _type: "span", text: "bad", marks: ["l1", "strong"] }, { _type: "span", text: "good", marks: ["l2", "underline"] }, { _type: "span", text: "other", marks: ["l3"] }] },
    { _type: "startupCard", startupSlug: "acme-robotics" },
    { _type: "fundingTable", roundIds: ["64b000000000000000000001", "not-an-id"] },
    { _type: "featureCta", extra: "dropped" },
    { _type: "pullQuote", text: "We ship weekly.", attribution: "Ada, CEO" },
    { _type: "image", asset: "image-abc123-1200x800-jpg", alt: "The team" },
  ];
  const { rows, error } = cleanPortableText(body);
  assert.equal(error, undefined);
  assert.deepEqual(rows[0].markDefs, [{ _key: "l2", _type: "link", href: "https://ok.example.com" }]);
  assert.deepEqual(rows[0].children.map((c) => c.marks), [["strong"], ["l2"], []]);
  assert.equal(rows[0].children[0]._key.length > 0, true, "keys added");
  assert.deepEqual(rows[2].roundIds, ["64b000000000000000000001"]);
  assert.deepEqual(rows[3], { _type: "featureCta", _key: rows[3]._key });
  assert.deepEqual(rows[5].asset, { _type: "reference", _ref: "image-abc123-1200x800-jpg" });

  for (const [bad, why] of [[{}, "not a list"], [[{ _type: "block", style: "h1", children: [] }], "h1"], [[{ _type: "block", style: "normal" }], "children"],
    [[{ _type: "block", children: [{ _type: "image" }] }], "child type"], [[{ _type: "video", url: "x" }], "unknown block"], [[{ _type: "startupCard", startupSlug: "Bad Slug" }], "slug"],
    [[{ _type: "pullQuote", text: " " }], "empty quote"], [[{ _type: "image", asset: "https://evil.example.com/x.png" }], "outside image"], [[null], "null"], [[["nested"]], "array"]]) {
    assert.ok(cleanPortableText(bad).error, why);
  }
  assert.equal(cleanLinkHref("http://ok.example.com"), "http://ok.example.com");
  for (const h of ["javascript:alert(1)", "data:text/html,x", "/relative", "//evil.example.com", "https://a b.example.com", "vbscript:x", "mailto:nobody", "ftp://x.example.com"]) assert.equal(cleanLinkHref(h), "", h);

  // Through the story type (services/ssCmsSchema.js) and TTFC's kinds untouched.
  const p = ssPatch("story", { title: "T", slug: "Hello-World", body, fr: { title: "Titre", body: [{ _type: "block", children: [{ text: "Bonjour" }] }], status: "auto" }, placementTypeKey: "sponsored-story" }, { creating: true, draft: true });
  assert.equal(p.error, null);
  assert.deepEqual(p.set.slug, { _type: "slug", current: "hello-world" });
  assert.equal(p.set.body.length, 6);
  assert.equal(p.set.fr.body[0].children[0].text, "Bonjour");
  assert.equal(p.set.placementTypeKey, undefined, "the panel can't set the sponsor label");
  assert.match(ssPatch("story", { body: [{ _type: "block", style: "h1", children: [] }] }, { draft: true }).error, /^body: block 1/);
  assert.match(ssPatch("story", { slug: "no spaces!" }, { draft: true }).error, /slug/);
  assert.match(ssPatch("story", { publishedAt: "tomorrow" }, { draft: true }).error, /publishedAt/);
  assert.deepEqual(ssMissingRequired("story", { title: "x" }), ["address (slug)"]);
  assert.match(ssPatch("hubCell", { cellId: "ai-nothing" }, { draft: true }).error, /cellId/);
  assert.equal(ssPatch("ssSettings", { nav: [{ label: "Bad", href: "javascript:x" }] }, { draft: true }).error.startsWith("nav"), true);
  assert.equal(toSanityPatch("speaker", { name: "Ada" }, { creating: false }).set.name, "Ada");
});

test("ssSettings.social is one URL per network, as the site's Sanity schema and the panel have it", () => {
  const p = ssPatch("ssSettings", { social: { linkedin: "linkedin.com/company/startupstory", x: "https://x.com/startupstory", instagram: "" } }, { draft: true });
  assert.ok(!p.error);
  assert.deepEqual(p.set.social, { linkedin: "https://linkedin.com/company/startupstory", x: "https://x.com/startupstory" });
  assert.equal(ssPatch("ssSettings", { social: {} }, { draft: true }).unset.includes("social"), true);
  assert.match(ssPatch("ssSettings", { social: [{ label: "LinkedIn", href: "https://linkedin.com" }] }, { draft: true }).error, /social/);
});

/* ---------- public whitelists ---------- */

const SECRET_STARTUP = {
  _id: "64b0000000000000000000c1", slug: "acme-robotics", name: "Acme Robotics", tagline: "Robots", taglineFr: "Robots", logoUrl: "https://cdn.example.com/a.png",
  city: "Toronto", province: "ON", stage: "seed", pillar: "robotics", sector: "health", description: "D", descriptionFr: "D fr", website: "https://acme.example.com",
  foundedYear: 2021, teamSize: 12, totalRaisedCad: 3000000, founders: [{ name: "Ada Founder", title: "CEO", linkedin: "https://linkedin.com/in/ada", personId: "64b0000000000000000000d1", email: "ada@acme.example.com" }],
  socials: { linkedin: "https://linkedin.com/company/acme", x: "" }, verified: true, status: "published", source: "submission",
  claimedByEmail: "ada@acme.example.com", claimedAt: new Date(), createdBy: "Sam Staff", nameKey: "acmerobotics", brands: ["startupstory"], leadId: "64b0000000000000000000e1",
  dealSize: 5000, notes: "hot lead",
};

test("public whitelists: cards and profiles carry only the listed fields: no emails, lead data or who added it", () => {
  const featured = { "acme-robotics": { type: T("featured-profile"), placement: { sponsorName: "", leadId: "x", notes: "paid" } } };
  const card = startupCard(SECRET_STARTUP, featured);
  assert.deepEqual(Object.keys(card).sort(), ["city", "featured", "logoUrl", "name", "pillar", "placementLabel", "province", "sector", "slug", "stage", "tagline", "taglineFr"]);
  assert.deepEqual(card.placementLabel, { en: "Featured", fr: "En vedette" });
  assert.equal(startupCard(SECRET_STARTUP).featured, false);
  const pub = startupPublic(SECRET_STARTUP, featured);
  assert.deepEqual(pub.founders, [{ name: "Ada Founder", title: "CEO", linkedin: "https://linkedin.com/in/ada" }]);
  const json = JSON.stringify(pub);
  for (const leak of ["@", "claimed", "createdBy", "Sam Staff", "dealSize", "5000", "hot lead", "leadId", "personId", "nameKey", "source", "submission", "status"]) {
    assert.ok(!json.includes(leak), `leaked: ${leak}`);
  }
  const round = roundPublic({ _id: "64b0000000000000000000f1", startupId: "x", stage: "seed", amountCad: 3e6, currency: "CAD", investors: ["Fund A"], announcedAt: day("2027-01-02"),
    sourceUrl: "https://news.example.com", storySlug: "acme", status: "published", createdBy: "Sam Staff", notes: "x" }, SECRET_STARTUP);
  assert.deepEqual(Object.keys(round).sort(), ["amountCad", "amountOriginal", "announcedAt", "currency", "id", "investors", "sourceUrl", "stage", "startup", "storySlug"]);
  assert.deepEqual(round.startup, { slug: "acme-robotics", name: "Acme Robotics", logoUrl: "https://cdn.example.com/a.png" });
  assert.equal(citySlug("Montréal", "QC"), "montreal-qc");
  assert.equal(citySlug("St. John's", "NL"), "st-john-s-nl");
  const sorted = sortCards([{ slug: "b", name: "Beta", featured: false }, { slug: "z", name: "Zed", featured: true }, { slug: "a", name: "alpha", featured: false }]);
  assert.deepEqual(sorted.map((c) => c.slug), ["z", "a", "b"]);
  const f = publicStartupFilter({ q: "a.b", province: "on", city: "Toronto", stage: "seed", pillar: { $ne: 1 }, sector: "health" });
  assert.equal(f.status, "published");
  assert.equal(f.province, "ON");
  assert.equal(f.pillar, undefined, "only plain values");
  assert.ok(f.city.test("toronto") && !f.city.test("north toronto"));
  assert.ok(f.$or[0].name.test("A.B corp") && !f.$or[0].name.test("aXb"));
});

/* ---------- leads, startups, rounds ---------- */

test("writers never get dealSize; only admins set it", () => {
  const lead = { _id: "64b0000000000000000000e1", leadName: "Ada", dealSize: 4800, ssStage: "proposal", brand: "startupstory" };
  assert.equal("dealSize" in leadView(lead, "writer"), false);
  assert.deepEqual(leadView({ ...lead, contactLog: [{ date: "2026-12-29", method: "Note", notes: "Eda: called", _id: "x" }] }, "writer").contactLog,
    [{ date: "2026-12-29", method: "Note", notes: "Eda: called" }]);
  assert.equal(leadView(lead, "editor").dealSize, 4800);
  assert.equal(cleanLeadPatch({ dealSize: 10 }, "writer").status, 403);
  assert.equal(cleanLeadPatch({ dealSize: 10 }, "editor").status, 403);
  assert.deepEqual(cleanLeadPatch({ dealSize: "1,200", ssStage: "won", note: " called " }, "admin"), { ok: true, set: { dealSize: 1200, ssStage: "won" }, note: "called" });
  assert.equal(cleanLeadPatch({ ssStage: "closed" }, "admin").status, 400);
  assert.equal(cleanLeadPatch({ followUpDate: "soon" }, "editor").status, 400);
});

test("startup and round input: slugs, provinces, stages, the 5x5 and links", () => {
  const c = cleanStartupInput({ name: "Acmé Robotics & Co.", province: "on", stage: "Seed", pillar: "robotics", sector: "health", website: "acme.example.com", foundedYear: "2021",
    founders: [{ name: "Ada", linkedin: "javascript:x" }, { name: "" }] }, { creating: true });
  assert.ok(c.ok);
  assert.equal(c.value.slug, "acme-robotics-and-co");
  assert.equal(c.value.province, "ON");
  assert.equal(c.value.stage, "seed");
  assert.equal(c.value.website, "https://acme.example.com");
  assert.deepEqual(c.value.founders, [{ name: "Ada", title: "", linkedin: "", personId: "" }]);
  for (const bad of [{ name: "" }, { name: "x", province: "ZZ" }, { name: "x", pillar: "space" }, { name: "x", stage: "series-z" }, { name: "x", foundedYear: "old" }, { name: "x", status: "live" }]) {
    assert.equal(cleanStartupInput(bad, { creating: true }).ok, false, JSON.stringify(bad));
  }
  assert.equal(slugify("  Hello, World!  "), "hello-world");
  const r = cleanRound({ startupId: "64b0000000000000000000c1", amountOriginal: "2,000,000", currency: "CAD", investors: "Fund A; Fund B, Fund A", announcedAt: "2027-01-05" }, { creating: true });
  assert.ok(r.ok);
  assert.equal(r.value.amountCad, 2000000);
  assert.deepEqual(r.value.investors, ["Fund A", "Fund B"]);
  assert.equal(cleanRound({ startupId: "x" }, { creating: true }).ok, false);
  assert.equal(cleanRound({ currency: "EUR" }).ok, false);
});

test("the CSV import: columns, quotes, duplicates, bad rows skipped, nothing about subscriptions", () => {
  const csv = `name,website,city,province,stage,pillar,sector,founderName,linkedin\n"Acme, Inc",acme.example.com,Toronto,ON,seed,ai,health,Ada Founder,https://linkedin.com/in/ada\nBeta,,Ottawa,ZZ,,,,,\nAcme Inc,,,,,,,,\n"Gamma ""G""",,,,growth,,,,\n`;
  assert.equal(parseCsv(csv)[1][0], "Acme, Inc");
  const plan = planImport(csv, { existingSlugs: new Set(["gamma-g"]) });
  assert.equal(plan.docs.length, 1);
  assert.equal(plan.docs[0].source, "import");
  assert.equal(plan.docs[0].status, "draft");
  assert.deepEqual(plan.docs[0].founders.map((f) => f.name), ["Ada Founder"]);
  assert.deepEqual(plan.skipped.map((s) => s.line), [3, 4, 5]);
  assert.ok(!JSON.stringify(plan).match(/subscri/i));
  assert.match(planImport("website\nx").error, /columns/);
  assert.match(planImport("").error, /empty/);
});

test("a claim email matches the startup's website domain or a subdomain only", () => {
  assert.ok(emailMatchesWebsite("ada@acme.example.com", "https://www.acme.example.com/about"));
  assert.ok(emailMatchesWebsite("ada@mail.acme.example.com", "acme.example.com"));
  assert.ok(!emailMatchesWebsite("ada@notacme.example.com", "acme.example.com"));
  assert.ok(!emailMatchesWebsite("ada@acme.example.com.evil.com", "acme.example.com"));
  assert.ok(!emailMatchesWebsite("ada@gmail.com", ""));
  const token = signClaim({ startupId: "64b0000000000000000000c1", email: "ada@acme.example.com", name: "Ada" });
  assert.deepEqual(readClaim(token), { startupId: "64b0000000000000000000c1", email: "ada@acme.example.com", name: "Ada" });
  assert.equal(readClaim(token, Date.now() + 49 * 3600 * 1000), null, "expired");
  assert.equal(readClaim(`${token.split(".")[0]}.x${token.split(".")[1].slice(1)}`), null, "tampered");
  assert.equal(readClaim("nope"), null);
});

/* ---------- the Get featured form ---------- */

function fakeStore({ startups = [], leads = [] } = {}) {
  const db = { submissions: [], startups: [...startups], leads: [...leads], sent: [], updates: [] };
  let n = 0;
  const id = () => `64b0000000000000000000${String(++n).padStart(2, "0")}`;
  return {
    db,
    deps: {
      saveSubmission: async (doc) => { const d = { _id: id(), ...doc }; db.submissions.push(d); return d; },
      updateSubmission: async (sid, set) => { db.updates.push(set); Object.assign(db.submissions.find((s) => s._id === sid), set); },
      findStartups: async () => db.startups,
      slugTaken: async (slug) => db.startups.some((s) => s.slug === slug),
      createStartup: async (doc) => { const d = { _id: id(), ...doc }; db.startups.push(d); return d; },
      findOpenLead: async ({ email, startupId }) => db.leads.find((l) => l.email === email && String(l.startupId) === String(startupId) && !["won", "lost"].includes(l.ssStage)) || null,
      createLead: async (doc) => { const d = { _id: id(), ...doc }; db.leads.push(d); return d; },
      send: async (msg) => { db.sent.push(msg); return { id: "em_1" }; },
      inbox: () => "team@example.com",
      adminUrl: "https://admin.example.com/ss",
    },
  };
}
function call(handler, body, ip = "203.0.113.9") {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headersSent: false, status(c) { this.statusCode = c; return this; }, json(b) { this.headersSent = true; resolve({ status: this.statusCode, body: b }); return this; } };
    handler({ body, ip, headers: { "user-agent": "test" } }, res);
  });
}
const FORM = { company: "Acme Robotics", website: "https://acme.example.com", founderName: "Ada Founder", email: "Ada@Acme.example.com", city: "Toronto", province: "on",
  stage: "seed", pillar: "robotics", sector: "health", prompt1: "We build hospital robots.", prompt2: "", consent: true, locale: "fr" };

test("a submission makes a draft Startup and a new Lead, links them, and emails the team in the background", async () => {
  const { db, deps } = fakeStore();
  const jobs = [];
  const handler = makeSsFeatureHandler(deps, { background: (p) => jobs.push(p), log: { error() {} } });
  const out = await call(handler, FORM);
  assert.deepEqual(out, { status: 200, body: { ok: true } });
  await Promise.all(jobs);
  assert.equal(db.submissions.length, 1);
  const s = db.submissions[0];
  assert.equal(s.form, "startupstory-feature");
  assert.equal(s.email, "ada@acme.example.com");
  assert.equal(s.locale, "fr");
  assert.equal(s.fields.consent, true);
  assert.equal(db.startups.length, 1);
  assert.deepEqual([db.startups[0].status, db.startups[0].source, db.startups[0].slug, db.startups[0].province], ["draft", "submission", "acme-robotics", "ON"]);
  assert.equal(db.leads.length, 1);
  assert.deepEqual([db.leads[0].brand, db.leads[0].ssStage, db.leads[0].source, db.leads[0].startupId], ["startupstory", "new", "startupstory-feature", db.startups[0]._id]);
  assert.equal(s.startupId, db.startups[0]._id);
  assert.equal(s.leadId, db.leads[0]._id);
  assert.equal(db.sent.length, 1);
  assert.deepEqual(db.sent[0].to, ["team@example.com"]);
  assert.equal(db.sent[0].replyTo, "ada@acme.example.com");
  assert.equal(s.emailStatus, "sent");
});

test("a second submission attaches to the same startup (by website) and reuses the open lead; consent and bots", async () => {
  const existing = { _id: "64b0000000000000000000aa", slug: "acme", name: "ACME Robotics Inc.", website: "https://www.acme.example.com/", nameKey: "acmerobotics" };
  const { db, deps } = fakeStore({ startups: [existing], leads: [{ _id: "64b0000000000000000000bb", email: "ada@acme.example.com", startupId: existing._id, ssStage: "contacted" }] });
  const handler = makeSsFeatureHandler(deps, { log: { error() {} } });
  assert.equal((await call(handler, FORM)).body.ok, true);
  assert.equal(db.startups.length, 1, "no duplicate startup");
  assert.equal(db.leads.length, 1, "the open lead is reused");
  assert.equal(db.submissions[0].leadId, "64b0000000000000000000bb");
  assert.equal(matchStartup({ company: "Acme Robotics", website: "" }, [existing]), existing, "by name too");

  const noConsent = await call(handler, { ...FORM, consent: "yes" });
  assert.equal(noConsent.status, 400);
  assert.equal(noConsent.body.field, "consent");
  const bot = await call(handler, { ...FORM, _hp: "x" });
  assert.deepEqual(bot.body, { ok: true });
  assert.equal(db.submissions.length, 1, "bots and refusals save nothing");
  assert.equal((await call(handler, { ...FORM, email: "nope" })).body.field, "email");
  assert.equal(validateFeatureSubmission({ ...FORM, pillar: "space" }).value.pillar, "", "an unknown pillar is dropped, not an error");
});

test("the form is rate-limited per address and per email", async () => {
  const { deps } = fakeStore();
  const handler = makeSsFeatureHandler(deps, { log: { error() {} } });
  const statuses = [];
  for (let i = 0; i < 4; i++) statuses.push((await call(handler, { ...FORM, email: "same@example.com" }, `198.51.100.${i}`)).status);
  assert.deepEqual(statuses, [200, 200, 200, 429]);
  const perIp = [];
  for (let i = 0; i < 7; i++) perIp.push((await call(handler, { ...FORM, email: `p${i}@example.com` }, "192.0.2.1")).status);
  assert.deepEqual(perIp, [200, 200, 200, 200, 200, 200, 429]);
});

/* ---------- interviews ---------- */

test("AssemblyAI utterances become seconds-based segments; Claude's draft is cleaned to the stored shape", () => {
  const { segments, speakers } = toSegments([{ start: 1234, end: 5678, speaker: "A", text: " Hi " }, { start: 6000, end: 9000, speaker: "B", text: "" }, { start: 9100, end: 12000, speaker: "B", text: "Yes." }]);
  assert.deepEqual(segments, [{ start: 1.2, end: 5.7, speaker: "Speaker A", text: "Hi" }, { start: 9.1, end: 12, speaker: "Speaker B", text: "Yes." }]);
  assert.deepEqual(speakers, ["Speaker A", "Speaker B"]);
  const d = cleanDraft({ headlines: ["One", "", "Two"], dek: "Dek", bodyMarkdown: "Body", pullQuotes: [{ text: "Q", start: "12" }, { text: "" }], pillar: "space", sector: "health", section: "nope" });
  assert.deepEqual(d, { headlines: ["One", "Two"], dek: "Dek", bodyMarkdown: "Body", pullQuotes: [{ text: "Q", start: 12 }], pillar: "", sector: "health", section: "feature" });
});
