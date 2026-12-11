/* Pass access rules, Dec 10 2026 (the owner's decisions; services/passAccess.js, appRights.js, eventPassType.js,
   issuedPasses.js, complimentary.js, refunds.js). Pure: every level against every right. The routes are in
   test/pass-rules-db.test.js. Fictional people, example.com. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPassIndex, passSummary, passLevelOf, applyPassAccess, canReach, levelFor, reachFor, knownType,
  PASS_ERRORS, NO_PASS_ERRORS, REACH_ERRORS, VIEW_OFF, cleanAppReach,
} from "../services/passAccess.js";
import { personAccess, rightError } from "../services/appRights.js";
import { cleanEventPass, isEventPass, isEventPassKey } from "../services/eventPassType.js";
import { validateIssuedPass, issuedPassDoc, issuedPassUpdate, issuedVariant, issuedPassRow } from "../services/issuedPasses.js";
import { passVariant } from "../services/passEmail.js";
import { validateComplimentary } from "../services/complimentary.js";
import { fullyRefunded } from "../services/refunds.js";
import { planPassLinks, ticketFromPass } from "../services/passAutoLink.js";
import { passIsOut } from "../services/passConnect.js";
import { accountEventKeys, userBelongsToEvent, guestBelongsToEvent } from "../services/attendeeVisibility.js";

const TOR = "ttfc-2027-toronto-main";
const VAN = "ttfc-2027-vancouver-briefing";
const TYPES = [
  { eventKey: TOR, slug: "influence-pass", appAccess: "view" },
  { eventKey: TOR, slug: "power-pass", appAccess: "full" },                    // reach unset = "event"
  { eventKey: TOR, slug: "apex-pass", appAccess: "full", appReach: "all" },
  { eventKey: VAN, slug: "power-pass", appAccess: "full", appReach: "event" },
  { eventKey: "multi-event", slug: "pass-flagship", appAccess: "full", appReach: "event" },
  { eventKey: "default-briefing", slug: "connect-pass", appAccess: "view" },
  { eventKey: TOR, slug: "odd-pass", appAccess: "view", appReach: "all" },     // reach means nothing on a view type
];
const P = (claimedBy, ticketId, ticketType, eventKey, extra = {}) => ({ claimedBy, ticketId, ticketType, eventKey, ...extra });
const index = buildPassIndex(TYPES, [
  P("u-view", "v1", "influence-pass", TOR),
  P("u-full", "f1", "power-pass", TOR),
  P("u-full2", "f2", "power-pass", TOR),
  P("u-van", "f3", "power-pass", VAN),
  P("u-apex", "a1", "apex-pass", TOR),
  P("u-old", "o1", "apex", "ttfc-2026-main"),
  P("u-multi", "m1", "pass-flagship", VAN),
  P("u-multi", "m2", "pass-flagship", TOR),
  P("u-odd", "x1", "odd-pass", TOR),
  // Not linked to an account yet: they count for the account with that email.
  P(null, "e1", "power-pass", TOR, { email: "Bea.Buyer@Example.com" }),
  P(null, "e2", "influence-pass", TOR, { email: "vera.view@example.com" }),
  P(null, "e3", "power-pass", TOR, { email: "hid.den@example.com", hiddenByStaff: true }),
  P(null, "e4", "power-pass", TOR, { email: "du.pe@example.com", syncDuplicate: true }),
  P(null, "e5", "power-pass", TOR, { email: "e5@ticket.thetechfestival.com" }),
  // Refunded: claimed, and one not linked yet.
  P("u-refunded", "r1", "apex-pass", TOR, { refundedAt: new Date() }),
  P(null, "r2", "power-pass", TOR, { email: "rae.refund@example.com", refundedAt: new Date() }),
  // Staff-issued and complimentary passes as an event's ticket type: plain rows, like a bought pass.
  P("u-issued-view", "i1", "influence-pass", TOR, { promoCode: "ISSUED" }),
  P("u-issued-full", "i2", "power-pass", TOR, { promoCode: "ISSUED" }),
  P("u-comp", "c1", "apex-pass", TOR, { promoCode: "COMP" }),
  // The same passes the old way: a 2026 tier and no event.
  P("u-issued-old", "i3", "apex", undefined, { promoCode: "ISSUED" }),
]);
const u = (id, extra = {}) => ({ _id: id, name: "Test Person", email: `${id}@example.com`, tickets: [], ...extra });
const acc = (user) => personAccess(user, { passes: index });
const ACTIONS = ["sendMessages", "sendRequests", "shareContact"];
const KEEPS = ["receiveMessages", "receiveRequests", "post", "comment"];

test("every level: what each kind of account may do", () => {
  const rows = [
    // [who, user, passAccess, hasPass, passReach, can start / request / share]
    ["no pass", u("u-none"), "view", false, null, false],
    ["a view pass", u("u-view"), "view", true, null, false],
    ["a full pass, event reach", u("u-full"), "full", true, "event", true],
    ["a full pass, all reach", u("u-apex"), "full", true, "all", true],
    ["a 2026 pass (even Apex)", u("u-old"), "view", true, null, false],
    ["a 2026 ticket on the account", u("u-x", { tickets: [{ ticketId: "zz1", type: "apex" }] }), "view", true, null, false],
    ["a multi-event pass", u("u-multi"), "full", true, "event", true],
    ["a view type whose reach says all", u("u-odd"), "view", true, null, false],
    ["an unclaimed full pass under their email", u("u-bea", { email: "bea.buyer@example.com" }), "full", true, "event", true],
    ["an unclaimed view pass under their email", u("u-vera", { email: "Vera.View@example.com" }), "view", true, null, false],
    ["an unclaimed pass hidden by staff", u("u-hid", { email: "hid.den@example.com" }), "view", false, null, false],
    ["an unclaimed sync duplicate", u("u-dupe", { email: "du.pe@example.com" }), "view", false, null, false],
    ["a refunded pass", u("u-refunded"), "view", false, null, false],
    ["a refunded pass, its copy still on the account", u("u-refunded", { tickets: [{ ticketId: "r1", type: "apex-pass", eventKey: TOR }] }), "view", false, null, false],
    ["an unclaimed refunded pass under their email", u("u-rae", { email: "rae.refund@example.com" }), "view", false, null, false],
    ["a ticket marked refunded on the account", u("u-y", { tickets: [{ ticketId: "zz2", type: "power-pass", eventKey: TOR, refundedAt: new Date() }] }), "view", false, null, false],
    ["an issued 2027 pass of a view type", u("u-issued-view"), "view", true, null, false],
    ["an issued 2027 pass of a full type", u("u-issued-full"), "full", true, "event", true],
    ["a complimentary 2027 pass of an all-reach type", u("u-comp"), "full", true, "all", true],
    ["an issued pass the old way (2026 tier, no event)", u("u-issued-old"), "view", true, null, false],
  ];
  for (const [who, user, passAccess, hasPass, passReach, can] of rows) {
    const a = acc(user);
    assert.equal(a.passAccess, passAccess, `${who}: passAccess`);
    assert.equal(a.hasPass, hasPass, `${who}: hasPass`);
    assert.equal(a.passReach, passReach, `${who}: passReach`);
    for (const r of ACTIONS) assert.equal(a.rights[r], can, `${who}: ${r}`);
    // Everyone still sees, receives, posts and comments.
    for (const r of KEEPS) assert.equal(a.rights[r], true, `${who}: ${r}`);
  }
});

test("staff, speakers, exhibitors, volunteers, vendors and media keep their type's rights, with or without a pass", () => {
  for (const type of ["speaker", "exhibitor", "volunteer", "media"]) {
    for (const user of [u(`u-${type}`, { types: [type] }), u("u-view", { types: [type] }), u("u-old", { types: [type] }), u("u-refunded", { types: [type] })]) {
      const a = acc(user);
      for (const r of ACTIONS) assert.equal(a.rights[r], true, `${type} ${user._id}: ${r}`);
      assert.equal(a.passReach, null, `${type}: never limited to an event`);
    }
    assert.equal(acc(u(`u-${type}`, { types: [type] })).passAccess, null, `${type} with no pass: passes decide nothing`);
  }
  const staff = acc(u("u-staff", { role: "admin" }));
  for (const r of ACTIONS) assert.equal(staff.rights[r], true, `staff: ${r}`);
  assert.equal(staff.passAccess, null);
  // A vendor's column: messages and contact sharing yes, requests no; a missing pass changes none of it.
  const vendor = acc(u("u-vendor", { types: ["vendor"] }));
  assert.equal(vendor.rights.sendMessages, true);
  assert.equal(vendor.rights.shareContact, true);
  assert.equal(vendor.rights.sendRequests, false);
});

test("the pass index can't be read: everyone keeps today's rights (fail open)", () => {
  const a = personAccess(u("u-none"), {});
  for (const r of ACTIONS) assert.equal(a.rights[r], true, r);
  assert.equal(a.passAccess, null);
  assert.equal(a.hasPass, null);
  assert.equal(a.passReach, null);
  assert.equal(passSummary(u("u-none"), null), null);
  assert.equal(passLevelOf(u("u-full"), null), null);
});

test("several passes: the best level, and one all-reach pass is enough", () => {
  const both = u("u-view", { tickets: [{ ticketId: "f1", type: "power-pass", eventKey: TOR }] });
  assert.equal(passSummary(both, index).level, "full");
  assert.equal(passSummary(both, index).reach, "event");
  const withApex = u("u-full", { tickets: [{ ticketId: "a1", type: "apex-pass", eventKey: TOR }] });
  assert.equal(passSummary(withApex, index).reach, "all");
  // A refunded full pass no longer lifts a view pass.
  const lapsed = u("u-view", { tickets: [{ ticketId: "r1", type: "apex-pass", eventKey: TOR }] });
  assert.equal(passSummary(lapsed, index).level, "view");
  // A 2026 pass next to a full 2027 one: full, and both events are theirs.
  const alum = u("u-full", { tickets: [{ ticketId: "old9", type: "power" }] });
  assert.deepEqual([...passSummary(alum, index).events].sort(), [TOR, "ttfc-2026-main"].sort());
  assert.deepEqual([...passSummary(u("u-multi"), index).events].sort(), [TOR, VAN].sort());
});

test("ticket types: level and reach by the event's own type, a multi-event pass, the default Briefing set", () => {
  assert.equal(levelFor(index.types, TOR, "influence-pass"), "view");
  assert.equal(levelFor(index.types, "ttfc-2027-montreal-briefing", "connect-pass"), "view", "the default Briefing tickets");
  assert.equal(levelFor(index.types, TOR, "nothing"), "full", "unknown = full");
  assert.equal(reachFor(index.reach, TOR, "apex-pass"), "all");
  assert.equal(reachFor(index.reach, TOR, "power-pass"), "event", "unset = event");
  assert.equal(reachFor(index.reach, VAN, "pass-flagship"), "event", "a multi-event pass");
  assert.equal(reachFor(index.reach, TOR, "nothing"), "event", "unknown = event: never widened by mistake");
  assert.equal(knownType(index.types, TOR, "apex-pass"), true);
  assert.equal(knownType(index.types, VAN, "apex-pass"), false);
  assert.equal(knownType(index.types, VAN, "connect-pass"), true, "from the defaults");
  assert.equal(cleanAppReach("all"), "all");
  assert.equal(cleanAppReach("everyone"), "event");
  assert.equal(cleanAppReach(undefined), "event");
});

test("event reach: who a full pass may start a chat or a request with", () => {
  const side = (user) => { const a = acc(user); return { types: a.types, pass: a.pass }; };
  const full = side(u("u-full"));
  assert.equal(canReach(full, side(u("u-full2"))), true, "the same event");
  assert.equal(canReach(full, side(u("u-view"))), true, "a view-only pass for the same event");
  assert.equal(canReach(full, side(u("u-van"))), false, "another event");
  assert.equal(canReach(full, side(u("u-old"))), false, "a 2026 pass only");
  assert.equal(canReach(full, side(u("u-none"))), false, "no pass");
  assert.equal(canReach(full, side(u("u-refunded"))), false, "a refunded pass for the same event");
  assert.equal(canReach(full, side(u("u-bea", { email: "bea.buyer@example.com" }))), true, "their pass for the same event isn't linked yet");
  assert.equal(canReach(full, side(u("u-multi"))), true, "a multi-event pass covering the event");
  for (const t of ["speaker", "exhibitor", "media", "volunteer", "vendor"]) {
    assert.equal(canReach(full, side(u(`t-${t}`, { types: [t] }))), true, `a ${t} at any event`);
  }
  assert.equal(canReach(full, side(u("t-staff", { role: "admin" }))), true, "staff");
  // A reach-"all" pass, and people who aren't attendee-only, reach anyone.
  for (const target of ["u-van", "u-old", "u-none"]) {
    assert.equal(canReach(side(u("u-apex")), side(u(target))), true, `all reach → ${target}`);
    assert.equal(canReach(side(u("s1", { types: ["speaker"] })), side(u(target))), true, `a speaker → ${target}`);
    assert.equal(canReach(side(u("s2", { role: "admin" })), side(u(target))), true, `staff → ${target}`);
  }
  // No index for either side: never refused by mistake.
  assert.equal(canReach({ types: ["attendee"], pass: null }, side(u("u-van"))), true);
  assert.equal(canReach(full, { types: ["attendee"], pass: null }), true);
});

test("the refusals: no 'Apex Pass', and an account with no pass gets its own sentence", () => {
  for (const r of VIEW_OFF) {
    assert.doesNotMatch(PASS_ERRORS[r], /Apex/i, r);
    assert.match(PASS_ERRORS[r], /^Your pass /, r);
    assert.match(PASS_ERRORS[r], /full app access/, r);
    assert.match(NO_PASS_ERRORS[r], /don't have a pass yet/, r);
    assert.match(NO_PASS_ERRORS[r], /full app access/, r);
    assert.notEqual(NO_PASS_ERRORS[r], PASS_ERRORS[r]);
    assert.equal(rightError(r, {}, "view"), PASS_ERRORS[r]);
    assert.equal(rightError(r, {}, "none"), NO_PASS_ERRORS[r]);
  }
  assert.equal(rightError("post", {}, "none"), "Your account can't post in the feed.");
  assert.match(REACH_ERRORS.sendMessages, /same event/);
  assert.match(REACH_ERRORS.sendRequests, /same event/);
  assert.equal(applyPassAccess({ sendMessages: true }, ["attendee"], "none").sendMessages, false);
  assert.equal(applyPassAccess({ sendMessages: true }, ["attendee", "speaker"], "none").sendMessages, true);
});

test("issuing a pass as an event's ticket type: validation, the stored pass, its label and inclusions", () => {
  assert.equal(isEventPassKey(TOR), true);
  assert.equal(isEventPassKey("ttfc-2026-main"), false);
  assert.equal(isEventPassKey(""), false);
  assert.deepEqual(cleanEventPass({ eventKey: TOR, ticketType: " Apex-Pass " }), { ok: true, eventKey: TOR, slug: "apex-pass" });
  assert.equal(cleanEventPass({ eventKey: TOR }).ok, false);
  assert.equal(cleanEventPass({ eventKey: "bad key!", ticketType: "apex-pass" }).ok, false);

  const body = { name: "Sana Sponsor", email: "sana.sponsor@example.com" };
  // 2026 exactly as before: a tier, no event on the pass.
  const old = validateIssuedPass({ ...body, tier: "apex" });
  assert.equal(old.ok, true);
  assert.equal(old.value.tier, "apex");
  assert.equal(old.value.eventKey, undefined);
  const oldDoc = issuedPassDoc(old.value, { ticketId: "aaaaaaaaaaaa" });
  assert.equal(oldDoc.ticketType, "apex");
  assert.equal("eventKey" in oldDoc, false, "the 2026 pass still carries no event");
  assert.equal(oldDoc.issuedPass.rsvp, true);
  assert.equal(isEventPass(oldDoc), false);
  assert.equal(issuedVariant(oldDoc).label, "Apex Pass");
  assert.equal(validateIssuedPass({ ...body, tier: "apex", eventKey: "ttfc-2026-main" }).value.tier, "apex", "TTFC 2026 named: still a tier");
  assert.equal(validateIssuedPass({ ...body, tier: "nope" }).ok, false);

  // A later event: the ticket type's slug instead of a tier.
  assert.equal(validateIssuedPass({ ...body, eventKey: TOR }).ok, false, "needs a ticket type");
  const ev = validateIssuedPass({ ...body, eventKey: TOR, ticketType: "apex-pass", tier: "connect" });
  assert.equal(ev.ok, true);
  assert.equal(ev.value.eventKey, TOR);
  assert.equal(ev.value.typeSlug, "apex-pass");
  assert.equal(ev.value.tier, undefined, "a 2026 tier is ignored for another event");
  const doc = issuedPassDoc({ ...ev.value, eventType: { eventKey: TOR, slug: "apex-pass", name: "Apex Pass 2027", inclusions: ["All sessions", "Private lounge"] }, eventName: "TTFC 2027 Toronto" }, { ticketId: "bbbbbbbbbbbb" });
  assert.equal(doc.ticketType, "apex-pass");
  assert.equal(doc.eventKey, TOR);
  assert.equal(doc.promoCode, "ISSUED");
  assert.equal(doc.issuedPass.typeName, "Apex Pass 2027");
  assert.equal(doc.issuedPass.rsvp, false, "the RSVP page is TTFC 2026's");
  assert.equal(isEventPass(doc), true);
  const v = issuedVariant(doc);
  assert.equal(v.label, "Apex Pass 2027", "the ticket type's name");
  assert.deepEqual(v.includes, [["All sessions", ""], ["Private lounge", ""]], "its own inclusions, not a 2026 tier's");
  assert.equal(v.rsvp, false);
  assert.deepEqual(v.extras, { cxo: false, lunch: false, gala: false, awards: false });
  assert.match(v.subject, /Apex Pass 2027 for TTFC 2027 Toronto/);
  assert.doesNotMatch(`${v.subject} ${v.headline} ${v.message}`, /2026|Toronto on/);
  assert.equal(issuedVariant({ ...doc, issuedPass: { ...doc.issuedPass, label: "Sponsor Pass" } }).label, "Sponsor Pass", "staff's own name on the pass wins");
  assert.equal(issuedVariant({ ticketType: "early-bird-pass", eventKey: TOR }).label, "Early Bird Pass", "no kept name: from the slug");
  // The email's variant doesn't fall back to the 2026 Influence Pass.
  const pv = passVariant(doc, { template: { tiers: { influence: { passName: "Influence Pass", includes: [["2× Luncheons", ""]] } } } });
  assert.equal(pv.label, "Apex Pass 2027");
  assert.deepEqual(pv.includes, v.includes);
  const row = issuedPassRow({ ...doc, _id: "x1" });
  assert.equal(row.eventKey, TOR);
  assert.equal(row.ticketType, "apex-pass");
  assert.equal(row.tierLabel, "Apex Pass 2027");
  assert.equal(row.eventPass, true);
  assert.equal(issuedPassRow({ ...oldDoc, _id: "x2" }).eventKey, "ttfc-2026-main");
  assert.equal(issuedPassRow({ ...oldDoc, _id: "x2" }).tierLabel, "Apex Pass");

  // An edit that changes the type (the route resolved it).
  const set = issuedPassUpdate({ eventType: { eventKey: TOR, slug: "influence-pass", name: "Influence Pass 2027", inclusions: ["All sessions"] }, eventName: "TTFC 2027 Toronto" }, oldDoc);
  assert.equal(set.ticketType, "influence-pass");
  assert.equal(set.eventKey, TOR);
  assert.equal(set["issuedPass.typeName"], "Influence Pass 2027");
  assert.equal(validateIssuedPass({ ticketType: "power-pass" }, { partial: true }).value.typeSlug, "power-pass");
});

test("a quick free pass: 2026 as before, another event needs one of its ticket types", () => {
  const body = { name: "Gia Guest", email: "gia.guest@example.com", tier: "apex" };
  assert.deepEqual(validateComplimentary(body).value, { name: "Gia Guest", email: "gia.guest@example.com", tier: "apex" });
  assert.deepEqual(validateComplimentary({ ...body, eventKey: "ttfc-2026-main" }).value, { name: "Gia Guest", email: "gia.guest@example.com", tier: "apex" });
  assert.equal(validateComplimentary({ ...body, tier: "speaker" }).ok, false);
  const none = validateComplimentary({ ...body, eventKey: TOR });
  assert.equal(none.ok, false, "another event never quietly gets a 2026 pass");
  assert.match(none.error, /ticket types/);
  assert.deepEqual(validateComplimentary({ name: "Gia Guest", email: "gia.guest@example.com", eventKey: TOR, ticketType: "Apex-Pass" }).value,
    { name: "Gia Guest", email: "gia.guest@example.com", eventKey: TOR, ticketType: "apex-pass" });
});

test("refunds: full or partial, and a refunded pass counts for nothing wherever passes are read", () => {
  assert.equal(fullyRefunded({ amount: 11300, amount_refunded: 11300, refunded: true }), true);
  assert.equal(fullyRefunded({ amount: 11300, amount_refunded: 11300 }), true);
  assert.equal(fullyRefunded({ amount: 11300, amount_refunded: 5000, refunded: false }), false, "partial");
  assert.equal(fullyRefunded({ amount: 0, amount_refunded: 0 }), false);
  assert.equal(fullyRefunded(null), false);

  // Auto-link never links it.
  const account = { _id: "acc1", name: "Rae Refund", email: "rae.refund@example.com", tickets: [] };
  const pass = { _id: "p1", name: "Rae Refund", email: "rae.refund@example.com", ticketId: "ref000000001", ticketType: "power-pass", eventKey: TOR };
  assert.equal(planPassLinks({ account, passes: [pass] }).link.length, 1);
  const plan = planPassLinks({ account, passes: [{ ...pass, refundedAt: new Date() }] });
  assert.equal(plan.link.length, 0);
  assert.equal(plan.skip[0].why, "refunded");
  // A linked pass keeps its event on the account's copy.
  assert.equal(ticketFromPass(pass).eventKey, TOR);
  assert.equal("eventKey" in ticketFromPass({ ...pass, eventKey: undefined }), false);

  // Connect by pass answers like an unknown pass.
  assert.equal(passIsOut({ attendee: { refundedAt: new Date() } }), true);
  assert.equal(passIsOut({ ticket: { refundedAt: new Date() } }), true);
  assert.equal(passIsOut({ ticket: {}, attendee: {} }), false);

  // Attendee visibility and directory membership.
  const holder = { tickets: [{ ticketId: "t1", eventKey: TOR, refundedAt: new Date() }, { ticketId: "t2", eventKey: VAN }] };
  assert.deepEqual([...accountEventKeys(holder)], [VAN]);
  assert.equal(userBelongsToEvent(holder, TOR), false);
  assert.equal(userBelongsToEvent(holder, VAN), true);
  const lapsed = { tickets: [{ ticketId: "t1", eventKey: TOR, refundedAt: new Date() }] };
  assert.equal(userBelongsToEvent(lapsed, TOR), false);
  assert.equal(userBelongsToEvent(lapsed, "ttfc-2026-main"), true, "like an account with no pass: the default event's list only");
  assert.equal(guestBelongsToEvent({ eventKey: TOR }, TOR), true);
  assert.equal(guestBelongsToEvent({ eventKey: TOR, refundedAt: new Date() }, TOR), false);
});
