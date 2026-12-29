import express from "express";
import { eventClause, ticketEventKey, DEFAULT_EVENT_KEY } from "../services/attendeeVisibility.js";
import mongoose from "mongoose";
import User from "../models/User.js";
import Attendee from "../models/Attendee.js";
import { requireAdmin, requireManagement, requirePanel, requireMe, isManagement, isSuperAdmin, isVolunteerPanel } from "../middleware/adminAuth.js";
import { BRAND_ROLE, BRAND_LABELS, cleanBrand } from "../services/brandAccess.js";
import { staffDirectoryHide } from "../services/directoryHide.js";
import {
  SocialPost, SocialComment, SocialConnection, SocialMessage, SessionRegistration, SessionQuestion,
} from "../models/Social.js";
import { Discussion, DiscussionReply, CommunityGroup, GroupMessage } from "../models/Community.js";
import { AppEvent, AppContent, AdminAudit, Report } from "../models/Admin.js";
import { CONTENT_KEYS, CONTENT_LABELS, cleanContent, contentError, summarize, commentCountDelta } from "../services/adminHelpers.js";
import { SWAG_LABELS } from "../services/swagRules.js";
import { contentAccess, contentEditRefusal } from "../services/staffPowers.js";
import { forgetSwitches } from "../services/liveSwitches.js";
import { pwaStats, clampDays } from "../services/pwaStats.js";
import { deleteAccount } from "../services/accountDeletion.js";
import { pushToUsers, pushToEveryone } from "../services/push.js";
import { trimBody, threadKey } from "../services/socialHelpers.js";
import { spotsOf, spotsPatch } from "../services/availability.js";
import { cleanRole, typeInfo, PERSON_TYPES } from "../services/teamRoles.js";
import {
  DEFAULT_MATRIX, RIGHTS, RIGHT_LABELS, INBOUND_RIGHTS, ADMIN_POWERS, mergeMatrix, cleanMatrix, matrixChanges,
  consoleTypes, typesEdit, typeCandidates, vipEdit,
} from "../services/appRights.js";
import { rightsContext, matrixInfo, loadMatrix, saveMatrix, loadFlags, clearPassIndex } from "../services/rightsStore.js";
import { loadExhibitors } from "../services/exhibitorCache.js";
import { deskGuestChanged } from "../services/checkinDeskLog.js";
import { isRetiredContentKey, killSwitchGone, KILL_SWITCH_REMOVED, KILL_SWITCH_REMOVED_CODE } from "../services/siteStatus.js";
import bcrypt from "bcryptjs";
import TicketInventory from "../models/TicketInventory.js";
import Promo from "../models/Promo.js";
import { collectTickets, duplicateKeys, filterByCode, matchRows, salesSummary, recountSold } from "../services/staffTickets.js";
import { codesForTickets, discountMap } from "../services/promoCodes.js";
import { DETAIL_COLUMNS, cleanStaffEdit, mergeStaffEdit } from "../services/attendeeDetails.js";
import { stripeRows, stripeSummary } from "../services/stripeSales.js";
import { planProfileRequests, countReasons, profileLink, profileLinksReady, requestStamp, sendSequentially } from "../services/profileRequest.js";
import { buildProfileRequestEmail } from "../services/profileEmail.js";
import { sendProfileRequestEmail } from "../services/emailService.js";
import { firstNameFor } from "../services/ticketInfo.js";
import Stripe from "stripe";
import crypto from "crypto";
import { validateComplimentary, COMP_PROMO } from "../services/complimentary.js";
import { resolveEventPassType } from "../services/eventPassType.js";
import AppNotification from "../models/AppNotification.js";
import { validateNotify, recipientFilter, recipientDTO, groupHistory, repeatNotifyFilter, MAX_RECIPIENTS } from "../services/notifyHelpers.js";
import Brochure from "../models/Brochure.js";
import { downloadsFilter, downloadRow, downloadsCsv, botReason } from "../services/brochureDownloads.js";
import PavilionApplication from "../models/PavilionApplication.js";
import PavilionDeposit from "../models/PavilionDeposit.js";
import {
  STATUSES, applicationsFilter, applicationRow, applicationDetail, depositRow, cleanPatch, applicationsCsv,
} from "../services/pavilionApplications.js";
import { linkDeposits, syncDepositsFromStripe } from "../services/pavilionDeposits.js";
import FormSubmission from "../models/FormSubmission.js";
import {
  FORM_KEYS, STATUSES as FORM_STATUSES, submissionsFilter, submissionRow, submissionDetail, cleanSubmissionPatch,
  submissionsCsv, planImport, importKey,
} from "../services/formSubmissions.js";
import Rsvp from "../models/Rsvp.js";
import { rsvpsFilter, rsvpListPayload, rsvpDetail, rsvpsCsv, rsvpTicketId, LIVE_RSVPS } from "../services/rsvp.js";
import { resolveRsvpDuplicate } from "../services/rsvpHandler.js";
import {
  SPEAKER_TYPE, syncSpeakerPasses, speakerPassRow, speakerPassCounts,
  readyToSend, SAMPLE_SPEAKER, manualSpeakerPassDoc, validateSpeakerEmails, passRecipients,
} from "../services/speakerPasses.js";
import { DEFAULT_COPY } from "../services/speakerPassEmail.js";
import { validateRunOfShow, validateContact } from "../services/runOfShow.js";
import { sendSessionInvites } from "../services/speakerInvites.js";
import {
  passEmailFor as speakerPassEmailFor, ownCopy, cleanPassLabel, passEmailDefaults, SAMPLE_RUN_OF_SHOW,
} from "../services/passEmail.js";
import { PLACEHOLDERS, SECTIONS, cleanFields, changedFields, compact, fieldsFor, mergeCopy, sameAsDefault } from "../services/passEmailCopy.js";
import { loadTemplate, saveTemplate } from "../services/emailTemplates.js";
import { loadWebsite, applyWebsite, planWebsiteLinks, nudgeCopy, NUDGE_COPY } from "../services/speakerWebsite.js";
import { sendSpeakerPassEmail } from "../services/emailService.js";
import { CAMPAIGNS } from "../services/engagement.js";
import { noteTrackedSend, passEmailPixel } from "../services/engagementStore.js";
import { runSearch } from "../services/adminSearch.js";
import { makeSearchSources } from "../services/adminSearchSources.js";
import { makeLimiter } from "../services/ticketAccess.js";
import { directory as peopleDirectory, mediaOfPasses } from "./people.js";
import { autoLinkEmail } from "../services/passAutoLink.js";
import { HIDE_SELECT, hiddenState, oids, personHide } from "../services/appHide.js";
import ScheduledBroadcast from "../models/ScheduledBroadcast.js";
import {
  QUIET_HOURS, validateScheduled, scheduledDTO, batchIdOf as scheduledBatchId, auditLine as scheduledAuditLine,
} from "../services/scheduledBroadcastRules.js";
import { estimates as scheduledEstimates, claimOne as claimScheduled, deliver as deliverScheduled } from "../services/scheduledBroadcasts.js";

/* =========================================================
   /api/console — the TTFC admin console (staff only).
   Everything here is restricted to role "admin". Viewing a
   person's private messages and every change is written to the
   audit log, which the console also shows.
   The volunteer panel (Oct 23 2026, middleware/adminAuth.js
   requirePanel): volunteer accounts signed in with their
   password reach GET /me and the search (people only, below)
   here; everything after router.use(requireAdmin) answers them
   403 volunteer_forbidden.
========================================================= */

const router = express.Router();

/* Who am I, and what may I see? (The panel hides sales/money for non-management staff; a volunteer sees People only.) */
router.get("/me", requireMe, (req, res) => {
  // A sister site's editor (services/brandAccess.js): the panel shows them that site's pages and nothing else.
  if (req.panelRole === "brand") {
    return res.json({ id: String(req.user._id), name: req.user.name, email: req.user.email,
                      staffRole: "brand", isManagement: false, panelRole: "brand", brand: req.brand });
  }
  if (isVolunteerPanel(req)) {
    return res.json({ id: String(req.user._id), name: req.user.name, email: req.user.email,
                      staffRole: "volunteer", isManagement: false, panelRole: "volunteer" });
  }
  res.json({ id: String(req.user._id), name: req.user.name, email: req.user.email,
             staffRole: isManagement(req.user) ? "management" : "staff", isManagement: isManagement(req.user),
             isSuperAdmin: isSuperAdmin(req.user) });
});

/* ---------- Global search (the panel's top bar and ⌘K / Ctrl-K) ----------
   GET /search?q=  or  POST /search { q }  (the panel posts, so search terms stay out of URLs and logs)
   → { query: { text, exact: "" | "email" | "ticket" }, tooShort, minChars, groups: [{ key, label, items: [{ type, id,
       title, subtitle, link, badges?, exact?, meta? }], total, more, seeAll? }], failed: [{ key, label, reason }], tookMs }
   Same rights as the pages: every staff member sees what their pages show; Staff accounts and amounts paid only
   management. Volunteers (the volunteer panel, requirePanel) get the People group only, in the volunteer's safe form:
   no email in the subtitle, no staff-only badge, and an exact email or ticket ID finds the person without the answer
   repeating it (query.text "", no "See all" link; services/adminSearch.js). At most 5 per group. 120 searches a minute per staff member;
   each source has 5 s (services/adminSearch.js), and a failed one only leaves its own groups out. Never logged
   with the terms. Matching and groups: services/adminSearch.js; what's read: services/adminSearchSources.js. */
const searchSources = makeSearchSources({ directory: () => peopleDirectory() });
const searchLimiter = makeLimiter({ max: 120, windowMs: 60 * 1000 });
async function globalSearch(req, res) {
  if (!searchLimiter.hit(String(req.user._id))) {
    return res.status(429).json({ error: "That's a lot of searches. Wait a few seconds and try again.", code: "rate_limited" });
  }
  const q = req.method === "POST" ? req.body?.q : req.query.q;
  const management = isManagement(req.user);
  const viewer = isVolunteerPanel(req) ? { volunteer: true } : { management, isManagement };
  try {
    const out = await runSearch({ q, viewer, sources: searchSources });
    res.set("Cache-Control", "no-store");
    res.json(out);
  } catch (err) {
    console.error(`ADMIN SEARCH ERROR (${err?.name || "Error"})`);
    res.status(500).json({ error: "Search isn't working right now. Try again." });
  }
}
router.get("/search", requirePanel, globalSearch);
router.post("/search", requirePanel, globalSearch);

// Everything below: staff and management only (a volunteer's token gets 403 volunteer_forbidden).
router.use(requireAdmin);

const isId = (s) => mongoose.isValidObjectId(String(s || ""));
const rx = (q) => new RegExp(String(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");

async function audit(req, action, targetType = "", targetId = "", detail = "") {
  await AdminAudit.create({ adminId: req.user._id, adminName: req.user.name, action, targetType,
                            targetId: String(targetId), detail: String(detail).slice(0, 500) }).catch(() => {});
}

/* ---------- Overview ---------- */
/* ?eventKey= (Nov 23 2026): accounts, passes and app activity for that event only (passes carrying it; rows from
   before the event spine count as the 2026 main event). The app's social counts (posts, chats, groups, discussions)
   aren't tied to an event; with another event chosen they're answered as null with `socialScoped: false`. Open
   reports are moderation work, so always the whole app's. Without it, everything as before. */
router.get("/stats", async (req, res) => {
  const day = new Date(Date.now() - 864e5);
  const week = new Date(Date.now() - 7 * 864e5);
  const evKey = typeof req.query.eventKey === "string" ? req.query.eventKey.trim().slice(0, 80) : "";
  const ev = eventClause(evKey);
  const ticketEv = !evKey ? {} : evKey === DEFAULT_EVENT_KEY
    ? { tickets: { $elemMatch: { $or: [{ eventKey: evKey }, { eventKey: null }] } } }
    : { tickets: { $elemMatch: { eventKey: evKey } } };
  const social = (p) => (evKey && evKey !== DEFAULT_EVENT_KEY ? Promise.resolve(null) : p);
  const [users, ticketHolders, guests, posts, messages, groups, discussions, openReports,
         activeToday, activeWeek, eventsToday, topScreens, topTaps] = await Promise.all([
    // With an event: accounts holding a pass for it (the "users" figure is then the same as ticket holders).
    User.countDocuments(evKey ? ticketEv : {}),
    User.countDocuments(evKey ? ticketEv : { "tickets.0": { $exists: true } }),
    // Guest tickets not on the app: real ones only. Passes staff hid (duplicates, tests, replaced passes)
    // and Stripe re-sync copies don't count.
    Attendee.countDocuments({ claimedBy: { $exists: false }, hiddenByStaff: { $ne: true }, syncDuplicate: { $ne: true }, ...ev }),
    social(SocialPost.countDocuments({})),
    social(SocialMessage.countDocuments({})),
    social(CommunityGroup.countDocuments({})),
    social(Discussion.countDocuments({})),
    Report.countDocuments({ status: "open" }),   // moderation work: always the whole app's
    AppEvent.distinct("userId", { at: { $gte: day }, userId: { $ne: null }, ...ev }).then((a) => a.length),
    AppEvent.distinct("userId", { at: { $gte: week }, userId: { $ne: null }, ...ev }).then((a) => a.length),
    AppEvent.countDocuments({ at: { $gte: day }, ...ev }),
    AppEvent.aggregate([{ $match: { name: "screen_view", at: { $gte: week }, ...ev } },
      { $group: { _id: "$screen", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 }]),
    AppEvent.aggregate([{ $match: { name: "tap", at: { $gte: week }, ...ev } },
      { $group: { _id: { s: "$screen", t: "$target" }, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 }]),
  ]);
  res.json({ users, ticketHolders, guests, posts, messages, groups, discussions, openReports,
             activeToday, activeWeek, eventsToday, eventKey: evKey || null, socialScoped: posts !== null,
             topScreens: topScreens.map((x) => ({ key: x._id || "(none)", count: x.n })),
             topTaps: topTaps.map((x) => ({ key: `${x._id.s} › ${x._id.t}`, count: x.n })) });
});

/* ---------- People ----------
   Rows carry `types`: their effective person types (services/teamRoles.js) and `vip` (the VIP switch).
   `?type=speaker` (any of PERSON_TYPES) keeps only people who have that type; `?type=vip` (the old
   VIP type, now the switch) keeps the VIPs. */
const PEOPLE_SELECT = "name email role jobTitle organization topics tickets banned directoryHidden messagesOff requestsOff lastActiveAt createdAt provider types typesOff vip";
const PEOPLE_PAGE = 50;
router.get("/users", async (req, res) => {
  const q = String(req.query.q || "").trim();
  let filter = q ? { $or: [{ name: rx(q) }, { email: rx(q) }, { organization: rx(q) }, { "tickets.ticketId": q.toLowerCase() }] } : {};
  if (req.query.role) filter.role = String(req.query.role);
  if (req.query.banned === "true") filter.banned = true;
  const page = Math.max(0, Number(req.query.page) || 0);
  const type = req.query.type ? String(req.query.type).toLowerCase() : "";
  if (type && type !== "vip" && !PERSON_TYPES.includes(type)) return res.status(400).json({ error: `type must be one of: ${PERSON_TYPES.join(", ")}` });
  const exhibitors = await loadExhibitors();
  const sort = { lastActiveAt: -1, createdAt: -1 };
  let rows;
  let total;
  if (type) {
    // Automatic types (passes, roles) can't all be queried, so narrow, then keep exact matches.
    const cand = type === "vip" ? {} : typeCandidates(type);
    if (Object.keys(cand).length) filter = { $and: [filter, cand] };
    const all = (await User.find(filter).select(PEOPLE_SELECT).sort(sort).limit(5000).lean())
      .filter((u) => { const info = typeInfo(u, exhibitors); return type === "vip" ? info.vip : info.types.includes(type); });
    total = all.length;
    rows = all.slice(page * PEOPLE_PAGE, (page + 1) * PEOPLE_PAGE);
  } else {
    [rows, total] = await Promise.all([
      User.find(filter).select(PEOPLE_SELECT).sort(sort).skip(page * PEOPLE_PAGE).limit(PEOPLE_PAGE).lean(),
      User.countDocuments(filter),
    ]);
  }
  const hidden = await hiddenState();
  res.json({ total, page, users: rows.map((u) => ({
    id: String(u._id), name: u.name, email: u.email, role: u.role, jobTitle: u.jobTitle, organization: u.organization,
    topics: u.topics || [], tickets: (u.tickets || []).length, banned: !!u.banned, provider: u.provider,
    directoryHidden: !!u.directoryHidden, messagesOff: !!u.messagesOff, requestsOff: !!u.requestsOff,
    // Hidden from the app (shadow mode, services/appHide.js): set from their People profile.
    appHidden: hidden.ids.has(String(u._id)),
    types: typeInfo(u, exhibitors).types,
    vip: typeInfo(u, exhibitors).vip,
    lastActiveAt: u.lastActiveAt, createdAt: u.createdAt,
  })) });
});

router.get("/users/:id", async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const u = await User.findById(req.params.id).select(`-password -resetPasswordToken -resetPasswordExpires ${HIDE_SELECT}`).lean();
  if (!u) return res.status(404).json({ error: "Not found" });
  const id = u._id;
  // Hidden from the app: the flag on the account or on a pass they claimed or hold (services/appHide.js).
  const ticketIds = (u.tickets || []).map((t) => t.ticketId).filter(Boolean);
  const hiddenPasses = await Attendee.find({ $or: [{ claimedBy: id }, { ticketId: { $in: ticketIds } }], "appHidden.at": { $exists: true } })
    .select(HIDE_SELECT).lean();
  const hide = personHide({ user: u, attendees: hiddenPasses });
  delete u.appHidden;
  const [events, posts, comments, connections, msgCount, regs, groups, discussions, reportsAbout, reportsBy] = await Promise.all([
    AppEvent.find({ userId: id }).sort({ at: -1 }).limit(500).lean(),
    SocialPost.find({ authorId: id }).sort({ createdAt: -1 }).limit(50).lean(),
    SocialComment.find({ authorId: id }).sort({ createdAt: -1 }).limit(50).lean(),
    SocialConnection.find({ $or: [{ fromUserId: id }, { toUserId: id }] }).lean(),
    SocialMessage.countDocuments({ $or: [{ fromUserId: id }, { toUserId: id }] }),
    SessionRegistration.find({ userId: id }).lean(),
    CommunityGroup.find({ members: id }).select("name").lean(),
    Discussion.find({ authorId: id }).select("title status createdAt").lean(),
    Report.find({ targetId: String(id) }).lean(),
    Report.find({ reporterId: id }).lean(),
  ]);
  const peerIds = connections.map((c) => (String(c.fromUserId) === String(id) ? c.toUserId : c.fromUserId));
  const [peers, ctx] = await Promise.all([User.find({ _id: { $in: peerIds } }).select("name organization").lean(), rightsContext()]);
  const peerName = Object.fromEntries(peers.map((p) => [String(p._id), `${p.name}${p.organization ? " · " + p.organization : ""}`]));
  res.json({
    // types / typesOff (stored), autoTypes, holdsPass, effectiveTypes and rights: services/appRights.js consoleTypes.
    user: { ...u, id: String(u._id), messagesOff: !!u.messagesOff, requestsOff: !!u.requestsOff, ...consoleTypes(u, ctx),
      availabilitySpots: spotsOf(u),
      appHidden: hide ? { at: hide.at, byName: hide.byName, reason: hide.reason } : null },
    activity: summarize(events),
    events: events.slice(0, 200),
    posts, comments, discussions, groups: groups.map((g) => g.name),
    sessions: regs.map((r) => r.sessionId),
    connections: connections.map((c) => {
      const other = String(c.fromUserId) === String(id) ? c.toUserId : c.fromUserId;
      return { id: String(c._id), with: peerName[String(other)] || String(other), withId: String(other), status: c.status, kind: c.kind, createdAt: c.createdAt };
    }),
    messageCount: msgCount,
    reportsAbout, reportsBy,
  });
});

const EDITABLE = ["name", "email", "jobTitle", "organization", "linkedinUrl", "country", "fieldOfWork", "topics", "role", "banned", "bannedReason", "directoryHidden",
  "tagline", "salutation", "gender", "jobLevel", "objectives", "availabilitySlots", "meetingSpot", "appOnboarded",
  "messagesOff", "requestsOff"];   // contact switches for VIPs (services/contactSwitches.js)
const EDIT_BOOLS = new Set(["banned", "directoryHidden", "appOnboarded", "messagesOff", "requestsOff"]);
const EDIT_LISTS = { topics: 20, objectives: 12, availabilitySlots: 40 };
router.patch("/users/:id", async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const u = await User.findById(req.params.id);
  if (!u) return res.status(404).json({ error: "Not found" });
  const changed = [];
  if (req.body?.role !== undefined && !isManagement(req.user)) return res.status(403).json({ error: "Only management can change staff access" });
  // user (attendee) | admin (staff) | volunteer (app staff sign-in + door check-in, and the People look-up panel)
  if (req.body?.role !== undefined && !cleanRole(req.body.role)) return res.status(400).json({ error: "Role must be user, admin or volunteer" });
  if (req.body?.role !== undefined && String(u._id) === String(req.user._id) && cleanRole(req.body.role) !== "admin") {
    return res.status(400).json({ error: "You can't remove your own staff access" });
  }
  // A staff account's email is its password-reset address: only management may
  // change it (or anyone's email), so staff can't take over each other's accounts.
  if (!isManagement(req.user) && (u.role === "admin" || req.body?.email !== undefined)) {
    return res.status(403).json({ error: "Only management can change staff accounts or email addresses" });
  }
  // Person types (services/appRights.js typesEdit): validated; staff / volunteer types are management only.
  const typed = typesEdit(u, req.body, { management: isManagement(req.user) });
  if (typed.error) return res.status(typed.status).json({ error: typed.error });
  // The VIP switch (services/teamRoles.js isVip): a flag on the account, not a type.
  const vipped = vipEdit(u, req.body, { vipPass: req.body?.vip !== undefined ? (await loadExhibitors()).hasVipPass(u) : false });
  if (vipped.error) return res.status(vipped.status).json({ error: vipped.error });
  for (const k of EDITABLE) {
    if (req.body?.[k] === undefined) continue;
    let v = req.body[k];
    if (EDIT_LISTS[k]) v = Array.isArray(v) ? v.filter((t) => typeof t === "string").map((t) => t.trim().slice(0, 80)).filter(Boolean).slice(0, EDIT_LISTS[k]) : u[k];
    else if (EDIT_BOOLS.has(k)) v = v === true || v === "true";
    else if (k === "name" && !String(v).trim()) continue;
    else if (k === "role") v = cleanRole(v);
    else if (k === "email") v = String(v).trim().toLowerCase().slice(0, 200);
    else v = String(v).slice(0, 300);
    if (JSON.stringify(u[k]) !== JSON.stringify(v)) { u[k] = v; changed.push(k); }
  }
  // staffRole only means something for staff. An unset one counts as management
  // (accounts from before levels existed), so someone newly made staff starts at "staff".
  if (changed.includes("role")) u.staffRole = u.role === "admin" ? "staff" : undefined;
  // Where they'll be per block (services/availability.js): only blocks in availabilitySlots, as in the app.
  const spots = spotsPatch(req.body, u, changed.includes("availabilitySlots") ? u.availabilitySlots : undefined).availabilitySpots;
  if (spots && JSON.stringify(spots) !== JSON.stringify(u.availabilitySpots || {})) { u.availabilitySpots = spots; u.markModified("availabilitySpots"); changed.push("availabilitySpots"); }
  for (const [k, v] of Object.entries(typed.set)) { u[k] = v; changed.push(k); }
  for (const [k, v] of Object.entries(vipped.set)) { u[k] = v; changed.push(k); }
  // The attendee-list switch is staff-only now: record that staff made the call (services/directoryHide.js).
  if (req.body?.directoryHidden !== undefined) {
    const hide = staffDirectoryHide(req.body.directoryHidden);
    if (u.directoryHiddenByStaff !== hide) { u.directoryHiddenByStaff = hide; if (!changed.includes("directoryHidden")) changed.push("directoryHidden"); }
  }
  try { await u.save(); } catch (e) {
    // The email is unique: say so in words (it was a bare server error in the profile editor).
    if (e?.code === 11000 && changed.includes("email")) return res.status(409).json({ error: "Another account already uses that email address.", code: "email_taken" });
    throw e;
  }
  if (changed.length) await audit(req, "edit_user", "user", u._id, [changed.join(", "), typed.note, vipped.note].filter(Boolean).join(" | "));
  res.json({ ok: true, changed });
});

// Deleting an account can't be undone: management only (like Delete person in People).
router.delete("/users/:id", requireManagement, async (req, res) => {
  if (!isId(req.params.id) || String(req.params.id) === String(req.user._id)) return res.status(400).json({ error: "Can't delete this account" });
  const ok = await deleteAccount(req.params.id);
  if (ok) await audit(req, "delete_user", "user", req.params.id);
  res.json({ deleted: ok });
});

router.get("/users/:id/events", async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const before = req.query.before ? new Date(String(req.query.before)) : new Date();
  const events = await AppEvent.find({ userId: req.params.id, at: { $lt: before } }).sort({ at: -1 }).limit(200).lean();
  res.json(events);
});

/* Private messages: listing threads and opening one are audited. */
router.get("/users/:id/threads", async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const id = new mongoose.Types.ObjectId(req.params.id);
  const rows = await SocialMessage.aggregate([
    { $match: { $or: [{ fromUserId: id }, { toUserId: id }] } },
    { $sort: { createdAt: -1 } },
    { $group: { _id: "$threadKey", last: { $first: "$body" }, at: { $first: "$createdAt" }, n: { $sum: 1 } } },
    { $sort: { at: -1 } }, { $limit: 100 },
  ]);
  const otherIds = rows.map((r) => r._id.split(":").find((x) => x !== req.params.id)).filter(isId);
  const others = await User.find({ _id: { $in: otherIds } }).select("name").lean();
  const nm = Object.fromEntries(others.map((o) => [String(o._id), o.name]));
  await audit(req, "list_threads", "user", req.params.id);
  const hidden = await hiddenState();
  res.json(rows.map((r) => {
    const other = r._id.split(":").find((x) => x !== req.params.id);
    return { threadKey: r._id, otherId: other, otherName: nm[other] || "Deleted user", last: r.last, at: r.at, count: r.n,
             otherHidden: hidden.ids.has(other) };
  }));
});

router.get("/threads/:key", async (req, res) => {
  const key = String(req.params.key);
  const [a, b] = key.split(":");
  if (!isId(a) || !isId(b) || threadKey(a, b) !== key) return res.status(400).json({ error: "Bad thread" });
  const [msgs, users] = await Promise.all([
    SocialMessage.find({ threadKey: key }).sort({ createdAt: 1 }).limit(1000).lean(),
    User.find({ _id: { $in: [a, b] } }).select("name").lean(),
  ]);
  const nm = Object.fromEntries(users.map((u) => [String(u._id), u.name]));
  await audit(req, "view_messages", "thread", key, `${nm[a] || a} ↔ ${nm[b] || b}`);
  // fromHidden: the sender is hidden from the app now, so the other person doesn't see it (services/appHide.js).
  const hidden = await hiddenState();
  res.json(msgs.map((m) => ({ id: String(m._id), from: nm[String(m.fromUserId)] || "Deleted user", fromId: String(m.fromUserId),
                              body: m.body, status: m.status, at: m.createdAt, fromHidden: hidden.ids.has(String(m.fromUserId)) })));
});

/* ---------- Activity stream ---------- */
router.get("/events", async (req, res) => {
  // ?eventKey= (Nov 23 2026): that event's activity (rows without one are the 2026 main event's); none = all, as before.
  const filter = { ...eventClause(req.query.eventKey) };
  if (req.query.name) filter.name = String(req.query.name);
  if (req.query.screen) filter.screen = String(req.query.screen);
  const before = req.query.before ? new Date(String(req.query.before)) : new Date();
  filter.at = { $lt: before };
  const events = await AppEvent.find(filter).sort({ at: -1 }).limit(200).lean();
  const ids = [...new Set(events.map((e) => String(e.userId || "")).filter(isId))];
  const users = await User.find({ _id: { $in: ids } }).select("name").lean();
  const nm = Object.fromEntries(users.map((u) => [String(u._id), u.name]));
  res.json(events.map((e) => ({ ...e, userName: e.userId ? nm[String(e.userId)] || "Deleted user" : "Signed out" })));
});

/* ---------- Web app (PWA) installs + launches ----------
   The website's installable app at /app/ posts pwa_* events with platform "web".
   ?days=1…120 (default 30, Toronto days, today included); kept a minute,
   ?refresh=1 skips the copy. Read-only like /stats, so not audited.
   Shape and rules in services/pwaStats.js. */
router.get("/pwa", async (req, res) => {
  res.json(await pwaStats({ AppEvent, User }, { days: clampDays(req.query.days), refresh: req.query.refresh === "1" }));
});

/* ---------- Content moderation ---------- */
const MODELS = {
  post: [SocialPost, "body"], comment: [SocialComment, "body"], message: [SocialMessage, "body"],
  discussion: [Discussion, "title"], reply: [DiscussionReply, "body"], group: [CommunityGroup, "name"],
  groupMessage: [GroupMessage, "body"], question: [SessionQuestion, "body"],
};
/** Who wrote each kind (the person a "Hidden from app" label is about). */
const AUTHOR = { post: "authorId", comment: "authorId", message: "fromUserId", discussion: "authorId", reply: "authorId", group: "ownerId", groupMessage: "authorId", question: "authorId" };

/* `authorHidden`: written by someone hidden from the app, so nobody else in the app sees it (services/appHide.js).
   `?hidden=1`: only those. */
/* A comment held, hidden, approved or deleted here: its post's count of approved comments follows (it didn't, so the
   apps kept showing "3 comments" over two). Never below zero. */
async function moveCommentCount(postId, delta) {
  if (!postId || !delta) return;
  await SocialPost.updateOne({ _id: postId, ...(delta < 0 ? { commentCount: { $gt: 0 } } : {}) }, { $inc: { commentCount: delta } });
}

router.get("/content/:type", async (req, res) => {
  const m = MODELS[req.params.type]; if (!m || req.params.type === "message") return res.status(404).json({ error: "Unknown type" });
  const filter = req.query.status ? { status: String(req.query.status) } : {};
  if (req.query.q) filter[m[1]] = rx(req.query.q);
  const hidden = await hiddenState();
  const author = AUTHOR[req.params.type];
  if (req.query.hidden === "1") filter[author] = { $in: oids(hidden.ids) };
  const rows = await m[0].find(filter).sort({ createdAt: -1 }).limit(200).lean();
  res.json(rows.map((r) => ({ ...r, id: String(r._id), authorHidden: hidden.ids.has(String(r[author])) })));
});

router.patch("/content/:type/:id", async (req, res) => {
  const m = MODELS[req.params.type]; if (!m || !isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const status = String(req.body?.status || "");
  const allowed = ["approved", "held", "hidden", "pending"];
  if (!allowed.includes(status)) return res.status(400).json({ error: "Bad status" });
  if (req.params.type === "comment") {
    // The comment as it was, in the same write, so the post's count moves only when its approval really changed.
    const was = await SocialComment.findOneAndUpdate({ _id: req.params.id }, { $set: { status } }, { runValidators: false, projection: { status: 1, postId: 1 } }).lean();
    if (was) await moveCommentCount(was.postId, commentCountDelta(was.status, status));
    await audit(req, "set_status", req.params.type, req.params.id, status);
    return res.json({ ok: !!was });
  }
  const r = await m[0].updateOne({ _id: req.params.id }, { $set: { status } }, { runValidators: false });
  await audit(req, "set_status", req.params.type, req.params.id, status);
  res.json({ ok: r.matchedCount === 1 });
});

router.patch("/content/:type/:id/text", async (req, res) => {
  const m = MODELS[req.params.type]; if (!m || !isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const text = trimBody(req.body?.text, 4000);
  if (!text) return res.status(400).json({ error: "text required" });
  await m[0].updateOne({ _id: req.params.id }, { $set: { [m[1]]: text } });
  await audit(req, "edit_text", req.params.type, req.params.id);
  res.json({ ok: true });
});

router.delete("/content/:type/:id", async (req, res) => {
  const m = MODELS[req.params.type]; if (!m || !isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  if (req.params.type === "comment") {
    const was = await SocialComment.findOneAndDelete({ _id: req.params.id }, { projection: { status: 1, postId: 1 } }).lean();
    if (was) await moveCommentCount(was.postId, commentCountDelta(was.status, null));
  } else await m[0].deleteOne({ _id: req.params.id });
  if (req.params.type === "post") await SocialComment.deleteMany({ postId: req.params.id });
  await audit(req, "delete_content", req.params.type, req.params.id);
  res.json({ ok: true });
});

/* ---------- Reports ---------- */
router.get("/reports", async (req, res) => {
  const rows = await Report.find({ status: String(req.query.status || "open") }).sort({ createdAt: -1 }).limit(200).lean();
  const hidden = await hiddenState();
  const out = [];
  for (const r of rows) {
    const m = MODELS[r.targetType];
    let preview = "";
    if (m && isId(r.targetId)) { const doc = await m[0].findById(r.targetId).lean(); preview = doc ? String(doc[m[1]] || "") : "(deleted)"; }
    if (r.targetType === "user" && isId(r.targetId)) { const u = await User.findById(r.targetId).select("name").lean(); preview = u?.name || "(deleted)"; }
    // reporterHidden: sent by someone hidden from the app (no alert went to anyone); targetHidden: about a hidden person.
    out.push({ ...r, id: String(r._id), preview: preview.slice(0, 300),
               reporterHidden: hidden.ids.has(String(r.reporterId)), targetHidden: r.targetType === "user" && hidden.ids.has(String(r.targetId)) });
  }
  res.json(out);
});

router.patch("/reports/:id", async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const status = req.body?.status === "dismissed" ? "dismissed" : "resolved";
  await Report.updateOne({ _id: req.params.id }, { $set: { status, resolvedBy: req.user.name } });
  await audit(req, "resolve_report", "report", req.params.id, status);
  res.json({ ok: true });
});

/* ---------- App texts & switches ----------
   Everyone on the console reads them. `managementOnly`: only management may change it (ticket sales on / off
   and its message, pass upgrades, the guest offer); `locked`: nobody may switch it on (the guest offer:
   promotions are banned). Both are refused here with 403 (services/staffPowers.js), whatever the panel shows. */
router.get("/app-content", async (req, res) => {
  const rows = await AppContent.find({}).lean();
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
  res.json(Object.entries(CONTENT_KEYS).map(([key, def]) => ({
    key, default: def, value: byKey[key] ? byKey[key].value : def,
    updatedBy: byKey[key]?.updatedBy || "", updatedAt: byKey[key]?.updatedAt || null, ...contentAccess(key),
    ...(SWAG_LABELS[key] ? { label: SWAG_LABELS[key] } : {}),
    ...(CONTENT_LABELS[key] || {}),   // { label, description } for the keys the backend labels (review.*)
  })));
});

router.put("/app-content/:key", async (req, res) => {
  // The kill switch's key (services/siteStatus.js): removed Oct 23 2026, never written again, whoever asks.
  if (isRetiredContentKey(req.params.key)) {
    await audit(req, "edit_app_text_refused", "content", String(req.params.key).slice(0, 60), KILL_SWITCH_REMOVED_CODE);
    return res.status(410).json({ error: KILL_SWITCH_REMOVED, code: KILL_SWITCH_REMOVED_CODE });
  }
  const c = cleanContent(req.params.key, req.body?.value);
  if (!c) {
    // A known key whose value can't be saved (e.g. the 2027 journey, services/stayJourney.js) says why.
    const why = contentError(req.params.key, req.body?.value);
    return res.status(400).json(why ? { error: why, code: "invalid_value" } : { error: "Unknown key" });
  }
  const refusal = contentEditRefusal(c[0], c[1], { management: isManagement(req.user) });
  if (refusal) {
    await audit(req, "edit_app_text_refused", "content", c[0], `${refusal.code}: ${String(c[1]).slice(0, 80)}`);
    return res.status(refusal.status).json({ error: refusal.error, code: refusal.code });
  }
  await AppContent.updateOne({ key: c[0] }, { $set: { value: c[1], updatedBy: req.user.name } }, { upsert: true });
  forgetSwitches();   // polls, Q&A and pass upgrades follow at once on this server
  await audit(req, "edit_app_text", "content", c[0], String(c[1]).slice(0, 120));
  res.json({ ok: true });
});

/* ---------- App rights: what each person type may do in the app ----------
   One matrix (services/appRights.js, stored by services/rightsStore.js).
   Everyone on the console can read it; only management can change it.
   PUT { matrix: { type: { right: bool } } } (left-out cells keep their
   defaults) or { reset: true }. Changes are audited with a diff. */
async function appRightsPayload(req) {
  const [{ matrix, updatedBy, updatedAt }, flags] = await Promise.all([matrixInfo(), loadFlags()]);
  return {
    matrix, defaults: mergeMatrix(DEFAULT_MATRIX), types: PERSON_TYPES, rights: RIGHTS, labels: RIGHT_LABELS,
    inbound: INBOUND_RIGHTS, adminPowers: ADMIN_POWERS, flags, updatedBy, updatedAt, canEdit: isManagement(req.user),
  };
}

router.get("/app-rights", async (req, res) => {
  res.json(await appRightsPayload(req));
});

router.put("/app-rights", requireManagement, async (req, res) => {
  const reset = req.body?.reset === true;
  const c = cleanMatrix(reset ? DEFAULT_MATRIX : req.body?.matrix);
  if (c.error) return res.status(400).json({ error: c.error });
  const changes = matrixChanges(await loadMatrix(), c.matrix);
  if (changes.length) {
    await saveMatrix(c.matrix, req.user.name);
    await audit(req, reset ? "app_rights_reset" : "app_rights", "app-rights", "matrix",
      `${changes.length} change${changes.length === 1 ? "" : "s"}: ${changes.join("; ")}`);
  }
  res.json({ ...(await appRightsPayload(req)), changed: changes });
});

/* ---------- Broadcast: an official post everyone sees + a notification ----------
   Management only since Oct 19 2026 (a push to every phone); staff keep personal notifications (/notify). */
router.post("/broadcast", requireManagement, async (req, res) => {
  const body = trimBody(req.body?.body, 4000);
  if (!body) return res.status(400).json({ error: "body required" });
  const post = await SocialPost.create({
    authorId: req.user._id, authorName: "The Tech Festival Canada", authorTitle: "Organizers", authorOrg: "AtlasLink Markets",
    kind: "announcement", body, status: "approved",
  });
  if (req.body?.banner === true) {
    await AppContent.updateOne({ key: "home.announcement" }, { $set: { value: body.slice(0, 280), updatedBy: req.user.name } }, { upsert: true });
  }
  await audit(req, "broadcast", "post", post._id, body.slice(0, 120));
  // Phones with push get it straight away; the rest see it on their next check-in.
  pushToEveryone({ title: "TTFC update", body, link: "ttfc://tab/feed", kind: "announcement", id: String(post._id) });
  res.status(201).json({ ok: true, id: String(post._id) });
});

/* ---------- Scheduled broadcasts (Oct 27 2026): management only ----------
   A feed post, the Home banner and / or a notification to everyone on the app (or those who checked in, or those on
   an older app version than "App updates" says is the newest: audience "outdated"), sent once
   at sendAt by the minute job (services/scheduledBroadcasts.js; rules services/scheduledBroadcastRules.js).
   GET /broadcasts/scheduled → { items: [item] (newest sendAt first, every status), quietHours: { from, to, tz } }
   POST /broadcasts/scheduled { sendAt, title, body, linkUrl, feedPost, banner, notify, audience } → 201 item
   PATCH /broadcasts/scheduled/:id { any of those } → item (only while scheduled: 409 otherwise)
   POST /broadcasts/scheduled/:id/cancel → item (only while scheduled: 409 otherwise)
   POST /broadcasts/scheduled/:id/send-now → item after sending (status sent, or failed with error); quiet hours and
     the 2 minutes don't apply, but it must be scheduled (409 otherwise)
   400 { error, field } when something can't be saved (field: sendAt | title | body | linkUrl | channels | audience).
   Never deleted. */
const NOT_SCHEDULED = "This message isn't scheduled any more (it was sent, cancelled or missed), so it can't be changed.";
const notScheduled = (res, item) => res.status(409).json({ error: NOT_SCHEDULED, code: "not_scheduled", status: item.status });

async function scheduledItems(rows) {
  const want = rows.filter((r) => r.status === "scheduled" && r.notify).map((r) => r.audience || "app");
  const est = want.length ? await scheduledEstimates(want, { directory: peopleDirectory }) : {};
  return rows.map((r) => scheduledDTO(r, { estimate: est[r.audience || "app"] }));
}

router.get("/broadcasts/scheduled", requireManagement, async (req, res) => {
  const rows = await ScheduledBroadcast.find({}).sort({ sendAt: -1, _id: -1 }).limit(200).lean();
  res.set("Cache-Control", "no-store");
  res.json({ items: await scheduledItems(rows), quietHours: QUIET_HOURS });
});

router.post("/broadcasts/scheduled", requireManagement, async (req, res) => {
  const v = validateScheduled(req.body);
  if (v.error) return res.status(400).json({ error: v.error, field: v.field });
  const _id = new mongoose.Types.ObjectId();
  const doc = await ScheduledBroadcast.create({
    _id, ...v.value, status: "scheduled", batchId: scheduledBatchId(_id), createdBy: req.user._id, createdByName: req.user.name || "",
  });
  await audit(req, "scheduled_broadcast_create", "scheduled_broadcast", _id, scheduledAuditLine(v.value));
  res.status(201).json((await scheduledItems([doc.toObject()]))[0]);
});

router.patch("/broadcasts/scheduled/:id", requireManagement, async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const existing = await ScheduledBroadcast.findById(req.params.id).lean();
  if (!existing) return res.status(404).json({ error: "Not found" });
  if (existing.status !== "scheduled") return notScheduled(res, existing);
  const v = validateScheduled(req.body, { existing });
  if (v.error) return res.status(400).json({ error: v.error, field: v.field });
  const doc = await ScheduledBroadcast.findOneAndUpdate({ _id: existing._id, status: "scheduled" },
    { $set: { ...v.value, updatedByName: req.user.name || "" } }, { returnDocument: "after" }).lean();
  if (!doc) return notScheduled(res, (await ScheduledBroadcast.findById(existing._id).select("status").lean()) || existing);
  await audit(req, "scheduled_broadcast_edit", "scheduled_broadcast", doc._id, scheduledAuditLine(doc));
  res.json((await scheduledItems([doc]))[0]);
});

router.post("/broadcasts/scheduled/:id/cancel", requireManagement, async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const doc = await ScheduledBroadcast.findOneAndUpdate({ _id: req.params.id, status: "scheduled" },
    { $set: { status: "cancelled", updatedByName: req.user.name || "" } }, { returnDocument: "after" }).lean();
  if (!doc) {
    const now = await ScheduledBroadcast.findById(req.params.id).select("status").lean();
    return now ? notScheduled(res, now) : res.status(404).json({ error: "Not found" });
  }
  await audit(req, "scheduled_broadcast_cancel", "scheduled_broadcast", doc._id, scheduledAuditLine(doc));
  res.json((await scheduledItems([doc]))[0]);
});

router.post("/broadcasts/scheduled/:id/send-now", requireManagement, async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Not found" });
  const existing = await ScheduledBroadcast.findById(req.params.id).lean();
  if (!existing) return res.status(404).json({ error: "Not found" });
  if (existing.status !== "scheduled") return notScheduled(res, existing);
  // Taken like the job takes it (scheduled → sending, atomically): if the job got there first, 409.
  const claimed = await claimScheduled(existing._id);
  if (!claimed) return notScheduled(res, (await ScheduledBroadcast.findById(existing._id).select("status").lean()) || existing);
  await audit(req, "scheduled_broadcast_send_now", "scheduled_broadcast", claimed._id, scheduledAuditLine(claimed));
  const done = await deliverScheduled(claimed, { actor: req.user, directory: peopleDirectory });
  res.json((await scheduledItems([done]))[0]);
});

/* ---------- Personal notifications: staff → one or a few people on the app ----------
   No push service yet: the apps poll /api/social/notifications, so a person sees
   it in their in-app inbox and as a phone notification the next time the app
   checks in. Only people who have signed into the app can be picked. */
router.get("/notify/recipients", async (req, res) => {
  const ids = String(req.query.ids || "").split(",").filter(Boolean).slice(0, MAX_RECIPIENTS);
  const rows = await User.find(recipientFilter(req.query.q, ids))
    .select("name email organization jobTitle avatarVersion lastActiveAt")
    .sort({ lastActiveAt: -1, name: 1 }).limit(ids.length ? MAX_RECIPIENTS : 25).lean();
  res.json({ recipients: rows.map(recipientDTO) });
});

router.post("/notify", async (req, res) => {
  const v = validateNotify(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  const { userIds, title, body, link } = v.value;
  const eligible = await User.find(recipientFilter("", userIds)).select("_id name").lean();
  if (!eligible.length) return res.status(400).json({ error: "None of those people are on the app yet." });
  // The same message from the same sender a moment ago (a second tap, a retry): those people already have it, and a
  // twin row would stay unread after they read the first one (Oct 23 2026).
  const repeats = await AppNotification.find(repeatNotifyFilter({ sentBy: req.user._id, userIds: eligible.map((u) => u._id), title, body, link }))
    .select("userId batchId").lean();
  const already = new Set(repeats.map((r) => String(r.userId)));
  const fresh = eligible.filter((u) => !already.has(String(u._id)));
  const batchId = fresh.length ? new mongoose.Types.ObjectId().toString() : repeats[0].batchId;
  if (fresh.length) {
    await AppNotification.insertMany(fresh.map((u) => ({
      userId: u._id, title, body, link, kind: "personal", batchId, sentBy: req.user._id, sentByName: req.user.name || "",
    })));
    pushToUsers(fresh.map((u) => u._id), { title, body, link: link || "", kind: "personal", id: batchId });
  }
  const sentIds = new Set(eligible.map((u) => String(u._id)));
  const skipped = userIds.filter((id) => !sentIds.has(id));
  if (fresh.length) {
    const who = fresh.length === 1 ? fresh[0].name : `${fresh.length} people`;
    await audit(req, "notify_person", "user", fresh.map((u) => String(u._id)).join(",").slice(0, 200), `${who}: ${title}`);
  }
  res.status(201).json({ ok: true, sent: eligible.length, skipped, batchId, alreadySent: already.size });
});

router.get("/notify/history", async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const latest = await AppNotification.aggregate([{ $match: { kind: "personal" } },
    { $group: { _id: "$batchId", at: { $max: "$createdAt" } } }, { $sort: { at: -1 } }, { $limit: limit }]);
  const rows = await AppNotification.find({ kind: "personal", batchId: { $in: latest.map((b) => b._id) } })
    .sort({ createdAt: -1 }).lean();
  const users = await User.find({ _id: { $in: [...new Set(rows.map((r) => String(r.userId)))] } }).select("name").lean();
  res.json({ sends: groupHistory(rows, new Map(users.map((u) => [String(u._id), u.name])), limit) });
});

router.get("/audit", async (req, res) => {
  res.json(await AdminAudit.find({}).sort({ at: -1 }).limit(300).lean());
});

/* ---------- Staff accounts ----------
   Staff = role "admin". Passwords are typed by an admin here and stored
   only as bcrypt hashes; they are never kept in code or logs. */
const isEmail = (s) => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(String(s || ""));
export const strongEnough = (pw) => typeof pw === "string" && pw.length >= 8;

router.get("/staff", requireManagement, async (req, res) => {
  const staff = await User.find({ role: { $in: ["admin", "volunteer", BRAND_ROLE] } }).select("name email role brand provider lastActiveAt createdAt password staffRole").lean();
  res.json(staff.map((u) => ({ id: String(u._id), name: u.name, email: u.email, provider: u.provider || "local",
    role: u.role === "volunteer" ? "volunteer" : u.role === BRAND_ROLE ? BRAND_ROLE : "admin",
    // A sister site's editor: which site (they see that site's pages only; services/brandAccess.js).
    ...(u.role === BRAND_ROLE ? { brand: cleanBrand(u.brand), brandLabel: BRAND_LABELS[cleanBrand(u.brand)] || "" } : {}),
    // Volunteers and brand editors have no access level (volunteers only look people up: requirePanel, People only, read only).
    staffRole: u.role === "volunteer" || u.role === BRAND_ROLE ? "" : isManagement({ ...u, role: "admin" }) ? "management" : "staff",
    hasPassword: !!u.password, lastActiveAt: u.lastActiveAt || null, createdAt: u.createdAt, isMe: String(u._id) === String(req.user._id) })));
});

/* Add or promote staff ({ role: "admin" }, the default) or a volunteer ({ role: "volunteer" }:
   the apps' staff sign-in for door check-in, and in this panel People only, read only (the volunteer panel,
   requirePanel); no staffRole). Without a name the account is named after the email's local part: volunteers never
   see that name (services/volunteerSafe.js shows them "No name"). */
router.post("/staff", requireManagement, async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const name = trimBody(req.body?.name, 80);
  const password = req.body?.password;
  // { role: "brand", brand: "onsite" }: a sister site's editor (services/brandAccess.js). Not staff: in this
  // panel they see and edit that site's pages only, and every staff-only API refuses them.
  const brandEditor = String(req.body?.role || "").trim().toLowerCase() === BRAND_ROLE;
  const brand = brandEditor ? cleanBrand(req.body?.brand) : "";
  if (brandEditor && !brand) return res.status(400).json({ error: "Choose which website this editor works on" });
  const role = brandEditor ? BRAND_ROLE : req.body?.role === undefined ? "admin" : cleanRole(req.body.role);
  if (role !== "admin" && role !== "volunteer" && role !== BRAND_ROLE) return res.status(400).json({ error: "Role must be admin, volunteer or brand" });
  const volunteer = role === "volunteer" || brandEditor; // neither is staff: no access level, and you can't make yourself one
  if (!isEmail(email)) return res.status(400).json({ error: "Enter a valid email address" });
  if (password !== undefined && password !== "" && !strongEnough(password)) {
    return res.status(400).json({ error: "Password must be at least 8 characters" });
  }
  let user = await User.findOne({ email });
  const created = !user;
  if (!user) {
    if (!password) return res.status(400).json({ error: brandEditor ? "New editors need a password" : volunteer ? "New volunteers need a password" : "New staff need a password" });
    user = new User({ name: name || email.split("@")[0], email, provider: "local" });
  }
  if (volunteer && String(user._id) === String(req.user._id)) return res.status(400).json({ error: "You can't remove your own staff access" });
  const wasStaff = user.role === "admin";
  user.role = role;
  if (name) user.name = name;
  user.brand = brandEditor ? brand : undefined;
  // A brand editor signs in with their password only, so one that has none yet must be given one.
  if (brandEditor && !user.password && !password) return res.status(400).json({ error: "Editors need a password" });
  if (volunteer) user.staffRole = undefined;
  // New staff default to "staff" (no sales/money) unless management is chosen.
  // Someone who is already staff keeps their level here (adding them again is how a password is reset):
  // management ↔ staff is PATCH /staff/:id, which never lets you demote yourself.
  else if (created || !wasStaff) user.staffRole = req.body?.staffRole === "management" ? "management" : "staff"; // unset would mean management
  if (password) user.password = await bcrypt.hash(password, 10);
  await user.save();
  const action = brandEditor ? (created ? "brand_editor_add" : "brand_editor_set") : volunteer ? (created ? "volunteer_add" : "volunteer_set") : (created ? "staff_add" : "staff_promote");
  await audit(req, action, "user", user._id, brandEditor ? `${email} (${brand})` : email);
  res.status(created ? 201 : 200).json({ id: String(user._id), email, name: user.name, role, created, staffRole: volunteer ? "" : (user.staffRole || "management"), ...(brandEditor ? { brand } : {}) });
});

router.delete("/staff/:id", requireManagement, async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: "Bad id" });
  if (String(req.params.id) === String(req.user._id)) return res.status(400).json({ error: "You can't remove your own staff access" });
  const user = await User.findByIdAndUpdate(req.params.id, { $set: { role: "user" }, $unset: { brand: 1 } }, { new: true });
  if (!user) return res.status(404).json({ error: "Not found" });
  await audit(req, "staff_remove", "user", user._id, user.email);
  res.json({ ok: true });
});

/* Management ↔ staff. You can't demote yourself (so there's always someone in charge). */
router.patch("/staff/:id", requireManagement, async (req, res) => {
  const role = req.body?.staffRole;
  if (role !== "management" && role !== "staff") return res.status(400).json({ error: "staffRole must be management or staff" });
  if (!isId(req.params.id)) return res.status(400).json({ error: "Bad id" });
  if (String(req.params.id) === String(req.user._id) && role === "staff") return res.status(400).json({ error: "You can't remove your own management access" });
  const user = await User.findOneAndUpdate({ _id: req.params.id, role: "admin" }, { $set: { staffRole: role } }, { new: true });
  if (!user) return res.status(404).json({ error: "Not a staff member" });
  await audit(req, "staff_role", "user", user._id, `${user.email} → ${role}`);
  res.json({ id: String(user._id), staffRole: role });
});

/* Change your own password (also lets Google sign-in staff set one). */
router.post("/me/password", async (req, res) => {
  const { current, next } = req.body || {};
  if (!strongEnough(next)) return res.status(400).json({ error: "New password must be at least 8 characters" });
  const me = await User.findById(req.user._id);
  if (me.password && !(await bcrypt.compare(String(current || ""), me.password))) {
    return res.status(403).json({ error: "Current password is wrong" });
  }
  me.password = await bcrypt.hash(next, 10);
  await me.save();
  await audit(req, "password_change", "user", me._id);
  res.json({ ok: true });
});

/* ---------- Kill switch: removed (Oct 23 2026, services/siteStatus.js) ----------
   It took the website and the apps offline; nobody can switch it on any more, management included.
   Any method → 410 { error, code: "kill_switch_removed" } (an admin panel open from before gets a clear answer). */
router.all("/kill-switch", killSwitchGone);

/* ---------- Tickets (staff view) ----------
   Hiding a ticket only removes it from staff lists and analytics. The
   owner keeps it: it still shows in their app/website and works at the door. */
async function allTicketRows() {
  const [users, guests, promos] = await Promise.all([
    User.find({ "tickets.0": { $exists: true } }).select("name email tickets").lean(),
    Attendee.find({}).select("name email eventKey ticketId ticketType purchaseDate checkedIn hiddenByStaff promoCode stripeSessionId details").lean(),
    Promo.find({}).select("code discount").lean(),
  ]);
  // `code` on each row: the coupon code it was bought with, or "No code" / what a staff-made pass is (services/promoCodes.js).
  return collectTickets(users, guests, { discounts: discountMap(promos) });
}

router.get("/tickets", async (req, res) => {
  const show = String(req.query.show || "visible");
  let rows = await allTicketRows();
  // ?eventKey= (Nov 23 2026): that event's tickets only (the panel's chosen event).
  const ek = String(req.query.eventKey || "").trim();
  if (ek) rows = rows.filter((r) => r.eventKey === ek);
  const dupes = new Set(duplicateKeys(rows));
  rows = rows.map((r) => ({ ...r, duplicate: dupes.has(r.key) }));
  if (show === "visible") rows = rows.filter((r) => !r.hidden);
  else if (show === "hidden") rows = rows.filter((r) => r.hidden);
  else if (show === "duplicates") rows = rows.filter((r) => r.duplicate);
  rows = matchRows(rows, req.query.q || "");
  // ?promo=ANY: bought with a coupon code (staff-made passes' markers never count); ?promo=<code>: that code.
  rows = filterByCode(rows, req.query.promo);
  const page = Math.max(0, Number(req.query.page) || 0), size = 100;
  res.json({ total: rows.length, duplicates: dupes.size, rows: rows.slice(page * size, page * size + size) });
});

// Spreadsheet of every visible ticket with what the buyer told us at checkout.
// Management only: it holds phone numbers and other personal details.
router.get("/tickets/export", requireManagement, async (req, res) => {
  // ?eventKey= : the panel's chosen event only, like the list above (none = every event, as before).
  const ek = String(req.query.eventKey || "").trim();
  const rows = (await allTicketRows()).filter((r) => !r.hidden && (!ek || r.eventKey === ek));
  const cell = (v) => {
    const s = Array.isArray(v) ? v.join("; ") : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["Ticket ID", "Pass", "Name", "Email", "Purchased", "Checked in", "Code", "Source",
    ...DETAIL_COLUMNS.map(([, label]) => label), "Organisation from email", "Profile link emailed", "Profile completed by attendee"];
  const date = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "");
  const lines = rows.map((r) => [r.ticketId, r.tier, r.name, r.email,
    date(r.purchaseDate), r.checkedIn, r.code.label,
    r.source === "account" ? "Account" : "Guest checkout",
    ...DETAIL_COLUMNS.map(([k]) => r.details?.[k]), r.emailOrg,
    date(r.profileRequestedAt), date(r.profileCompletedAt)].map(cell).join(","));
  await audit(req, "tickets_export", "ticket", "", `${rows.length} rows`);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="ttfc-attendees-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send("\uFEFF" + [head.map(cell).join(","), ...lines].join("\n"));
});

/* ---------- Brochure downloads (website /brochures form) ---------- */
// Newest first, 50 a page. ?q= searches name, email, company, job title, phone, industry.
// Bot sign-ups are hidden unless ?spam=1 (then only those are listed).

// Rows saved before the bot check existed get flagged once per server start.
let spamBackfill = null;
function backfillSpamFlags() {
  spamBackfill ||= (async () => {
    const legacy = await Brochure.find({ spam: { $exists: false } }, { firstName: 1, lastName: 1, company: 1, jobTitle: 1 }).lean();
    const bots = legacy.map((d) => [d._id, botReason(d)]).filter(([, why]) => why);
    for (const [id, why] of bots) await Brochure.updateOne({ _id: id }, { $set: { spam: true, spamReason: why } });
    await Brochure.updateMany({ spam: { $exists: false } }, { $set: { spam: false } });
  })().catch((err) => { spamBackfill = null; console.error("BROCHURE SPAM BACKFILL ERROR:", err?.message || err); });
  return spamBackfill;
}

const spamScope = (req) => (req.query.spam === "1" ? { spam: true } : { spam: { $ne: true } });

router.get("/brochure-downloads", async (req, res) => {
  await backfillSpamFlags();
  // ?eventKey= : one event's brochure downloads (Dec 6 2026, each event has its own brochure).
  const ek = /^[a-z0-9-]{3,80}$/.test(String(req.query.eventKey || "")) ? String(req.query.eventKey) : "";
  const filter = { ...downloadsFilter(req.query.q), ...spamScope(req), ...(ek ? { eventKey: ek } : {}) };
  const page = Math.max(0, Number(req.query.page) || 0), size = 50;
  const [rows, total, all, spam] = await Promise.all([
    Brochure.find(filter).sort({ createdAt: -1 }).skip(page * size).limit(size).lean(),
    Brochure.countDocuments(filter),
    Brochure.countDocuments({ spam: { $ne: true } }),
    Brochure.countDocuments({ spam: true }),
  ]);
  res.json({ total, all, spam, page, size, rows: rows.map(downloadRow) });
});

// Spreadsheet of every download. Management only, like the attendee list: it holds phone numbers.
router.get("/brochure-downloads/export", requireManagement, async (req, res) => {
  await backfillSpamFlags();
  const rows = await Brochure.find({ ...downloadsFilter(req.query.q), ...spamScope(req) }).sort({ createdAt: -1 }).lean();
  await audit(req, "brochure_downloads_export", "brochure", "", `${rows.length} rows`);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="ttfc-brochure-downloads-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(downloadsCsv(rows));
});

/* ---------- India Pavilion applications (website /exhibit/india-pavilion) ----------
   Saved by routes/pavilion.js. Deposits come from the Stripe webhook and from
   the revenue page's Stripe read (which also brings in deposits paid before
   applications were saved); see services/pavilionDeposits.js.
   Newest first, 50 a page. ?q= searches company, contact, email, phone,
   reference, CIN/DPIIT. ?status= new|contacted|accepted|declined.
   Bot applications are hidden unless ?spam=1 (then only those are listed). */

// Read deposits from Stripe, but never hold the list up for more than a few seconds.
async function syncPavilionDeposits(req) {
  if (!process.env.STRIPE_SECRET_KEY) return "STRIPE_SECRET_KEY isn't set on the server, so deposits are only recorded as they're paid";
  const sync = syncDepositsFromStripe(new Stripe(process.env.STRIPE_SECRET_KEY), { force: req.query.refresh === "1" }).then(() => "");
  const slow = new Promise((resolve) => setTimeout(() => resolve("slow"), 8000));
  try {
    const r = await Promise.race([sync, slow]);
    if (r === "slow") sync.catch((err) => console.error("PAVILION STRIPE SYNC ERROR:", err?.message || err));
    return r === "slow" ? "Stripe is slow to answer; deposits will update on the next refresh" : "";
  } catch (err) {
    return `Couldn't read deposits from Stripe: ${err?.message || err}`;
  }
}

const pavilionSpamScope = (req) => (req.query.spam === "1" ? { spam: true } : { spam: { $ne: true } });

router.get("/pavilion-applications", async (req, res) => {
  const stripeError = await syncPavilionDeposits(req);
  await linkDeposits().catch((err) => console.error("PAVILION DEPOSIT LINK ERROR:", err?.message || err));
  const filter = { ...applicationsFilter(req.query.q, req.query.status), ...pavilionSpamScope(req) };
  const page = Math.max(0, Number(req.query.page) || 0), size = 50;
  const [rows, total, all, spam, byStatus, unmatched, deposits] = await Promise.all([
    PavilionApplication.find(filter).sort({ createdAt: -1 }).skip(page * size).limit(size).lean(),
    PavilionApplication.countDocuments(filter),
    PavilionApplication.countDocuments({ spam: { $ne: true } }),
    PavilionApplication.countDocuments({ spam: true }),
    PavilionApplication.aggregate([{ $match: { spam: { $ne: true } } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    PavilionDeposit.find({ applicationId: null }).sort({ paidAt: -1 }).lean(),
    PavilionDeposit.countDocuments(),
  ]);
  const counts = Object.fromEntries(STATUSES.map((st) => [st, 0]));
  for (const g of byStatus) counts[g._id || "new"] = (counts[g._id || "new"] || 0) + g.n;
  res.json({
    total, all, spam, page, size, counts, rows: rows.map(applicationRow),
    unmatchedDeposits: unmatched.map(depositRow), depositsPaid: deposits, stripeError,
  });
});

// Spreadsheet of every application matching the search. Management only: it holds phone numbers and company financials.
router.get("/pavilion-applications/export", requireManagement, async (req, res) => {
  const rows = await PavilionApplication.find({ ...applicationsFilter(req.query.q, req.query.status), ...pavilionSpamScope(req) }).sort({ createdAt: -1 }).lean();
  await audit(req, "pavilion_applications_export", "pavilion", "", `${rows.length} rows`);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="ttfc-india-pavilion-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(applicationsCsv(rows));
});

router.get("/pavilion-applications/:id", async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Application not found" });
  const a = await PavilionApplication.findById(req.params.id).lean();
  if (!a) return res.status(404).json({ error: "Application not found" });
  const deposits = await PavilionDeposit.find({ applicationId: a._id }).sort({ paidAt: -1 }).lean();
  res.json({ application: applicationDetail(a), deposits: deposits.map(depositRow) });
});

// Staff (not only management) move an application along and keep notes. Body { status?, notes? }.
router.patch("/pavilion-applications/:id", async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Application not found" });
  const patch = cleanPatch(req.body);
  if (!patch.ok) return res.status(400).json({ error: patch.error });
  const before = await PavilionApplication.findById(req.params.id, { status: 1, legalName: 1 }).lean();
  if (!before) return res.status(404).json({ error: "Application not found" });
  const set = { ...patch.set, lastEditedBy: req.user.name || req.user.email || "", lastEditedAt: new Date() };
  if (set.status && set.status !== (before.status || "new")) set.statusChangedAt = new Date();
  const a = await PavilionApplication.findByIdAndUpdate(req.params.id, { $set: set }, { new: true }).lean();
  const what = [
    patch.set.status && patch.set.status !== (before.status || "new") ? `status ${before.status || "new"} → ${patch.set.status}` : "",
    patch.set.notes !== undefined ? "notes" : "",
  ].filter(Boolean).join(", ") || "no change";
  await audit(req, "pavilion_application_edit", "pavilion", a._id, `${before.legalName}: ${what}`);
  const deposits = await PavilionDeposit.find({ applicationId: a._id }).sort({ paidAt: -1 }).lean();
  res.json({ application: applicationDetail(a), deposits: deposits.map(depositRow) });
});

/* ---------- Website form submissions (volunteer, speaker, booth, sponsor, partnership, enquiry) ----------
   Saved by routes/forms.js (they went through EmailJS before Oct 2026).
   Newest first, 50 a page. ?form= one form, ?status=, ?q= searches name,
   email, phone, company, job title and message. Bots are hidden unless
   ?spam=1 (then only those are listed). `counts` is per form, without bots. */
const formSpamScope = (req) => (req.query.spam === "1" ? { spam: true } : { spam: { $ne: true } });
// StartupStory's Get featured form (Dec 29 2026) has its own list (/api/console/ss/submissions): never in this one.
const TTFC_FORMS_ONLY = { form: { $ne: "startupstory-feature" } };
const formQuery = (req) => ({ ...TTFC_FORMS_ONLY, ...submissionsFilter(req.query), ...formSpamScope(req) });

router.get("/form-submissions", async (req, res) => {
  const filter = formQuery(req);
  const page = Math.max(0, Number(req.query.page) || 0), size = 50;
  // Tabs count every form under the same search/status/spam view, so switching tabs doesn't surprise.
  const { form: _f, ...acrossForms } = filter;
  const [rows, total, all, spam, byForm, byStatus] = await Promise.all([
    FormSubmission.find(filter).sort({ createdAt: -1 }).skip(page * size).limit(size).lean(),
    FormSubmission.countDocuments(filter),
    FormSubmission.countDocuments({ ...TTFC_FORMS_ONLY, spam: { $ne: true } }),
    FormSubmission.countDocuments({ ...TTFC_FORMS_ONLY, spam: true }),
    FormSubmission.aggregate([{ $match: acrossForms }, { $group: { _id: "$form", n: { $sum: 1 } } }]),
    FormSubmission.aggregate([{ $match: { form: filter.form, spam: { $ne: true } } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
  ]);
  const counts = Object.fromEntries(FORM_KEYS.map((k) => [k, 0]));
  for (const g of byForm) if (g._id in counts) counts[g._id] = g.n;
  const statusCounts = Object.fromEntries(FORM_STATUSES.map((k) => [k, 0]));
  for (const g of byStatus) statusCounts[g._id || "new"] = (statusCounts[g._id || "new"] || 0) + g.n;
  res.json({ total, all, spam, page, size, counts, statusCounts, rows: rows.map(submissionRow) });
});

// Spreadsheet of every submission matching the view. Management only: it holds phone numbers.
router.get("/form-submissions/export", requireManagement, async (req, res) => {
  const rows = await FormSubmission.find(formQuery(req)).sort({ createdAt: -1 }).lean();
  await audit(req, "form_submissions_export", "form", String(req.query.form || ""), `${rows.length} rows`);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="ttfc-form-submissions-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(submissionsCsv(rows));
});

/* Load submissions recovered from EmailJS's history. Management only, audited, never emailed.
   Body { rows: [{ form, name, email, phone, company, message, fields, receivedAt }] }
   (firstName / lastName / jobTitle also accepted). Saved with source "recovered" and
   createdAt = receivedAt. Same form + email + receivedAt as an existing row → skipped. */
router.post("/form-submissions/import", requireManagement, async (req, res) => {
  const first = planImport(req.body);
  if (!first.ok) return res.status(400).json({ error: first.error });
  // Look up only the rows that could clash, then plan again against them.
  const existing = first.docs.length ? await FormSubmission.find(
    { $or: first.docs.map((d) => ({ form: d.form, email: d.email, createdAt: d.createdAt })) },
    { form: 1, email: 1, createdAt: 1 },
  ).lean() : [];
  const plan = planImport(req.body, new Set(existing.map(importKey)));
  const by = req.user.name || req.user.email || "";
  const saved = [];
  for (const d of plan.docs) saved.push(await FormSubmission.create({ ...d, updatedBy: by }));
  await audit(req, "form_submissions_import", "form", "", `${saved.length} imported, ${plan.skipped.length} skipped`);
  res.status(201).json({
    imported: saved.length,
    skipped: plan.skipped,
    duplicates: plan.skipped.filter((s) => s.reason === "duplicate").length,
    rows: saved.map((d) => submissionRow(d.toObject())),
  });
});

router.get("/form-submissions/:id", async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Submission not found" });
  const s = await FormSubmission.findById(req.params.id).lean();
  if (!s) return res.status(404).json({ error: "Submission not found" });
  res.json({ submission: submissionDetail(s) });
});

// Staff (not only management) move a submission along and keep notes. Body { status?, notes? }.
router.patch("/form-submissions/:id", async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "Submission not found" });
  const patch = cleanSubmissionPatch(req.body);
  if (!patch.ok) return res.status(400).json({ error: patch.error });
  const before = await FormSubmission.findById(req.params.id, { status: 1, name: 1, form: 1 }).lean();
  if (!before) return res.status(404).json({ error: "Submission not found" });
  const set = { ...patch.set, updatedBy: req.user.name || req.user.email || "" };
  const statusChanged = set.status && set.status !== (before.status || "new");
  if (statusChanged) set.statusChangedAt = new Date();
  const s = await FormSubmission.findByIdAndUpdate(req.params.id, { $set: set }, { new: true }).lean();
  const what = [
    statusChanged ? `status ${before.status || "new"} → ${set.status}` : "",
    patch.set.notes !== undefined ? "notes" : "",
  ].filter(Boolean).join(", ") || "no change";
  await audit(req, "form_submission_edit", "form", s._id, `${before.form} · ${before.name || "no name"}: ${what}`);
  res.json({ submission: submissionDetail(s) });
});

/* ---------- TTFC 2026 RSVPs (website /rsvp, unlinked) ----------
   Saved by routes/rsvp.js, one row per person. Newest change first, 50 a page.
   ?q= name, email or ticket ID; ?tier= connect|influence|power|apex|speaker;
   ?option= day1|day2|lunch_d1|…|lounge; ?verified=0|1; ?review=1 possible
   duplicates. `summary` counts every RSVP (not just this view) per day,
   experience, dietary need and pass, so catering numbers are there at a glance
   (`verifiedCounts`: verified passes only). Bots are never listed or counted;
   possible duplicates (`duplicateOf`) are listed but not counted until staff
   resolve them (POST /rsvps/:id/resolve). `catalog` is GET /api/rsvp/options,
   so this page has the labels without a second call. */
/** Map(ticket ID → code) for these RSVPs' tickets (one query each for accounts, passes and promo codes). */
const rsvpCodes = (rows) => codesForTickets(rows.map(rsvpTicketId), { User, Attendee, Promo });

router.get("/rsvps", async (req, res) => {
  const filter = rsvpsFilter(req.query);
  const page = Math.max(0, Number(req.query.page) || 0), size = 50;
  const [rows, total, everyone] = await Promise.all([
    Rsvp.find(filter).sort({ updatedAt: -1 }).skip(page * size).limit(size).lean(),
    Rsvp.countDocuments(filter),
    Rsvp.find({ ...LIVE_RSVPS, ...eventClause(req.query.eventKey) }, { tier: 1, tierVerified: 1, days: 1, options: 1, dietary: 1, dietaryOther: 1, name: 1, firstName: 1, lastName: 1, duplicateOf: 1 }).lean(),
  ]);
  // Each row's ticket code (the coupon it was bought with, or what a staff-made pass is): services/promoCodes.js.
  const codes = await rsvpCodes(rows);
  res.json(rsvpListPayload({ total, page, size, everyone, rows, codes }));
});

// Spreadsheet of every RSVP in this view. Management only: it holds emails and accessibility notes.
router.get("/rsvps/export", requireManagement, async (req, res) => {
  const rows = await Rsvp.find(rsvpsFilter(req.query)).sort({ updatedAt: -1 }).lean();
  await audit(req, "rsvps_export", "rsvp", "", `${rows.length} rows`);
  const codes = await rsvpCodes(rows);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="ttfc-rsvps-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(rsvpsCsv(rows, codes));
});

// Delete an RSVP for good (management). Rows that pointed at it as their duplicate are unflagged.
router.delete("/rsvps/:id", requireManagement, async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "RSVP not found" });
  const r = await Rsvp.findByIdAndDelete(req.params.id).lean();
  if (!r) return res.status(404).json({ error: "RSVP not found" });
  await Rsvp.updateMany({ duplicateOf: String(r._id) }, { $unset: { duplicateOf: "" } });
  await audit(req, "rsvp_delete", "rsvp", String(r._id), `${[r.firstName, r.lastName].filter(Boolean).join(" ")} (${r.tier || ""})`);
  res.json({ ok: true });
});

router.get("/rsvps/:id", async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "RSVP not found" });
  const r = await Rsvp.findById(req.params.id).lean();
  if (!r) return res.status(404).json({ error: "RSVP not found" });
  res.json({ rsvp: rsvpDetail(r, await rsvpCodes([r])) });
});

// A possible duplicate (a second RSVP for a name, not proven to be the same person). Body { action }:
//   "merge"    the same person: one row stays listed, the ticket-verified one (its key and pass) or else the
//              RSVP this duplicates, with the NEWER of the two sets of answers; the other is kept for the record.
//   "separate" a different person with the same name: counted on its own, never flagged again.
// Logic and tests: services/rsvpHandler.js resolveRsvpDuplicate, services/rsvp.js planRsvpMerge.
const rsvpResolveStore = {
  findLive: (id) => (isId(id) ? Rsvp.findOne({ _id: id, ...LIVE_RSVPS }).select("+editTokenHash").lean() : Promise.resolve(null)),
  update: (id, set, inc) => Rsvp.findByIdAndUpdate(id, { $set: set, ...(inc ? { $inc: inc } : {}) }, { new: true }).lean(),
  repoint: (fromId, toId) => Rsvp.updateMany({ duplicateOf: fromId, ...LIVE_RSVPS }, { $set: { duplicateOf: toId } }),
};
router.post("/rsvps/:id/resolve", async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "RSVP not found" });
  const r = await resolveRsvpDuplicate(rsvpResolveStore, req.params.id, String(req.body?.action || ""), { name: req.user?.name });
  if (r.error) return res.status(r.status).json({ error: r.error });
  await audit(req, r.audit.action, "rsvp", r.audit.targetId, r.audit.detail);
  res.json({ rsvp: rsvpDetail(r.row), dropped: r.dropped });
});

// Staff fill in or correct what we know about a ticket holder.
// Body: { key: "u:<userId>:<ticketId>" | "g:<ticketId>", details: { organisation, jobTitle, phone, linkedin, country, notes }, name? }
// `name` only applies to guest tickets (account names belong to the person's profile).
router.patch("/tickets/details", async (req, res) => {
  const parts = String(req.body?.key || "").split(":");
  const edit = cleanStaffEdit(req.body?.details);
  const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 120) : "";
  let details;
  if (parts[0] === "u" && parts.length >= 3 && isId(parts[1])) {
    const ticketId = parts.slice(2).join(":");
    const user = await User.findOne({ _id: parts[1], "tickets.ticketId": ticketId }).select("tickets").lean();
    const t = user?.tickets?.find((x) => x.ticketId === ticketId);
    if (!t) return res.status(404).json({ error: "Ticket not found" });
    details = mergeStaffEdit(t.details, edit);
    await User.updateOne({ _id: parts[1], "tickets.ticketId": ticketId }, { $set: { "tickets.$.details": details } });
  } else if (parts[0] === "g" && parts.length >= 2) {
    const ticketId = parts.slice(1).join(":");
    const a = await Attendee.findOne({ ticketId }).select("details").lean();
    if (!a) return res.status(404).json({ error: "Ticket not found" });
    details = mergeStaffEdit(a.details, edit);
    await Attendee.updateOne({ ticketId }, { $set: { details, ...(name ? { name } : {}) } });
  } else {
    return res.status(400).json({ error: "Unknown ticket" });
  }
  await audit(req, "ticket_details_edit", "ticket", parts.slice(-1)[0], Object.keys(edit).concat(name ? ["name"] : []).join(", "));
  res.json({ details, ...(name && parts[0] === "g" ? { name } : {}) });
});

/* ---------- "Complete your profile" requests ----------
   Many tickets were bought before checkout answers were saved. Staff can
   email those people a personal link to fill the form in themselves
   (website /complete-profile, public API routes/completeProfile.js).
   Management only: it emails attendees. Nothing is sent without
   preview: false, which the panel only does after a confirm click. */

const PROFILE_SEND_MAX = 500;         // per request; the rest go on the next click
const PROFILE_SEND_GAP_MS = 600;      // Resend allows ~2 emails a second

const firstNameOf = (r) => firstNameFor({ firstName: r.details?.firstName, name: r.name });
const profileRowOut = (r) => ({
  key: r.key, name: r.name, email: r.email, ticketId: r.ticketId, tier: r.tier, purchaseDate: r.purchaseDate,
  source: r.source, profileRequestedAt: r.profileRequestedAt, profileCompletedAt: r.profileCompletedAt,
  organisation: r.details?.organisation || "", jobTitle: r.details?.jobTitle || "",
});

/** Where the stamp goes: dotted paths keep anything written to details meanwhile. */
async function stampProfileRequest(r) {
  const stamp = requestStamp(r.details);
  const hasObj = r.details && typeof r.details === "object";
  const parts = r.key.split(":");
  if (r.source === "account") {
    const $set = hasObj
      ? { "tickets.$.details.profileRequestedAt": stamp.profileRequestedAt, "tickets.$.details.profileRequestCount": stamp.profileRequestCount }
      : { "tickets.$.details": stamp };
    await User.updateOne({ _id: parts[1], "tickets.ticketId": r.ticketId }, { $set });
  } else {
    const $set = hasObj
      ? { "details.profileRequestedAt": stamp.profileRequestedAt, "details.profileRequestCount": stamp.profileRequestCount }
      : { details: stamp };
    await Attendee.updateOne({ ticketId: r.ticketId }, { $set });
  }
}

// Body: { keys?: [...], preview?: true, force?: true (single key only), sampleKey? }
// preview → { count, rows, skipped: { reason: n }, sample: { to, subject, html, text } }
// send    → { sent, skipped, failed, remaining, failures: [{ key, name, email, error }] }
router.post("/tickets/profile-request", requireManagement, async (req, res) => {
  const keys = Array.isArray(req.body?.keys) ? req.body.keys.filter((k) => typeof k === "string").slice(0, 5000) : [];
  const force = req.body?.force === true;
  if (!profileLinksReady()) {
    return res.status(503).json({ error: "Profile links can't be signed: set WALLET_LINK_SECRET (or JWT_SECRET) on the server." });
  }
  // eventKey (the panel's chosen event): only that event's tickets are asked, like the list. Sends by key don't pass it.
  const ek = typeof req.body?.eventKey === "string" ? req.body.eventKey.trim() : "";
  const all = await allTicketRows();
  const { eligible, skipped } = planProfileRequests(ek ? all.filter((r) => r.eventKey === ek) : all, { keys, force });

  if (req.body?.preview) {
    const sampleRow = eligible.find((r) => r.key === req.body?.sampleKey) || eligible[0];
    const sample = sampleRow
      ? { to: sampleRow.email, name: sampleRow.name, ...buildProfileRequestEmail({ firstName: firstNameOf(sampleRow), tier: sampleRow.tier, link: profileLink(sampleRow.ticketId) }) }
      : null;
    return res.json({ count: eligible.length, rows: eligible.map(profileRowOut), skipped: countReasons(skipped), sample, maxPerSend: PROFILE_SEND_MAX });
  }

  const batch = eligible.slice(0, PROFILE_SEND_MAX);
  const { sent, failed } = await sendSequentially(batch, async (r) => {
    await sendProfileRequestEmail({ email: r.email, firstName: firstNameOf(r), tier: r.tier, link: profileLink(r.ticketId) });
    await stampProfileRequest(r).catch((e) => console.error("PROFILE REQUEST STAMP ERROR:", r.key, e?.message));
  }, { delayMs: PROFILE_SEND_GAP_MS });

  const who = keys.length === 1 ? ` · ${keys[0]}${force ? " (forced)" : ""}` : "";
  await audit(req, "profile_request_send", "ticket", keys.length === 1 ? keys[0].split(":").slice(-1)[0] : "",
    `sent ${sent.length}, skipped ${skipped.length}, failed ${failed.length}${who}`);
  res.json({
    sent: sent.length, skipped: skipped.length, failed: failed.length,
    remaining: Math.max(0, eligible.length - batch.length),
    skippedReasons: countReasons(skipped),
    failures: failed.map(({ item, error }) => ({ key: item.key, name: item.name, email: item.email, error })),
  });
});

// A ticket's personal form link, for staff to send themselves. ?key=u:<userId>:<ticketId> | g:<ticketId>
router.get("/tickets/profile-link", requireManagement, async (req, res) => {
  const key = String(req.query.key || "");
  const row = (await allTicketRows()).find((r) => r.key === key);
  if (!row) return res.status(404).json({ error: "Ticket not found" });
  const link = profileLink(row.ticketId);
  if (!link) return res.status(503).json({ error: "Profile links can't be signed: set WALLET_LINK_SECRET (or JWT_SECRET) on the server." });
  await audit(req, "profile_link_copy", "ticket", row.ticketId, row.email);
  res.json({ link });
});

async function setHidden(keys, hidden) {
  let changed = 0;
  for (const key of keys.slice(0, 1000)) {
    const parts = String(key).split(":");
    if (parts[0] === "u" && parts.length >= 3 && isId(parts[1])) {
      const r = await User.updateOne({ _id: parts[1], "tickets.ticketId": parts.slice(2).join(":") },
                                     { $set: { "tickets.$.hiddenByStaff": hidden } });
      changed += r.modifiedCount || 0;
    } else if (parts[0] === "g" && parts.length >= 2) {
      const r = await Attendee.updateOne({ ticketId: parts.slice(1).join(":") }, { $set: { hiddenByStaff: hidden } });
      changed += r.modifiedCount || 0;
    }
  }
  return changed;
}

// Complimentary pass (speakers, guests, App Review). Management only.
// Body: { name: "First Last", email, tier }. The holder signs in to the apps with the
// last name + ticket ID, or with a sign-in link to this email.
router.post("/tickets/complimentary", requireManagement, async (req, res) => {
  const check = validateComplimentary(req.body);
  if (!check.ok) return res.status(400).json({ error: check.error });
  const { name, email } = check.value;
  let { tier } = check.value;
  // A later event's pass (Dec 10 2026, services/eventPassType.js): one of that event's ticket types, stored with the
  // event and the type's slug so its app access follows the type like a bought pass.
  let eventPass = null;
  if (check.value.eventKey) {
    const r = await resolveEventPassType(check.value.eventKey, check.value.ticketType);
    if (!r.ok) return res.status(400).json({ error: r.error });
    eventPass = r;
    tier = r.type.slug;
  }
  const attendee = await Attendee.create({
    name, email, ticketType: tier, promoCode: COMP_PROMO,
    ticketId: crypto.randomBytes(6).toString("hex"),
    ...(eventPass ? { eventKey: eventPass.type.eventKey, issuedPass: { typeName: eventPass.type.name, eventName: eventPass.eventName, inclusions: eventPass.type.inclusions } } : {}),
  });
  if (eventPass) clearPassIndex();   // the apps read its access at once on this server
  await audit(req, "ticket_complimentary", "ticket", attendee.ticketId, `${eventPass ? `${eventPass.type.name} (${eventPass.type.eventKey}, app access ${eventPass.type.appAccess})` : tier} pass for ${email}`);
  // An account with that email (and their name) has it in the app at once (services/passAutoLink.js).
  await autoLinkEmail(email, { by: req.user, trigger: "complimentary pass" });
  res.status(201).json({
    ticketId: attendee.ticketId, name, email, tier, lastName: name.split(" ").slice(-1)[0],
    ...(eventPass ? { eventKey: eventPass.type.eventKey, ticketType: eventPass.type.slug, ticketTypeName: eventPass.type.name, appAccess: eventPass.type.appAccess, appReach: eventPass.type.appReach } : {}),
  });
});

/* ---------- Speaker Passes ----------
   The internal Speaker Pass (ticketType "speaker", never sold or listed; Power + both CxO Breakfasts +
   the VIP Lounge) for every speaker on the website, made from the Sanity speaker list with no email
   (services/speakerPasses.js).
   Staff add each speaker's email, preview the pass email, then management sends it.
   Nothing is ever emailed without a send click; send-all needs { confirm: "SEND" }. */

const SPEAKER_PASS_FIELDS = "name email alsoTo ticketId ticketType speakerId details passEmailSentAt passEmailSentTo " +
  "passEmailSentCount claimedBy checkedIn createdAt purchaseDate runOfShow speakerContact invitesSentAt invitesSentCount " +
  "speakerNudgedAt speakerNudgeCount issuedPass cxoBreakfast luncheons galaDinner awardsNight media";
// Who's copied on speaker emails and invites until staff change it in Edit email (SPEAKER_CC, comma-separated).
// Nobody by default since Oct 23 2026 (the organiser: "remove lubna from cc from all rsvp emails").
const DEFAULT_SPEAKER_CC = () => String(process.env.SPEAKER_CC ?? "").split(",")
  .map((e) => e.trim().toLowerCase()).filter(Boolean);
/** The saved wording and cc list: { copy: every field staff set (services/passEmailCopy.js), cc: [] }. */
async function speakerTemplate() {
  const t = await loadTemplate("speaker");
  if (t.error) throw new Error(`Couldn't read the speakers' email wording: ${t.error}`);
  return { copy: t.copy, cc: t.cc ?? DEFAULT_SPEAKER_CC(), updatedAt: t.updatedAt, updatedBy: t.updatedBy };
}

/**
 * This send's wording, recipients and cc. `copy`: what `body` sets (any field of the email; `label` is
 * the pass name; "" = the level below), `template`: the saved template, `draft`: the body carries the
 * pass's whole wording (the per-speaker editor's unsaved edits) instead of adding to its saved one.
 * (to / cc: "a@x, b@y" or a list.) → { ok, copy, template, draft, to?, cc } | { ok: false, error }
 */
function sendOptions(body = {}, template) {
  const copy = cleanFields(body, "speaker", { level: "pass" });
  if (body.label !== undefined) copy.passName = cleanPassLabel(body.label);
  let to;
  if (body.to !== undefined) {
    const check = validateSpeakerEmails(body.to);
    if (!check.ok || !check.list.length) return { ok: false, error: check.ok ? "Add at least one address to send to." : check.error };
    to = check.list;
  }
  let cc = template.cc;
  if (body.cc !== undefined) {
    const check = validateSpeakerEmails(body.cc, { max: 10 });
    if (!check.ok) return { ok: false, error: `Cc: ${check.error}` };
    cc = check.list;
  }
  return { ok: true, copy, template: template.copy, draft: body.draft === true, to, cc };
}
// Speaker Passes made here (Sanity speakers, manual adds). One staff issued in Issue passes (promo ISSUED) has
// its own list and email there, so it isn't listed, synced or sent from here too.
const SPEAKER_SCOPE = { ticketType: SPEAKER_TYPE, promoCode: { $ne: "ISSUED" } };

/** A speaker's email wording: this send's, then the pass's own (Attendee.issuedPass), then the template. */
const speakerCopy = (a, opts) => mergeCopy(opts.copy, opts.draft ? {} : ownCopy(a), opts.template);
/** A nudge: the reminder's subject, headline and message (nudgeCopy), everything else as the pass email. */
const withoutWording = ({ subject, headline, message, ...rest } = {}) => rest; // eslint-disable-line no-unused-vars
const nudgeWording = (a, opts) => mergeCopy(nudgeCopy(opts.copy), opts.copy, opts.draft ? {} : withoutWording(ownCopy(a)), withoutWording(opts.template));
let speakerSendAllRunning = false;

const findSpeakerPass = (id) => (isId(id)
  ? Attendee.findOne({ _id: id, ...SPEAKER_SCOPE }).select(SPEAKER_PASS_FIELDS).lean()
  : null);

/**
 * The pass as the website has it now (services/speakerWebsite.js): its speaker's current name,
 * title and company (stored when they changed) and the run of show from the agenda.
 * → { doc, source: "agenda" | "saved" | null, onWebsite }
 */
async function livePass(a, site) {
  const live = applyWebsite(a, site === undefined ? await loadWebsite() : site);
  if (live.changes) await Attendee.updateOne({ _id: a._id, ...SPEAKER_SCOPE }, { $set: live.changes }).catch(() => {});
  return live;
}

/**
 * Emails one pass (with its run of show), then a calendar invite per session, and records both.
 * `opts`: { to (default: the pass's addresses), cc, copy }. Anyone in To is dropped from Cc.
 * An invite failure doesn't undo the pass email: it comes back as `inviteError`.
 */
async function sendSpeakerPass(a, opts = {}) {
  const row = speakerPassRow((await livePass(a, opts.site)).doc);
  const to = opts.to?.length ? opts.to : passRecipients(a);
  const cc = (opts.cc ?? DEFAULT_SPEAKER_CC()).filter((e) => !to.includes(e));
  // The open pixel (People › RSVP email opened) only without a cc: a cc'd copy would count as their open.
  const track = passEmailPixel({ campaign: CAMPAIGNS.speakerPass, email: a.email || to[0], ticketId: row.ticketId, cc });
  await sendSpeakerPassEmail({ to, pass: { ...row, openPixel: track.pixel }, cc, copy: speakerCopy(a, opts) });
  if (track.key) noteTrackedSend(track.key);
  let updated = await Attendee.findOneAndUpdate(
    { _id: a._id, ...SPEAKER_SCOPE },
    // The Speaker Pass email always has the RSVP button (People › "RSVP email sent").
    { $set: { passEmailSentAt: new Date(), passEmailSentTo: to.join(", "), passEmailRsvp: true }, $inc: { passEmailSentCount: 1 } },
    { new: true },
  ).select(SPEAKER_PASS_FIELDS).lean();
  if (!row.sessions) return updated;
  try {
    await sendSessionInvites({ pass: row, to, cc, sequence: row.invitesSentCount });
    updated = await Attendee.findOneAndUpdate(
      { _id: a._id, ...SPEAKER_SCOPE },
      { $set: { invitesSentAt: new Date() }, $inc: { invitesSentCount: 1 } },
      { new: true },
    ).select(SPEAKER_PASS_FIELDS).lean();
    return updated;
  } catch (err) {
    return { ...updated, inviteError: String(err?.message || err).slice(0, 300) };
  }
}

/** RSVPs keyed by ticket ID → { at, days, options } for the speaker passes list. */
async function speakerRsvps(ticketIds) {
  const ids = ticketIds.filter(Boolean);
  if (!ids.length) return new Map();
  const docs = await Rsvp.find({ ...LIVE_RSVPS, ticketId: { $in: ids.flatMap((t) => [t, t.toUpperCase(), t.toLowerCase()]) } })
    .select("ticketId days options updatedAt").lean();
  return new Map(docs.map((r) => [String(r.ticketId).toLowerCase(), { at: r.updatedAt || null, days: r.days || [], options: r.options || [] }]));
}

/** Edit email: the saved wording, the built-in text (for a speaker with a run of show) and the fields, by section. */
async function speakerTemplatePayload() {
  const t = await speakerTemplate();
  return {
    template: { ...t.copy, cc: t.cc },
    defaults: { ...passEmailDefaults({ runOfShow: SAMPLE_RUN_OF_SHOW }), cc: DEFAULT_SPEAKER_CC() },
    fields: fieldsFor("speaker"), passFields: fieldsFor("speaker", { level: "pass" }), sections: SECTIONS, placeholders: PLACEHOLDERS.speaker,
    updatedAt: t.updatedAt, updatedBy: t.updatedBy,
  };
}

// The editable wording + cc list. → { template: { ...every field set, cc }, defaults, fields, passFields, sections, placeholders, updatedAt, updatedBy }
router.get("/speaker-passes/template", async (req, res) => {
  res.json(await speakerTemplatePayload());
});

// Body: every field of the email (services/passEmailCopy.js; a field left out or "" = built-in text), cc: "a@x, b@y" | [].
// Saves the whole template. Management; audited with the fields that changed.
router.put("/speaker-passes/template", requireManagement, async (req, res) => {
  const check = validateSpeakerEmails(req.body?.cc ?? DEFAULT_SPEAKER_CC(), { max: 10 });
  if (!check.ok) return res.status(400).json({ error: `Cc: ${check.error}` });
  // Saving the built-in text unchanged keeps it "built-in" (so the no-run-of-show wording still applies).
  const builtIn = [passEmailDefaults(), passEmailDefaults({ runOfShow: SAMPLE_RUN_OF_SHOW }), DEFAULT_COPY];
  const clean = sameAsDefault(cleanFields(req.body || {}, "speaker"), builtIn);
  const by = String(req.user?.name || req.user?.email || "");
  const { changed } = await saveTemplate("speaker", clean, { by, extra: { cc: check.list } });
  await audit(req, "speaker_pass_template", "ticket", "",
    `${changed.length ? `wording: ${changed.join(", ")}` : "wording unchanged"}; cc: ${check.list.join(", ") || "nobody"}`);
  res.json(await speakerTemplatePayload());
});

// Emails the passes picked in the list. Body: { ids: [...], confirm: "SEND", cc?, subject?, headline?, message? }.
// Passes without an email are skipped. → { sent, failed, skipped, inviteErrors, failures }
router.post("/speaker-passes/send-selected", requireManagement, async (req, res) => {
  if (req.body?.confirm !== "SEND") return res.status(400).json({ error: "Type SEND to confirm." });
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter(isId).slice(0, 200);
  if (!ids.length) return res.status(400).json({ error: "Pick at least one speaker." });
  if (speakerSendAllRunning) return res.status(409).json({ error: "A send to speakers is already running." });
  const opts = sendOptions({ ...req.body, to: undefined }, await speakerTemplate());
  if (!opts.ok) return res.status(400).json({ error: opts.error });
  speakerSendAllRunning = true;
  try {
    const docs = await Attendee.find({ _id: { $in: ids }, ...SPEAKER_SCOPE }).select(SPEAKER_PASS_FIELDS).lean();
    const withEmail = docs.filter((d) => passRecipients(d).length);
    let inviteErrors = 0;
    const { sent, failed } = await sendSequentially(withEmail, async (d) => {
      const u = await sendSpeakerPass(d, opts);
      if (u?.inviteError) inviteErrors++;
    }, { delayMs: PROFILE_SEND_GAP_MS });
    await audit(req, "speaker_pass_send_selected", "ticket", "", `sent ${sent.length}, failed ${failed.length}, skipped ${docs.length - withEmail.length}, cc: ${opts.cc.join(", ") || "nobody"}`);
    res.json({
      sent: sent.length, failed: failed.length, skipped: docs.length - withEmail.length, inviteErrors,
      failures: failed.map(({ item, error }) => ({ id: String(item._id), name: item.name, email: item.email, error })),
    });
  } finally {
    speakerSendAllRunning = false;
  }
});

// → { rows: [speakerPassRow], counts: { passes, withEmail, sent, ready } }
// Each row also has sessionsSource ("agenda" | "saved" | null), onWebsite (false: not a speaker on
// the website any more, or never was: a manual pass) and media (Oct 23 2026: the speaker is Media = Yes,
// People's answer for whoever holds the pass, else the pass's own mark).
router.get("/speaker-passes", async (req, res) => {
  // ?eventKey= (Nov 23 2026): the chosen event's speaker passes only.
  const docs = await Attendee.find({ ...SPEAKER_SCOPE, ...eventClause(req.query.eventKey) }).select(SPEAKER_PASS_FIELDS).lean();
  const [rsvps, site, media] = await Promise.all([speakerRsvps(docs.map((d) => d.ticketId)), loadWebsite(), mediaOfPasses(docs.map((d) => d._id))]);
  const live = await Promise.all(docs.map((d) => livePass(d, site)));
  const rows = live.map(({ doc, source, onWebsite }) => ({
    ...speakerPassRow(doc), sessionsSource: source, onWebsite,
    media: (media && media.get(String(doc._id))) ?? doc.media === true,
    rsvp: rsvps.get(String(doc.ticketId).toLowerCase()) || null,
  })).sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  res.json({ rows, counts: speakerPassCounts(rows), websiteOk: !!site });
});

/**
 * Before creating passes: a manual pass ("manual:<name>", made before the speaker was on the
 * website) is linked to its website speaker, and the empty second pass a sync made for them is
 * removed (never one with an address, a send, the app, a check-in or an RSVP).
 * → { linked: [names], merged: [names], dupes: [names] }
 */
async function linkManualPasses(site) {
  const passes = await Attendee.find(SPEAKER_SCOPE).select(SPEAKER_PASS_FIELDS).lean();
  const plan = planWebsiteLinks(passes, site.speakers);
  const out = { linked: [], merged: [], dupes: plan.dupes.map((d) => d.speaker.name) };
  const toSpeaker = (sp) => ({ speakerId: sp.speakerId, name: sp.name, "details.jobTitle": sp.title || "", "details.organisation": sp.company || "" });
  for (const { keep, speaker } of plan.link) {
    await Attendee.updateOne({ _id: keep._id, ...SPEAKER_SCOPE }, { $set: toSpeaker(speaker) });
    out.linked.push(speaker.name);
  }
  for (const { keep, drop, speaker } of plan.merge) {
    const t = String(drop.ticketId || "");
    if (await Rsvp.exists({ ticketId: { $in: [t, t.toUpperCase(), t.toLowerCase()] } })) { out.dupes.push(speaker.name); continue; }
    const gone = await Attendee.deleteOne({
      _id: drop._id, ...SPEAKER_SCOPE, passEmailSentAt: { $in: [null] }, claimedBy: { $in: [null] }, checkedIn: { $ne: true },
      $or: [{ email: { $in: [null, ""] } }, { email: { $exists: false } }],
    });
    if (!gone.deletedCount) { out.dupes.push(speaker.name); continue; }
    await Attendee.updateOne({ _id: keep._id, ...SPEAKER_SCOPE }, { $set: toSpeaker(speaker) });
    out.merged.push(speaker.name);
  }
  return out;
}

// Makes a pass for every speaker who doesn't have one (keyed by Sanity _id; Chris Golden excluded),
// after linking manual passes to their speaker (linkManualPasses). Safe to run again.
// → { total, created, existing, excluded, createdNames, excludedNames, linkedNames, mergedNames, duplicateNames }
router.post("/speaker-passes/sync", requireManagement, async (req, res) => {
  // Speaker Passes are always the 2026 main event's: with another event chosen in the panel this would add
  // 2026 passes while that event's list stayed empty, so it is refused in plain words.
  const ek = typeof req.body?.eventKey === "string" ? req.body.eventKey.trim() : "";
  if (ek && ek !== DEFAULT_EVENT_KEY) {
    return res.status(409).json({ error: "Speaker Passes are only made for TTFC 2026. Choose TTFC 2026 in the top bar.", code: "other_event" });
  }
  try {
    const site = await loadWebsite({ fresh: true });
    if (!site) throw new Error("speaker list unavailable");
    const links = await linkManualPasses(site);
    const result = await syncSpeakerPasses({
      loadSpeakers: async () => site.speakers,
      existingSpeakerIds: async () => (await Attendee.find({ speakerId: { $nin: [null, ""] } }).select("speakerId").lean()).map((a) => a.speakerId),
      create: (doc) => Attendee.create(doc),
    });
    await audit(req, "speaker_passes_sync", "ticket", "",
      `${result.created} created, ${result.existing} existing, ${result.excluded} excluded${result.createdNames.length ? `: ${result.createdNames.join(", ")}` : ""}` +
      `${links.linked.length ? `; linked ${links.linked.join(", ")}` : ""}${links.merged.length ? `; merged ${links.merged.join(", ")}` : ""}`);
    res.json({ ...result, linkedNames: links.linked, mergedNames: links.merged, duplicateNames: links.dupes });
  } catch (err) {
    console.error("SPEAKER PASS SYNC ERROR:", err?.message || err);
    res.status(502).json({ error: `Couldn't create the passes: ${err?.message || "speaker list unavailable"}` });
  }
});

// The "Preview email" button: a made-up speaker, nothing personal. POST body: wording on top of the saved
// template; { template: true, ...every field }: Edit email's unsaved template instead of the saved one;
// withRunOfShow: the sample speaker has a (made-up) run of show. → { to, cc, subject, html, text, defaults }
async function samplePreview(req, res) {
  const body = req.method === "POST" ? req.body || {} : {};
  const opts = sendOptions({ ...body, to: undefined }, await speakerTemplate());
  if (!opts.ok) return res.status(400).json({ error: opts.error });
  const copy = body.template === true ? compact(cleanFields(body, "speaker")) : mergeCopy(opts.copy, opts.template);
  const sample = body.withRunOfShow ? { ...SAMPLE_SPEAKER, runOfShow: SAMPLE_RUN_OF_SHOW } : SAMPLE_SPEAKER;
  const { subject, html, text, defaults } = await speakerPassEmailFor(sample, { inline: true, copy });
  res.json({ to: "", cc: opts.cc, subject, html, text, defaults });
}
router.get("/speaker-passes/preview-sample", samplePreview);
router.post("/speaker-passes/preview-sample", samplePreview);

// Body: any of { email ("" clears it), contact ("own" | "handler" | "team" | ""), runOfShow (null clears it),
// name, title, company (manual passes only: a website speaker's come from Admin → Speakers) }.
// Staff and management.
router.patch("/speaker-passes/:id", async (req, res) => {
  const body = req.body || {};
  const set = {};
  const details = ["name", "title", "company"].filter((k) => k in body);
  if (details.length) {
    const pass = await findSpeakerPass(req.params.id);
    if (!pass) return res.status(404).json({ error: "Speaker pass not found" });
    if (!String(pass.speakerId || "").startsWith("manual:")) {
      return res.status(400).json({ error: "This speaker is on the website: change their name, title or company in Admin → Speakers and the pass follows." });
    }
    const tidy = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
    if ("name" in body) {
      if (tidy(body.name, 120).length < 3) return res.status(400).json({ error: "Enter the speaker's full name." });
      set.name = tidy(body.name, 120);
    }
    if ("title" in body) set["details.jobTitle"] = tidy(body.title, 200);
    if ("company" in body) set["details.organisation"] = tidy(body.company, 200);
  }
  if ("email" in body || !("runOfShow" in body || "contact" in body || details.length)) {
    // "a@x.com, b@y.com": the first is the main address, the rest also get the pass email.
    const check = validateSpeakerEmails(body.email ?? "");
    if (!check.ok) return res.status(400).json({ error: check.error });
    set.email = check.list[0] || "";
    set.alsoTo = check.list.slice(1);
  }
  if ("contact" in body) {
    const check = validateContact(body.contact);
    if (!check.ok) return res.status(400).json({ error: check.error });
    set.speakerContact = check.value;
  }
  if ("runOfShow" in body) {
    const check = validateRunOfShow(body.runOfShow);
    if (!check.ok) return res.status(400).json({ error: check.error });
    set.runOfShow = check.value;
  }
  const before = await findSpeakerPass(req.params.id);
  if (!before) return res.status(404).json({ error: "Speaker pass not found" });
  const a = await Attendee.findOneAndUpdate({ _id: before._id, ...SPEAKER_SCOPE }, { $set: set }, { new: true })
    .select(SPEAKER_PASS_FIELDS).lean();
  if ("email" in set && passRecipients(before).join(", ") !== passRecipients(a).join(", ")) {
    await audit(req, "speaker_pass_email", "ticket", a.ticketId,
      `${a.name}: ${passRecipients(before).join(", ") || "no email"} → ${passRecipients(a).join(", ") || "no email"}`);
    // The speaker's own account (that email, their name) has the pass in the app at once (services/passAutoLink.js).
    await autoLinkEmail(a.email, { by: req.user, trigger: "Speaker Pass email set" });
  }
  if ("runOfShow" in set) {
    await audit(req, "speaker_pass_run_of_show", "ticket", a.ticketId, `${a.name}: ${set.runOfShow?.sessions?.length || 0} session(s)`);
  }
  if (details.length) {
    await audit(req, "speaker_pass_details", "ticket", a.ticketId, `${before.name} → ${a.name}${a.details?.jobTitle ? `, ${a.details.jobTitle}` : ""}${a.details?.organisation ? `, ${a.details.organisation}` : ""}`);
  }
  const live = await livePass(a);
  res.json({ row: { ...speakerPassRow(live.doc), sessionsSource: live.source, onWebsite: live.onWebsite } });
});

// A pass for a speaker who isn't on the website. Body: { name, title?, company? }. Management.
router.post("/speaker-passes", requireManagement, async (req, res) => {
  const name = String(req.body?.name || "").replace(/\s+/g, " ").trim();
  if (name.length < 3) return res.status(400).json({ error: "Enter the speaker's full name." });
  const doc = manualSpeakerPassDoc({ name, title: req.body?.title, company: req.body?.company });
  try {
    const a = await Attendee.create(doc);
    await audit(req, "speaker_pass_create", "ticket", a.ticketId, name);
    res.status(201).json({ row: speakerPassRow(a.toObject()) });
  } catch (err) {
    if (err?.code === 11000) return res.status(409).json({ error: "There's already a pass for that name." });
    throw err;
  }
});

// → { to, toList, cc, subject, html, text } with the QR inline, for the admin preview.
// POST previews unsaved edits (same body as /send).
async function passPreview(req, res) {
  const a = await findSpeakerPass(req.params.id);
  if (!a) return res.status(404).json({ error: "Speaker pass not found" });
  const opts = sendOptions(req.method === "POST" ? req.body || {} : {}, await speakerTemplate());
  if (!opts.ok) return res.status(400).json({ error: opts.error });
  const row = speakerPassRow((await livePass(a)).doc);
  const to = opts.to || row.emails;
  const { subject, html, text, defaults } = await speakerPassEmailFor(row, { inline: true, copy: speakerCopy(a, opts) });
  // defaults: what each field shows when this speaker's own is empty (the template, else the built-in text).
  res.json({ to: to.join(", "), toList: to, cc: opts.cc.filter((e) => !to.includes(e)), subject, html, text, defaults: mergeCopy(opts.template, defaults) });
}
router.get("/speaker-passes/:id/preview", passPreview);

/* One speaker's own wording (Attendee.issuedPass, like an issued pass: label = the pass name, copy = every
   other field), over the template for every send to them, including Send to all. */
async function speakerCopyPayload(a) {
  const t = await speakerTemplate();
  const row = speakerPassRow((await livePass(a)).doc);
  const defaults = mergeCopy(t.copy, passEmailDefaults({ runOfShow: row.runOfShow }));
  return { label: String(a.issuedPass?.label || ""), copy: a.issuedPass?.copy || {}, defaults, fields: fieldsFor("speaker", { level: "pass" }), sections: SECTIONS };
}

// → { label, copy, defaults, fields, sections }
router.get("/speaker-passes/:id/copy", async (req, res) => {
  const a = await findSpeakerPass(req.params.id);
  if (!a) return res.status(404).json({ error: "Speaker pass not found" });
  res.json(await speakerCopyPayload(a));
});

// Body: { label, ...every field } (left out or "" = the template / built-in text). Saves this speaker's whole
// wording. Management; audited with the fields that changed.
router.put("/speaker-passes/:id/copy", requireManagement, async (req, res) => {
  const a = await findSpeakerPass(req.params.id);
  if (!a) return res.status(404).json({ error: "Speaker pass not found" });
  const { defaults } = await speakerCopyPayload(a);
  const copy = compact(sameAsDefault(cleanFields(req.body || {}, "speaker", { level: "pass" }), [defaults]));
  const label = cleanPassLabel(req.body?.label);
  const before = ownCopy(a);
  const updated = await Attendee.findOneAndUpdate({ _id: a._id, ...SPEAKER_SCOPE },
    { $set: { "issuedPass.label": label === defaults.passName ? "" : label, "issuedPass.copy": copy } }, { new: true })
    .select(SPEAKER_PASS_FIELDS).lean();
  const changed = changedFields(before, ownCopy(updated));
  await audit(req, "speaker_pass_copy", "ticket", a.ticketId, `${a.name}: ${changed.length ? changed.join(", ") : "no changes"}`);
  res.json(await speakerCopyPayload(updated));
});
router.post("/speaker-passes/:id/preview", passPreview);

// Emails one speaker their pass (again, if it was sent before). Management only.
// Body (all optional, this send only): { to, cc, subject, headline, message }.
router.post("/speaker-passes/:id/send", requireManagement, async (req, res) => {
  const a = await findSpeakerPass(req.params.id);
  if (!a) return res.status(404).json({ error: "Speaker pass not found" });
  const opts = sendOptions(req.body || {}, await speakerTemplate());
  if (!opts.ok) return res.status(400).json({ error: opts.error });
  const to = opts.to || passRecipients(a);
  if (!to.length) return res.status(400).json({ error: "Add the speaker's email first." });
  const again = speakerPassRow(a).sentCount > 0;
  let updated;
  try {
    updated = await sendSpeakerPass(a, { ...opts, to });
  } catch (err) {
    await audit(req, "speaker_pass_send_failed", "ticket", a.ticketId, `${a.name} → ${to.join(", ")}: ${err?.message || err}`);
    return res.status(502).json({ error: `Couldn't send: ${err?.message || "the email service refused it"}` });
  }
  await audit(req, "speaker_pass_send", "ticket", a.ticketId,
    `${a.name} → ${to.join(", ")}${opts.cc.length ? ` (cc ${opts.cc.join(", ")})` : ""}${again ? " (resent)" : ""}`);
  if (updated?.inviteError) await audit(req, "speaker_invite_failed", "ticket", a.ticketId, `${a.name}: ${updated.inviteError}`);
  const live = await livePass(updated || a);
  res.json({
    row: { ...speakerPassRow(live.doc), sessionsSource: live.source, onWebsite: live.onWebsite },
    ...(updated?.inviteError ? { inviteError: updated.inviteError } : {}),
  });
});

/* ---------- Nudges: a reminder to RSVP ----------
   The Speaker Pass email again (same pass, run of show and RSVP button) with nudge wording
   (services/speakerWebsite.js NUDGE_COPY, editable per send) and the usual cc. No calendar
   invites. Speakers who have RSVP'd are always skipped. */

/** Wording, To and Cc for a nudge: the nudge's subject, headline and message (not the pass's), and the usual cc. */
async function nudgeOptions(body = {}) {
  return sendOptions(body, await speakerTemplate());
}

async function nudgeSpeaker(a, opts) {
  const row = speakerPassRow((await livePass(a, opts.site)).doc);
  const to = opts.to?.length ? opts.to : passRecipients(a);
  const cc = (opts.cc ?? DEFAULT_SPEAKER_CC()).filter((e) => !to.includes(e));
  const track = passEmailPixel({ campaign: CAMPAIGNS.speakerNudge, email: a.email || to[0], ticketId: row.ticketId, cc });
  await sendSpeakerPassEmail({ to, pass: { ...row, openPixel: track.pixel }, cc, copy: nudgeWording(a, opts) });
  if (track.key) noteTrackedSend(track.key);
  return Attendee.findOneAndUpdate({ _id: a._id, ...SPEAKER_SCOPE },
    { $set: { speakerNudgedAt: new Date() }, $inc: { speakerNudgeCount: 1 } }, { new: true })
    .select(SPEAKER_PASS_FIELDS).lean();
}

/** Without ids: everyone who was sent their pass and has an address. → { docs, targets (no RSVP yet) } */
async function nudgeTargets(ids) {
  const filter = ids ? { _id: { $in: ids }, ...SPEAKER_SCOPE } : { ...SPEAKER_SCOPE, passEmailSentAt: { $ne: null } };
  const docs = (await Attendee.find(filter).select(SPEAKER_PASS_FIELDS).lean()).filter((d) => passRecipients(d).length);
  const rsvps = await speakerRsvps(docs.map((d) => d.ticketId));
  return { docs, targets: docs.filter((d) => !rsvps.has(String(d.ticketId).toLowerCase())) };
}

// The wording a nudge starts from. → { defaults: { subject, headline, message }, cc }
router.get("/speaker-passes/nudge/defaults", async (req, res) => {
  const t = await speakerTemplate();
  res.json({ defaults: NUDGE_COPY, cc: t.cc });
});

// Body: { confirm: "SEND", ids?, cc?, subject?, headline?, message? }. Without ids: everyone sent their
// pass with no RSVP yet. → { sent, failed, skipped (RSVP'd already), failures }. Management.
router.post("/speaker-passes/nudge", requireManagement, async (req, res) => {
  if (req.body?.confirm !== "SEND") return res.status(400).json({ error: "Type SEND to confirm." });
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter(isId).slice(0, 200) : null;
  if (ids && !ids.length) return res.status(400).json({ error: "Pick at least one speaker." });
  if (speakerSendAllRunning) return res.status(409).json({ error: "A send to speakers is already running." });
  const opts = await nudgeOptions({ ...req.body, to: undefined });
  if (!opts.ok) return res.status(400).json({ error: opts.error });
  speakerSendAllRunning = true;
  try {
    const { docs, targets } = await nudgeTargets(ids);
    const site = await loadWebsite();
    const { sent, failed } = await sendSequentially(targets, (d) => nudgeSpeaker(d, { ...opts, site }), { delayMs: PROFILE_SEND_GAP_MS });
    await audit(req, "speaker_nudge_all", "ticket", "", `nudged ${sent.length}, failed ${failed.length}, skipped ${docs.length - targets.length} (RSVP'd)`);
    res.json({
      sent: sent.length, failed: failed.length, skipped: docs.length - targets.length,
      failures: failed.map(({ item, error }) => ({ id: String(item._id), name: item.name, email: item.email, error })),
    });
  } finally {
    speakerSendAllRunning = false;
  }
});

// → { to, toList, cc, subject, html, text }: one nudge as it would go, with unsaved edits (same body as /nudge).
router.post("/speaker-passes/:id/nudge/preview", async (req, res) => {
  const a = await findSpeakerPass(req.params.id);
  if (!a) return res.status(404).json({ error: "Speaker pass not found" });
  const opts = await nudgeOptions(req.body || {});
  if (!opts.ok) return res.status(400).json({ error: opts.error });
  const row = speakerPassRow((await livePass(a)).doc);
  const to = opts.to || row.emails;
  const { subject, html, text } = await speakerPassEmailFor(row, { inline: true, copy: nudgeWording(a, opts) });
  res.json({ to: to.join(", "), toList: to, cc: opts.cc.filter((e) => !to.includes(e)), subject, html, text });
});

// Nudges one speaker. Body (optional): { to, cc, subject, headline, message }. Management.
router.post("/speaker-passes/:id/nudge", requireManagement, async (req, res) => {
  const a = await findSpeakerPass(req.params.id);
  if (!a) return res.status(404).json({ error: "Speaker pass not found" });
  const opts = await nudgeOptions(req.body || {});
  if (!opts.ok) return res.status(400).json({ error: opts.error });
  const to = opts.to || passRecipients(a);
  if (!to.length) return res.status(400).json({ error: "Add the speaker's email first." });
  let updated;
  try {
    updated = await nudgeSpeaker(a, { ...opts, to });
  } catch (err) {
    await audit(req, "speaker_nudge_failed", "ticket", a.ticketId, `${a.name} → ${to.join(", ")}: ${err?.message || err}`);
    return res.status(502).json({ error: `Couldn't send: ${err?.message || "the email service refused it"}` });
  }
  await audit(req, "speaker_nudge", "ticket", a.ticketId, `${a.name} → ${to.join(", ")}${opts.cc.length ? ` (cc ${opts.cc.join(", ")})` : ""}`);
  const live = await livePass(updated || a);
  res.json({ row: { ...speakerPassRow(live.doc), sessionsSource: live.source, onWebsite: live.onWebsite } });
});

// Emails every pass that has an email and hasn't been sent to it. Body must be { confirm: "SEND" }.
// → { sent, failed, skipped, failures: [{ id, name, email, error }] }
router.post("/speaker-passes/send-all", requireManagement, async (req, res) => {
  if (req.body?.confirm !== "SEND") return res.status(400).json({ error: 'Type SEND to confirm.' });
  if (speakerSendAllRunning) return res.status(409).json({ error: "A send to all speakers is already running." });
  speakerSendAllRunning = true;
  try {
    const all = await Attendee.find(SPEAKER_SCOPE).select(SPEAKER_PASS_FIELDS).lean();
    const ready = readyToSend(all);
    const opts = sendOptions({}, await speakerTemplate());
    const { sent, failed } = await sendSequentially(ready, (d) => sendSpeakerPass(d, opts), { delayMs: PROFILE_SEND_GAP_MS });
    await audit(req, "speaker_pass_send_all", "ticket", "", `sent ${sent.length}, failed ${failed.length}, skipped ${all.length - ready.length}`);
    res.json({
      sent: sent.length, failed: failed.length, skipped: all.length - ready.length,
      failures: failed.map(({ item, error }) => ({ id: String(item._id), name: item.name, email: item.email, error })),
    });
  } finally {
    speakerSendAllRunning = false;
  }
});

// Body: { keys: ["u:<userId>:<ticketId>" | "g:<ticketId>", …], hidden: true|false }
router.post("/tickets/hide", async (req, res) => {
  const keys = Array.isArray(req.body?.keys) ? req.body.keys : [];
  const hidden = req.body?.hidden !== false;
  if (!keys.length) return res.status(400).json({ error: "No tickets selected" });
  const changed = await setHidden(keys, hidden);
  await audit(req, hidden ? "tickets_hide" : "tickets_unhide", "ticket", "", `${changed} ticket(s): ${keys.slice(0, 20).join(", ")}`);
  // A hidden pass no longer counts (nor what it includes): every open check-in desk reads its list again.
  if (changed) await deskGuestChanged({ ticketIds: keys.map((k) => String(k).split(":").pop()), user: req.user });
  res.json({ changed });
});

// Hide every duplicate (same email), keeping each person's most recent ticket.
// Body: { preview: true } returns what would be hidden without changing anything.
// Hiding is management only (Dec 6 2026): it changes every staff list and the sales numbers at once.
router.post("/tickets/hide-duplicates", async (req, res) => {
  const rows = await allTicketRows();
  const keys = duplicateKeys(rows);
  if (req.body?.preview) {
    const set = new Set(keys);
    return res.json({ count: keys.length, rows: rows.filter((r) => set.has(r.key)) });
  }
  if (!isManagement(req.user)) return res.status(403).json({ error: "Only management can hide duplicates." });
  const changed = await setHidden(keys, true);
  await audit(req, "tickets_hide_duplicates", "ticket", "", `${changed} duplicate ticket(s)`);
  if (changed) await deskGuestChanged({ ticketIds: keys.map((k) => String(k).split(":").pop()), user: req.user });
  res.json({ changed });
});

/* ---------- Sales analytics ----------
   Revenue comes only from Stripe (what was actually paid, after promo codes,
   before HST, minus refunds), with booths / pavilion / other payments shown
   separately. Ticket counts, buyers and check-ins come from the ticket records. */
router.get("/sales", requireManagement, async (req, res) => {
  const range = ["day", "week", "month", "all"].includes(req.query.range) ? req.query.range : "month";
  const [rows, inventory] = await Promise.all([allTicketRows(), TicketInventory.find().lean()]);
  const prices = Object.fromEntries(inventory.map((t) => [t.tier, t.price || 0]));
  const records = salesSummary(rows, prices, { range });
  const out = {
    ...records,
    inventory: inventory.map((t) => ({ tier: t.tier, price: t.price || 0, sold: t.sold || 0, total: t.total || 0, archived: !!t.archived })),
  };
  let stripe = null;
  try {
    if (!process.env.STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY isn't set on the server");
    const client = new Stripe(process.env.STRIPE_SECRET_KEY);
    stripe = stripeSummary(await stripeRows(client, { force: req.query.refresh === "1" }), { range });
  } catch (err) {
    out.stripeError = err.message || "Couldn't reach Stripe";
  }
  if (stripe) {
    const checkins = Object.fromEntries(records.byTier.map((t) => [t.tier, t.checkedIn]));
    out.source = "stripe";
    out.totals = { ...records.totals, totalRevenue: stripe.ticketRevenue, paidTickets: stripe.paidTickets };
    out.sales = stripe.sales;
    out.byTier = stripe.byTier.map((t) => ({ ...t, checkedIn: checkins[t.tier] || 0 }));
    out.recent = stripe.recent;
    out.revenueBreakdown = stripe.breakdown;
    out.note = "Ticket revenue is synced from Stripe: what buyers actually paid after promo codes, before HST, minus refunds. " +
      "Booths, pavilion deposits and other Stripe payments are listed separately and are not counted as ticket sales. " +
      "Sponsorships invoiced outside Stripe aren't included. Refreshes every 5 minutes.";
  } else {
    out.source = "records";
    out.totals = { ...records.totals, totalRevenue: null };
    out.sales = records.sales.map((b) => ({ ...b, revenue: null }));
    out.byTier = records.byTier.map((t) => ({ ...t, revenue: null }));
    out.note = "Revenue unavailable: couldn't read Stripe. Ticket counts come from ticket records.";
  }
  res.json(out);
});

/* ---------- Inventory recount ----------
   The "sold" counters drifted (old webhook retries, duplicate imports).
   Recount from real tickets: visible pass tickets per tier (hidden test /
   duplicate tickets excluded) + paid booth orders from Stripe.
   Body { preview: true } shows the changes without saving. */
router.post("/inventory/recount", requireManagement, async (req, res) => {
  const [rows, inventory] = await Promise.all([allTicketRows(), TicketInventory.find()]);
  let booths = {}, boothNote = "";
  try {
    if (!process.env.STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY isn't set");
    for (const r of await stripeRows(new Stripe(process.env.STRIPE_SECRET_KEY))) {
      if (r.category === "booths" && r.tier) booths[r.tier] = (booths[r.tier] || 0) + 1;
    }
  } catch (e) { booths = null; boothNote = `Booths left unchanged: ${e.message}`; }
  const target = recountSold(rows, booths || {});
  const changes = [];
  for (const t of inventory) {
    const isBooth = t.tier.startsWith("booth-");
    if (isBooth && booths === null) continue;            // can't verify booths without Stripe
    const next = target[t.tier] || 0;
    if (next !== (t.sold || 0)) changes.push({ tier: t.tier, from: t.sold || 0, to: next, archived: !!t.archived });
  }
  if (req.body?.preview) return res.json({ changes, boothNote });
  for (const c of changes) {
    const doc = inventory.find((t) => t.tier === c.tier);
    doc.sold = c.to;
    if ((doc.total || 0) < c.to) doc.total = c.to;       // never leave sold above the allocation
    await doc.save();
  }
  await audit(req, "inventory_recount", "inventory", "", changes.map((c) => `${c.tier} ${c.from}→${c.to}`).join(", ") || "no changes");
  res.json({ changes, boothNote });
});

export default router;
