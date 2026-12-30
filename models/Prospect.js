import mongoose from "mongoose";

/* Sales › Prospects (Dec 30 2026): a company the team talks to. Its asks (a proposal, deck, intro,
   pricing, MOU…) are rows of models/Proposal.js linked by prospectId. `nameKey` is the name folded
   for matching (services/proposals.js prospectKey), so "D-Wave" and "d-wave " are one prospect.
   Private: MongoDB only, never Sanity, never public. */
const personSchema = new mongoose.Schema({
  name: { type: String, default: "", maxlength: 160 },
  role: { type: String, default: "", maxlength: 160 },
  email: { type: String, default: "", maxlength: 200 },
  linkedin: { type: String, default: "", maxlength: 300 },
}, { _id: true });

const schema = new mongoose.Schema({
  name: { type: String, required: true, maxlength: 160 },
  nameKey: { type: String, required: true, maxlength: 160 },
  domains: { type: [String], default: [] },          // e.g. dwavesys.com, for matching mail and meetings later
  aliases: { type: [String], default: [] },
  people: { type: [personSchema], default: [] },
  notes: { type: String, default: "", maxlength: 4000 },
  relationshipOwnerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  relationshipOwnerName: { type: String, default: "" },
  createdByName: { type: String, default: "" },
}, { timestamps: true, versionKey: false });

schema.index({ nameKey: 1 }, { unique: true });
schema.index({ domains: 1 });

export default mongoose.models.Prospect || mongoose.model("Prospect", schema);
