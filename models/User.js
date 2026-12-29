import mongoose from "mongoose";
import { STORED_TYPE_VALUES } from "../services/teamRoles.js";
import { CONTACT_KINDS } from "../services/contactCard.js";

const ticketSchema = new mongoose.Schema({
  ticketId: {
    type: String,
    required: true
  },
  type: {
    type: String,
    required: true
  },
  // Which event this pass belongs to (models/EventConfig.js). Passes from before the
  // event spine are the 2026 main event; scripts/backfill-eventkey.js sets it on old rows.
  eventKey: {
    type: String,
    default: "ttfc-2026-main"
  },
  purchaseDate: {
    type: Date,
    default: Date.now
  },
  checkedIn: {
    type: Boolean,
    default: false
  },
  checkedInAt: {
    type: Date
  },
  // Set when a pass is upgraded in place (same ticketId, new type).
  upgradedFrom: {
    type: String
  },
  // The Stripe Checkout Session this ticket came from (one session = one ticket).
  stripeSessionId: {
    type: String
  },
  // Everything the buyer filled in on the checkout form (job, company, topics…)
  details: {
    type: mongoose.Schema.Types.Mixed
  },
  // Promo code used at checkout ("" = none).
  promoCode: {
    type: String
  },
  // Set when the payment for this ticket was fully refunded (Dec 10 2026, services/refunds.js): it counts for nothing.
  refundedAt: { type: Date },
  // Hidden from staff lists/analytics only (test or duplicate tickets). Still valid for the owner.
  hiddenByStaff: {
    type: Boolean,
    default: false
  },
  // "CxO Breakfast included" for this ticket (services/cxoBreakfast.js): true / false = staff's choice,
  // unset = automatic. On the ticket itself because tickets bought on an account have no Attendee row.
  cxoBreakfast: {
    type: Boolean
  },
  // The other pass extras (services/passExtras.js), the same way: true / false = staff's choice, unset = automatic.
  luncheons: { type: Boolean },   // Networking Luncheons (automatic: Influence and up)
  galaDinner: { type: Boolean },  // Gala Dinner & Networking Reception (automatic: Power, Apex, Speaker Pass)
  awardsNight: { type: Boolean }, // Catalyst Awards Night (automatic: Power, Apex, Speaker Pass)
  // Ticket value after payment typed by management for a pass paid outside Stripe (CAD before HST).
  manualValue: { type: Number },
  manualValueNote: { type: String },
  manualValueBy: { type: String },
  manualValueAt: { type: Date }
});

/** Admin › People › Hide from app: when, who (staff) and their private note. */
export const hideSchema = new mongoose.Schema({
  at:     { type: Date, required: true },
  by:     { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  byName: { type: String, default: "" },
  reason: { type: String, default: "", maxlength: 500 },
}, { _id: false });

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true
    },

    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true
    },

    password: {
      type: String
    },

    role: {
      type: String,
      default: "user"
    },

    // For staff (role "admin"): "management" sees sales/revenue/pricing and manages
    // staff; "staff" doesn't. Unset = management (accounts made before this existed).
    staffRole: {
      type: String,
      enum: ["management", "staff"]
    },

    // For a sister site's editor (role "brand", services/brandAccess.js): which site. They are not staff:
    // in the admin panel they see and edit that site's pages and nothing else.
    brand: {
      type: String,
      enum: ["onsite", "startupstory"]
    },

    // StartupStory (Dec 29 2026): with role "brand", brand "startupstory" only. writer < editor < admin
    // (services/brandAccess.js SS_ROLES, middleware/ssAuth.js requireSS). Unset = writer.
    brandRole: {
      type: String,
      enum: ["writer", "editor", "admin"]
    },

    provider: {
      type: String,
      default: "local"
    },

    googleId: String,
    linkedinId: String,

    /* ================= ATTENDEE PROFILE (website survey + iOS app) ================= */
    linkedinUrl:  { type: String, default: "" },
    fieldOfWork:  { type: String, default: "" },
    jobTitle:     { type: String, default: "" },
    organization: { type: String, default: "" },
    // Staff-set logo for this person only (Admin → People); "" = their company's default (models/Company.js).
    companyLogoUrl: { type: String, default: "" },
    country:      { type: String, default: "" },
    topics:       { type: [String], default: [] },
    // Kept out of the app's attendee list. Only staff decide that now (Admin › App users;
    // people could hide themselves until Oct 18 2026), so it goes with directoryHiddenByStaff.
    directoryHidden: { type: Boolean, default: false },
    directoryHiddenByStaff: { type: Boolean, default: false }, // staff hid this person (services/directoryHide.js)
    hideFromLeaderboard: { type: Boolean, default: false }, // opt out of the points leaderboard (still earns points)
    // Staff switches for VIPs who won't reply (services/contactSwitches.js). Staff,
    // accepted connections and people they wrote to can still message them.
    messagesOff:  { type: Boolean, default: false },      // no new 1:1 messages from others
    requestsOff:  { type: Boolean, default: false },      // no new connection requests (badge scan still works)
    // Person types set by staff (services/teamRoles.js): attendee speaker exhibitor staff vendor volunteer.
    // Effective types = these ∪ automatic ones (role, passes) − typesOff; they pick the app rights
    // column(s) in services/appRights.js. typesOff is the only way to switch an automatic type off.
    // "vip" is still accepted so documents from before the VIP flag validate (services/vipFlag.js moves it).
    types:        { type: [{ type: String, enum: STORED_TYPE_VALUES }], default: [] },
    typesOff:     { type: [{ type: String, enum: STORED_TYPE_VALUES }], default: [] },
    // VIP yes / no set by staff (Admin → People). Unset = from their passes (Attendee.vip). Not a type:
    // it gives no app rights of its own; the apps show the VIP badge (kind "vip").
    vip:          { type: Boolean },
    // "RSVP Email Sent" marked by staff (Admin → People) for an email sent outside the admin panel:
    // true / false, unset = from our send records (services/people.js). Staff-only: never in /auth/me.
    rsvpEmailMark:   { type: Boolean, select: false },
    rsvpEmailMarkBy: { type: String, select: false },
    rsvpEmailMarkAt: { type: Date, select: false },
    banned:       { type: Boolean, default: false },      // set from the admin console
    bannedReason: { type: String, default: "" },
    // Hidden from the app (shadow mode, services/appHide.js, Oct 21 2026): staff hid them in Admin › People. They see
    // the app as usual; nobody else sees them or anything they do. Unset = not hidden. Staff-only: never in /auth/me.
    appHidden:    { type: hideSchema, default: undefined, select: false },
    lastActiveAt: { type: Date },
    appOnboarded: { type: Boolean, default: false },      // finished the app's profile steps once
    // Everything else the app's profile collects (editable from the admin panel too).
    tagline:      { type: String, default: "" },          // short line under the name
    salutation:   { type: String, default: "" },
    gender:       { type: String, default: "" },
    jobLevel:     { type: String, default: "" },
    objectives:   { type: [String], default: [] },        // what they want from TTFC
    availabilitySlots: { type: [String], default: [] },   // when they're free to meet
    meetingSpot:  { type: String, default: "" },          // the default place for every block
    // Where they'll be per block (Oct 21 2026): { "d1-12": "Expo floor", … }, only blocks in availabilitySlots,
    // cleaned by services/availability.js. A block without an entry uses meetingSpot.
    availabilitySpots: { type: mongoose.Schema.Types.Mixed, default: undefined },
    // Free to meet at the other events (Dec 10 2026, services/availability.js): { [eventKey]: { slots: ["d1-08", …],
    // spots: { "d1-08": place }, spot: "" } }, block ids generated by the server from the event's meeting settings
    // (GET / PUT /api/social/meetings/availability). The three fields above stay the 2026 main event's.
    eventAvailability: { type: mongoose.Schema.Types.Mixed, default: undefined },
    // Contact card (services/contactCard.js): the ways people can reach them, ≤ 12, in their order.
    // `account: true` = the sign-in email (value never stored, read from `email`). Shared per
    // connection (SocialConnection fromShare / toShare). Unset contactCardSavedAt = never saved:
    // the card is then worked out from email + linkedinUrl.
    contactItems: { type: [{ _id: false, id: String, kind: { type: String, enum: CONTACT_KINDS }, label: String,
                             value: String, shareByDefault: Boolean, account: Boolean }], default: [] },
    contactCardSavedAt: { type: Date },
    // What people who scan their connect QR get (item ids, set from the QR sheet). Unset = their
    // share-by-default items. Copied onto the connection at scan time if they hadn't picked for it.
    contactQrShare: { type: [String], default: undefined },
    // Dec 10 2026 (the owner: "Scan-to-connect still accepts any person's ID"): part of what their connect code is
    // signed with (services/connectCode.js). POST /api/social/connect-code/rotate adds one: older codes stop working.
    connectCodeVersion: { type: Number, default: 0 },
    // When they last opened each tab's activity (likes, comments, mentions, replies).
    activitySeen: { feed: { type: Date }, discussions: { type: Date } },
    // Which pushes and emails they want (Oct 22 2026, services/notifyPrefs.js). Unset = on: only false turns one off.
    notifyPrefs: {
      messages: Boolean, comments: Boolean, mentions: Boolean, likes: Boolean,
      groups: Boolean, connections: Boolean, announcements: Boolean, digestEmail: Boolean,
      meetings: Boolean, meetingEmails: Boolean,   // Dec 10 2026 (services/meetings.js)
    },
    avatarData:   { type: String, default: "", select: false }, // data:image/jpeg;base64,… (≤150 KB)
    avatarVersion: { type: Number, default: 0 },           // bumps on change; 0 = no photo
    // Consent recorded by the apps (server-stamped): 18+ self-confirmation and
    // the version of the app Terms / Privacy Policy they accepted.
    ageConfirmedAt:  { type: Date },
    termsAcceptedAt: { type: Date },
    termsVersion:    { type: String, default: "" },
    // Apple push tokens for this person's phones (newest last, max 5).
    apnsTokens:   { type: [{ token: String, env: String, updatedAt: Date }], default: [], select: false },
    // Android (FCM) registration tokens, same rules (newest last, max 5).
    fcmTokens:    { type: [{ token: String, updatedAt: Date }], default: [], select: false },
    // Web Push subscriptions of the web app (services/webPush.js), same rules (newest last, max 5;
    // an endpoint belongs to one account only).
    webPushSubs:  { type: [{ _id: false, endpoint: String, p256dh: String, auth: String, ua: String, updatedAt: Date }],
                    default: [], select: false },

    tickets: [ticketSchema],

    /* ================= PASSWORD RESET ================= */

    resetPasswordToken: String,

    resetPasswordExpires: Date
  },
  {
    timestamps: true
  }
);

userSchema.index({ "appHidden.at": 1 }, { sparse: true });   // the hidden set (services/appHide.js)
userSchema.index({ "webPushSubs.endpoint": 1 }, { sparse: true });   // one owner per endpoint, web push fan-out
userSchema.index({ "tickets.ticketId": 1 });   // a ticket's holder: the door scan, ticket sign-in, the check-in desk (not unique: old data)
// Accounts with a collected ticket (services/checkinAttendance.js: passes collected to date, every Counts refresh):
// only those are in the index, so the read never goes through every account.
userSchema.index({ "tickets.checkedIn": 1 }, { partialFilterExpression: { "tickets.checkedIn": true } });

const User = mongoose.model("User", userSchema);

export default User;