import mongoose from "mongoose";

/* One saved translation of a piece of website text (services/translate.js): made once by Claude when a French
   visitor first sees the text, then served to everyone. `_id` = keyOf(lang, en). Public website text only. */
const translationSchema = new mongoose.Schema({
  _id:  { type: String },
  lang: { type: String, required: true },
  en:   { type: String, required: true },
  text: { type: String, required: true },
  model: { type: String, default: "" },
  usedAt: { type: Date },
}, { timestamps: true, versionKey: false });

export default mongoose.models.Translation || mongoose.model("Translation", translationSchema);
