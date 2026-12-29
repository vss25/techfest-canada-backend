import mongoose from "mongoose";

/* A Canadian startup in StartupStory's directory (Dec 29 2026, docs/startupstory.md). Public only when
   status "published", and then only the fields in services/ssPublic.js (never claimedByEmail or createdBy).
   source: manual (added in the admin) | submission (the Get featured form) | import (CSV) | claim. */
const str = { type: String, default: "" };
export const STARTUP_STAGES = ["pre-seed", "seed", "series-a", "series-b", "growth", "public", "bootstrapped"];
export const STARTUP_STATUSES = ["draft", "published", "hidden"];
export const STARTUP_SOURCES = ["manual", "submission", "import", "claim"];

const founderSchema = new mongoose.Schema({ name: str, title: str, linkedin: str, personId: str }, { _id: false });

const startupSchema = new mongoose.Schema({
  slug: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  nameKey: str,                       // links to TTFC's Company (models/Company.js) for the logo
  tagline: str, taglineFr: str,
  description: str, descriptionFr: str,
  website: str,
  logoUrl: str,
  stage: { type: String, enum: [...STARTUP_STAGES, ""], default: "" },
  foundedYear: { type: Number, default: null },
  city: str,
  province: str,                      // 2 letters: ON, QC, BC…
  teamSize: { type: Number, default: null },
  totalRaisedCad: { type: Number, default: null },
  pillar: str,
  sector: str,
  founders: { type: [founderSchema], default: [] },
  socials: { linkedin: str, x: str },
  claimedByEmail: str,
  claimedAt: { type: Date, default: null },
  verified: { type: Boolean, default: false },
  status: { type: String, enum: STARTUP_STATUSES, default: "draft" },
  source: { type: String, enum: STARTUP_SOURCES, default: "manual" },
  brands: { type: [String], default: ["startupstory"] },
  createdBy: str,
}, { timestamps: true });

startupSchema.index({ status: 1, name: 1 });
startupSchema.index({ status: 1, pillar: 1, sector: 1 });
startupSchema.index({ status: 1, province: 1, city: 1 });
startupSchema.index({ nameKey: 1 });

export default mongoose.models.Startup || mongoose.model("Startup", startupSchema);
