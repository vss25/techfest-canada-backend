import mongoose from "mongoose";

/* One booked placement (Dec 29 2026): a type on a target (a story slug, a startup slug, a 5x5 cell id, a homepage
   slot key, a newsletter date, a city slug) for a sponsor, between two dates. Live rule: services/ssPlacements.js
   isLive. leadId links the sale (models/Lead.js, brand "startupstory"); never public. */
export const PLACEMENT_STATUSES = ["scheduled", "awaiting-payment", "live", "ended", "cancelled"];

const placementSchema = new mongoose.Schema({
  typeKey: { type: String, required: true },
  targetType: { type: String, required: true },
  targetId: { type: String, required: true },
  sponsorName: { type: String, default: "" },
  sponsorStartupId: { type: mongoose.Schema.Types.ObjectId, ref: "Startup", default: null },
  startsAt: { type: Date, default: null },
  endsAt: { type: Date, default: null },
  leadId: { type: mongoose.Schema.Types.ObjectId, ref: "Lead", default: null },
  status: { type: String, enum: PLACEMENT_STATUSES, default: "scheduled" },
  notes: { type: String, default: "" },
  createdBy: { type: String, default: "" },
  // Story placements only: whether the story in Sanity carries this placement's label right now
  // (placementTypeKey / sponsorName, kept in step by routes/ssConsole.js and the minute job). Internal.
  storySynced: { type: Boolean, default: false },
}, { timestamps: true });

placementSchema.index({ targetType: 1, targetId: 1, status: 1 });
placementSchema.index({ typeKey: 1, status: 1 });
placementSchema.index({ endsAt: 1 });

export default mongoose.models.Placement || mongoose.model("Placement", placementSchema);
