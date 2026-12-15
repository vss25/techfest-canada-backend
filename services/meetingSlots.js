/* =========================================================
   Meetings: an event's settings, days, slots and places (Dec 10 2026).
   The owner: "match making and meeting setup is the number one USP for
   us" and "I want to ensure most things are server side so I don't have
   to rely on app update to introduce something."
   ---------------------------------------------------------
   Pure (no database, no network); tests in test/meeting-rules.test.js.
   An event's settings live in EventConfig.settings.meetings and are
   always read through eventMeetingSettings():
     enabled          meetings on / off for the event (default off)
     slotMinutes      slot length, 10–120 in steps of 5 (default 20)
     dayStart/dayEnd  the window on every event day, local event time
                      (default 08:00–18:00)
     days             per-day changes: [{ date, start, end, closed }]
     places           [{ id, name, capacity }] (capacity = tables 1..N);
                      none = "Meet at: to be agreed"
     timezone         IANA zone of the event (default America/Toronto)
     venue            the venue line for emails and the calendar file
     expiryHours      pending requests expire after this (null = the
                      global default, services/meetingConfig.js)
     reminderMinutes  the reminder before a meeting (null = the default)
   The event's days come from its own startDate..endDate (EventConfig),
   never from the 2026 constants. A slot's id is its start as an ISO
   string in UTC, so every client shows it in the event's time with the
   labels sent here and nobody has to do time-zone arithmetic.
========================================================= */

export const SLOT_MIN = 10;
export const SLOT_MAX = 120;
export const MAX_DAYS = 14;
export const MAX_PLACES = 40;
export const MAX_CAPACITY = 200;
export const BUCKET_MS = 5 * 60 * 1000;
export const DEFAULT_TIMEZONE = "America/Toronto";

export const SETTINGS_DEFAULTS = Object.freeze({
  enabled: false, slotMinutes: 20, dayStart: "08:00", dayEnd: "18:00", days: [], places: [],
  timezone: DEFAULT_TIMEZONE, venue: "", expiryHours: null, reminderMinutes: null,
});

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const str = (v) => (v === null || v === undefined ? "" : String(v));
const line = (v, max) => str(v).replace(/\s+/g, " ").trim().slice(0, max).trim();
const minutesOf = (hhmm) => { const m = HHMM.exec(str(hhmm)); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const pad = (n) => String(n).padStart(2, "0");

export function validTimezone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: str(tz) }); return !!str(tz); } catch { return false; }
}

const slug = (s) => str(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

/**
 * What staff sent → { settings } to store, or { error } (a sentence). Only the keys present are changed
 * (`current` = what's stored). Unknown keys are ignored.
 */
export function cleanMeetingSettings(body = {}, current = {}) {
  const out = { ...eventMeetingSettings({ settings: { meetings: current } }) };
  const b = body && typeof body === "object" ? body : {};
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== "boolean") return { error: "enabled must be true or false" };
    out.enabled = b.enabled;
  }
  if (b.slotMinutes !== undefined) {
    const n = Number(b.slotMinutes);
    if (!Number.isInteger(n) || n < SLOT_MIN || n > SLOT_MAX || n % 5) return { error: `The slot length must be ${SLOT_MIN} to ${SLOT_MAX} minutes, in steps of 5` };
    out.slotMinutes = n;
  }
  for (const k of ["dayStart", "dayEnd"]) {
    if (b[k] === undefined) continue;
    if (minutesOf(b[k]) === null) return { error: `${k} must be a time like 08:00` };
    out[k] = b[k];
  }
  if (minutesOf(out.dayEnd) <= minutesOf(out.dayStart)) return { error: "The day must end after it starts" };
  if (b.days !== undefined) {
    if (!Array.isArray(b.days) || b.days.length > MAX_DAYS) return { error: `days must be a list of at most ${MAX_DAYS} days` };
    const seen = new Set();
    const days = [];
    for (const d of b.days) {
      if (!d || !YMD.test(str(d.date)) || Number.isNaN(Date.parse(`${d.date}T00:00:00Z`))) return { error: "Each day needs a date like 2027-10-25" };
      if (seen.has(d.date)) return { error: `${d.date} is listed twice` };
      seen.add(d.date);
      const closed = d.closed === true;
      const start = d.start === undefined || d.start === "" || d.start === null ? "" : str(d.start);
      const end = d.end === undefined || d.end === "" || d.end === null ? "" : str(d.end);
      if (!closed) {
        if ((start && minutesOf(start) === null) || (end && minutesOf(end) === null)) return { error: `${d.date}: times must look like 08:00` };
        if (minutesOf(end || out.dayEnd) <= minutesOf(start || out.dayStart)) return { error: `${d.date}: the day must end after it starts` };
      }
      days.push({ date: d.date, start, end, closed });
    }
    out.days = days.sort((a, c) => a.date.localeCompare(c.date));
  }
  if (b.places !== undefined) {
    if (!Array.isArray(b.places) || b.places.length > MAX_PLACES) return { error: `places must be a list of at most ${MAX_PLACES} places` };
    const ids = new Set();
    const places = [];
    for (const p of b.places) {
      const name = line(p?.name, 60);
      if (!name) return { error: "Each meeting place needs a name" };
      const capacity = p?.capacity === undefined || p?.capacity === null || p?.capacity === "" ? 1 : Number(p.capacity);
      if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_CAPACITY) return { error: `${name}: tables must be a whole number from 1 to ${MAX_CAPACITY}` };
      // The id is kept once given, so renaming a place doesn't lose its bookings.
      let id = slug(p?.id) || slug(name) || "place";
      for (let i = 2; ids.has(id); i++) id = `${slug(p?.id) || slug(name) || "place"}-${i}`;
      ids.add(id);
      places.push({ id, name, capacity });
    }
    out.places = places;
  }
  if (b.timezone !== undefined) {
    if (!validTimezone(b.timezone)) return { error: "timezone must be a zone like America/Toronto" };
    out.timezone = str(b.timezone);
  }
  if (b.venue !== undefined) out.venue = line(b.venue, 160);
  for (const [k, min, max] of [["expiryHours", 1, 720], ["reminderMinutes", 0, 240]]) {
    if (b[k] === undefined) continue;
    if (b[k] === null || b[k] === "") { out[k] = null; continue; }
    const n = Number(b[k]);
    if (!Number.isInteger(n) || n < min || n > max) return { error: `${k} must be a whole number from ${min} to ${max} (or empty for the default)` };
    out[k] = n;
  }
  return { settings: out };
}

/** An event's meeting settings with every default filled in (never throws on odd stored data). */
export function eventMeetingSettings(event) {
  const m = event?.settings?.meetings && typeof event.settings.meetings === "object" ? event.settings.meetings : {};
  const n = Number(m.slotMinutes);
  const num = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
  const out = {
    enabled: m.enabled === true,
    slotMinutes: Number.isInteger(n) && n >= SLOT_MIN && n <= SLOT_MAX && n % 5 === 0 ? n : SETTINGS_DEFAULTS.slotMinutes,
    dayStart: minutesOf(m.dayStart) !== null ? m.dayStart : SETTINGS_DEFAULTS.dayStart,
    dayEnd: minutesOf(m.dayEnd) !== null ? m.dayEnd : SETTINGS_DEFAULTS.dayEnd,
    days: (Array.isArray(m.days) ? m.days : []).filter((d) => d && YMD.test(str(d.date)))
      .map((d) => ({ date: d.date, start: minutesOf(d.start) !== null ? d.start : "", end: minutesOf(d.end) !== null ? d.end : "", closed: d.closed === true })),
    places: (Array.isArray(m.places) ? m.places : []).filter((p) => p && p.id && p.name)
      .map((p) => ({ id: str(p.id), name: str(p.name), capacity: Number.isInteger(p.capacity) && p.capacity > 0 ? Math.min(p.capacity, MAX_CAPACITY) : 1 })),
    timezone: validTimezone(m.timezone) ? m.timezone : DEFAULT_TIMEZONE,
    venue: str(m.venue),
    expiryHours: num(m.expiryHours, 1, 720),
    reminderMinutes: num(m.reminderMinutes, 0, 240),
  };
  if (minutesOf(out.dayEnd) <= minutesOf(out.dayStart)) { out.dayStart = SETTINGS_DEFAULTS.dayStart; out.dayEnd = SETTINGS_DEFAULTS.dayEnd; }
  return out;
}

/* ---------- time zones ---------- */

/** The zone's offset from UTC at `ms`, in ms (Toronto in winter: −5 h). */
export function zoneOffsetMs(ms, timezone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ms));
  const v = Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
  return Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute, v.second) - Math.floor(ms / 1000) * 1000;
}

/** "2027-10-25" + minutes after midnight in `timezone` → the instant (ms). */
export function zonedToUtcMs(date, minutes, timezone) {
  const [y, mo, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, mo - 1, d, 0, minutes);
  let ms = wall - zoneOffsetMs(wall, timezone);
  ms = wall - zoneOffsetMs(ms, timezone);   // again, for the hours around a clock change
  return ms;
}

/** "9:20 AM" in the event's time. */
export const timeLabel = (ms, timezone) =>
  new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(new Date(ms));
/** "Mon, Oct 25" in the event's time. */
export const dayLabel = (ms, timezone) =>
  new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric" }).format(new Date(ms));
/** "Mon, Oct 25, 9:20 AM" */
export const whenLabel = (ms, timezone) => `${dayLabel(ms, timezone)}, ${timeLabel(ms, timezone)}`;
/** "EST" / "EDT" / "GMT+1": the zone's short name at that moment. */
export function zoneLabel(ms, timezone) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "short" }).formatToParts(new Date(ms));
  return p.find((x) => x.type === "timeZoneName")?.value || "";
}

/* ---------- days and slots ---------- */

/** The event's own dates as "YYYY-MM-DD" (startDate..endDate, read as calendar dates in UTC, as Admin saves them). */
export function eventDates(event) {
  const s = event?.startDate ? new Date(event.startDate) : null;
  if (!s || Number.isNaN(s.getTime())) return [];
  const e = event?.endDate && !Number.isNaN(new Date(event.endDate).getTime()) ? new Date(event.endDate) : s;
  const out = [];
  const day = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  for (let t = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()); t <= e.getTime() && out.length < MAX_DAYS; t += 86400000) out.push(day(new Date(t)));
  return out.length ? out : [day(s)];
}

/**
 * The meeting windows, one per day: the event's own days with the default window, changed by `settings.days`
 * (a day listed there that isn't an event day is added, e.g. a pre-event day).
 * → [{ n (1-based), date, start: "08:00", end: "18:00", startMs, endMs, label: "Mon, Oct 25", closed }]
 */
export function meetingDays(event, settings = eventMeetingSettings(event)) {
  const byDate = new Map(settings.days.map((d) => [d.date, d]));
  const dates = [...new Set([...eventDates(event), ...byDate.keys()])].sort().slice(0, MAX_DAYS);
  return dates.map((date, i) => {
    const o = byDate.get(date) || {};
    const start = o.start || settings.dayStart;
    const end = o.end || settings.dayEnd;
    const startMs = zonedToUtcMs(date, minutesOf(start), settings.timezone);
    return { n: i + 1, date, start, end, startMs, endMs: zonedToUtcMs(date, minutesOf(end), settings.timezone), label: dayLabel(startMs, settings.timezone), closed: o.closed === true };
  });
}

/** Every slot of the event: [{ id (ISO start), startMs, endMs, date, label: "9:20 AM" }], in order. */
export function eventSlots(event, settings = eventMeetingSettings(event)) {
  const len = settings.slotMinutes * 60000;
  const out = [];
  for (const d of meetingDays(event, settings)) {
    if (d.closed) continue;
    for (let t = d.startMs; t + len <= d.endMs; t += len) {
      out.push({ id: new Date(t).toISOString(), startMs: t, endMs: t + len, date: d.date, label: timeLabel(t, settings.timezone) });
    }
  }
  return out;
}

/** A slot id a client sent → the event's slot, or null when it isn't one of them. */
export function findSlot(slots, id) {
  const ms = Date.parse(str(id));
  if (Number.isNaN(ms)) return null;
  return slots.find((s) => s.startMs === ms) || null;
}

/* ---------- "Free to meet" blocks ---------- */

export const AVAILABILITY_BLOCK_MINUTES = 120;
/** The 2026 main event's blocks, exactly as the apps have always had them (stored data stays valid). */
const LEGACY_2026 = { key: "ttfc-2026-main", dates: ["2026-10-26", "2026-10-27"], start: 8 * 60, end: 20 * 60, timezone: DEFAULT_TIMEZONE };

/**
 * The blocks people tick in "Free to meet" for an event: two hours each inside the event's meeting windows.
 * Ids "d{day}-{HH}" ("d{day}-{HHMM}" when a block doesn't start on the hour), day 1 = the first day, so the
 * 2026 ids (d1-08 … d2-18) are the same thing.
 * → [{ id, day, date, dayLabel, startMs, endMs, label: "8:00 AM – 10:00 AM" }]
 */
export function availabilityBlocks(event, settings = eventMeetingSettings(event)) {
  const legacy = event?.eventKey === LEGACY_2026.key && !eventDates(event).length;
  const days = legacy
    ? LEGACY_2026.dates.map((date, i) => ({ n: i + 1, date, startMin: LEGACY_2026.start, endMin: LEGACY_2026.end, closed: false }))
    : meetingDays(event, settings).map((d) => ({ n: d.n, date: d.date, startMin: minutesOf(d.start), endMin: minutesOf(d.end), closed: d.closed }));
  const tz = legacy ? LEGACY_2026.timezone : settings.timezone;
  const out = [];
  for (const d of days) {
    if (d.closed) continue;
    for (let m = d.startMin; m < d.endMin; m += AVAILABILITY_BLOCK_MINUTES) {
      const end = Math.min(m + AVAILABILITY_BLOCK_MINUTES, d.endMin);
      const startMs = zonedToUtcMs(d.date, m, tz);
      const endMs = zonedToUtcMs(d.date, end, tz);
      const id = `d${d.n}-${pad(Math.floor(m / 60))}${m % 60 ? pad(m % 60) : ""}`;
      out.push({ id, day: d.n, date: d.date, dayLabel: dayLabel(startMs, tz), startMs, endMs, label: `${timeLabel(startMs, tz)} – ${timeLabel(endMs, tz)}` });
    }
  }
  return out;
}

/** Is `ms` inside one of the blocks this person ticked? `picked`: their block ids. */
export function inPickedBlock(blocks, picked, ms) {
  const set = picked instanceof Set ? picked : new Set(picked || []);
  if (!set.size) return false;
  return blocks.some((b) => set.has(b.id) && ms >= b.startMs && ms < b.endMs);
}

/* ---------- places and the no-double-booking keys ---------- */

/** Every table of every place, in the order they're given out: [{ placeId, table, label }]. */
export function placeUnits(settings) {
  const out = [];
  for (const p of settings?.places || []) {
    for (let n = 1; n <= p.capacity; n++) out.push({ placeId: p.id, table: n, label: p.capacity > 1 ? `${p.name}, table ${n}` : p.name });
  }
  return out;
}

/** The five-minute buckets a meeting covers: one booking row per bucket makes a double booking impossible. */
export function buckets(startMs, endMs) {
  const out = [];
  for (let b = Math.floor(startMs / BUCKET_MS); b * BUCKET_MS < endMs; b++) out.push(b);
  return out;
}
export const personKeys = (userId, startMs, endMs) => buckets(startMs, endMs).map((b) => `u:${userId}:${b}`);
export const placeKeys = (eventKey, unit, startMs, endMs) => buckets(startMs, endMs).map((b) => `p:${eventKey}:${unit.placeId}:${unit.table}:${b}`);

/** Do two [start, end) ranges overlap? */
export const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd;

/** "Oct 25–26, 2027" / "Oct 25, 2027" from the event's own dates ("" when it has none). */
export function eventDatesLabel(event) {
  const dates = eventDates(event);
  if (!dates.length) return "";
  const fmt = (d, o) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o }).format(new Date(`${d}T12:00:00Z`));
  const a = dates[0], b = dates[dates.length - 1];
  if (a === b) return fmt(a, { month: "short", day: "numeric", year: "numeric" });
  if (a.slice(0, 7) === b.slice(0, 7)) return `${fmt(a, { month: "short", day: "numeric" })}–${fmt(b, { day: "numeric" })}, ${fmt(b, { year: "numeric" })}`;
  return `${fmt(a, { month: "short", day: "numeric" })} – ${fmt(b, { month: "short", day: "numeric", year: "numeric" })}`;
}
