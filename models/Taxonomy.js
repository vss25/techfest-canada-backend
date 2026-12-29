import mongoose from "mongoose";

/* StartupStory's 5x5 (Dec 29 2026): five tech pillars × five applied sectors, the same lists as TTFC's Catalyst
   Awards. One row, key "5x5", made from services/ssTaxonomy.js DEFAULT_TAXONOMY the first time it's read.
   A cell is "<pillarKey>-<sectorKey>" (ai-health). Labels change (PUT /api/console/ss/taxonomy, admin); keys don't. */
const item = new mongoose.Schema({ key: { type: String, required: true }, label: { type: String, default: "" }, labelFr: { type: String, default: "" } }, { _id: false });

const taxonomySchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  pillars: { type: [item], default: [] },
  sectors: { type: [item], default: [] },
  updatedBy: { type: String, default: "" },
}, { timestamps: true });

export default mongoose.models.Taxonomy || mongoose.model("Taxonomy", taxonomySchema);
