/* App access by pass (Dec 6 2026, services/passAccess.js). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPassIndex, passLevelOf, applyPassAccess, VIEW_OFF } from "../services/passAccess.js";
import { personAccess, rightError } from "../services/appRights.js";

const TYPES = [
  { eventKey: "ttfc-2027-toronto-main", slug: "early-bird-influence-pass", appAccess: "view" },
  { eventKey: "ttfc-2027-toronto-main", slug: "apex-pass", appAccess: "full" },
  { eventKey: "multi-event", slug: "pass-vancouver-flagship-power-pass", appAccess: "full" },
  { eventKey: "default-briefing", slug: "connect-pass", appAccess: "view" },
  { eventKey: "ttfc-2027-vancouver-briefing", slug: "influence-pass" }, // unset = full
];
const P = (claimedBy, ticketId, ticketType, eventKey) => ({ claimedBy, ticketId, ticketType, eventKey });
const index = buildPassIndex(TYPES, [
  P("u-power", "t1", "early-bird-influence-pass", "ttfc-2027-toronto-main"),
  P("u-both", "t2", "early-bird-influence-pass", "ttfc-2027-toronto-main"),
  P("u-both", "t3", "apex-pass", "ttfc-2027-toronto-main"),
  P("u-combo", "t4", "pass-vancouver-flagship-power-pass", "ttfc-2027-vancouver-briefing"),
  P("u-combo", "t5", "pass-vancouver-flagship-power-pass", "ttfc-2027-toronto-main"),
  P("u-connect", "t6", "connect-pass", "ttfc-2027-montreal-briefing"),
  P("u-alum", "t7", "early-bird-influence-pass", "ttfc-2027-toronto-main"),
  P("u-alum", "t8", "power", "ttfc-2026-main"),
  P(null, "t9", "influence-pass", "ttfc-2027-vancouver-briefing"),
]);
const u = (id, tickets = []) => ({ _id: id, name: "Test Person", tickets });

test("each pass's level: view, full, best of several, the default Briefing copy, unknown = full", () => {
  assert.equal(passLevelOf(u("u-power"), index), "view");
  assert.equal(passLevelOf(u("u-both"), index), "full", "one full pass makes them full");
  assert.equal(passLevelOf(u("u-combo"), index), "full");
  assert.equal(passLevelOf(u("u-connect"), index), "view", "from the default Briefing tickets");
  // Dec 10 2026 (the owner: "they should get a sneak peak into everything"): no pass is its own level, treated like
  // view for attendee-only people. It was null ("not decided by passes") until then.
  assert.equal(passLevelOf(u("u-nobody"), index), "none", "no pass: a sneak peek");
  assert.equal(passLevelOf(u("u-nobody"), null), null, "no index: not decided by passes");
  assert.equal(passLevelOf(u("u-x", [{ ticketId: "t9", eventKey: "ttfc-2027-vancouver-briefing", type: "influence-pass" }]), index), "full", "unset = full");
  assert.equal(passLevelOf(u("u-y", [{ ticketId: "zz", eventKey: "ttfc-2027-toronto-main", type: "unknown-slug" }]), index), "full", "unknown ticket = full");
});

test("a 2026 pass is view-only; a full 2027 pass still wins", () => {
  assert.equal(passLevelOf(u("u-alum"), index), "view");
  assert.equal(passLevelOf(u("u-old", [{ ticketId: "old1", eventKey: "ttfc-2026-main", type: "apex" }]), index), "view", "even a 2026 Apex");
  assert.equal(passLevelOf(u("u-old", [{ ticketId: "old1", type: "connect" }]), index), "view", "no eventKey = 2026");
  assert.equal(passLevelOf(u("u-both", [{ ticketId: "old1", eventKey: "ttfc-2026-main", type: "power" }]), index), "full", "with a full 2027 pass");
  assert.equal(applyPassAccess({ sendMessages: true }, ["exhibitor"], passLevelOf(u("u-alum"), index)).sendMessages, true, "a 2026 exhibitor keeps theirs");
  assert.equal(passLevelOf(u("u-power", [{ ticketId: "old1", eventKey: "ttfc-2026-main", type: "power", hiddenByStaff: true }]), index), "view", "a hidden pass doesn't count");
});

test("view-only turns off messaging, requests and contact sharing, for attendee-only people", () => {
  const all = { sendMessages: true, sendRequests: true, shareContact: true, receiveMessages: true, post: true };
  const v = applyPassAccess(all, ["attendee"], "view");
  for (const r of VIEW_OFF) assert.equal(v[r], false, r);
  assert.equal(v.receiveMessages, true, "can still be messaged");
  assert.equal(v.post, true);
  assert.deepEqual(applyPassAccess(all, ["attendee", "speaker"], "view"), all, "a speaker keeps their rights");
  assert.deepEqual(applyPassAccess(all, ["exhibitor"], "view"), all);
  assert.deepEqual(applyPassAccess(all, ["attendee"], "full"), all);
  assert.deepEqual(applyPassAccess(all, ["attendee"], null), all);
});

test("personAccess carries it, and the refusal says why", () => {
  const acc = personAccess(u("u-power", []), { passes: index });
  assert.equal(acc.passAccess, "view");
  assert.equal(acc.rights.sendMessages, false);
  assert.equal(acc.rights.receiveMessages, true);
  const full = personAccess(u("u-combo", []), { passes: index });
  assert.equal(full.rights.sendMessages, true);
  const staff = personAccess({ ...u("u-power", []), role: "admin" }, { passes: index });
  assert.equal(staff.rights.sendMessages, true, "staff keep theirs");
  assert.match(rightError("sendMessages", {}, "view"), /full app access/);
  assert.doesNotMatch(rightError("sendMessages", {}, "view"), /Apex/, "Dec 10 2026: a 2026 Apex Pass is view-only, so it isn't named");
  assert.equal(rightError("sendMessages", {}, null), "Your account can't send messages in the app.");
  assert.equal(personAccess(u("u-power", []), {}).rights.sendMessages, true, "no index loaded: unchanged");
});
