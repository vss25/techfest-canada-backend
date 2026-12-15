import User from "../models/User.js";
import { Block } from "../models/Admin.js";
import { Meeting } from "../models/Meeting.js";
import { personAccess } from "./appRights.js";
import { RIGHTS_SELECT } from "./rightsStore.js";
import { canRequest } from "./contactSwitches.js";
import { isOnApp, PROFILE_SELECT } from "./socialHelpers.js";
import { cardsFor } from "./cards.js";
import { hiddenState } from "./appHide.js";
import { DEFAULT_EVENT_KEY, directoryHiddenPeople } from "./attendeeVisibility.js";
import { eventAvailabilityOf } from "./availability.js";
import { meetingAccess, OPEN } from "./meetingRules.js";
import { rankMatches } from "./matchmaking.js";
import { eventSlots, overlaps, whenLabel } from "./meetingSlots.js";

/* =========================================================
   Matchmaking with the database (Dec 10 2026): who is a candidate at
   an event, the ranked "people to meet" for one person (GET
   /api/social/meetings/recommendations) and staff's "Suggest matches"
   for the passes that include pre-matched meetings (Admin › Meetings).
   The scoring itself is pure: services/matchmaking.js; the weights are
   in the config document (services/meetingConfig.js).
   A candidate: an account on the app with a pass for the event that
   isn't refunded (so it may receive requests there), not suspended,
   not hidden from the directory or from the app. For one viewer, also:
   not themselves, nobody they blocked or who blocked them, nobody who
   switched requests off, nobody they already have an open meeting with.
========================================================= */

const str = (v) => (v === null || v === undefined ? "" : String(v));
const MATCH_SELECT = `${PROFILE_SELECT} ${RIGHTS_SELECT} eventAvailability directoryHidden banned`;
const MAX_CANDIDATES = 4000;

/** What the scoring reads from one account. */
export const matchProfile = (u, eventKey) => ({
  id: str(u._id), name: u.name || "", topics: u.topics || [], objectives: u.objectives || [], jobTitle: u.jobTitle || "",
  organization: u.organization || "", tagline: u.tagline || "", jobLevel: u.jobLevel || "", fieldOfWork: u.fieldOfWork || "",
  freeBlocks: eventAvailabilityOf(u, eventKey, { legacy: eventKey === DEFAULT_EVENT_KEY }).slots,
});

/** The accounts that can be met at an event (see the top of the file), with each one's access. → [{ user, access, acc }] */
export async function eventCandidates(eventKey, ctx, config) {
  const live = { refundedAt: null };
  const membership = eventKey === DEFAULT_EVENT_KEY
    ? { $or: [{ tickets: { $elemMatch: { eventKey, ...live } } }, { tickets: { $elemMatch: { eventKey: { $exists: false }, ...live } } }] }
    : { tickets: { $elemMatch: { eventKey, ...live } } };
  const [users, hiddenPeople, hidden] = await Promise.all([
    User.find({ banned: { $ne: true }, directoryHidden: { $ne: true }, ...membership }).select(MATCH_SELECT).limit(MAX_CANDIDATES).lean(),
    directoryHiddenPeople(eventKey),
    hiddenState().catch(() => ({ ids: new Set() })),
  ]);
  const out = [];
  for (const user of users) {
    const id = str(user._id);
    if (!isOnApp(user) || hiddenPeople.userIds.has(id) || hidden.ids.has(id)) continue;
    const acc = personAccess(user, ctx);
    const access = meetingAccess(acc, eventKey, config);
    if (!access.canReceive) continue;
    out.push({ user, acc, access });
  }
  return out;
}

/**
 * People to meet for the signed-in person at an event, best first, each with one sentence saying why.
 * → [{ person (card), score, reason, reasons }]
 */
export async function recommendFor(me, { event }, config, { limit } = {}) {
  const eventKey = event.eventKey;
  const [candidates, open, self] = await Promise.all([
    eventCandidates(eventKey, me.ctx, config),
    Meeting.find({ eventKey, participants: me.user._id, status: { $in: OPEN } }).select("fromUserId toUserId").lean(),
    User.findById(me.user._id).select(MATCH_SELECT).lean(),
  ]);
  const met = new Set(open.flatMap((m) => [str(m.fromUserId), str(m.toUserId)]));
  const pool = candidates.filter(({ user, acc }) => {
    const id = str(user._id);
    if (id === me.id || me.unseen.has(id) || met.has(id)) return false;
    return canRequest({ sender: me.user, target: user, senderRights: me.rights, targetRights: acc.rights });
  });
  const byId = new Map(pool.map((c) => [str(c.user._id), c.user]));
  const max = Math.min(Math.max(Number(limit) || config.recommendations.limit, 1), 50);
  const ranked = rankMatches(matchProfile(self || me.user, eventKey), pool.map((c) => matchProfile(c.user, eventKey)), config, { limit: max });
  const cards = await cardsFor(me.user, ranked.map((r) => byId.get(r.person.id)));
  return ranked.map((r, i) => ({ person: cards[i], score: r.score, reason: r.reason, reasons: r.reasons }));
}

const lite = (u) => ({ id: str(u._id), name: u.name || "", jobTitle: u.jobTitle || "", organization: u.organization || "", email: u.email || "" });

/**
 * Admin › Meetings: everyone at the event whose pass includes pre-matched meetings, with how many are proposed
 * (waiting for an answer) and confirmed. → [{ person, included, proposed, confirmed, remaining }]
 */
export async function prematchedPeople(eventKey, ctx, config, candidates = null) {
  const list = candidates || (await eventCandidates(eventKey, ctx, config));
  const entitled = list.filter((c) => c.access.prematched > 0);
  if (!entitled.length) return [];
  const rows = await Meeting.find({ eventKey, prematched: true, status: { $in: OPEN } }).select("fromUserId toUserId status").lean();
  const count = new Map();
  for (const m of rows) for (const id of [str(m.fromUserId), str(m.toUserId)]) {
    const c = count.get(id) || { proposed: 0, confirmed: 0 };
    c[m.status === "confirmed" ? "confirmed" : "proposed"]++;
    count.set(id, c);
  }
  return entitled.map(({ user, access }) => {
    const c = count.get(str(user._id)) || { proposed: 0, confirmed: 0 };
    return { person: lite(user), included: access.prematched, proposed: c.proposed, confirmed: c.confirmed, remaining: Math.max(0, access.prematched - c.proposed - c.confirmed) };
  }).sort((a, b) => a.person.name.localeCompare(b.person.name));
}

/**
 * "Suggest matches": for each person with pre-matched meetings left, the best people to meet (by the same
 * matchmaking) and the first time both are free. Nothing is saved or sent: staff review, edit and click Send.
 * → { people, suggestions: [{ for, with, slot: { id, label }, reason, score, alternatives: [{ person, reason, score }] }], unmatched }
 */
export async function suggestPrematched({ event, settings }, ctx, config, { now = new Date() } = {}) {
  const eventKey = event.eventKey;
  const candidates = await eventCandidates(eventKey, ctx, config);
  const people = await prematchedPeople(eventKey, ctx, config, candidates);
  const need = people.filter((p) => p.remaining > 0);
  const ids = candidates.map((c) => c.user._id);
  const [blocks, open] = await Promise.all([
    Block.find({ userId: { $in: ids } }).select("userId blockedId").lean(),
    Meeting.find({ participants: { $in: ids }, status: { $in: OPEN } }).select("eventKey fromUserId toUserId status slotStart slotEnd proposedSlots slotMinutes prematched").lean(),
  ]);
  const pair = (a, b) => [str(a), str(b)].sort().join(":");
  const never = new Set(blocks.map((b) => pair(b.userId, b.blockedId)));
  // Already meeting (or asked) at this event: not suggested again.
  for (const m of open) if (m.eventKey === eventKey) never.add(pair(m.fromUserId, m.toUserId));
  // When each person is taken: confirmed meetings anywhere, and pre-matched ones still waiting.
  const busy = new Map();
  const take = (id, startMs, endMs) => { const k = str(id); if (!busy.has(k)) busy.set(k, []); busy.get(k).push([startMs, endMs]); };
  for (const m of open) {
    const spans = m.status === "confirmed" ? [[m.slotStart.getTime(), m.slotEnd.getTime()]]
      : m.prematched ? (m.proposedSlots || []).map((d) => [new Date(d).getTime(), new Date(d).getTime() + m.slotMinutes * 60000]) : [];
    for (const [s, e] of spans) { take(m.fromUserId, s, e); take(m.toUserId, s, e); }
  }
  const free = (id, s) => !(busy.get(str(id)) || []).some(([a, b]) => overlaps(s.startMs, s.endMs, a, b));
  const slots = eventSlots(event, settings).filter((s) => s.startMs > now.getTime());
  const profiles = new Map(candidates.map((c) => [str(c.user._id), matchProfile(c.user, eventKey)]));
  const users = new Map(candidates.map((c) => [str(c.user._id), c.user]));
  const left = new Map(need.map((p) => [p.person.id, p.remaining]));
  const suggestions = [];
  const unmatched = [];
  // Fewest left first, then round and round, so everyone gets one before anyone gets two.
  for (let round = 0; round < 50 && [...left.values()].some((n) => n > 0); round++) {
    let any = false;
    for (const p of need) {
      if ((left.get(p.person.id) || 0) <= 0) continue;
      const mine = profiles.get(p.person.id);
      const pool = [...profiles.values()].filter((o) => o.id !== p.person.id && !never.has(pair(o.id, p.person.id)));
      const ranked = rankMatches(mine, pool, config, { limit: 8, minScore: 0.01 });
      let made = false;
      for (const r of ranked) {
        const slot = slots.find((s) => free(p.person.id, s) && free(r.person.id, s));
        if (!slot) continue;
        suggestions.push({
          for: p.person, with: lite(users.get(r.person.id)), slot: { id: slot.id, label: whenLabel(slot.startMs, settings.timezone) }, reason: r.reason, score: r.score,
          alternatives: ranked.filter((x) => x.person.id !== r.person.id).slice(0, 3).map((x) => ({ person: lite(users.get(x.person.id)), reason: x.reason, score: x.score })),
        });
        never.add(pair(p.person.id, r.person.id));
        take(p.person.id, slot.startMs, slot.endMs); take(r.person.id, slot.startMs, slot.endMs);
        left.set(p.person.id, left.get(p.person.id) - 1);
        // The other person's own inclusion is used by the same meeting.
        if (left.has(r.person.id)) left.set(r.person.id, Math.max(0, left.get(r.person.id) - 1));
        made = any = true;
        break;
      }
      if (!made) { unmatched.push({ person: p.person, missing: left.get(p.person.id), why: ranked.length ? "No time left when both are free" : "Nobody with enough in common yet (profiles may be empty)" }); left.set(p.person.id, 0); }
    }
    if (!any) break;
  }
  return { people, suggestions, unmatched };
}
