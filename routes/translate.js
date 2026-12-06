import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import Translation from "../models/Translation.js";
import AdminSetting from "../models/AdminSetting.js";
import { makeLimiter } from "../services/ticketAccess.js";
import { MODEL, MONTHLY_BUDGET_USD, SYSTEM, cleanTexts, costUsd, keyOf, promptFor, readAnswer, schema } from "../services/translate.js";

/* =========================================================
   POST /api/translate { lang: "fr", texts: [English, …] } → { translations: { English: French } }
   Public (the website in French). Saved translations come back at once; texts never seen before are
   translated by Claude in one call, saved, and returned. Texts that couldn't be translated just aren't in
   the answer (the page keeps the English). See services/translate.js.
========================================================= */

const router = express.Router();

/* Swappable in tests: () => an Anthropic client, or null when there's no key. */
export const translateDeps = {
  claude: () => (process.env.ANTHROPIC_API_KEY ? new Anthropic() : null),
};

const lookups = makeLimiter({ max: 120, windowMs: 60 * 1000 });          // requests per IP per minute
const newWork = makeLimiter({ max: 30, windowMs: 10 * 60 * 1000 });      // Claude calls per IP per 10 min
const ipOf = (req) => String(req.ip || "unknown");
const monthKey = (d = new Date()) => `translate.usage.${d.toISOString().slice(0, 7)}`;
const inFlight = new Map(); // key → Promise<french | null>: two visitors at once never pay twice

async function spentThisMonth() {
  const row = await AdminSetting.findOne({ key: monthKey() }).lean().catch(() => null);
  return row?.value?.costUsd || 0;
}
async function addSpend(cost) {
  await AdminSetting.updateOne({ key: monthKey() },
    { $inc: { "value.costUsd": cost, "value.calls": 1 }, $setOnInsert: { module: "translate", valueType: "json" } },
    { upsert: true }).catch(() => {});
}

/** Claude translates `texts` (all new) → { english: french } (empty on any failure). */
async function translateNew(client, texts) {
  let response;
  try {
    response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: schema(texts.length) } },
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: promptFor(texts) }],
    });
  } catch (err) {
    console.error("TRANSLATE ERROR:", err?.status || "", err?.name || "error");
    return {};
  }
  await addSpend(costUsd(response.usage));
  if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") return {};
  const raw = (response.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  try { return readAnswer(texts, JSON.parse(raw)); } catch { return {}; }
}

router.post("/", express.json({ limit: "120kb" }), async (req, res) => {
  const lang = req.body?.lang === "fr" ? "fr" : "";
  if (!lang) return res.status(400).json({ error: "Only French is available." });
  const texts = cleanTexts(req.body?.texts);
  if (!texts.length) return res.json({ translations: {} });
  if (!lookups.hit(ipOf(req))) return res.status(429).json({ error: "Too many requests. Try again in a minute.", translations: {} });

  const out = {};
  try {
    const keys = texts.map((t) => keyOf(lang, t));
    const saved = await Translation.find({ _id: { $in: keys } }).select("en text").lean();
    for (const s of saved) out[s.en] = s.text;
    if (saved.length) Translation.updateMany({ _id: { $in: saved.map((s) => s._id) } }, { $set: { usedAt: new Date() } }).catch(() => {});

    let missing = texts.filter((t) => !(t in out));
    // Already being translated for someone else: wait for that instead of paying again.
    const waits = missing.filter((t) => inFlight.has(keyOf(lang, t)));
    missing = missing.filter((t) => !inFlight.has(keyOf(lang, t)));

    const client = missing.length ? translateDeps.claude() : null;
    if (client && newWork.hit(ipOf(req)) && (await spentThisMonth()) < MONTHLY_BUDGET_USD) {
      const job = translateNew(client, missing);
      for (const t of missing) inFlight.set(keyOf(lang, t), job.then((m) => m[t] ?? null));
      try {
        const made = await job;
        const docs = Object.entries(made).map(([en, text]) => ({ _id: keyOf(lang, en), lang, en, text, model: MODEL, usedAt: new Date() }));
        if (docs.length) await Translation.insertMany(docs, { ordered: false }).catch(() => {}); // a copy saved by another server wins
        Object.assign(out, made);
      } finally {
        for (const t of missing) inFlight.delete(keyOf(lang, t));
      }
    }
    for (const t of waits) {
      const fr = await inFlight.get(keyOf(lang, t))?.catch(() => null);
      if (fr) out[t] = fr;
    }
  } catch (err) {
    console.error("TRANSLATE ROUTE ERROR:", err?.name || "error");
  }
  // A translation never changes once made: browsers may keep this answer for a day.
  res.set("Cache-Control", "private, max-age=86400");
  res.json({ translations: out });
});

export default router;
