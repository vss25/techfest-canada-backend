import { test } from "node:test";
import assert from "node:assert/strict";
import {
  afterAction, cleanLog, cleanProposal, defaultFollowUp, followUpEmail, followUpState, isOpenStage, nudgeDue, proposalCounts, proposalDTO,
  prospectDTO, prospectKey, resetNudges, sharedInboxOwnerEmail, sortProposals, taskFor, waitingOnAfter,
} from "../services/proposals.js";

const T = "2026-12-29";

test("cleaning: the organisation is needed, dates are real days, stages and kinds from the lists", () => {
  assert.match(cleanProposal({}, { creating: true }).error, /organisation/);
  assert.match(cleanProposal({ organisation: "x", sentDay: "2026-02-30" }).error, /Dates/);
  assert.match(cleanProposal({ stage: "maybe" }).error, /stage/);
  assert.match(cleanProposal({ kind: "nope" }).error, /kind/);
  assert.match(cleanProposal({ contactEmail: "not-an-email" }).error, /email/);
  const ok = cleanProposal({ organisation: "  Northline   Power ", contactEmail: "Ana@Northline.example", stage: "discussing", eventKey: "TTFC-2027 Van!" }, { creating: true });
  assert.deepEqual(ok.set, { organisation: "Northline Power", contactEmail: "ana@northline.example", stage: "discussing", eventKey: "ttfc-2027van" });
});

test("the value is only taken from management, as whole dollars", () => {
  assert.deepEqual(cleanProposal({ value: "25,000" }).set, {});
  assert.equal(cleanProposal({ value: "$25,000" }, { canSeeValue: true }).set.value, 25000);
  assert.equal(cleanProposal({ value: "" }, { canSeeValue: true }).set.value, null);
  assert.match(cleanProposal({ value: "lots" }, { canSeeValue: true }).error, /value/);
  const dto = proposalDTO({ _id: "a", organisation: "X", value: 9000 }, { today: T });
  assert.equal("value" in dto, false);
  assert.equal(proposalDTO({ _id: "a", organisation: "X", value: 9000 }, { today: T, canSeeValue: true }).value, 9000);
});

test("a logged action needs words and a day that has happened", () => {
  assert.match(cleanLog({ text: " " }, T).error, /what happened/);
  assert.match(cleanLog({ text: "x", day: "2026-12-30" }, T).error, /hasn't happened/);
  assert.deepEqual(cleanLog({ kind: "call", text: " Spoke to Ana " }, T).entry, { kind: "call", text: "Spoke to Ana", day: T });
  assert.equal(cleanLog({ kind: "weird", text: "x" }, T).entry.kind, "note");
});

test("an open ask's follow-up defaults to 2 days after the last action (or the send), never in the past; closed ones have none", () => {
  assert.equal(defaultFollowUp({ stage: "sent", sentDay: "2026-12-28" }, T), "2026-12-30");
  assert.equal(defaultFollowUp({ stage: "sent", sentDay: "2026-12-01" }, T), T);
  assert.equal(defaultFollowUp({ stage: "sent", sentDay: "2026-12-01", lastActionDay: "2026-12-29" }, T), "2026-12-31");
  assert.equal(defaultFollowUp({ stage: "sent" }, T), "2026-12-31");
  assert.equal(defaultFollowUp({ stage: "sent", nextFollowUp: "2027-02-01" }, T), "2027-02-01");
  assert.equal(defaultFollowUp({ stage: "won", sentDay: "2026-12-26" }, T), "");
  assert.equal(defaultFollowUp({ stage: "draft" }, T), "2026-12-31");
  assert.equal(defaultFollowUp({ stage: "requested", lastActionDay: T }, T), "2026-12-31");
  assert.equal(isOpenStage("lost"), false);
  assert.equal(isOpenStage("not_pursuing"), false);
  assert.equal(isOpenStage("verbal"), true);
  assert.equal(afterAction("2026-12-28", T), "2026-12-30");
});

test("nudges: on the day it's due, then every 2 days; never closed, snoozed, ownerless or not yet due", () => {
  const p = (o) => ({ stage: "sent", ownerId: "u1", nextFollowUp: T, lastNudgeDay: "", ...o });
  assert.equal(nudgeDue(p(), T), true);
  assert.equal(nudgeDue(p({ nextFollowUp: "2026-12-30" }), T), false);
  assert.equal(nudgeDue(p({ nextFollowUp: "2026-12-20", lastNudgeDay: "2026-12-28" }), T), false);
  assert.equal(nudgeDue(p({ nextFollowUp: "2026-12-20", lastNudgeDay: "2026-12-27" }), T), true);
  assert.equal(nudgeDue(p({ stage: "won" }), T), false);
  assert.equal(nudgeDue(p({ ownerId: null }), T), false);
  assert.equal(nudgeDue(p({ snoozedUntil: "2027-01-05" }), T), false);
  assert.equal(nudgeDue(p({ stage: "requested" }), T), true);
  const r = resetNudges({ lastNudgeDay: T, nudgeCount: 3, snoozedUntil: "2027-01-05" });
  assert.deepEqual(r, { lastNudgeDay: "", nudgeCount: 0, snoozedUntil: "" });
  assert.equal(waitingOnAfter("reply"), "us");
  assert.equal(waitingOnAfter("email"), "them");
  assert.equal(waitingOnAfter("note", "us"), "us");
  assert.equal(followUpState(p({ snoozedUntil: "2027-01-05", nextFollowUp: "2027-01-05" }), T), "snoozed");
});

test("prospects: names fold for matching; an ask's checklist and chasing are reported", () => {
  assert.equal(prospectKey("D-Wave (D-Wave Commercial Inc.)"), "d wave");
  assert.equal(prospectKey("d-wave Inc."), "d wave");
  assert.equal(prospectKey("McCarthy Tétrault"), "mccarthy tetrault");
  assert.equal(prospectKey("Smith & Co"), "smith and");
  assert.match(cleanProposal({ askType: "poem" }).error, /kind of ask/);
  const c = cleanProposal({ askType: "deck", checklist: [{ text: " Two speaking slots ", source: "meeting" }, { text: "" }, { text: "Logo", source: "weird", done: true }] });
  assert.deepEqual(c.set.checklist, [{ text: "Two speaking slots", source: "meeting", done: false }, { text: "Logo", source: "manual", done: true }]);
  const dto = proposalDTO({ _id: "a", organisation: "X", stage: "sent", sentDay: "2026-12-10", askType: "deck", checklist: [{ text: "a", done: true }, { text: "b" }],
    log: [{ kind: "email", day: "2026-12-15" }, { kind: "call", day: "2026-12-20" }, { kind: "email", day: "2026-12-01" }, { kind: "nudge", day: T, toName: "Bal", channels: ["my_work"] }] }, { today: T });
  assert.equal(dto.askTypeLabel, "Deck");
  assert.equal(dto.checklistDone, 1);
  assert.equal(dto.checklistTotal, 2);
  assert.deepEqual(dto.chased, { count: 2, lastDay: "2026-12-20" });
  assert.equal(dto.log[0].toName, "Bal");
  const pr = prospectDTO({ _id: "p", name: "X", people: [] }, [dto, { ...dto, id: "b", open: false, nextFollowUp: "" }]);
  assert.equal(pr.openAsks, 1);
  assert.equal(sharedInboxOwnerEmail("Sales@thetechfestival.com"), "baldeep@thetechfestival.com");
  assert.equal(sharedInboxOwnerEmail("enquire@thetechfestival.com"), "baldeep@thetechfestival.com");
  assert.equal(sharedInboxOwnerEmail("lubna@thetechfestival.com"), "");
});

test("follow-up states, the list order and the counts", () => {
  const mk = (id, o) => ({ _id: id, organisation: id, stage: "sent", nextFollowUp: "", ...o });
  const list = [
    mk("won", { stage: "won" }), mk("later", { nextFollowUp: "2027-02-01" }), mk("none"),
    mk("soon", { nextFollowUp: "2027-01-02" }), mk("today", { nextFollowUp: T }), mk("overdue", { nextFollowUp: "2026-12-20" }),
  ];
  assert.deepEqual(sortProposals(list, T).map((p) => p._id), ["overdue", "today", "soon", "none", "later", "won"]);
  assert.equal(followUpState(list[0], T), "closed");
  assert.deepEqual(proposalCounts(list, T), { open: 5, overdue: 1, today: 1, week: 1, won: 1, lost: 0, noDate: 1, snoozed: 0, noOwner: 5 });
});

test("the My work task: what to do, for whom, when; none when closed or undated", () => {
  const t = taskFor({ organisation: "Northline", contactName: "Ana", title: "Seller Seat", stage: "verbal", nextFollowUp: "2027-01-04", nextStep: "Send the agreement", eventKey: "ttfc-2027" });
  assert.equal(t.title, "Send the agreement: Northline");
  assert.equal(t.dueDate, "2027-01-04");
  assert.equal(t.area, "sales");
  assert.equal(t.about, "Ana · Seller Seat");
  assert.equal(taskFor({ organisation: "x", stage: "lost", nextFollowUp: T }), null);
  assert.equal(taskFor({ organisation: "x", stage: "sent", nextFollowUp: "" }), null);
  assert.equal(taskFor({ organisation: "x", stage: "sent", nextFollowUp: T }).title, "Follow up: x");
});

test("the follow-up email groups what's due and escapes everything", () => {
  const m = followUpEmail("Bal Dee", [
    { organisation: "<b>Evil</b>", stage: "sent", nextFollowUp: "2026-12-20", lastAction: "Sent deck", lastActionDay: "2026-12-13" },
    { organisation: "Calm Co", stage: "verbal", nextFollowUp: T, nextStep: "Agreement" },
    { organisation: "Later Inc", stage: "sent", nextFollowUp: "2027-03-01" },
  ], "https://x/admin/proposals", T);
  assert.equal(m.subject, "1 proposal follow-up is overdue");
  assert.equal(m.count, 2);
  assert.ok(m.html.includes("&lt;b&gt;Evil&lt;/b&gt;"));
  assert.ok(!m.html.includes("<b>Evil"));
  assert.ok(m.html.includes("Hi Bal,"));
  assert.ok(!m.text.includes("Later Inc"));
});
