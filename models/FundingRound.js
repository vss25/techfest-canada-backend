import mongoose from "mongoose";

/* One funding round of a StartupStory startup (Dec 29 2026). Public when published (GET /api/public/ss/funding). */
export const ROUND_STATUSES = ["draft", "published"];
const fundingRoundSchema = new mongoose.Schema({
  startupId: { type: mongoose.Schema.Types.ObjectId, ref: "Startup", required: true },
  stage: { type: String, default: "" },
  amountCad: { type: Number, default: null },
  currency: { type: String, enum: ["CAD", "USD"], default: "CAD" },
  amountOriginal: { type: Number, default: null },
  investors: { type: [String], default: [] },
  announcedAt: { type: Date, default: null },
  sourceUrl: { type: String, default: "" },
  storySlug: { type: String, default: "" },
  status: { type: String, enum: ROUND_STATUSES, default: "draft" },
  createdBy: { type: String, default: "" },
}, { timestamps: true });

fundingRoundSchema.index({ status: 1, announcedAt: -1 });
fundingRoundSchema.index({ startupId: 1 });

export default mongoose.models.FundingRound || mongoose.model("FundingRound", fundingRoundSchema);
