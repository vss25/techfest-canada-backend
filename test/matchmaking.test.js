/* Matchmaking on the server (Dec 10 2026, services/matchmaking.js): scores, reasons a person can read, and the
   weights coming from the config document. Pure. Fictional people. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeConfig } from "../services/meetingConfig.js";
import { scoreMatch, rankMatches, words, roleWords, topicTable } from "../services/matchmaking.js";

const config = mergeConfig(null);
const P = (o) => ({ id: o.name, topics: [], objectives: [], jobTitle: "", organization: "", tagline: "", jobLevel: "", fieldOfWork: "", freeBlocks: [], ...o });
const me = P({ name: "Me", topics: ["Energy & Utilities", "Artificial Intelligence"], objectives: ["Meet investors", "Find partners"], jobTitle: "Founder & CEO", organization: "GridSpark", jobLevel: "C-level", fieldOfWork: "Engineering", freeBlocks: ["d1-10"] });

test("the reason is one sentence a person can read: shared field, then what each is looking for", () => {
  const vc = P({ name: "Ana", topics: ["Energy & Utilities"], jobTitle: "Partner", organization: "Northern Venture Capital" });
  const m = scoreMatch(me, vc, config);
  assert.equal(m.reason, "Both in Energy; you are looking for investors, they are one");
  assert.equal(m.score, config.weights.sharedTopic + config.weights.complement);
  // And the other way round.
  const back = scoreMatch(vc, { ...me, objectives: [] }, { ...config });
  assert.match(scoreMatch(P({ name: "Ana", objectives: ["Invest in startups"], jobTitle: "Partner" }), me, config).reason, /they are|you are one/);
  assert.ok(back.score > 0);
});

test("each signal scores what the config says", () => {
  const w = config.weights;
  assert.equal(scoreMatch(me, P({ name: "a", topics: ["Energy & Utilities", "Artificial Intelligence"] }), config).score, 2 * w.sharedTopic);
  assert.equal(scoreMatch(me, P({ name: "a", jobTitle: "Head of AI" }), config).score, w.topicFromText);
  assert.equal(scoreMatch(P({ name: "x", jobTitle: "Quantum researcher" }), P({ name: "a", topics: ["Quantum Computing"] }), config).score, w.inferredTopic);
  assert.equal(scoreMatch(me, P({ name: "a", objectives: ["Find partners"] }), config).score, w.sameObjective);
  assert.equal(scoreMatch(me, P({ name: "a", jobTitle: "CEO" }), config).score, w.similarRole);
  assert.equal(scoreMatch(me, P({ name: "a", fieldOfWork: "Engineering" }), config).score, w.sameFunction);
  assert.equal(scoreMatch(me, P({ name: "a", jobLevel: "C-level" }), config).score, w.sameLevel);
  assert.equal(scoreMatch(me, P({ name: "a", freeBlocks: ["d1-10", "d2-08"] }), config).score, w.availabilityOverlap);
  assert.equal(scoreMatch(me, P({ name: "a" }), config).score, 0);
  assert.equal(scoreMatch(me, P({ name: "a" }), config).reason, "");
});

test("colleagues are pushed down; the weights are tunable without a release", () => {
  const colleague = P({ name: "Col", topics: ["Energy & Utilities"], organization: "gridspark" });
  assert.equal(scoreMatch(me, colleague, config).score, config.weights.sharedTopic + config.weights.sameCompany);
  const tuned = mergeConfig({ weights: { sharedTopic: 1, complement: 50 }, recommendations: { minScore: 0 } });
  const topical = P({ name: "Topical", topics: ["Energy & Utilities", "Artificial Intelligence"] });
  const investor = P({ name: "Investor", jobTitle: "Angel investor" });
  assert.deepEqual(rankMatches(me, [topical, investor], config).map((r) => r.person.name), ["Topical", "Investor"]);
  assert.deepEqual(rankMatches(me, [topical, investor], tuned).map((r) => r.person.name), ["Investor", "Topical"]);
  const off = mergeConfig({ weights: { sharedTopic: 0 } });
  assert.equal(scoreMatch(me, topical, off).score, 0);
});

test("ranking: best first, ties by name, the minimum score and the limit from the config", () => {
  const people = [
    P({ name: "Zed", topics: ["Energy & Utilities"] }), P({ name: "Amy", topics: ["Energy & Utilities"] }),
    P({ name: "Low", jobLevel: "C-level" }), P({ name: "Top", topics: ["Energy & Utilities"], jobTitle: "VC Partner", organization: "Fund One" }),
  ];
  const out = rankMatches(me, people, config);
  assert.deepEqual(out.map((r) => r.person.name), ["Top", "Amy", "Zed"], "Low is under minScore");
  assert.ok(out.every((r) => r.reason && r.reasons.length));
  assert.equal(rankMatches(me, people, config, { limit: 1 }).length, 1);
  assert.equal(rankMatches(me, people, config, { minScore: 0.5 }).length, 4);
});

test("helpers: whole words, accents, filler words, the topic table", () => {
  assert.equal(words("Chief  AI Officer"), " chief ai officer ");
  assert.equal(words("Montréal"), " montreal ");
  assert.ok(!words("Chairman").includes(" ai "));
  assert.deepEqual(roleWords("Senior VP of Product & Design"), ["vp", "product", "design"]);
  const t = topicTable(config);
  assert.equal(t.get(words("Energy & Utilities")).short, "Energy");
  assert.ok(t.get(words("Artificial Intelligence")).keywords.includes(" genai "));
  // A topic staff add later (not in the config) still matches by its own name.
  assert.equal(scoreMatch(P({ name: "x", topics: ["Space Tech"] }), P({ name: "y", topics: ["space tech"] }), config).reason, "Both in Space Tech");
});
