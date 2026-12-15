import { AppContent } from "../models/Admin.js";
import { mergeMatrix, personAccess } from "./appRights.js";
import { switchOn } from "./liveSwitches.js";
import { loadExhibitors } from "./exhibitorCache.js";
import Attendee from "../models/Attendee.js";
import TicketType from "../models/TicketType.js";
import { buildPassIndex, OLD_EVENT } from "./passAccess.js";

/* =========================================================
   Where the app rights matrix lives: one AppContent row
   (key "app.rights", value = { type: { right: bool } }). Not in
   CONTENT_KEYS, so /api/app/content never sends it. Cached for
   10 s like the other switches; a save clears this process's copy.
   Rules in services/appRights.js.
========================================================= */

export const RIGHTS_KEY = "app.rights";
const TTL = 10_000;
let cached = null;   // { at, matrix, updatedBy, updatedAt }

async function readRow() {
  if (cached && Date.now() - cached.at < TTL) return cached;
  try {
    const doc = await AppContent.findOne({ key: RIGHTS_KEY }).lean();
    cached = { at: Date.now(), matrix: mergeMatrix(doc?.value), updatedBy: doc?.updatedBy || "", updatedAt: doc?.updatedAt || null };
  } catch (err) {
    if (!cached) throw err;   // keep the last known matrix if Mongo hiccups
  }
  return cached;
}

/** The full matrix (defaults merged in). */
export async function loadMatrix() {
  return (await readRow()).matrix;
}

/** { matrix, updatedBy, updatedAt } for the console. */
export async function matrixInfo() {
  const { matrix, updatedBy, updatedAt } = await readRow();
  return { matrix, updatedBy, updatedAt };
}

export async function saveMatrix(matrix, by = "") {
  const value = mergeMatrix(matrix);
  await AppContent.updateOne({ key: RIGHTS_KEY }, { $set: { value, updatedBy: by } }, { upsert: true });
  cached = null;
  return value;
}

export const clearRightsCache = () => { cached = null; };

/** The global app switches that apply on top of the matrix. */
export async function loadFlags() {
  const [allowPosts, allowGroups] = await Promise.all([switchOn("flag.allow_posts"), switchOn("flag.allow_groups")]);
  return { allowPosts, allowGroups };
}

/* App access by pass (services/passAccess.js): who holds which pass, kept for a minute like the exhibitor
   passes. A failed read keeps the last copy; with none, passes decide nothing (everyone keeps today's rights). */
const PASS_TTL = 60_000;
let passCache = { at: 0, index: null };
export async function loadPassIndex() {
  if (passCache.index && Date.now() - passCache.at < PASS_TTL) return passCache.index;
  try {
    const [types, passes] = await Promise.all([
      TicketType.find({}, { eventKey: 1, slug: 1, appAccess: 1, appReach: 1, meetingRequests: 1, prematchedMeetings: 1 }).lean(),
      // Dec 10 2026: refunded passes too (they must count for nothing, also as the copy on an account's tickets),
      // and the email, so a pass not linked yet counts for the account with that email. Unclaimed 2026 passes
      // are still left out: a 2026 pass and no pass are both view-only.
      Attendee.find({ $or: [{ eventKey: { $ne: OLD_EVENT } }, { claimedBy: { $exists: true, $ne: null } }, { refundedAt: { $exists: true, $ne: null } }] })
        .select("claimedBy ticketId ticketType eventKey email refundedAt hiddenByStaff syncDuplicate").lean(),
    ]);
    passCache = { at: Date.now(), index: buildPassIndex(types, passes) };
  } catch (err) {
    console.error("PASS ACCESS READ ERROR:", err?.message || err);
    if (!passCache.index) return null;
  }
  return passCache.index;
}
export const clearPassIndex = () => { passCache = { at: 0, index: null }; };

/** Everything rights checks need, loaded once per request: { matrix, flags, exhibitors, passes }. */
export async function rightsContext() {
  const [matrix, flags, exhibitors, passes] = await Promise.all([loadMatrix(), loadFlags(), loadExhibitors(), loadPassIndex()]);
  return { matrix, flags, exhibitors, passes };
}

/** { types, publicTypes, kind, booth, rights } for one account (loads the context). */
export async function accessOf(user, ctx = null) {
  return personAccess(user, ctx || (await rightsContext()));
}

/** Fields of User that rights checks read (select these when loading someone to check). */
// `email` since Dec 10 2026: a pass not linked yet counts for the account with its email (services/passAccess.js).
export const RIGHTS_SELECT = "name email role tickets types typesOff vip messagesOff requestsOff banned";
