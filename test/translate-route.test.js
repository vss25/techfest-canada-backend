import test from "node:test";
import assert from "node:assert/strict";
import express from "express";

const { default: Translation } = await import("../models/Translation.js");
const { default: AdminSetting } = await import("../models/AdminSetting.js");
const { default: router, translateDeps } = await import("../routes/translate.js");

const app = express();
app.use(express.json());
app.use("/api/translate", router);
const server = app.listen(0);
const url = `http://127.0.0.1:${server.address().port}/api/translate`;
test.after(() => server.close());
const post = (body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

const lean = (v) => ({ select: () => ({ lean: async () => v }), lean: async () => v });

test("saved translations come back without calling Claude; new ones are translated once and saved", async (t) => {
  const saved = [{ _id: "k", en: "Networking Break", text: "Pause réseautage" }];
  t.mock.method(Translation, "find", () => lean(saved));
  t.mock.method(Translation, "updateMany", () => Promise.resolve());
  const inserted = [];
  t.mock.method(Translation, "insertMany", async (docs) => { inserted.push(...docs); });
  t.mock.method(AdminSetting, "findOne", () => lean({ value: { costUsd: 0.5 } }));
  t.mock.method(AdminSetting, "updateOne", () => Promise.resolve());
  let calls = 0;
  t.mock.method(translateDeps, "claude", () => ({ beta: { messages: { create: async (req) => {
    calls += 1;
    assert.match(req.messages[0].content, /Closing Remarks/);
    assert.doesNotMatch(req.messages[0].content, /Networking Break/);
    return { stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 40 },
      content: [{ type: "text", text: JSON.stringify({ items: [{ i: 0, fr: "Mot de clôture" }] }) }] };
  } } } }));

  const r = await post({ lang: "fr", texts: ["Networking Break", "Closing Remarks", "https://x.com"] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.translations, { "Networking Break": "Pause réseautage", "Closing Remarks": "Mot de clôture" });
  assert.equal(calls, 1);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].en, "Closing Remarks");
  assert.equal(inserted[0].lang, "fr");
});

test("past the month's budget, or with no key, only saved translations come back", async (t) => {
  t.mock.method(Translation, "find", () => lean([]));
  t.mock.method(AdminSetting, "findOne", () => lean({ value: { costUsd: 999 } }));
  let calls = 0;
  t.mock.method(translateDeps, "claude", () => ({ beta: { messages: { create: async () => { calls += 1; return {}; } } } }));
  let r = await post({ lang: "fr", texts: ["Brand new text here"] });
  assert.deepEqual(r.body.translations, {});
  assert.equal(calls, 0);
  t.mock.method(translateDeps, "claude", () => null);
  r = await post({ lang: "fr", texts: ["Brand new text here"] });
  assert.deepEqual(r.body.translations, {});
});

test("a refusal or an unreadable answer saves nothing; other languages are refused", async (t) => {
  t.mock.method(Translation, "find", () => lean([]));
  const inserted = [];
  t.mock.method(Translation, "insertMany", async (docs) => { inserted.push(...docs); });
  t.mock.method(AdminSetting, "findOne", () => lean(null));
  t.mock.method(AdminSetting, "updateOne", () => Promise.resolve());
  t.mock.method(translateDeps, "claude", () => ({ beta: { messages: { create: async () => ({ stop_reason: "refusal", usage: {}, content: [] }) } } }));
  const r = await post({ lang: "fr", texts: ["Something else entirely"] });
  assert.deepEqual(r.body.translations, {});
  assert.equal(inserted.length, 0);
  assert.equal((await post({ lang: "de", texts: ["Hello there"] })).status, 400);
});
