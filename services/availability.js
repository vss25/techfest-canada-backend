/* "Available to meet" (Oct 21 2026): where someone will be for each block they picked.
   Pure, unit-tested in test/availability-spots.test.js.

   availabilitySlots (existing): block ids "d{day}-{HH}", two hours each. For the 2026 main event: day 1 = Mon Oct 26,
   day 2 = Tue Oct 27, HH 08 10 12 14 16 18 (8 AM–8 PM). meetingSpot (existing): one place for all of them.
   availabilitySpots (new): { [blockId]: place } for the blocks that have their own place. A block
   without an entry uses meetingSpot, so older app versions (which only set meetingSpot) keep working.
   Effective place of a block = availabilitySpots[id] || meetingSpot || "". The apps do the merging
   ("12–8 PM", "All day"); the server only stores and checks.

   Dec 10 2026 (the owner: "match making and meeting setup is the number one USP for us"): the two-day limit is
   gone. Blocks now come from each event's meeting settings (services/meetingSlots.js availabilityBlocks): any day
   1–14 and any start time ("d3-08", "d1-0930"), so an event of any length works; the 2026 ids are the same ids and
   every stored 2026 value stays valid. An account's 2026 answers stay in the three fields above; the other events'
   are in User.eventAvailability[eventKey] = { slots, spots, spot } (cleanEventAvailability below; GET / PUT
   /api/social/meetings/availability), checked against the event's own blocks. */

export const SPOT_KEY = /^d([1-9]|1[0-4])-([01]\d|2[0-3])([0-5]\d)?$/;
export const SPOT_MAX = 60;
export const SPOTS_MAX = 40;

/** Block ids in day, then time order. */
const blockRank = (id) => { const m = SPOT_KEY.exec(id); return m ? Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3] || 0) : Infinity; };
export const sortBlocks = (ids) => [...ids].sort((a, b) => blockRank(a) - blockRank(b));
const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** A place as stored: one line, trimmed, at most 60 characters ("" = none). */
export const cleanPlace = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, SPOT_MAX).trim() : "");

/**
 * The availabilitySpots to store: only block ids (d1-08, d3-14, …) that are also in `slots`, places
 * cleaned, empty ones dropped, at most 40, in block order. Anything that isn't an object → {}.
 */
export function cleanSpots(raw, slots = []) {
  const src = raw instanceof Map ? Object.fromEntries(raw) : raw;
  if (!isPlainObject(src)) return {};
  const picked = new Set((Array.isArray(slots) ? slots : []).map(String));
  const out = {};
  for (const id of sortBlocks(Object.keys(src).filter((k) => SPOT_KEY.test(k)))) {
    if (Object.keys(out).length >= SPOTS_MAX) break;
    if (!picked.has(id) || !Object.prototype.hasOwnProperty.call(src, id)) continue;
    const place = cleanPlace(src[id]);
    if (place) out[id] = place;
  }
  return out;
}

/** A person's availabilitySpots for any answer (cards, directory, profile, console): always an object. */
export const spotsOf = (user) => cleanSpots(user?.availabilitySpots, user?.availabilitySlots);

/**
 * The availabilitySpots part of a profile save: { availabilitySpots } or {} when nothing to change.
 * `body`: what was sent; `user`: the account before the save; `slots`: the new availabilitySlots when the
 * same save changes them (else undefined). Spots for blocks that are no longer picked are dropped, also
 * when only availabilitySlots was sent (an older app unpicking a block). A non-object availabilitySpots
 * is ignored; null clears them.
 */
export function spotsPatch(body = {}, user = {}, slots = undefined) {
  const sent = body?.availabilitySpots;
  const usable = sent === null || isPlainObject(sent) || sent instanceof Map;
  if (!usable && slots === undefined) return {};
  const source = usable ? sent : user?.availabilitySpots;
  return { availabilitySpots: cleanSpots(source, slots !== undefined ? slots : user?.availabilitySlots) };
}

/**
 * One event's "Free to meet" answer to store (Dec 10 2026): { slots, spots, spot }.
 * `allowed`: the event's block ids (services/meetingSlots.js availabilityBlocks); anything else is dropped.
 */
export function cleanEventAvailability(body = {}, allowed = []) {
  const ok = new Set(allowed);
  const slots = sortBlocks([...new Set((Array.isArray(body?.slots) ? body.slots : []).filter((id) => typeof id === "string" && ok.has(id)))]).slice(0, SPOTS_MAX);
  return { slots, spots: cleanSpots(body?.spots, slots), spot: cleanPlace(body?.spot) };
}

/** What one account stored for an event, always the same shape. `legacy`: the 2026 main event reads the old fields. */
export function eventAvailabilityOf(user, eventKey, { legacy = false } = {}) {
  if (legacy) return { slots: Array.isArray(user?.availabilitySlots) ? user.availabilitySlots.filter((x) => SPOT_KEY.test(x)) : [], spots: spotsOf(user), spot: cleanPlace(user?.meetingSpot) };
  const raw = user?.eventAvailability && typeof user.eventAvailability === "object" ? user.eventAvailability[eventKey] : null;
  const slots = Array.isArray(raw?.slots) ? raw.slots.filter((x) => typeof x === "string" && SPOT_KEY.test(x)) : [];
  return { slots, spots: cleanSpots(raw?.spots, slots), spot: cleanPlace(raw?.spot) };
}
