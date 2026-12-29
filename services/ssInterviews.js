/* =========================================================
   StartupStory interviews (Dec 29 2026, docs/startupstory.md §6): audio → Cloudinary (a signed direct upload, as
   for feed videos: services/cloudinary.js) → AssemblyAI (services/assemblyai.js) → transcript → Claude's draft.

   Transcribing runs in the background: POST /interviews/:id/transcribe asks AssemblyAI to start and marks the
   interview "transcribing"; a minute job (one server at a time, JobLock "ss-jobs", the meetings job's
   pattern) collects finished transcripts. GET /interviews/:id also checks one that is still transcribing (at
   most every 15 s), so the panel's polling sees it as soon as it's ready.
   Interviews are private: nothing here goes to Sanity or to any public route.
========================================================= */

import os from "node:os";
import JobLock from "../models/JobLock.js";
import Interview from "../models/Interview.js";
import { config as cloudinaryConfig, sign } from "./cloudinary.js";
import { getTranscript, startTranscript } from "./assemblyai.js";
import { syncDueStoryPlacements } from "./ssPlacementSync.js";

export const KEEP_DAYS = 180; // deleteAfter = this long after the interview is made (kept, not deleted automatically)
export const AUDIO_MAX_SECONDS = 3 * 60 * 60;

/** Signed parameters for one direct audio upload to Cloudinary (resource type "video" covers audio). null = off. */
export function signAudioUpload({ interviewId, now = Date.now(), env = process.env }) {
  const c = cloudinaryConfig(env);
  if (!c.enabled) return null;
  const params = { folder: `startupstory/interviews/${String(interviewId).replace(/[^a-zA-Z0-9_-]/g, "")}`, timestamp: Math.floor(now / 1000) };
  return { cloudName: c.cloudName, apiKey: c.apiKey, resourceType: "video", uploadUrl: `https://api.cloudinary.com/v1_1/${c.cloudName}/video/upload`,
    params: { ...params, signature: sign(params, c.apiSecret) } };
}

/** Is this our Cloudinary upload for this interview? (AssemblyAI is only ever pointed at our own files.) */
export function audioUrlOk(url, interviewId, env = process.env) {
  const c = cloudinaryConfig(env);
  const u = String(url || "");
  if (!c.cloudName || u.length > 600) return false;
  const rx = new RegExp(`^https://res\\.cloudinary\\.com/${c.cloudName.replace(/[^a-zA-Z0-9_-]/g, "")}/(video|raw)/upload/(?:[^/?#]+/)*startupstory/interviews/${String(interviewId).replace(/[^a-zA-Z0-9_-]/g, "")}/[^?#\\s]+$`);
  return rx.test(u);
}

/** Ask AssemblyAI to start. Throws (status 503 when ASSEMBLYAI_API_KEY is unset). */
export async function beginTranscription(interview) {
  const { id } = await startTranscript(interview.audioUrl);
  if (!id) throw Object.assign(new Error("AssemblyAI didn't start the transcript."), { status: 502 });
  return Interview.findByIdAndUpdate(interview._id, { $set: { status: "transcribing", transcriptJobId: id, error: "" } }, { new: true }).lean();
}

/** Check one transcribing interview; saves the transcript when done. → the interview as it now is. */
export async function collectTranscript(interview) {
  if (interview?.status !== "transcribing" || !interview.transcriptJobId) return interview;
  const out = await getTranscript(interview.transcriptJobId);
  if (out.status === "completed") {
    return Interview.findOneAndUpdate({ _id: interview._id, status: "transcribing" }, { $set: { status: "transcribed", error: "",
      transcript: { speakers: out.speakers, segments: out.segments }, ...(out.durationSec ? { durationSec: out.durationSec } : {}) } }, { new: true }).lean() || interview;
  }
  if (out.status === "error") {
    return Interview.findOneAndUpdate({ _id: interview._id, status: "transcribing" }, { $set: { status: "failed", error: out.error } }, { new: true }).lean() || interview;
  }
  return interview;
}

const lastPeek = new Map();
/** For GET /interviews/:id: check a transcribing one at most every 15 s. Never throws. */
export async function peekTranscript(interview, now = Date.now()) {
  if (interview?.status !== "transcribing") return interview;
  const k = String(interview._id);
  if (now - (lastPeek.get(k) || 0) < 15000) return interview;
  lastPeek.set(k, now);
  try { return await collectTranscript(interview); } catch (err) { console.error("SS TRANSCRIPT CHECK ERROR:", err?.status || err?.name || "error"); return interview; }
}

const JOB_ID = "ss-jobs"; // transcripts and story placement labels
const INSTANCE = `${os.hostname()}:${process.pid}:${Math.random().toString(36).slice(2, 8)}`;
const isDup = (err) => err?.code === 11000;

/** One run of the minute job. Never throws. */
export async function runSsTranscripts({ now = new Date(), owner = INSTANCE } = {}) {
  const out = { claimed: false, checked: 0 };
  try {
    try {
      const r = await JobLock.findOneAndUpdate({ _id: JOB_ID, until: { $lte: now } }, { $set: { until: new Date(now.getTime() + 50_000), owner } },
        { upsert: true, returnDocument: "after", projection: { owner: 1 } }).lean();
      if (r?.owner !== owner) return out;
    } catch (err) { if (isDup(err)) return out; throw err; }
    out.claimed = true;
    // Story sponsor labels whose placement started or ended (services/ssPlacementSync.js).
    out.placements = await syncDueStoryPlacements(now).catch((err) => { console.error("SS PLACEMENT JOB ERROR:", err?.name || "error"); return 0; });
    if (!process.env.ASSEMBLYAI_API_KEY) return out;
    const list = await Interview.find({ status: "transcribing", transcriptJobId: { $ne: "" } }).limit(20).lean();
    for (const i of list) { await collectTranscript(i).catch((err) => console.error("SS TRANSCRIPT ERROR:", err?.status || err?.name || "error")); out.checked++; }
  } catch (err) {
    console.error("SS TRANSCRIPT JOB ERROR:", err?.message || err);
  }
  return out;
}

export function startSsJobs({ everyMs = 60_000 } = {}) {
  const t = setInterval(() => { runSsTranscripts(); }, everyMs);
  t.unref?.();
  return t;
}

/** An interview for the console. Writers see their own only (the route checks); the transcript is included. */
export function interviewView(i, { full = true } = {}) {
  return {
    id: String(i._id), startupId: i.startupId ? String(i.startupId) : null, storySlug: i.storySlug || "", writerId: i.writerId || "", writerName: i.writerName || "",
    audioUrl: i.audioUrl || "", durationSec: i.durationSec ?? null, consentAt: i.consentAt || null, status: i.status, error: i.error || "",
    draftVersion: i.draftVersion || 0, storyId: i.storyId || "", deleteAfter: i.deleteAfter || null, createdAt: i.createdAt || null, updatedAt: i.updatedAt || null,
    ...(full ? { transcript: i.transcript || { speakers: [], segments: [] }, draft: i.draft || null } : {}),
  };
}
