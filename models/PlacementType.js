import mongoose from "mongoose";

/* A kind of paid or editorial placement on StartupStory (Dec 29 2026): Featured profile, Partner content, Hub
   sponsor… Seeded from services/ssPlacements.js PLACEMENT_TYPE_SEED. labelEn / labelFr may hold {sponsor}.
   Prices (priceCad) are never sent to writers or to the public API except the /advertise rate card the site
   builds from GET /api/public/ss/placement-types (active types only). */
export const APPLIES_TO = ["story", "startup", "hub", "homepage", "newsletter", "city"];
export const PRICE_UNITS = ["month", "year", "quarter", "send", "once"];

const placementTypeSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  appliesTo: { type: String, enum: APPLIES_TO, required: true },
  labelEn: { type: String, default: "" },
  labelFr: { type: String, default: "" },
  maxPerTarget: { type: Number, default: 0 },       // 0 = no limit
  rankBoost: { type: Number, default: 0 },
  offeringKey: { type: String, default: "" },
  priceCad: { type: Number, default: 0 },
  priceUnit: { type: String, enum: PRICE_UNITS, default: "once" },
  requiresPayment: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
}, { timestamps: true });

export default mongoose.models.PlacementType || mongoose.model("PlacementType", placementTypeSchema);
