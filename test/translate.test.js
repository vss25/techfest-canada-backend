import test from "node:test";
import assert from "node:assert/strict";
import { cleanTexts, translatable, keyOf, readAnswer, promptFor, schema, MAX_TEXTS } from "../services/translate.js";

test("translatable: words yes; links, emails, codes, numbers and huge texts no", () => {
  assert.equal(translatable("Networking Break"), true);
  assert.equal(translatable("Who Pays for the Qualification?"), true);
  for (const t of ["", "a", "12:30", "$349", "https://x.com/a", "www.thetechfestival.com", "a@b.co", "TTFC-2026-AB12", "x".repeat(1501)]) {
    assert.equal(translatable(t), false, t);
  }
});

test("cleanTexts: strings only, tidied, no repeats, capped", () => {
  assert.deepEqual(cleanTexts(["  Lunch  break ", "Lunch break", 5, null, "https://a.b"]), ["Lunch break"]);
  assert.equal(cleanTexts(Array.from({ length: 90 }, (_, i) => `Session number ${i}`)).length, MAX_TEXTS);
  assert.deepEqual(cleanTexts("not a list"), []);
});

test("keyOf: the same text (spaces aside) is one key per language", () => {
  assert.equal(keyOf("fr", "Lunch  break"), keyOf("fr", " Lunch break "));
  assert.notEqual(keyOf("fr", "Lunch break"), keyOf("fr", "Lunch Break"));
});

test("readAnswer: by number, only real translations", () => {
  const texts = ["Networking Break", "Closing Remarks", "Evening Reception"];
  const out = readAnswer(texts, { items: [
    { i: 0, fr: "Pause réseautage" },
    { i: 1, fr: "" },                       // nothing: skipped
    { i: 2, fr: "x".repeat(200) },          // far longer than the English: skipped
    { i: 7, fr: "Hors liste" },             // no such text
  ] });
  assert.deepEqual(out, { "Networking Break": "Pause réseautage" });
  assert.deepEqual(readAnswer(texts, null), {});
});

test("prompt and schema: every text numbered, strict object", () => {
  const p = promptFor(["A b", "C d"]);
  assert.match(p, /<text i="0">A b<\/text>/);
  assert.match(p, /<text i="1">C d<\/text>/);
  assert.equal(schema(2).additionalProperties, false);
});
