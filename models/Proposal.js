import mongoose from "mongoose";

/* Sales › Proposals (Dec 29 2026): every sponsorship / partner proposal sales has sent, where it
   stands, what happened last and when to follow up (services/proposals.js, routes/proposals.js).
   Proposals go out from the salesperson's own mailbox as attachments, so this is a record kept by
   hand: no file is stored and nothing here is ever public. The next follow-up is a task in
   Today › My work (Commitment with source "proposal"), so the morning reminders cover it.
   Private: MongoDB only, never Sanity. `value` is shown to management only. */
const logSchema = new mongoose.Schema({
  day: { type: String, default: "" },               // "YYYY-MM-DD" (Toronto) the thing happened
  kind: { type: String, default: "note" },          // sent | email | call | meeting | reply | note | stage | followup
  text: { type: String, default: "", maxlength: 1000 },
  byName: { type: String, default: "" },
  at: { type: Date, default: Date.now },
}, { _id: true });

const schema = new mongoose.Schema({
  organisation: { type: String, required: true, maxlength: 160 },
  contactName: { type: String, default: "", maxlength: 160 },
  contactEmail: { type: String, default: "", maxlength: 200 },
  contactRole: { type: String, default: "", maxlength: 160 },
  title: { type: String, default: "", maxlength: 200 },      // what was offered, e.g. "Seller Seat, Vancouver, 30 March"
  kind: { type: String, default: "sponsor" },                // sponsor | partner | host | exhibitor | speaker | media | other
  eventKey: { type: String, default: "" },
  stage: { type: String, default: "sent" },                  // services/proposals.js STAGES
  sentDay: { type: String, default: "" },                    // "YYYY-MM-DD"
  sentVia: { type: String, default: "email" },               // email | meeting | linkedin | phone | other
  document: { type: String, default: "", maxlength: 200 },   // the file's name, for reference (never the file)
  value: { type: Number, default: null },                    // whole dollars, management only
  currency: { type: String, default: "CAD" },
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  ownerName: { type: String, default: "" },
  lastAction: { type: String, default: "", maxlength: 500 },
  lastActionDay: { type: String, default: "" },
  nextFollowUp: { type: String, default: "" },               // "YYYY-MM-DD" or "" (none / closed)
  nextStep: { type: String, default: "", maxlength: 300 },   // what the follow-up is
  closedReason: { type: String, default: "", maxlength: 500 },
  notes: { type: String, default: "", maxlength: 4000 },
  log: { type: [logSchema], default: [] },
  taskId: { type: mongoose.Schema.Types.ObjectId, default: null }, // the Commitment for the next follow-up
  contractId: { type: mongoose.Schema.Types.ObjectId, default: null },
  createdById: { type: mongoose.Schema.Types.ObjectId, default: null },
  createdByName: { type: String, default: "" },
}, { timestamps: true, versionKey: false });

schema.index({ stage: 1, nextFollowUp: 1 });
schema.index({ ownerId: 1, nextFollowUp: 1 });

export default mongoose.models.Proposal || mongoose.model("Proposal", schema);
