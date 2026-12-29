/* =========================================================
   AssemblyAI transcripts for StartupStory interviews (Dec 29 2026). Env ASSEMBLYAI_API_KEY; unset = transcribing
   answers 503 "not configured". Speaker labels on. One small module so tests can stub assemblyDeps.fetch; the key
   is only sent in the authorization header and never logged.
   startTranscript(audioUrl) → { id }; getTranscript(id) → { status: "queued"|"processing"|"completed"|"error",
   error?, segments?, speakers?, durationSec? }. toSegments() is pure.
========================================================= */

export const assemblyDeps = { fetch: (...args) => globalThis.fetch(...args) };
const API = "https://api.assemblyai.com/v2";

export const assemblyConfigured = (env = process.env) => !!env.ASSEMBLYAI_API_KEY;

export class AssemblyNotConfigured extends Error {
  constructor() { super("Transcribing isn't switched on yet: add ASSEMBLYAI_API_KEY on Render (docs/startupstory.md)."); this.status = 503; this.code = "not_configured"; }
}

async function call(path, init = {}, env = process.env) {
  if (!assemblyConfigured(env)) throw new AssemblyNotConfigured();
  const r = await assemblyDeps.fetch(`${API}${path}`, { ...init, headers: { ...(init.headers || {}), authorization: env.ASSEMBLYAI_API_KEY }, signal: AbortSignal.timeout(30000) });
  const json = await r.json().catch(() => null);
  if (!r.ok) { const err = new Error(json?.error || `AssemblyAI ${r.status}`); err.status = r.status; throw err; }
  return json;
}

export async function startTranscript(audioUrl, env = process.env) {
  const out = await call("/transcript", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ audio_url: audioUrl, speaker_labels: true, punctuate: true, format_text: true }) }, env);
  return { id: String(out?.id || "") };
}

/** AssemblyAI utterances (ms) → [{ start, end, speaker, text }] (seconds) and the speakers in order of appearance. */
export function toSegments(utterances = []) {
  const segments = (Array.isArray(utterances) ? utterances : []).map((u) => ({
    start: Math.round((Number(u?.start) || 0) / 100) / 10,
    end: Math.round((Number(u?.end) || 0) / 100) / 10,
    speaker: `Speaker ${String(u?.speaker ?? "?")}`,
    text: String(u?.text || "").trim(),
  })).filter((s) => s.text);
  const speakers = [...new Set(segments.map((s) => s.speaker))];
  return { segments, speakers };
}

export async function getTranscript(id, env = process.env) {
  const out = await call(`/transcript/${encodeURIComponent(id)}`, {}, env);
  const status = String(out?.status || "");
  if (status !== "completed") return { status, error: status === "error" ? String(out?.error || "AssemblyAI couldn't transcribe it").slice(0, 300) : "" };
  return { status, ...toSegments(out.utterances), durationSec: Number(out.audio_duration) || null };
}
