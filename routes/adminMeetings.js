import express from "express";
import mongoose from "mongoose";
import EventConfig from "../models/EventConfig.js";
import User from "../models/User.js";
import { Meeting } from "../models/Meeting.js";
import { requireAdmin, requireManagement } from "../middleware/adminAuth.js";
import { recordAudit } from "../services/auditLog.js";
import { rightsContext } from "../services/rightsStore.js";
import { cleanConfig, loadMeetingConfig, meetingConfigInfo, saveMeetingConfig, DEFAULT_CONFIG } from "../services/meetingConfig.js";
import { cleanMeetingSettings, eventMeetingSettings, meetingDays, eventSlots, placeUnits, whenLabel, eventDatesLabel, SETTINGS_DEFAULTS } from "../services/meetingSlots.js";
import { prematchedPeople, suggestPrematched } from "../services/meetingMatches.js";
import { loadEvent, createPrematched, staffCancel, expireDue } from "../services/meetings.js";
import { STATUSES } from "../services/meetingRules.js";

/* =========================================================
   /api/admin/meetings — Admin › Meetings (Dec 10 2026). Staff only
   (requireAdmin: the database decides, not the token).
   ---------------------------------------------------------
   GET  /events                       every event with its meeting settings and counts
   GET  /settings?eventKey=           one event's settings, days and slot count
   PUT  /settings { eventKey, … }     staff: on/off, windows, slot length, places, timezone, venue
   GET  /config · PUT /config         the numbers, matchmaking weights and wording (PUT: management)
   GET  /?eventKey=&status=&prematched=&q=&page=   every meeting, newest first
   GET  /prematched?eventKey=         who has pre-matched meetings included, proposed / confirmed
   POST /prematched/suggest { eventKey }           proposed pairs and times: nothing saved, nothing sent
   POST /prematched/send { eventKey, pairs: [{ forUserId, withUserId, slot, reason, note }] }
                                      creates the meetings and tells both people. Only this sends anything.
   POST /:id/cancel { reason }        staff cancel an open meeting (both people are told)
   Nothing here creates a meeting by itself, and nothing is created for TTFC 2026 unless staff switch
   meetings on for it and click Send.
========================================================= */

const router = express.Router();
router.use(requireAdmin);

const str = (v) => (v === null || v === undefined ? "" : String(v));
const fail = (res, err, where) => { console.error(`ADMIN MEETINGS ${where} ERROR:`, err?.message || err); res.status(500).json({ error: "Server error" }); };
const wrap = (where, fn) => async (req, res) => { try { await fn(req, res); } catch (err) { fail(res, err, where); } };

const settingsDTO = (event) => {
  const settings = eventMeetingSettings(event);
  const days = meetingDays(event, settings);
  return {
    eventKey: event.eventKey, name: event.name || event.eventKey, city: event.city || "", dates: eventDatesLabel(event),
    hasDates: !!event.startDate, settings, defaults: SETTINGS_DEFAULTS,
    days: days.map((d) => ({ date: d.date, label: d.label, start: d.start, end: d.end, closed: d.closed })),
    slotCount: eventSlots(event, settings).length, tableCount: placeUnits(settings).length,
  };
};

router.get("/events", wrap("EVENTS", async (req, res) => {
  const events = await EventConfig.find({}).sort({ year: 1, startDate: 1 }).lean();
  const counts = await Meeting.aggregate([{ $group: { _id: { eventKey: "$eventKey", status: "$status" }, n: { $sum: 1 } } }]);
  const by = new Map();
  for (const c of counts) { const o = by.get(c._id.eventKey) || {}; o[c._id.status] = c.n; by.set(c._id.eventKey, o); }
  res.json({ events: events.map((e) => ({ ...settingsDTO(e), counts: by.get(e.eventKey) || {} })) });
}));

router.get("/settings", wrap("SETTINGS", async (req, res) => {
  const event = await EventConfig.findOne({ eventKey: str(req.query.eventKey) }).lean();
  if (!event) return res.status(404).json({ error: "Event not found" });
  res.json(settingsDTO(event));
}));

router.put("/settings", wrap("SAVE SETTINGS", async (req, res) => {
  const event = await EventConfig.findOne({ eventKey: str(req.body?.eventKey) });
  if (!event) return res.status(404).json({ error: "Event not found" });
  const out = cleanMeetingSettings(req.body, event.settings?.meetings || {});
  if (out.error) return res.status(400).json({ error: out.error });
  event.set("settings.meetings", out.settings);
  event.markModified("settings.meetings");
  await event.save();
  recordAudit(req, "update", "meeting-settings", event.eventKey, `Meeting settings for ${event.name || event.eventKey}: ${out.settings.enabled ? "on" : "off"}, ${out.settings.slotMinutes}-minute slots, ${out.settings.places.length} place(s)`,
    { fields: Object.keys(req.body || {}).filter((k) => k !== "eventKey") });
  res.json(settingsDTO(event.toObject()));
}));

router.get("/config", wrap("CONFIG", async (req, res) => {
  res.json({ ...(await meetingConfigInfo()), defaults: DEFAULT_CONFIG });
}));

router.put("/config", requireManagement, wrap("SAVE CONFIG", async (req, res) => {
  const out = cleanConfig(req.body, await loadMeetingConfig());
  if (out.error) return res.status(400).json({ error: out.error });
  await saveMeetingConfig(out.config, req.user.email || "");
  recordAudit(req, "update", "meeting-config", "meetings.config", "Changed the meetings numbers, weights or wording", { fields: Object.keys(req.body || {}) });
  res.json({ ...(await meetingConfigInfo()), defaults: DEFAULT_CONFIG });
}));

/* ---------- every meeting ---------- */

const person = (u) => (u ? { id: str(u._id), name: u.name || "", email: u.email || "", jobTitle: u.jobTitle || "", organization: u.organization || "" } : { id: "", name: "(deleted account)", email: "", jobTitle: "", organization: "" });
const PAGE = 50;

router.get("/", wrap("LIST", async (req, res) => {
  await expireDue({});
  const filter = {};
  if (req.query.eventKey) filter.eventKey = str(req.query.eventKey);
  if (STATUSES.includes(str(req.query.status))) filter.status = str(req.query.status);
  if (req.query.prematched === "true") filter.prematched = true;
  if (req.query.prematched === "false") filter.prematched = { $ne: true };
  const q = str(req.query.q).trim();
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const ids = (await User.find({ $or: [{ name: rx }, { email: rx }, { organization: rx }] }).select("_id").limit(500).lean()).map((u) => u._id);
    filter.participants = { $in: ids };
  }
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const [rows, total, byStatus] = await Promise.all([
    Meeting.find(filter).sort({ createdAt: -1 }).skip((page - 1) * PAGE).limit(PAGE).lean(),
    Meeting.countDocuments(filter),
    Meeting.aggregate([{ $match: req.query.eventKey ? { eventKey: str(req.query.eventKey) } : {} }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
  ]);
  const users = new Map((await User.find({ _id: { $in: rows.flatMap((m) => [m.fromUserId, m.toUserId]) } }).select("name email jobTitle organization").lean()).map((u) => [str(u._id), u]));
  const events = new Map((await EventConfig.find({ eventKey: { $in: [...new Set(rows.map((m) => m.eventKey))] } }).lean()).map((e) => [e.eventKey, e]));
  res.json({
    page, pageSize: PAGE, total, counts: Object.fromEntries(byStatus.map((c) => [c._id, c.n])),
    meetings: rows.map((m) => {
      const ev = events.get(m.eventKey);
      const tz = eventMeetingSettings(ev).timezone;
      const label = (d) => whenLabel(new Date(d).getTime(), tz);
      return {
        id: str(m._id), eventKey: m.eventKey, eventName: ev?.name || m.eventKey, status: m.status, prematched: !!m.prematched,
        from: person(users.get(str(m.fromUserId))), to: person(users.get(str(m.toUserId))),
        when: m.slotStart ? label(m.slotStart) : (m.proposedSlots || []).map(label).join(" / "),
        slotStart: m.slotStart, place: m.place?.label || m.place?.custom || "", note: m.note || "", reason: m.reason || "",
        awaiting: (m.awaiting || []).map((id) => users.get(str(id))?.name || "").filter(Boolean),
        changeProposed: !!m.change?.slots?.length, createdByStaff: m.createdByStaff || "", cancelledByStaff: !!m.cancelledByStaff,
        createdAt: m.createdAt, updatedAt: m.updatedAt, canCancel: m.status === "pending" || m.status === "confirmed",
      };
    }),
  });
}));

/* ---------- pre-matched ---------- */

router.get("/prematched", wrap("PREMATCHED", async (req, res) => {
  const ev = await loadEvent(str(req.query.eventKey));
  if (!ev) return res.status(404).json({ error: "Event not found" });
  const [ctx, config] = await Promise.all([rightsContext(), loadMeetingConfig()]);
  res.json({ eventKey: ev.event.eventKey, enabled: ev.settings.enabled, people: await prematchedPeople(ev.event.eventKey, ctx, config) });
}));

router.post("/prematched/suggest", wrap("SUGGEST", async (req, res) => {
  const ev = await loadEvent(str(req.body?.eventKey));
  if (!ev) return res.status(404).json({ error: "Event not found" });
  if (!ev.settings.enabled) return res.status(409).json({ error: "Switch meetings on for this event first.", code: "meetings_off" });
  const [ctx, config] = await Promise.all([rightsContext(), loadMeetingConfig()]);
  const out = await suggestPrematched(ev, ctx, config);
  const slots = eventSlots(ev.event, ev.settings).filter((s) => s.startMs > Date.now());
  // The times staff can move a pair to (the first 400; the event's settings decide them).
  res.json({ eventKey: ev.event.eventKey, ...out, slots: slots.slice(0, 400).map((s) => ({ id: s.id, label: whenLabel(s.startMs, ev.settings.timezone) })), sent: false });
}));

router.post("/prematched/send", wrap("SEND", async (req, res) => {
  const ev = await loadEvent(str(req.body?.eventKey));
  if (!ev) return res.status(404).json({ error: "Event not found" });
  const pairs = Array.isArray(req.body?.pairs) ? req.body.pairs : [];
  if (!pairs.length || pairs.length > 200) return res.status(400).json({ error: "Send 1 to 200 pairs at a time" });
  const [ctx, config] = await Promise.all([rightsContext(), loadMeetingConfig()]);
  const results = [];
  for (const p of pairs) {
    const out = await createPrematched({ eventKey: ev.event.eventKey, forUserId: str(p?.forUserId), withUserId: str(p?.withUserId), slot: str(p?.slot), reason: str(p?.reason), note: str(p?.note), by: req.user.email || "" },
      { config, loaded: ev, ctx });
    results.push({ forUserId: str(p?.forUserId), withUserId: str(p?.withUserId), slot: str(p?.slot), ok: !!out.meeting, id: out.meeting ? str(out.meeting._id) : "", error: out.error || "" });
  }
  const sent = results.filter((r) => r.ok).length;
  recordAudit(req, "create", "meeting", ev.event.eventKey, `Sent ${sent} pre-matched meeting(s) for ${ev.event.name || ev.event.eventKey}${sent < results.length ? ` (${results.length - sent} not sent)` : ""}`);
  res.status(sent ? 201 : 400).json({ sent, failed: results.length - sent, results, people: await prematchedPeople(ev.event.eventKey, ctx, config) });
}));

router.post("/:id/cancel", wrap("CANCEL", async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: "Meeting not found" });
  const done = await staffCancel(req.params.id, { by: req.user.email || "", reason: str(req.body?.reason) });
  if (!done) return res.status(409).json({ error: "This meeting is already closed." });
  recordAudit(req, "update", "meeting", str(done._id), `Cancelled a ${done.prematched ? "pre-matched " : ""}meeting (${done.eventKey})`);
  res.json({ cancelled: true, id: str(done._id) });
}));

export default router;
