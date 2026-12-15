/* =========================================================
   Who to meet, worked out on the server (Dec 10 2026). The owner:
   "match making and meeting setup is the number one USP for us" and
   "most things are server side so I don't have to rely on app update".
   ---------------------------------------------------------
   Ported from the web app's src/app/lib/people.js (itself the iOS
   PeopleMatching) and improved: the server is now the single source for
   the three apps, and every weight and word list is in the config
   document (services/meetingConfig.js), so it is tuned without a release.
   Reads only what profiles already store: topics (pillars and sectors),
   objectives, job title, company, tagline, job level, field of work,
   and the "Free to meet" blocks. Each match carries one short sentence
   a person can read ("Both in Energy; you are looking for investors,
   they are one").
   Left on the device (the server never had them): the filters someone
   uses and the profiles they open; and "speaking at a session you
   saved" (session data lives in the CMS). The 2026 spotlight-company
   list was dropped (2026 data).
   Pure: who is a candidate at all (visibility, reach, blocks, hidden
   people, requests off) is decided by the caller, services/meetings.js.
   Tests: test/matchmaking.test.js.
========================================================= */

const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
/** " chief ai officer ": whole-word matching with includes(). */
export const words = (s) => ` ${fold(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
const FILLER = new Set(["of", "and", "the", "for", "at", "in", "to", "a", "an", "sr", "jr", "ii", "iii", "co", "senior", "junior", "lead", "head", "global"]);
export const roleWords = (title) => fold(title).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !FILLER.has(w));

const list = (items, max = 2) => {
  const a = [...new Set(items)].slice(0, max);
  return a.length <= 1 ? a[0] || "" : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`;
};
const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()) : []);
const textOf = (p) => words([p.jobTitle, p.organization, p.tagline].join(" "));
const selfText = (p) => words([p.jobTitle, p.organization, p.tagline, p.fieldOfWork, p.jobLevel].join(" "));
const hasAny = (text, list_) => list_.some((w) => text.includes(words(w)));

/** The topic table from the config: name (folded) → { name, short, keywords: [" ai ", …] }. */
export function topicTable(config) {
  const out = new Map();
  for (const t of config?.topics || []) {
    if (!t?.name) continue;
    out.set(words(t.name), { name: t.name, short: t.short || t.name, keywords: [t.name, t.short, ...(t.keywords || [])].filter(Boolean).map(words) });
  }
  return out;
}

const topicOf = (table, name) => table.get(words(name)) || { name, short: name, keywords: [words(name)] };
const sameOrg = (a, b) => { const x = words(a).trim(), y = words(b).trim(); return x.length > 1 && x === y; };

/**
 * Score one person against me.
 *   me, them: { topics, objectives, jobTitle, organization, tagline, jobLevel, fieldOfWork, freeBlocks: [block ids] }
 * → { score, reasons: [sentence, best first], reason: the one line to show }
 */
export function scoreMatch(me, them, config, table = topicTable(config)) {
  const w = config.weights;
  const parts = [];   // [points, sentence, kind]
  const mine = arr(me.topics), theirs = arr(them.topics);
  const theirSet = new Set(theirs.map(words));
  const theirText = textOf(them);

  // Topics we both list.
  const shared = mine.filter((t) => theirSet.has(words(t)));
  if (shared.length && w.sharedTopic) parts.push([shared.length * w.sharedTopic, `Both in ${list(shared.map((t) => topicOf(table, t).short))}`, "topic"]);
  // One of my topics in their title, company or tagline.
  const fromText = mine.filter((t) => !theirSet.has(words(t)) && topicOf(table, t).keywords.some((k) => theirText.includes(k)));
  if (fromText.length && w.topicFromText) parts.push([fromText.length * w.topicFromText, `Works on ${list(fromText.map((t) => topicOf(table, t).short))}, which you follow`, "topic"]);
  // A topic they list that my own title or company mentions (I didn't tick it).
  const myText = textOf(me);
  const mySet = new Set(mine.map(words));
  const inferred = theirs.filter((t) => !mySet.has(words(t)) && topicOf(table, t).keywords.some((k) => myText.includes(k)));
  if (inferred.length && w.inferredTopic) parts.push([inferred.length * w.inferredTopic, `Into ${list(inferred.map((t) => topicOf(table, t).short))}, close to your role`, "topic"]);

  // Complements: I'm looking for X, they are X; and the other way round.
  const myWant = words(arr(me.objectives).join(" . "));
  const theirWant = words(arr(them.objectives).join(" . "));
  const myIs = selfText(me), theirIs = selfText(them);
  let comp = 0;
  for (const c of config.complements || []) {
    if (comp >= 2) break;
    if (hasAny(myWant, c.want) && hasAny(theirIs, c.is)) { parts.push([w.complement, `you are looking for ${c.label}, they are one`, "complement"]); comp++; }
    else if (hasAny(theirWant, c.want) && hasAny(myIs, c.is)) { parts.push([w.complement, `they are looking for ${c.label}, you are one`, "complement"]); comp++; }
  }
  // The same objective ticked by both.
  const theirObjectives = new Set(arr(them.objectives).map(words));
  const sameObj = arr(me.objectives).filter((o) => theirObjectives.has(words(o)));
  if (sameObj.length && w.sameObjective) parts.push([Math.min(sameObj.length, 2) * w.sameObjective, `you both want to ${lowerFirst(sameObj[0])}`, "objective"]);

  // Role, function, level.
  const myRole = new Set(roleWords(me.jobTitle));
  const peer = new Set(roleWords(them.jobTitle).filter((x) => myRole.has(x)));
  if (peer.size && w.similarRole) parts.push([Math.min(peer.size, 2) * w.similarRole, "a similar role to yours", "role"]);
  if (me.fieldOfWork && words(me.fieldOfWork) === words(them.fieldOfWork) && w.sameFunction) parts.push([w.sameFunction, `you both work in ${them.fieldOfWork}`, "role"]);
  if (me.jobLevel && words(me.jobLevel) === words(them.jobLevel) && w.sameLevel) parts.push([w.sameLevel, "the same level as you", "level"]);

  // Free at the same time.
  const myFree = new Set(arr(me.freeBlocks));
  if (myFree.size && arr(them.freeBlocks).some((b) => myFree.has(b)) && w.availabilityOverlap) parts.push([w.availabilityOverlap, "free to meet when you are", "time"]);

  let score = parts.reduce((n, [pts]) => n + pts, 0);
  if (!parts.length) return { score: 0, reasons: [], reason: "" };
  if (sameOrg(me.organization, them.organization)) score += w.sameCompany || 0;
  const ordered = parts.sort((a, b) => b[0] - a[0]);
  // The sentence: what we have in common first (a shared field reads best), then the best reason of another kind.
  const first = ordered.find((p) => p[2] === "topic") || ordered[0];
  const second = ordered.find((p) => p[2] !== first[2]);
  const reason = [first, second].filter(Boolean).map((p) => p[1]).join("; ");
  return { score, reasons: ordered.map((p) => upperFirst(p[1])), reason: upperFirst(reason) };
}

const upperFirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const lowerFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : "");

/**
 * Rank `people` for `me`: best first, ties by name, at least config.recommendations.minScore, at most `limit`.
 * → [{ person, score, reason, reasons }]
 */
export function rankMatches(me, people, config, { limit = config.recommendations.limit, minScore = config.recommendations.minScore } = {}) {
  const table = topicTable(config);
  const out = [];
  for (const person of people) {
    const m = scoreMatch(me, person, config, table);
    if (m.score < minScore || !m.reason) continue;
    out.push({ person, ...m });
  }
  out.sort((a, b) => b.score - a.score || String(a.person.name || "").localeCompare(String(b.person.name || "")));
  return out.slice(0, limit);
}
