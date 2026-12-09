import express from "express";
import Brochure from "../models/Brochure.js";
import { AppContent } from "../models/Admin.js";
import { makeLimiter } from "../services/ticketAccess.js";
import {
  BROCHURES, validateBrochureRequest, isHoneypotFilled, dedupeSince, websiteBase, brochureUrl,
  salesInbox, attachMaxBytes, loadAttachment, cleanText, botReason,
} from "../services/brochureDownloads.js";
import { sendBrochureEmail, sendBrochureReceiptEmail } from "../services/emailService.js";
import { BROCHURE_URL_KEY, savedSiteFileUrl } from "../services/siteFiles.js";
import { loadEventBrochure } from "../services/eventBrochure.js";

/* Swappable in tests. */
export const brochureDeps = { loadEventBrochure };

/* =========================================================
   Brochure downloads — mounted at /api/brochure
   POST /api/brochure/submit  { firstName, lastName, email, company?, jobTitle?,
                                industry?, phone?, brochure?, page?, referrer?, _hp }
   ---------------------------------------------------------
   Saves the download, answers straight away, then (in the
   background) emails the person the brochure and sends a receipt
   to sales@. The website unlocks the PDF without waiting for this,
   so a slow or failed email never blocks a download.
   Staff see the list in Admin → Brochure downloads (routes/console.js).
   Pure parts: services/brochureDownloads.js, services/brochureEmail.js.
========================================================= */

const router = express.Router();

// server.js trusts one proxy hop, so req.ip is the visitor (a client-sent
// X-Forwarded-For can't be used to dodge the limits).
const clientIp = (req) => String(req.ip || "unknown");

// In memory, reset on restart: only there to blunt bulk spam.
const ipLimiter = makeLimiter({ max: 10, windowMs: 15 * 60 * 1000 });
const emailLimiter = makeLimiter({ max: 5, windowMs: 60 * 60 * 1000 });

const TOO_MANY = "Too many requests. Please try again later or email sales@thetechfestival.com.";

/** Email the brochure, then the sales receipt, and record what happened. Never throws. */
async function deliverBrochure(doc, eventBrochure = null) {
  const brochure = eventBrochure || BROCHURES[doc.brochure];
  const base = websiteBase();
  // The PDF uploaded in Admin › Site settings › Large site files (Sanity CDN), else the website's copy.
  // The uploaded copy replaces the sponsorship brochure only; other PDFs are the website's own.
  const uploaded = brochure.id === "sponsorship" ? await savedSiteFileUrl(BROCHURE_URL_KEY, { AppContent }) : "";
  const link = brochureUrl(brochure, base, uploaded);
  let delivery = "failed";
  let emailError = "";

  try {
    // Attached only when the website's PDF is small enough; otherwise link only.
    const attachment = await loadAttachment(brochure, { base, uploaded, maxBytes: attachMaxBytes() });
    await sendBrochureEmail({ email: doc.email, firstName: doc.firstName, brochure, link, attachment });
    delivery = attachment ? "attached" : "link";
  } catch (err) {
    emailError = String(err?.message || err).slice(0, 300);
    console.error("BROCHURE EMAIL ERROR:", emailError);
  }

  let salesNotified = false;
  try {
    await sendBrochureReceiptEmail({ to: salesInbox(), lead: doc, brochure, delivery });
    salesNotified = true;
  } catch (err) {
    console.error("BROCHURE RECEIPT ERROR:", err?.message || err);
  }

  const sent = delivery !== "failed";
  const set = { emailStatus: sent ? "sent" : "failed", delivery: sent ? delivery : "", emailError, salesNotified };
  if (sent) set.emailedAt = new Date();
  await Brochure.updateOne({ _id: doc._id }, { $set: set }).catch((err) => console.error("BROCHURE STATUS SAVE ERROR:", err?.message || err));
}

router.post("/submit", async (req, res) => {
  try {
    const body = req.body || {};

    // Honeypot: only bots fill the off-screen input. Same answer as a real
    // submission so they don't learn they were caught.
    if (isHoneypotFilled(body)) return res.status(201).json({ success: true, message: "Saved successfully" });

    if (!ipLimiter.hit(clientIp(req))) return res.status(429).json({ success: false, message: TOO_MANY });

    const check = validateBrochureRequest(body);
    if (!check.ok) return res.status(400).json({ success: false, message: check.error, field: check.field });
    const v = check.value;
    // An event's own brochure: only while that event has one uploaded (the website shows the form only then).
    const eventBrochure = v.eventKey ? await brochureDeps.loadEventBrochure(v.eventKey) : null;
    if (v.eventKey && !eventBrochure) return res.status(400).json({ success: false, message: "This brochure isn't available right now. Email sales@thetechfestival.com and we'll send it.", field: "brochure" });

    if (!emailLimiter.hit(v.email)) return res.status(429).json({ success: false, message: TOO_MANY });

    // Bot sign-up: keep the row for review but never email the (usually scraped) address
    // or notify sales. Same answer as a real submission so the bot doesn't adapt.
    const bot = botReason(v, body);
    if (bot) {
      await Brochure.create({
        ...v, userAgent: cleanText(req.headers["user-agent"]).slice(0, 300),
        emailStatus: "blocked", spam: true, spamReason: bot,
      });
      return res.status(201).json({ success: true, message: "Saved successfully", emailed: true, ...(eventBrochure ? { url: eventBrochure.url } : {}) });
    }

    // Same person, same brochure, emailed in the last 10 minutes → save, don't email again.
    const recent = await Brochure.exists({
      email: v.email, brochure: v.brochure, emailStatus: { $in: ["sending", "sent"] }, createdAt: { $gte: dedupeSince() },
    });

    const doc = await Brochure.create({
      ...v,
      ...(eventBrochure ? { eventName: eventBrochure.eventName } : {}),
      userAgent: cleanText(req.headers["user-agent"]).slice(0, 300),
      emailStatus: recent ? "duplicate" : "sending",
    });

    // `url`: the event brochure's PDF, so the page can offer "Download it now" straight away.
    res.status(201).json({ success: true, message: "Saved successfully", emailed: !recent, ...(eventBrochure ? { url: eventBrochure.url } : {}) });

    if (!recent) deliverBrochure(doc, eventBrochure);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.status(500).json({ success: false, message: "Server error" });
  }
});

export default router;
