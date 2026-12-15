import express from "express";
import User from "../models/User.js";
import { resolveVisibility, canSeePeople, DEFAULT_EVENT_KEY } from "../services/attendeeVisibility.js";
import { makeLimiter } from "../services/ticketAccess.js";
import { loadMeetingConfig } from "../services/meetingConfig.js";
import { availabilityBlocks, inPickedBlock } from "../services/meetingSlots.js";
import { cleanEventAvailability, eventAvailabilityOf } from "../services/availability.js";
import { lockFor } from "../services/meetingRules.js";
import { recommendFor } from "../services/meetingMatches.js";
import {
  Refusal, viewerOf, loadEvent, meetingEvents, myAccess, targetCheck, slotsFor, myMeetings, oneDTO, createRequest, accept, decline,
  propose, reschedule, cancel, setPlace, icsFor,
} from "../services/meetings.js";
import { Meeting } from "../models/Meeting.js";

/* =========================================================
   /api/social/meetings — meeting booking and matchmaking for the three
   apps (Dec 10 2026). The owner: "match making and meeting setup is the
   number one USP for us" and "most things are server side so I don't
   have to rely on app update to introduce something."
   Mounted by routes/social.js after its requireUser, so every route
   has the signed-in person, their rights, pass, blocks and hidden
   people. Everything a client shows comes from here: the times, how
   many requests are left, why something is locked and the button that
   unlocks it, each meeting's status line and the actions it allows.
   ---------------------------------------------------------
   GET  /                    my meetings { events, incoming, outgoing, upcoming, past } (?eventKey=)
   GET  /access              may I ask (?eventKey=, ?with=<userId>); no eventKey = the best event for the two of us
   GET  /slots               an event's future times for me (and ?with=)
   GET  /recommendations     ranked people to meet, with a reason each (?eventKey=, ?limit=)
   GET  /availability        "Free to meet" blocks for an event and what I ticked; PUT saves
   POST /                    { toUserId, eventKey, slots: [ISO], note } → 201 the meeting
   GET  /:id                 one meeting; GET /:id/ics its calendar file (confirmed)
   POST /:id/accept { slot } · /:id/decline · /:id/propose { slots, note } · /:id/reschedule { slots, note }
        /:id/cancel { reason } · /:id/place { place }
   Refusals: { error, code, cta? } with 400 / 403 / 404 / 409.
========================================================= */

const router = express.Router();
const noStore = (res) => res.set("Cache-Control", "private, no-store");
const writes = makeLimiter({ max: 120, windowMs: 10 * 60 * 1000 });

/** Runs a handler; a Refusal becomes its { error, code } answer. */
const run = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (err) {
    if (err instanceof Refusal) return res.status(err.status).json({ error: err.message, code: err.code, ...err.extra });
    console.error("MEETINGS ERROR:", err?.message || err);
    res.status(500).json({ error: "Something went wrong. Try again." });
  }
};
const limited = (req, res, next) => (writes.hit(String(req.user._id)) ? next() : res.status(429).json({ error: "Too many changes in a row. Try again in a few minutes.", code: "too_fast" }));

/** The event a request names, or the first one with meetings on. → { event, settings } or null. */
async function eventFor(req) {
  const key = String(req.query.eventKey || req.body?.eventKey || "").trim();
  if (key) return loadEvent(key);
  return (await meetingEvents())[0] || null;
}

router.get("/", run(async (req, res) => {
  const me = viewerOf(req);
  const config = await loadMeetingConfig();
  const eventKey = String(req.query.eventKey || "").trim();
  const [lists, events] = await Promise.all([myMeetings(me, { eventKey }), meetingEvents()]);
  const access = await Promise.all(events.map((ev) => myAccess(me, ev, config)));
  noStore(res);
  res.json({
    title: config.wording.featureTitle, requestButton: config.wording.requestButton,
    // With no event open yet the apps still show the feature, with this line.
    emptyText: events.length ? "" : config.wording.locked.meetings_off,
    events: access, ...lists,
  });
}));

router.get("/access", run(async (req, res) => {
  const me = viewerOf(req);
  const config = await loadMeetingConfig();
  const withId = String(req.query.with || "").trim();
  const key = String(req.query.eventKey || "").trim();
  const events = key ? [await loadEvent(key)].filter(Boolean) : await meetingEvents();
  noStore(res);
  if (!events.length) return res.json({ eventKey: key, enabled: false, canSend: false, canRequest: false, requestButton: config.wording.requestButton, lock: lockFor("meetings_off", config), options: [] });
  const options = [];
  for (const ev of events) {
    const access = await myAccess(me, ev, config);
    let target = null;
    if (withId) {
      const t = await targetCheck(me, withId, ev, config, access);
      if (!t.target) return res.status(404).json({ error: "User not found" });
      target = { canRequest: t.ok, lock: t.lock, existingMeetingId: t.existingId };
    }
    options.push({ ...access, canRequest: withId ? target.canRequest : access.canSend, lock: withId ? target.lock : access.lock, existingMeetingId: target?.existingMeetingId || "" });
  }
  // The best event for the two of us: one where I can ask now, else one we already meet at, else the first.
  const best = options.find((o) => o.canRequest) || options.find((o) => o.existingMeetingId) || options[0];
  res.json({ ...best, requestButton: config.wording.requestButton, options: options.map((o) => ({ eventKey: o.eventKey, name: o.name, dates: o.dates, canRequest: o.canRequest, lock: o.lock, existingMeetingId: o.existingMeetingId })) });
}));

router.get("/slots", run(async (req, res) => {
  const me = viewerOf(req);
  const config = await loadMeetingConfig();
  const ev = await eventFor(req);
  if (!ev) return res.status(404).json({ error: "Event not found", code: "event_not_found" });
  const withId = String(req.query.with || "").trim();
  let preferredFn = null;
  if (withId && !me.unseen.has(withId)) {
    // "They said they're free then": the blocks the other person ticked in Free to meet.
    const them = await User.findById(withId).select("availabilitySlots availabilitySpots meetingSpot eventAvailability").lean().catch(() => null);
    if (them) {
      const blocks = availabilityBlocks(ev.event, ev.settings);
      const picked = new Set(eventAvailabilityOf(them, ev.event.eventKey, { legacy: ev.event.eventKey === DEFAULT_EVENT_KEY }).slots);
      if (picked.size) preferredFn = (ms) => inPickedBlock(blocks, picked, ms);
    }
  }
  const except = /^[a-f0-9]{24}$/i.test(String(req.query.meetingId || "")) ? String(req.query.meetingId) : null;
  noStore(res);
  res.json(await slotsFor(me, ev, config, { withUserId: me.unseen.has(withId) ? "" : withId, preferredFn, except }));
}));

router.get("/recommendations", run(async (req, res) => {
  const me = viewerOf(req);
  const config = await loadMeetingConfig();
  const ev = await eventFor(req);
  noStore(res);
  if (!ev) return res.json({ eventKey: "", people: [], lock: lockFor("meetings_off", config), emptyText: config.wording.locked.meetings_off });
  const access = await myAccess(me, ev, config);
  // The event's own visibility decides whether this viewer sees its people at all (as in the directory).
  const vis = await resolveVisibility({ user: req.user, targetEventKey: ev.event.eventKey });
  const people = vis.visibleMode === "profiles" && canSeePeople(vis) ? await recommendFor(me, ev, config, { limit: req.query.limit }) : [];
  res.json({
    eventKey: ev.event.eventKey, eventName: access.name, requestButton: config.wording.requestButton,
    canSend: access.canSend, remaining: access.remaining, remainingText: access.remainingText, lock: access.lock,
    people: people.map((p) => ({ ...p, canRequest: access.canSend })),
    emptyText: people.length ? "" : "No suggestions yet. Add your interests and what you're looking for to your profile.",
  });
}));

/* "Free to meet": the blocks come from the event's meeting settings, never from a client. The 2026 main event reads
   and writes the fields it always had (availabilitySlots, availabilitySpots, meetingSpot). */
const availabilityDTO = (user, ev) => {
  const legacy = ev.event.eventKey === DEFAULT_EVENT_KEY;
  const blocks = availabilityBlocks(ev.event, ev.settings);
  const mine = eventAvailabilityOf(user, ev.event.eventKey, { legacy });
  return {
    eventKey: ev.event.eventKey, eventName: ev.event.name || "", timezone: ev.settings.timezone,
    blocks: blocks.map((b) => ({ id: b.id, day: b.day, date: b.date, dayLabel: b.dayLabel, label: b.label, start: new Date(b.startMs).toISOString(), end: new Date(b.endMs).toISOString() })),
    suggestedPlaces: ev.settings.places.map((p) => p.name),
    slots: mine.slots, spots: mine.spots, spot: mine.spot,
  };
};

router.get("/availability", run(async (req, res) => {
  const ev = await eventFor(req);
  if (!ev) return res.status(404).json({ error: "Event not found", code: "event_not_found" });
  noStore(res);
  res.json(availabilityDTO(req.user, ev));
}));

router.put("/availability", limited, run(async (req, res) => {
  const ev = await eventFor(req);
  if (!ev) return res.status(404).json({ error: "Event not found", code: "event_not_found" });
  const clean = cleanEventAvailability(req.body, availabilityBlocks(ev.event, ev.settings).map((b) => b.id));
  const key = ev.event.eventKey;
  if (key === DEFAULT_EVENT_KEY) {
    req.user.availabilitySlots = clean.slots; req.user.availabilitySpots = clean.spots; req.user.meetingSpot = clean.spot;
    req.user.markModified("availabilitySpots");
  } else {
    req.user.eventAvailability = { ...(req.user.eventAvailability || {}), [key]: clean };
    req.user.markModified("eventAvailability");
  }
  await req.user.save();
  res.json(availabilityDTO(req.user, ev));
}));

router.post("/", limited, run(async (req, res) => {
  const me = viewerOf(req);
  const m = await createRequest(me, req.body || {});
  res.status(201).json(await oneDTO(m, me));
}));

const act = (fn) => run(async (req, res) => {
  const me = viewerOf(req);
  const m = await fn(me, String(req.params.id), req.body || {});
  res.json(await oneDTO(m, me));
});
router.post("/:id/accept", limited, act(accept));
router.post("/:id/decline", limited, act(decline));
router.post("/:id/propose", limited, act(propose));
router.post("/:id/reschedule", limited, act(reschedule));
router.post("/:id/cancel", limited, act(cancel));
router.post("/:id/place", limited, act(setPlace));

async function mineOr404(req) {
  const id = String(req.params.id);
  if (!/^[a-f0-9]{24}$/i.test(id)) throw new Refusal(404, "not_found", "Meeting not found.");
  const m = await Meeting.findById(id);
  const me = String(req.user._id);
  if (!m || ![String(m.fromUserId), String(m.toUserId)].includes(me)) throw new Refusal(404, "not_found", "Meeting not found.");
  const other = String(m.fromUserId) === me ? m.toUserId : m.fromUserId;
  if (req.unseen.has(String(other))) throw new Refusal(404, "not_found", "Meeting not found.");
  return { m, other };
}

router.get("/:id/ics", run(async (req, res) => {
  const { m, other } = await mineOr404(req);
  if (m.status !== "confirmed") throw new Refusal(409, "closed", "Only a confirmed meeting has a calendar file.");
  const [config, ev, them] = await Promise.all([loadMeetingConfig(), loadEvent(m.eventKey), User.findById(other).select("name").lean()]);
  if (!ev) throw new Refusal(404, "event_not_found", "Event not found.");
  res.set({ "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'attachment; filename="meeting.ics"', "Cache-Control": "private, no-store" });
  res.send(icsFor(m, ev, them?.name || "", config));
}));

router.get("/:id", run(async (req, res) => {
  const { m } = await mineOr404(req);
  noStore(res);
  res.json(await oneDTO(m, viewerOf(req)));
}));

export default router;
