import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import axios from "axios";

import User from "../models/User.js";
import { sendResetPasswordEmail } from "../services/emailService.js";
import { makeLimiter, SHARED_ADDRESS } from "../services/ticketAccess.js";
import Attendee from "../models/Attendee.js";
import { withCheckoutProfile } from "../services/onboardingProfile.js";
import { canUseStaffSignIn } from "../services/teamRoles.js";
import { accessOf } from "../services/rightsStore.js";
import { ticketsWithExtras, EXTRA_FIELDS, EXTRA_SELECT } from "../services/passExtras.js";
import { inclusionsForTickets } from "../services/eventPassType.js";
import { profileTagOf } from "../services/profileTag.js";
import { spotsOf } from "../services/availability.js";
import { avatarFor } from "../services/socialHelpers.js";
import { tokenClaims, VIA_GOOGLE, VIA_LINKEDIN } from "../services/signInMethod.js";
import { autoLinkPasses } from "../services/passAutoLink.js";
import { RESET_MS, RESET_SENT, newResetToken, hashResetToken, isResetToken, isStaffAccount, mayResetFrom, resetLinkFor, passwordProblem } from "../services/passwordReset.js";
import { recordActivitySafe } from "../services/staffActivity.js"; // Settings › Staff activity: panel sign-ins

// Request bodies are untrusted: only plain strings reach a query (no {"$ne": …}).
const cleanEmail = (v) => (typeof v === "string" ? v.trim().toLowerCase().slice(0, 200) : "");
const loginPerIp = makeLimiter(SHARED_ADDRESS); // a venue shares one address; loginPerEmail stops guessing
const loginPerEmail = makeLimiter({ max: 8, windowMs: 15 * 60 * 1000 });
const BAD_LOGIN = "Incorrect email or password.";
// The website's Google client is public (it's in the page source); the env list
// adds the apps' clients. Tokens minted for any other app are refused.
const WEB_GOOGLE_CLIENT_ID = "676399067827-8rri9ibgjqonjfs5ov6laul096rj1m7o.apps.googleusercontent.com";

const router = express.Router();

/* ================= REGISTER ================= */

router.post("/register", async (req, res) => {
  try {

    // Everyone who registers is an attendee. Staff are only ever made from the
    // admin panel (Staff accounts), never by whatever a request asks for.
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 120) : "";
    const email = cleanEmail(req.body?.email);
    const password = req.body?.password;
    if (!name || !email || typeof password !== "string" || password.length < 6) {
      return res.status(400).json({ error: "Name, email and a password of at least 6 characters are required" });
    }

    const existingUser = await User.findOne({ email });

    if (existingUser) {
      return res.status(400).json({ error: "User already exists" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const user = await User.create({
      name,
      email,
      password: hashedPassword,
      provider: "local",
      role: "user"
    });

    const token = jwt.sign(
      { id: user._id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    res.json({ token });

  } catch (err) {

    console.error("REGISTER ERROR:", err);
    res.status(500).json({ error: "Registration failed" });

  }
});


/* ================= LOGIN ================= */

router.post("/login", async (req, res) => {

  try {

    const email = cleanEmail(req.body?.email);
    const password = req.body?.password;
    if (!email || typeof password !== "string" || !password) {
      return res.status(400).json({ error: BAD_LOGIN });
    }
    // Slow down password guessing (per address and per account).
    if (!loginPerIp.hit(`ip:${req.ip}`) || !loginPerEmail.hit(`e:${email}`)) {
      return res.status(429).json({ error: "Too many sign-in attempts. Please wait 15 minutes and try again." });
    }

    const user = await User.findOne({ email });

    // One message for "no account" and "wrong password" so emails can't be probed.
    const validPassword = !!user?.password && await bcrypt.compare(password, user.password);
    if (!user || !validPassword) {
      return res.status(400).json({ error: BAD_LOGIN });
    }
    loginPerEmail.reset(`e:${email}`);
    // Passes sent to their email (Give a pass, a Speaker Pass) go on their account (services/passAutoLink.js):
    // staff sign in with a password, never with the emailed code that used to link them. Never fails the sign-in.
    await autoLinkPasses(user, { trigger: "password sign-in" });

    // The apps' "Staff sign-in" sends staffOnly: attendees sign in there with a link or
    // their ticket ID, so a password only works for staff and volunteer accounts (role
    // admin / volunteer, or the staff / volunteer person type: canUseStaffSignIn).
    // What they can do after that comes from their app rights (services/appRights.js).
    if (req.body?.staffOnly === true && !canUseStaffSignIn(user)) {
      return res.status(403).json({ error: "This sign-in is for TTFC staff and volunteers. Attendees: use a sign-in link or your ticket ID." });
    }

    const token = jwt.sign(
      { id: user._id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    // Staff activity: the admin panel's sign-in (body.panel "admin") starts a new session. Never fails the sign-in.
    if (req.body?.panel === "admin" && user.role === "admin") recordActivitySafe(user._id, "signin");

    res.json({ token });

  } catch (err) {

    console.error("LOGIN ERROR:", err);
    res.status(500).json({ error: "Login failed" });

  }
});


/* ================= GET CURRENT USER ================= */

router.get("/me", async (req, res) => {

  try {

    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const token = authHeader.split(" ")[1];

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    let user = await User.findById(decoded.id).select("-password -resetPasswordToken -resetPasswordExpires");

    if (!user) {
      return res.status(401).json({ error: "Invalid token" });
    }
    // Passes sent to their email since they last looked (services/passAutoLink.js, Oct 24 2026): on their account
    // now, so the apps show the real pass, never "Link your pass". The apps read this on launch and every refresh.
    if ((await autoLinkPasses(user, { trigger: "app refresh" })).length) {
      user = await User.findById(decoded.id).select("-password -resetPasswordToken -resetPasswordExpires");
    }

    // Fill profile gaps from the website checkout answers (incl. guest tickets
    // they've since claimed) so the apps never ask for them twice.
    const claimed = await Attendee.find({ claimedBy: user._id, details: { $exists: true } }).select("details purchaseDate").lean();
    // `types`: their effective person types (attendee included), `rights`: what they may do in
    // the app (services/appRights.js). Same values as GET /api/social/me.
    const { types, vip, rights } = await accessOf(user);
    const profile = withCheckoutProfile(user.toObject(), claimed);
    // Each ticket's `cxoBreakfast` (true / false: its CxO Breakfasts) and `inclusions` (everything it includes, with
    // the pass extras staff switched on or off for it: luncheons, Gala Dinner, Awards Night, CxO Breakfasts), from
    // staff's switches on the ticket (the account's, else its Attendee row's) or automatic (services/passExtras.js:
    // the CxO Breakfasts also for speakers and VIPs; Media: all four on any pass). The apps and the web app read them.
    // `profileTag`: the colour of their own Profile page ({ key, label } | null, services/profileTag.js).
    const ids = (profile.tickets || []).map((t) => t?.ticketId).filter(Boolean);
    const switched = ids.length
      ? await Attendee.find({ ticketId: { $in: ids }, $or: EXTRA_FIELDS.map((f) => ({ [f]: { $in: [true, false] } })) }).select(`ticketId ${EXTRA_SELECT}`).lean()
      : [];
    // Dec 10 2026: a pass for an event after 2026 lists its ticket type's own inclusions (Admin › Tickets & prices,
    // the website's lines), not the 2026 list in code (services/eventPassType.js). 2026 passes are unchanged. A
    // failed read keeps the answer going with the older list.
    const typeInclusions = await inclusionsForTickets(profile.tickets).catch((err) => { console.error("PASS INCLUSIONS READ ERROR:", err?.message || err); return null; });
    res.json({
      ...profile, tickets: ticketsWithExtras(profile.tickets, { types, vip, attendees: switched, typeInclusions }), types, rights,
      availabilitySpots: spotsOf(profile),   // where they'll be per block (services/availability.js)
      // Their uploaded photo, else (a speaker) their website photo: the apps read avatarUrl before avatarVersion.
      avatarUrl: avatarFor(user),
      profileTag: profileTagOf(user.toObject(), { types, vip }),
    });

  } catch (err) {

    res.status(401).json({ error: "Invalid token" });

  }
});


/* ================= GOOGLE LOGIN ================= */

router.post("/google", async (req, res) => {

  try {

    const { credential } = req.body;
    if (!credential) return res.status(400).json({ error: "credential required" });

    const googleRes = await axios.get(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
    );

    const { email, name, aud, email_verified } = googleRes.data;

    // Only tokens minted for our own OAuth clients (website + apps). Without
    // this, a token any other app collected for the person would sign them in.
    // GOOGLE_CLIENT_IDS (comma-separated) adds the app clients.
    const allowed = [WEB_GOOGLE_CLIENT_ID, ...(process.env.GOOGLE_CLIENT_IDS || "").split(",")]
      .map((s) => s.trim()).filter(Boolean);
    if (!allowed.includes(aud)) {
      console.error("GOOGLE AUTH: token audience not allowed:", aud);
      return res.status(401).json({ error: "Google token not issued for this app" });
    }
    if (email_verified === "false" || email_verified === false || !email) {
      return res.status(401).json({ error: "Google email not verified" });
    }

    let user = await User.findOne({ email: String(email).toLowerCase() });

    if (!user) {

      user = await User.create({
        name,
        email,
        provider: "google"
      });

    }

    // Marked as a Google sign-in (services/signInMethod.js): never a password token, so the volunteer panel
    // refuses it; staff open the admin panel with it as before.
    const token = jwt.sign(
      tokenClaims(user, VIA_GOOGLE),
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    res.json({ token });

  } catch (err) {

    console.error("GOOGLE AUTH ERROR:", err);
    res.status(500).json({ error: "Google login failed" });

  }

});


/* ================= LINKEDIN AUTH ================= */

router.get("/linkedin", (req, res) => {

  const state = crypto.randomBytes(16).toString("hex");

  const linkedinAuthURL =
    "https://www.linkedin.com/oauth/v2/authorization" +
    "?response_type=code" +
    `&client_id=${process.env.LINKEDIN_CLIENT_ID}` +
    `&redirect_uri=${encodeURIComponent(process.env.LINKEDIN_REDIRECT_URI)}` +
     "&scope=openid%20profile%20email" +
    `&state=${state}`;
console.log("LinkedIn auth URL:", linkedinAuthURL);
  res.redirect(linkedinAuthURL);

});


router.get("/linkedin/callback", async (req, res) => {

  console.log("LinkedIn callback query:", req.query);

  try {

    const { code } = req.query;

    if (!code) {
      console.error("LinkedIn OAuth failed: missing code");
      return res.redirect(`${process.env.FRONTEND_URL}/auth-error`);
    }

    /* ===== Exchange authorization code for access token ===== */

    const tokenRes = await axios.post(
      "https://www.linkedin.com/oauth/v2/accessToken",
      new URLSearchParams({
        grant_type: "authorization_code",
        code: code,
        redirect_uri: process.env.LINKEDIN_REDIRECT_URI,
        client_id: process.env.LINKEDIN_CLIENT_ID,
        client_secret: process.env.LINKEDIN_CLIENT_SECRET
      }),
      {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        }
      }
    );

    const accessToken = tokenRes.data.access_token;

    /* ===== Get LinkedIn user info (OpenID endpoint) ===== */

    const userInfoRes = await axios.get(
      "https://api.linkedin.com/v2/userinfo",
      {
        headers: {
          Authorization: `Bearer ${accessToken}`
        }
      }
    );

    const { name, email } = userInfoRes.data;

    /* ===== Find or create user ===== */

    let user = await User.findOne({ email });

    if (!user) {
      user = await User.create({
        name,
        email,
        provider: "linkedin"
      });
    }

    /* ===== Create JWT ===== */

    // Marked as a LinkedIn sign-in (services/signInMethod.js), like Google's.
    const token = jwt.sign(
      tokenClaims(user, VIA_LINKEDIN),
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    /* ===== Redirect to frontend ===== */

    res.redirect(`${process.env.FRONTEND_URL}/auth-success?token=${token}`);

  } catch (err) {

    console.error(
      "LinkedIn OAuth Error:",
      err.response?.data || err.message
    );

    res.redirect(`${process.env.FRONTEND_URL}/auth-error`);

  }

});
/* ================= UPDATE PROFILE ================= */

router.put("/profile", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const token = authHeader.split(" ")[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    const { name, email } = req.body;

    const user = await User.findById(decoded.id);

    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    if (name) user.name = name;
    if (email) {
      const emailExists = await User.findOne({ email, _id: { $ne: user._id } });
      if (emailExists) {
        return res.status(400).json({ error: "Email already in use" });
      }
      user.email = email.toLowerCase();
    }

    await user.save();

    res.json({
      success: true,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  } catch (err) {
    console.error("PROFILE UPDATE ERROR:", err);
    res.status(500).json({ error: "Server error" });
  }
});

/* ================= CHANGE PASSWORD ================= */

router.put("/change-password", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const token = authHeader.split(" ")[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: "Current and new password required" });
    }

    const user = await User.findById(decoded.id);

    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    if (user.provider !== "local") {
      return res.status(400).json({ error: "Password change not available for OAuth accounts" });
    }

    const validPassword = await bcrypt.compare(currentPassword, user.password);

    if (!validPassword) {
      return res.status(400).json({ error: "Current password is incorrect" });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    user.password = hashedPassword;
    await user.save();

    res.json({ success: true, message: "Password changed successfully" });
  } catch (err) {
    console.error("CHANGE PASSWORD ERROR:", err);
    res.status(500).json({ error: "Server error" });
  }
});

/* ================= FORGOT PASSWORD ================= */
// services/passwordReset.js has the rules. Same answer whether or not the email has an account.

const resetPerIp = makeLimiter({ max: 20, windowMs: 15 * 60 * 1000 });
const resetPerEmail = makeLimiter({ max: 3, windowMs: 15 * 60 * 1000 });
const resetTries = makeLimiter({ max: 20, windowMs: 15 * 60 * 1000 });

router.post("/forgot-password", async (req, res) => {
  try {
    const email = cleanEmail(req.body?.email);
    if (!resetPerIp.hit(`i:${req.ip}`)) {
      return res.status(429).json({ error: "Too many requests. Try again in 15 minutes." });
    }
    if (!email || !resetPerEmail.hit(`e:${email}`)) return res.json({ message: RESET_SENT });

    const user = await User.findOne({ email });
    if (!user || user.banned) return res.json({ message: RESET_SENT });
    // From the admin sign-in, only accounts added in the panel (staff, management, volunteers) get a
    // link (Nov 18 2026: "only approved people"). Anyone else gets the same answer and no email.
    const admin = req.body?.admin === true;
    if (!mayResetFrom(user, { admin })) return res.json({ message: RESET_SENT });

    const token = newResetToken();
    user.resetPasswordToken = hashResetToken(token);
    user.resetPasswordExpires = new Date(Date.now() + RESET_MS);
    await user.save();

    const link = resetLinkFor(user, token, { base: process.env.FRONTEND_URL, admin });
    await sendResetPasswordEmail(user.email, link, { staff: admin });

    res.json({ message: RESET_SENT });
  } catch (err) {
    console.error("FORGOT PASSWORD ERROR:", err?.message || err);
    res.status(500).json({ error: "Server error" });
  }
});


/* ================= RESET PASSWORD ================= */

router.post("/reset-password/:token", async (req, res) => {
  try {
    const { token } = req.params;
    const { password } = req.body || {};
    if (!resetTries.hit(`i:${req.ip}`)) {
      return res.status(429).json({ error: "Too many tries. Try again in 15 minutes." });
    }
    const problem = passwordProblem(password);
    if (problem) return res.status(400).json({ error: problem });
    if (!isResetToken(token)) return res.status(400).json({ error: "This reset link is invalid or has expired. Ask for a new one." });

    // Links sent before Nov 18 2026 stored the token itself; they expire within the hour.
    const user = await User.findOne({
      resetPasswordToken: { $in: [hashResetToken(token), token] },
      resetPasswordExpires: { $gt: new Date() },
    });
    if (!user) return res.status(400).json({ error: "This reset link is invalid or has expired. Ask for a new one." });

    user.password = await bcrypt.hash(password, 10);
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    await user.save();
    loginPerEmail.reset(`e:${user.email}`);

    res.json({ message: "Password reset successful", staff: isStaffAccount(user) });
  } catch (err) {
    console.error("RESET PASSWORD ERROR:", err?.message || err);
    res.status(500).json({ error: "Server error" });
  }
});

/* (The temporary PUT /set-role route was removed: it let any token that claimed
   "admin" hand out admin rights. Staff are managed in the admin panel.) */

export default router;
