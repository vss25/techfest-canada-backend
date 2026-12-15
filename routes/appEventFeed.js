import express from "express";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import { makeEventFeed, cleanFeedKey } from "../services/appEventFeed.js";
import { passSummary } from "../services/passAccess.js";
import { loadPassIndex, RIGHTS_SELECT } from "../services/rightsStore.js";

/* =========================================================
   /api/app/events — the apps' event feed (Dec 10 2026, services/appEventFeed.js).
   The owner: "Ensure all information in the app is based on the same source as its for the
   website. I want to ensure most things are server side so I don't have to rely on app update
   to introduce something."

   No sign-in needed. Read-only. The same Sanity documents and ticket types the website shows.

   GET /events
     { defaultEventKey, updatedAt, events: [{ eventKey, name, label, city, type: "briefing" | "main-event",
       year, startDate, endDate ("YYYY-MM-DD" | null), dateLabel, statusNote, timezone (IANA),
       venue: { name, address }, status: "upcoming" | "live" | "past",
       lifecycle: "coming-up" | "live" | "just-ended" | "past", pricingAnnounced, ticketsOnSale }] }
     Soonest first. `defaultEventKey` = the event the app opens on: with a sign-in token
     (Authorization: Bearer …), the person's next event that isn't over when they hold a pass for
     one; else the next upcoming event; else the latest past one.
     Cache-Control: public, 60 s (+ stale-while-revalidate, server.js). With a token the answer
     is personal: private, no-store. A bad or expired token is treated as no token (never a 401:
     this is a public read).

   GET /events/:eventKey
     { updatedAt, event: { …the same fields…, tagline, theme, description },
       days: [{ day, date ("YYYY-MM-DD" | null), label ("Tue, Mar 30" | "Day 1") }],
       sessions: [{ id, cmsId, day, date, time, endTime ("HH:MM", the event's wall clock),
                    startsAt, endsAt (ISO instants | null while the event has no date), title, type, format,
                    pillar, sector, stage, featured, isBreak, description,
                    speakers: [{ name, org }], moderator: { name, org } | null, polls, qa }],
       speakers: [{ id, name, title, company, bio, linkedin, speakerType, techPillar, sector, featured,
                    imageUrl, photoUrl }],
       partners: [{ id, name, displayName, category, order, website, logo, logoScale, matrixGroup, description }],
       tickets: what GET /api/tickets/types?eventKey= answers (services/publicTicketTypes.js):
                { announced: false, types: [] } while pricing is "to be announced", else
                { announced: true, eventKey, defaults, quantityDiscount, types: [{ id, name, slug, description,
                  inclusions, exclusions, priceCents, priceAfterCents, currency, limited, salesStart, salesEnd,
                  pass?, covers? }] } }
     404 for an eventKey that isn't one of the events. Same for everyone: public, 60 s.

   503 only when Sanity has never answered since this server started (after that a hiccup serves the
   last good copy). Meeting-day information isn't in the feed yet.
========================================================= */

const router = express.Router();
const feed = makeEventFeed();

/** The eventKeys the token's owner holds a pass for; [] when there's no (valid) token. `personal`: a token was sent. */
async function heldEvents(req) {
  const h = req.headers.authorization;
  if (!h) return { personal: false, held: [] };
  try {
    const decoded = jwt.verify(h.split(" ")[1], process.env.JWT_SECRET);
    const user = await User.findById(decoded.id).select(RIGHTS_SELECT).lean();
    if (!user || user.banned) return { personal: true, held: [] };
    const pass = passSummary(user, await loadPassIndex());
    return { personal: true, held: [...(pass?.events || [])] };
  } catch {
    return { personal: true, held: [] };
  }
}

const UNAVAILABLE = "The event information isn't available right now. Try again in a moment.";

router.get("/events", async (req, res) => {
  try {
    const { personal, held } = await heldEvents(req);
    const body = await feed.list({ held });
    if (!body) return res.status(503).json({ error: UNAVAILABLE });
    res.set("Cache-Control", personal ? "private, no-store" : "public, max-age=60");
    res.set("Vary", "Authorization");   // a shared cache never serves the public copy to a signed-in request, or the reverse
    res.json({ ...body, updatedAt: new Date().toISOString() });
  } catch (err) {
    console.error("APP EVENT FEED ERROR:", err?.message || err);
    res.status(503).json({ error: UNAVAILABLE });
  }
});

router.get("/events/:eventKey", async (req, res) => {
  try {
    const eventKey = cleanFeedKey(req.params.eventKey);
    const body = eventKey ? await feed.detail(eventKey) : null;
    if (body === undefined) return res.status(503).json({ error: UNAVAILABLE });
    if (!body) return res.status(404).json({ error: "No such event." });
    // Set here (with stale-while-revalidate): server.js's publicCache matches exact paths only.
    res.set("Cache-Control", "public, max-age=60, stale-while-revalidate=120");
    res.json({ updatedAt: new Date().toISOString(), ...body });
  } catch (err) {
    console.error("APP EVENT FEED ERROR:", err?.message || err);
    res.status(503).json({ error: UNAVAILABLE });
  }
});

export default router;
