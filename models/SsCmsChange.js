import mongoose from "mongoose";

/* StartupStory's content on its way to startupstory.ca (Dec 29 2026, routes/cmsSs.js): the same save → staging →
   publish workflow as TTFC's CmsChange, in its own collection so TTFC's Changes list never shows StartupStory work
   (and the two Sanity projects' ids can't clash). Unlike CmsChange a row stays after publishing: it remembers who
   started the document (ownerId), which is how a writer edits "own" stories only. */
const who = { id: String, name: String };

const ssCmsChangeSchema = new mongoose.Schema({
  docId: { type: String, required: true, unique: true },
  type: { type: String, required: true },
  ownerId: { type: String, default: "" },
  ownerName: { type: String, default: "" },
  wip: { type: mongoose.Schema.Types.Mixed, default: null },
  wipAt: Date,
  wipBy: who,
  stagedAt: Date,
  stagedBy: who,
  publishedAt: Date,
}, { minimize: false, timestamps: true });

ssCmsChangeSchema.index({ type: 1, ownerId: 1 });

export default mongoose.models.SsCmsChange || mongoose.model("SsCmsChange", ssCmsChangeSchema);
