import mongoose from "mongoose";

const { Schema, Types } = mongoose;

/* =========================================================
   Meetings between two people at an event (Dec 10 2026). The owner:
   "match making and meeting setup is the number one USP for us."
   Rules: services/meetingRules.js (who may do what, caps),
   services/meetingSlots.js (an event's times and places),
   services/meetings.js (everything that reads or writes these).
   ---------------------------------------------------------
   status   pending → confirmed | declined | cancelled | expired
   awaiting who still has to answer while pending: the other person for
            a request, the requester after "propose other times", both
            for a pre-matched meeting staff sent.
   proposedSlots  one to three slot starts on the table while pending;
   slotStart/End  the confirmed time.
   change   a new time someone proposed for a CONFIRMED meeting; the
            meeting keeps its time until the other person accepts.
   place    { placeId, table, label } when one of the event's meeting
            places was assigned, else { custom } typed by the two people
            ("" = to be agreed).
   openKey  "<eventKey>|<idA>:<idB>" while pending or confirmed (unique,
            sparse): one open meeting per pair per event, whatever races.
   prematched  staff arranged it (Admin › Meetings): never counts toward
            the sender's cap; fromUserId is the person whose pass
            includes it.
========================================================= */

const slotList = { type: [Date], default: [] };

const meetingSchema = new Schema({
  eventKey:    { type: String, required: true, index: true },
  fromUserId:  { type: Types.ObjectId, ref: "User", required: true, index: true },
  toUserId:    { type: Types.ObjectId, ref: "User", required: true, index: true },
  participants:{ type: [Types.ObjectId], default: [], index: true },
  status:      { type: String, enum: ["pending", "confirmed", "declined", "cancelled", "expired"], default: "pending", index: true },
  awaiting:    { type: [Types.ObjectId], default: [] },
  proposedSlots: slotList,
  proposedBy:  { type: Types.ObjectId, ref: "User", default: null },
  slotMinutes: { type: Number, required: true },
  slotStart:   { type: Date, default: null },
  slotEnd:     { type: Date, default: null },
  note:        { type: String, default: "", maxlength: 1000 },
  place:       { placeId: { type: String, default: "" }, table: { type: Number, default: null }, label: { type: String, default: "" }, custom: { type: String, default: "" } },
  prematched:  { type: Boolean, default: false },
  reason:      { type: String, default: "", maxlength: 300 },      // why staff's matchmaking paired them
  createdByStaff: { type: String, default: "" },
  change:      { type: { _id: false, slots: slotList, by: { type: Types.ObjectId, ref: "User" }, awaiting: { type: [Types.ObjectId], default: [] },
                         note: { type: String, default: "" }, expiresAt: Date }, default: undefined },
  expiresAt:   { type: Date, default: null },
  openKey:     { type: String },
  confirmedAt: { type: Date, default: null },
  respondedBy: { type: Types.ObjectId, ref: "User", default: null },
  respondedAt: { type: Date, default: null },
  cancelledBy: { type: Types.ObjectId, ref: "User", default: null },
  cancelledByStaff: { type: Boolean, default: false },
  cancelledAt: { type: Date, default: null },
  cancelReason:{ type: String, default: "", maxlength: 300 },
  remindAt:    { type: Date, default: null },
  reminderSentAt: { type: Date, default: null },
  history:     { type: [{ _id: false, at: Date, by: String, action: String, note: String }], default: [] },
}, { timestamps: true });
meetingSchema.index({ openKey: 1 }, { unique: true, sparse: true });
meetingSchema.index({ status: 1, expiresAt: 1 });
meetingSchema.index({ status: 1, remindAt: 1 });
meetingSchema.index({ eventKey: 1, createdAt: -1 });

/* One row per person (or table) per five minutes of a confirmed meeting: the _id is the key
   ("u:<userId>:<bucket>", "p:<eventKey>:<placeId>:<table>:<bucket>"), so the database itself refuses a
   double booking, with several servers and no transactions. */
const meetingBookingSchema = new Schema({
  _id:       { type: String },
  meetingId: { type: Types.ObjectId, ref: "Meeting", required: true, index: true },
  eventKey:  { type: String, default: "" },
}, { versionKey: false });

export const Meeting = mongoose.models.Meeting || mongoose.model("Meeting", meetingSchema);
export const MeetingBooking = mongoose.models.MeetingBooking || mongoose.model("MeetingBooking", meetingBookingSchema);
export default Meeting;
