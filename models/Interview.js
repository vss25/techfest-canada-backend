import mongoose from "mongoose";

/* A StartupStory interview (Dec 29 2026): the founder's recorded audio (Cloudinary), its transcript
   (AssemblyAI, speaker labels) and Claude's draft story. PRIVATE: never sent to Sanity or to any public route;
   only the console (/api/console/ss/interviews) reads it. `deleteAfter`: when the audio and transcript may go. */
export const INTERVIEW_STATUSES = ["uploaded", "transcribing", "transcribed", "drafting", "drafted", "failed"];
const segmentSchema = new mongoose.Schema({ start: Number, end: Number, speaker: String, text: String }, { _id: false });

const interviewSchema = new mongoose.Schema({
  startupId: { type: mongoose.Schema.Types.ObjectId, ref: "Startup", default: null },
  storySlug: { type: String, default: "" },
  writerId: { type: String, default: "" },
  writerName: { type: String, default: "" },
  audioUrl: { type: String, default: "" },
  audioPublicId: { type: String, default: "" },
  durationSec: { type: Number, default: null },
  consentAt: { type: Date, default: null },
  status: { type: String, enum: INTERVIEW_STATUSES, default: "uploaded" },
  error: { type: String, default: "" },
  transcriptJobId: { type: String, default: "" },      // AssemblyAI's id while it works
  transcript: {
    speakers: { type: [String], default: [] },
    segments: { type: [segmentSchema], default: [] },
  },
  draft: {
    headlines: { type: [String], default: [] },
    dek: { type: String, default: "" },
    bodyMarkdown: { type: String, default: "" },
    pullQuotes: { type: [new mongoose.Schema({ text: String, start: Number }, { _id: false })], default: [] },
    pillar: { type: String, default: "" },
    sector: { type: String, default: "" },
    section: { type: String, default: "" },
  },
  draftVersion: { type: Number, default: 0 },
  storyId: { type: String, default: "" },               // the Sanity draft made from it (POST /:id/to-story)
  deleteAfter: { type: Date, default: null },
}, { timestamps: true });

interviewSchema.index({ writerId: 1, createdAt: -1 });
interviewSchema.index({ status: 1 });

export default mongoose.models.Interview || mongoose.model("Interview", interviewSchema);
