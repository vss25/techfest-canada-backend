import express from "express";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Attendee from "../models/Attendee.js";
import { normalizeTicketId, lastNameMatches, latestTicket, makeLimiter, SHARED_ADDRESS, ticketGuesses, ticketGuessKey } from "../services/ticketAccess.js";
import { canUseStaffSignIn, effectiveTypes, isStaff, isVolunteer } from "../services/teamRoles.js";
import { tokenClaims, cleanVia, VIA_TICKET } from "../services/signInMethod.js";

/* A ticket ID never opens an account that can use the apps' staff sign-in (canUseStaffSignIn: role admin / volunteer,
   or the Staff / Volunteer type staff gave an attendee account in Admin › People): those accounts can check people in.
   They sign in with an emailed code or their password. */
const teamPasswordOnly = (u) => (isVolunteer(u) || (!isStaff(u) && !effectiveTypes(u).includes("staff"))
  ? "Volunteer accounts sign in with a code sent to their email or their password."
  : "Staff accounts sign in with a code sent to their email or their password.");

/* =========================================================
   Mounted at /api/auth alongside routes/auth.js (website auth):
   POST /api/auth/ticket-login  { lastName, ticketId }  → { token, created }
   POST /api/auth/claim-ticket  { lastName, ticketId }  (Bearer) → { user }
   POST /api/auth/refresh       (Bearer)                → { token }
========================================================= */

const router = express.Router();
// Per address, sized for a venue's shared Wi-Fi (SHARED_ADDRESS: one public IP for the whole room).
const limiter = makeLimiter(SHARED_ADDRESS);
const claimLimiter = makeLimiter({ max: 8, windowMs: 15 * 60 * 1000 }); // per account
// Per ticket too (`ticketGuesses`, 5 last names per 15 min), so guessing one person's last name
// can't be spread across addresses. The website RSVP (routes/rsvp.js) checks the same pair and
// draws on the same budget.
const APP_TOKEN_TTL = "30d";
const NO_MATCH = "That ticket ID and last name don't match a TTFC ticket.";
// Dec 10 2026 (the owner: a refund must remove access): a refunded pass (services/refunds.js) signs nobody in and
// can't be linked. Said only after the last name matched, like the other answers about a real ticket.
const REFUNDED = "This ticket was refunded, so it can't be used. Contact enquire@thetechfestival.com if that's a mistake.";
const isRefunded = (found) => !!(found?.ticket?.refundedAt || found?.attendee?.refundedAt);
/** A ticket on an account whose pass record was refunded (the copy on the account may be older than the refund). */
async function refundedOnRecord(found) {
  if (isRefunded(found)) return true;
  if (found?.kind !== "user") return false;
  const record = await Attendee.findOne({ ticketId: found.ticketId }).select("refundedAt").lean();
  return !!record?.refundedAt;
}

/** 30-day app JWT. `via`: how they signed in ("email" | "ticket"; none = password),
    see services/signInMethod.js. The admin panel only takes password tokens. */
function sign(user, { via, expiresIn = APP_TOKEN_TTL } = {}) {
  return jwt.sign(tokenClaims(user, via), process.env.JWT_SECRET, { expiresIn });
}

async function sessionFromToken(req) {
  const h = req.headers.authorization;
  if (!h) return null;
  try {
    const decoded = jwt.verify(h.split(" ")[1], process.env.JWT_SECRET);
    const user = await User.findById(decoded.id);
    return user ? { user, decoded } : null;
  } catch {
    return null;
  }
}

async function userFromToken(req) {
  return (await sessionFromToken(req))?.user || null;
}

/** Finds a ticket in users' tickets first, then guest Attendee records. */
async function findTicket(rawId) {
  const id = normalizeTicketId(rawId);
  if (!id || id.length < 6) return null;
  const variants = [...new Set([id, id.toUpperCase(), String(rawId || "").trim()])];
  const owner = await User.findOne({ "tickets.ticketId": { $in: variants } });
  if (owner) {
    const ticket = owner.tickets.find((t) => variants.includes(t.ticketId));
    return { kind: "user", owner, ticket, ticketId: ticket.ticketId };
  }
  const attendee = await Attendee.findOne({ ticketId: { $in: variants } });
  if (attendee) return { kind: "attendee", attendee, ticketId: attendee.ticketId };
  return null;
}

function ticketFromAttendee(a) {
  return {
    ticketId: a.ticketId,
    type: a.ticketType,
    // The pass's event goes with it (Dec 10 2026; see services/passAutoLink.js ticketFromPass).
    ...(a.eventKey ? { eventKey: a.eventKey } : {}),
    purchaseDate: a.purchaseDate || new Date(),
    checkedIn: !!a.checkedIn,
    checkedInAt: a.checkedInAt,
    // What they told us at checkout comes along, so the app doesn't ask again.
    ...(a.details ? { details: a.details } : {}),
  };
}

/** Last name check for a ticket held by an account: the account's current name, the name
    given at checkout (ticket details), or the name on the original purchase (Attendee). */
async function ticketNameMatches(found, lastName) {
  if (lastNameMatches(found.owner.name, lastName)) return true;
  const d = found.ticket?.details || {};
  if (d.lastName && lastNameMatches(d.lastName, lastName)) return true;
  if (d.firstName || d.lastName) {
    if (lastNameMatches([d.firstName, d.lastName].filter(Boolean).join(" "), lastName)) return true;
  }
  const original = await Attendee.findOne({ ticketId: found.ticketId }).select("name").lean();
  return !!original && lastNameMatches(original.name, lastName);
}

function hasTicket(user, ticketId) {
  return (user.tickets || []).some((t) => t.ticketId === ticketId);
}

/* ---------- Sign in with last name + ticket ID ---------- */
router.post("/ticket-login", async (req, res) => {
  try {
    const key = `${req.ip}`;
    if (!limiter.hit(key)) return res.status(429).json({ error: "Too many attempts. Try again in 15 minutes." });

    const { lastName, ticketId } = req.body || {};
    if (typeof lastName !== "string" || typeof ticketId !== "string" || !lastName.trim() || !ticketId.trim()) {
      return res.status(400).json({ error: "Last name and ticket ID are required." });
    }
    if (!ticketGuesses.hit(ticketGuessKey(ticketId), lastName)) return res.status(429).json({ error: "Too many attempts. Try again in 15 minutes." });

    const found = await findTicket(ticketId);
    if (!found) return res.status(401).json({ error: NO_MATCH });

    if (found.kind === "user") {
      // The name on the ticket itself also counts, so changing your profile name can't lock you out.
      if (!(await ticketNameMatches(found, lastName))) return res.status(401).json({ error: NO_MATCH });
      if (await refundedOnRecord(found)) return res.status(403).json({ code: "refunded", error: REFUNDED });
      // Staff accounts reach the admin panel and volunteers can check tickets in: a ticket ID
      // never opens them. They sign in with an emailed code or their password.
      if (canUseStaffSignIn(found.owner)) return res.status(400).json({ error: teamPasswordOnly(found.owner) });
      limiter.reset(key);
      return res.json({ token: sign(found.owner, { via: VIA_TICKET }), created: false });
    }

    const a = found.attendee;
    if (!lastNameMatches(a.name, lastName)) return res.status(401).json({ error: NO_MATCH });
    if (a.refundedAt) return res.status(403).json({ code: "refunded", error: REFUNDED });

    // Guest purchase → the account for that email (create one if needed).
    let user = a.claimedBy ? await User.findById(a.claimedBy) : null;
    if (!user && a.email) user = await User.findOne({ email: String(a.email).toLowerCase() });
    // Same rule as above: a ticket ID never opens a staff account (staff-issued passes such as
    // Speaker Passes can carry a staff member's email).
    if (user && canUseStaffSignIn(user)) return res.status(400).json({ error: teamPasswordOnly(user) });
    let created = false;
    if (!user) {
      user = new User({
        name: a.name,
        email: String(a.email || `${a.ticketId}@ticket.thetechfestival.com`).toLowerCase(),
        provider: "ticket",
        tickets: [],
      });
      created = true;
    }
    if (!hasTicket(user, a.ticketId)) user.tickets.push(ticketFromAttendee(a));
    await user.save();
    if (!a.claimedBy) { a.claimedBy = user._id; await a.save(); }

    limiter.reset(key);
    res.json({ token: sign(user, { via: VIA_TICKET }), created });
  } catch (err) {
    console.error("TICKET LOGIN ERROR:", err);
    res.status(500).json({ error: "Server error" });
  }
});

/* ---------- Link a ticket bought under another email ---------- */
router.post("/claim-ticket", async (req, res) => {
  try {
    const me = await userFromToken(req);
    if (!me) return res.status(401).json({ error: "Unauthorized" });
    if (!claimLimiter.hit(`claim:${me._id}`)) return res.status(429).json({ error: "Too many attempts. Try again in 15 minutes." });

    const { lastName, ticketId } = req.body || {};
    if (!lastName || !ticketId) return res.status(400).json({ error: "Last name and ticket ID are required." });

    const found = await findTicket(ticketId);
    if (!found) return res.status(404).json({ error: NO_MATCH });

    if (found.kind === "user") {
      if (String(found.owner._id) === String(me._id)) return res.json({ user: await User.findById(me._id).select("-password"), already: true });
      // The name on the original purchase also counts (a linked guest ticket keeps it).
      const original = await Attendee.findOne({ ticketId: found.ticketId }).select("name").lean();
      if (!lastNameMatches(found.owner.name, lastName) && !lastNameMatches(original?.name, lastName)) {
        return res.status(404).json({ error: NO_MATCH });
      }
      if (await refundedOnRecord(found)) return res.status(403).json({ code: "refunded", error: REFUNDED });
      // Only move tickets off auto-created ticket accounts, never off a real account.
      if (found.owner.provider !== "ticket" || found.owner.password) {
        return res.status(409).json({ error: "This ticket is already linked to another TTFC account. Contact enquire@thetechfestival.com to move it." });
      }
      const t = found.ticket.toObject ? found.ticket.toObject() : found.ticket;
      found.owner.tickets = found.owner.tickets.filter((x) => x.ticketId !== found.ticketId);
      await found.owner.save();
      me.tickets.push({ ticketId: t.ticketId, type: t.type, ...(t.eventKey ? { eventKey: t.eventKey } : {}), purchaseDate: t.purchaseDate, checkedIn: t.checkedIn, checkedInAt: t.checkedInAt });
      await me.save();
      await Attendee.updateOne({ ticketId: found.ticketId }, { $set: { claimedBy: me._id } });
      return res.json({ user: await User.findById(me._id).select("-password") });
    }

    const a = found.attendee;
    if (!lastNameMatches(a.name, lastName)) return res.status(404).json({ error: NO_MATCH });
    if (a.refundedAt) return res.status(403).json({ code: "refunded", error: REFUNDED });
    if (a.claimedBy && String(a.claimedBy) !== String(me._id)) {
      const holder = await User.findById(a.claimedBy);
      if (holder && (holder.provider !== "ticket" || holder.password)) {
        return res.status(409).json({ error: "This ticket is already linked to another TTFC account. Contact enquire@thetechfestival.com to move it." });
      }
      if (holder) {
        holder.tickets = holder.tickets.filter((x) => x.ticketId !== a.ticketId);
        await holder.save();
      }
    }
    if (!hasTicket(me, a.ticketId)) me.tickets.push(ticketFromAttendee(a));
    await me.save();
    a.claimedBy = me._id;
    await a.save();
    res.json({ user: await User.findById(me._id).select("-password") });
  } catch (err) {
    console.error("CLAIM TICKET ERROR:", err);
    res.status(500).json({ error: "Server error" });
  }
});

/* ---------- Keep the app signed in (sliding 30-day token) ---------- */
// Keeps how they signed in: a refreshed email or pass-ID token never becomes a password token.
router.post("/refresh", async (req, res) => {
  const session = await sessionFromToken(req);
  if (!session) return res.status(401).json({ error: "Invalid token" });
  res.json({ token: sign(session.user, { via: cleanVia(session.decoded.via) }) });
});

export default router;
export { latestTicket, sign as signAppToken, ticketFromAttendee, hasTicket, findTicket, ticketNameMatches };
