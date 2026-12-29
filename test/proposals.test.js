import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanLog, cleanProposal, defaultFollowUp, followUpEmail, followUpState, isOpenStage, proposalCounts, proposalDTO, sortProposals, taskFor,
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

test("an open proposal's follow-up defaults to a week after it was sent, never in the past; closed ones have none", () => {
  assert.equal(defaultFollowUp({ stage: "sent", sentDay: "2026-12-26" }, T), "2027-01-02");
  assert.equal(defaultFollowUp({ stage: "sent", sentDay: "2026-12-01" }, T), T);
  assert.equal(defaultFollowUp({ stage: "sent" }, T), "2027-01-05");
  assert.equal(defaultFollowUp({ stage: "sent", nextFollowUp: "2027-02-01" }, T), "2027-02-01");
  assert.equal(defaultFollowUp({ stage: "won", sentDay: "2026-12-26" }, T), "");
  assert.equal(defaultFollowUp({ stage: "draft" }, T), "");
  assert.equal(isOpenStage("lost"), false);
  assert.equal(isOpenStage("verbal"), true);
});

test("follow-up states, the list order and the counts", () => {
  const mk = (id, o) => ({ _id: id, organisation: id, stage: "sent", nextFollowUp: "", ...o });
  const list = [
    mk("won", { stage: "won" }), mk("later", { nextFollowUp: "2027-02-01" }), mk("none"),
    mk("soon", { nextFollowUp: "2027-01-02" }), mk("today", { nextFollowUp: T }), mk("overdue", { nextFollowUp: "2026-12-20" }),
  ];
  assert.deepEqual(sortProposals(list, T).map((p) => p._id), ["overdue", "today", "soon", "none", "later", "won"]);
  assert.equal(followUpState(list[0], T), "closed");
  assert.deepEqual(proposalCounts(list, T), { open: 5, overdue: 1, today: 1, week: 1, won: 1, lost: 0, noDate: 1 });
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
