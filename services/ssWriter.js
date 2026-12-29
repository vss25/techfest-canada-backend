/* =========================================================
   Claude drafts a StartupStory story from an interview transcript (Dec 29 2026). The same Anthropic client and
   model as Marketing › Social posts (routes/socialPosts.js): ANTHROPIC_API_KEY, unset = 503 "not configured".
   ssWriterDeps.claude is swappable for tests (no network there). Only the transcript and the writer's notes go to
   Claude; never emails or lead data. House style: services/ssWriter.js HOUSE_STYLE.
========================================================= */

import Anthropic from "@anthropic-ai/sdk";
import { PILLAR_KEYS, SECTOR_KEYS } from "./ssTaxonomy.js";
import { SS_SECTION_SEED } from "./ssCmsSchema.js";

export const SS_WRITER_MODEL = "claude-opus-5-5";
export const ssWriterDeps = {
  claude: () => (process.env.ANTHROPIC_API_KEY ? new Anthropic() : null),
};

export const HOUSE_STYLE = `You are a staff writer at StartupStory.ca, a Canadian newsroom covering startups and the people who build them.
House style:
- Canadian English spelling (colour, centre, defence), CAD amounts written as $2.5M or C$2.5 million.
- Lead with the founder and the problem, not the funding. Plain, specific, newsroom tone. No hype words (revolutionary, game-changing, disruptive), no exclamation marks.
- Every quotation must be the founder's exact words from the transcript, copied character for character. Never invent, merge or tidy a quote. If unsure, paraphrase without quotation marks.
- Never state a fact (numbers, customers, investors, dates) that is not in the transcript or the writer's notes.
- Short paragraphs. Use ## for section headings. Markdown only: **bold**, *italic*, [links](https://...). No lists unless essential.
- 700 to 1100 words.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["headlines", "dek", "bodyMarkdown", "pullQuotes", "pillar", "sector", "section"],
  properties: {
    headlines: { type: "array", items: { type: "string" } },
    dek: { type: "string" },
    bodyMarkdown: { type: "string" },
    pullQuotes: { type: "array", items: { type: "object", additionalProperties: false, required: ["text", "start"], properties: { text: { type: "string" }, start: { type: "number" } } } },
    pillar: { type: "string", enum: [...PILLAR_KEYS, ""] },
    sector: { type: "string", enum: [...SECTOR_KEYS, ""] },
    section: { type: "string", enum: SS_SECTION_SEED.map((s) => s.slug) },
  },
};

/** The transcript as Claude reads it: "[12.3s] Speaker A: …" per segment, capped. Pure. */
export function transcriptForPrompt(segments = [], max = 150000) {
  let out = "";
  for (const s of segments) {
    const line = `[${Number(s.start) || 0}s] ${s.speaker || "Speaker"}: ${String(s.text || "").trim()}\n`;
    if (out.length + line.length > max) break;
    out += line;
  }
  return out;
}

export function draftPrompt({ startupName = "", notes = "", segments = [] }) {
  return `Write a StartupStory feature from this interview${startupName ? ` with the founder of ${startupName}` : ""}.
Give 3 headline options, a one-sentence dek, the body in Markdown, 2 or 3 pull quotes (exact transcript words, with the second they start), and the best-fitting pillar, sector and section.
${notes ? `\nWriter's notes (facts you may use):\n${String(notes).slice(0, 4000)}\n` : ""}
Transcript:
${transcriptForPrompt(segments)}`;
}

/** The parsed draft, or throws (err.status 503 when there's no key). */
export async function writeDraft({ startupName, notes, segments }) {
  const client = ssWriterDeps.claude();
  if (!client) { const err = new Error("Writing with Claude isn't set up yet: the server needs an Anthropic API key (ANTHROPIC_API_KEY)."); err.status = 503; err.code = "not_configured"; throw err; }
  const response = await client.beta.messages.create({
    model: SS_WRITER_MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    system: [{ type: "text", text: HOUSE_STYLE, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: draftPrompt({ startupName, notes, segments }) }],
  });
  if (response.stop_reason === "refusal") { const err = new Error("Claude declined to write this one."); err.status = 422; throw err; }
  const text = (response.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  let parsed;
  try { parsed = JSON.parse(text); } catch { const err = new Error("Claude's answer couldn't be read. Try again."); err.status = 502; throw err; }
  return cleanDraft(parsed);
}

/** Whatever came back → the Interview.draft shape. Pure. */
export function cleanDraft(d) {
  const s = (v, max) => String(v ?? "").slice(0, max);
  return {
    headlines: (Array.isArray(d?.headlines) ? d.headlines : []).map((h) => s(h, 200).trim()).filter(Boolean).slice(0, 5),
    dek: s(d?.dek, 400).trim(),
    bodyMarkdown: s(d?.bodyMarkdown, 60000),
    pullQuotes: (Array.isArray(d?.pullQuotes) ? d.pullQuotes : []).map((q) => ({ text: s(q?.text, 600).trim(), start: Number.isFinite(Number(q?.start)) ? Number(q.start) : null })).filter((q) => q.text).slice(0, 5),
    pillar: PILLAR_KEYS.includes(d?.pillar) ? d.pillar : "",
    sector: SECTOR_KEYS.includes(d?.sector) ? d.sector : "",
    section: SS_SECTION_SEED.some((x) => x.slug === d?.section) ? d.section : "feature",
  };
}
