import mongoose from "mongoose";

/* StartupStory's newsletters (Dec 29 2026): one row per email and list ("dailystory" = The Daily Story).
   Kept apart from TTFC's Subscription on purpose: that collection is one row per email and doubles as TTFC's
   unsubscribe list, and its admin counts would grow with StartupStory's readers. Sign-up needs explicit consent
   (consentAt). Someone who unsubscribed from TTFC's bulk emails (Subscription.subscribed false) is still asked
   here: The Daily Story is a different publication they choose on its own. */
const ssSubscriberSchema = new mongoose.Schema({
  email: { type: String, required: true, lowercase: true, trim: true },
  list: { type: String, required: true, enum: ["dailystory"] },
  subscribed: { type: Boolean, default: true },
  consentAt: { type: Date, required: true },
  locale: { type: String, enum: ["en", "fr"], default: "en" },
  source: { type: String, default: "website" },
  unsubscribedAt: { type: Date, default: null },
}, { timestamps: true });

ssSubscriberSchema.index({ email: 1, list: 1 }, { unique: true });
ssSubscriberSchema.index({ list: 1, subscribed: 1 });

export default mongoose.models.SsSubscriber || mongoose.model("SsSubscriber", ssSubscriberSchema);
