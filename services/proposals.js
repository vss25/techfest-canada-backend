/* Sales › Proposals (Dec 29 2026): the pure rules. routes/proposals.js has the API.
   A proposal is open until it is won or lost; an open proposal always has a next follow-up day
   (a week after it was sent when nobody picks one), which is kept as a task in Today › My work. */
import { addDays, torontoDay } from "./commitments.js";

export const STAGES = [
  { key: "draft", label: "Being written", open: true },
  { key: "sent", label: "Sent", open: true },
  { key: "discussing", label: "In discussion", open: true },
  { key: "verbal", label: "Verbal yes", open: true },
  { key: "agreement", label: "Agreement sent", open: true },
  { key: "on_hold", label: "On hold", open: true },
  { key: "won", label: "Won", open: false },
  { key: "lost", label: "Lost", open: false },
];
export const KINDS = [
  { key: "sponsor", label: "Sponsor" },
  { key: "partner", label: "Partner" },
  { key: "host", label: "Host / roundtable" },
  { key: "exhibitor", label: "Exhibitor" },
  { key: "media", label: "Media" },
  { key: "other", label: "Other" },
];
export const VIAS = [
  { key: "email", label: "Email" },
  { key: "meeting", label: "In a meeting" },
  { key: "linkedin", label: "LinkedIn" },
  { key: "phone", label: "Phone" },
  { key: "other", label: "Other" },
];
export const LOG_KINDS = [
  { key: "email", label: "Emailed them" },
  { key: "call", label: "Called" },
  { key: "meeting", label: "Met" },
  { key: "reply", label: "They replied" },
  { key: "note", label: "Note" },
];
const STAGE_KEYS = STAGES.map((s) => s.key);
const KIND_KEYS = KINDS.map((k) => k.key);
const VIA_KEYS = VIAS.map((v) => v.key);
const LOG_KEYS = LOG_KINDS.map((k) => k.key);
export const DEFAULT_FOLLOW_UP_DAYS = 7;

export const isOpenStage = (stage) => STAGES.find((s) => s.key === stage)?.open !== false;
export const stageLabel = (stage) => STAGES.find((s) => s.key === stage)?.label || "Sent";

const str = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const text = (v, max) => String(v ?? "").replace(/\r/g, "").trim().slice(0, max);
export const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(new Date(`${d}T12:00:00Z`).getTime())
  && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
const daysBetween = (a, b) => Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 86400000);
const looksLikeEmail = (e) => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(e);

/**
 * The fields a request may set → { set, error }. Only keys present in the body are returned, so a
 * PATCH changes just what was sent. `creating` needs the organisation. `value` is dropped unless
 * `canSeeValue` (management).
 */
export function cleanProposal(body = {}, { creating = false, canSeeValue = false } = {}) {
  const set = {};
  if (creating || "organisation" in body) {
    set.organisation = str(body.organisation, 160);
    if (!set.organisation) return { set, error: "Who is the proposal for? Add the organisation." };
  }
  for (const [k, max] of [["contactName", 160], ["contactRole", 160], ["title", 200], ["document", 200],
    ["lastAction", 500], ["nextStep", 300], ["closedReason", 500]]) {
    if (k in body) set[k] = str(body[k], max);
  }
  if ("notes" in body) set.notes = text(body.notes, 4000);
  if ("contactEmail" in body) {
    const e = str(body.contactEmail, 200).toLowerCase();
    if (e && !looksLikeEmail(e)) return { set, error: "That contact email doesn't look right." };
    set.contactEmail = e;
  }
  if ("kind" in body) {
    if (body.kind && !KIND_KEYS.includes(body.kind)) return { set, error: "Unknown kind of proposal." };
    set.kind = body.kind || "sponsor";
  }
  if ("stage" in body) {
    if (!STAGE_KEYS.includes(body.stage)) return { set, error: "Unknown stage." };
    set.stage = body.stage;
  }
  if ("sentVia" in body) {
    if (body.sentVia && !VIA_KEYS.includes(body.sentVia)) return { set, error: "Unknown way it was sent." };
    set.sentVia = body.sentVia || "email";
  }
  for (const k of ["sentDay", "lastActionDay", "nextFollowUp"]) {
    if (!(k in body)) continue;
    const d = str(body[k], 10);
    if (d && !isDay(d)) return { set, error: "Dates must look like 2027-01-15." };
    set[k] = d;
  }
  if ("eventKey" in body) set.eventKey = str(body.eventKey, 80).toLowerCase().replace(/[^a-z0-9-]/g, "");
  if ("ownerId" in body) set.ownerId = str(body.ownerId, 24); // checked against staff accounts by the route
  if ("contractId" in body) set.contractId = str(body.contractId, 24) || null;
  if (canSeeValue && "value" in body) {
    if (body.value === "" || body.value === null) set.value = null;
    else {
      const n = Number(String(body.value).replace(/[$,\s]/g, ""));
      if (!Number.isFinite(n) || n < 0 || n > 100000000) return { set, error: "The value is a whole number of dollars." };
      set.value = Math.round(n);
    }
  }
  if (canSeeValue && "currency" in body) set.currency = ["CAD", "USD", "INR"].includes(body.currency) ? body.currency : "CAD";
  return { set, error: null };
}

/** A logged action ("Emailed them", "They replied"…) → { entry, error }. */
export function cleanLog(body = {}, today = torontoDay()) {
  const kind = LOG_KEYS.includes(body.kind) ? body.kind : "note";
  const t = text(body.text, 1000);
  if (!t) return { error: "Say what happened, in a sentence." };
  const day = str(body.day, 10) || today;
  if (!isDay(day)) return { error: "Dates must look like 2027-01-15." };
  if (day > today) return { error: "That day hasn't happened yet. Use the next follow-up for plans." };
  return { entry: { kind, text: t, day }, error: null };
}

/**
 * What an open proposal's next follow-up should be when the request leaves it empty: a week after
 * it was sent (or after today, if that's already past). Closed proposals have none.
 */
export function defaultFollowUp(p, today = torontoDay()) {
  if (!isOpenStage(p.stage) || p.stage === "draft") return "";
  if (p.nextFollowUp) return p.nextFollowUp;
  const from = p.sentDay && p.sentDay > today ? p.sentDay : today;
  const after = p.sentDay ? addDays(p.sentDay, DEFAULT_FOLLOW_UP_DAYS) : addDays(from, DEFAULT_FOLLOW_UP_DAYS);
  return after < today ? today : after;
}

/** Where a proposal's follow-up stands today: closed | overdue | today | soon (≤ 7 days) | later | none. */
export function followUpState(p, today = torontoDay()) {
  if (!isOpenStage(p.stage)) return "closed";
  if (!p.nextFollowUp) return "none";
  const n = daysBetween(today, p.nextFollowUp);
  if (n < 0) return "overdue";
  if (n === 0) return "today";
  return n <= 7 ? "soon" : "later";
}

const ORDER = { overdue: 0, today: 1, soon: 2, none: 3, later: 4, closed: 5 };
/** Overdue first, then due today, this week, no date, later; closed last (newest first). */
export function sortProposals(list, today = torontoDay()) {
  return [...list].sort((a, b) => {
    const sa = ORDER[followUpState(a, today)], sb = ORDER[followUpState(b, today)];
    if (sa !== sb) return sa - sb;
    if (sa === ORDER.closed) return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    return String(a.nextFollowUp || "9999").localeCompare(String(b.nextFollowUp || "9999"))
      || String(a.organisation || "").localeCompare(String(b.organisation || ""));
  });
}

/** Counts for the page's header and the Today overview. */
export function proposalCounts(list, today = torontoDay()) {
  const c = { open: 0, overdue: 0, today: 0, week: 0, won: 0, lost: 0, noDate: 0 };
  for (const p of list) {
    if (p.stage === "won") c.won++;
    else if (p.stage === "lost") c.lost++;
    if (!isOpenStage(p.stage)) continue;
    c.open++;
    const s = followUpState(p, today);
    if (s === "overdue") c.overdue++;
    else if (s === "today") c.today++;
    else if (s === "soon") c.week++;
    else if (s === "none") c.noDate++;
  }
  return c;
}

/** The task in My work for an open proposal's next follow-up → the Commitment fields, or null. */
export function taskFor(p) {
  if (!isOpenStage(p.stage) || !p.nextFollowUp) return null;
  const what = p.nextStep || "Follow up";
  return {
    title: `${what}: ${p.organisation}`.slice(0, 200),
    dueDate: p.nextFollowUp,
    area: "sales",
    eventKey: p.eventKey || "",
    about: [p.contactName, p.title].filter(Boolean).join(" · ").slice(0, 160),
    notes: `Proposal: ${p.title || p.organisation} (${stageLabel(p.stage)}).${p.lastAction ? `\nLast: ${p.lastAction}` : ""}`.slice(0, 2000),
  };
}

const iso = (d) => (d ? new Date(d).toISOString() : null);
export function proposalDTO(p, { today = torontoDay(), canSeeValue = false } = {}) {
  const daysSinceSent = p.sentDay ? daysBetween(p.sentDay, today) : null;
  return {
    id: String(p._id), organisation: p.organisation, contactName: p.contactName || "", contactEmail: p.contactEmail || "",
    contactRole: p.contactRole || "", title: p.title || "", kind: p.kind || "sponsor", eventKey: p.eventKey || "",
    stage: p.stage || "sent", stageLabel: stageLabel(p.stage), open: isOpenStage(p.stage),
    sentDay: p.sentDay || "", sentVia: p.sentVia || "email", document: p.document || "", daysSinceSent,
    ...(canSeeValue ? { value: p.value ?? null, currency: p.currency || "CAD" } : {}),
    ownerId: p.ownerId ? String(p.ownerId) : "", ownerName: p.ownerName || "",
    lastAction: p.lastAction || "", lastActionDay: p.lastActionDay || "",
    nextFollowUp: p.nextFollowUp || "", nextStep: p.nextStep || "", followUp: followUpState(p, today),
    closedReason: p.closedReason || "", notes: p.notes || "",
    // Newest first: by day, then by when it was written (later entries win a tie).
    log: (p.log || []).map((l, i) => [l, i]).sort(([a, ia], [b, ib]) => String(b.day).localeCompare(String(a.day))
      || (new Date(b.at || 0) - new Date(a.at || 0)) || ib - ia).map(([l]) => l)
      .map((l) => ({ id: String(l._id || ""), day: l.day || "", kind: l.kind || "note", text: l.text || "", byName: l.byName || "", at: iso(l.at) })),
    taskId: p.taskId ? String(p.taskId) : "", contractId: p.contractId ? String(p.contractId) : "",
    createdByName: p.createdByName || "", createdAt: iso(p.createdAt), updatedAt: iso(p.updatedAt),
  };
}

/* ---------------- The follow-up email (plain, every value escaped) ---------------- */

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const prettyDay = (d) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : "no date");
const HEAD = { overdue: "Overdue", today: "Due today", soon: "This week", none: "No follow-up date yet" };

/** One email listing someone's proposal follow-ups that need them (overdue, today, this week, undated). */
export function followUpEmail(name, proposals, link, today = torontoDay()) {
  const groups = ["overdue", "today", "soon", "none"].map((k) => [k, proposals.filter((p) => followUpState(p, today) === k)]).filter(([, l]) => l.length);
  const line = (p) => `${esc(p.organisation)}${p.title ? ` <span style="color:#6B6688">(${esc(p.title)})</span>` : ""} · ${esc(stageLabel(p.stage))}`
    + `${p.nextFollowUp ? ` · ${esc(prettyDay(p.nextFollowUp))}` : ""}${p.nextStep ? `<br><span style="color:#6B6688">Next: ${esc(p.nextStep)}</span>` : ""}`
    + `${p.lastAction ? `<br><span style="color:#6B6688">Last: ${esc(p.lastAction)}${p.lastActionDay ? ` (${esc(prettyDay(p.lastActionDay))})` : ""}</span>` : ""}`;
  const html = groups.map(([k, l]) => `<p style="margin:14px 0 4px;font-weight:bold;color:${k === "overdue" ? "#B91C1C" : "#151035"}">${HEAD[k]}</p><ul style="margin:0;padding-left:18px">${
    l.map((p) => `<li style="margin:0 0 6px">${line(p)}</li>`).join("")}</ul>`).join("");
  const n = groups.reduce((s, [, l]) => s + l.length, 0);
  const overdue = groups.find(([k]) => k === "overdue")?.[1].length || 0;
  const subject = overdue ? `${overdue} proposal follow-up${overdue === 1 ? " is" : "s are"} overdue` : `${n} proposal follow-up${n === 1 ? "" : "s"} coming up`;
  const body = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:22px;color:#151035;max-width:560px">
<h2 style="font-size:18px;margin:0 0 12px">Hi ${esc(String(name || "there").split(" ")[0])}, these proposals need a follow-up</h2>${html || "<p>Nothing is due. Nice.</p>"}
<p style="margin:20px 0 0"><a href="${esc(link)}" style="display:inline-block;background:#D6308C;color:#fff;text-decoration:none;font-weight:bold;padding:10px 16px;border-radius:8px">Open Proposals</a></p>
<p style="font-size:12px;color:#6B6688;margin:16px 0 0">Sent by the TTFC admin panel.</p></div>`;
  const textBody = groups.map(([k, l]) => `${HEAD[k]}:\n${l.map((p) => `- ${p.organisation}${p.title ? ` (${p.title})` : ""}, ${stageLabel(p.stage)}${p.nextFollowUp ? `, ${prettyDay(p.nextFollowUp)}` : ""}`).join("\n")}`).join("\n\n") + `\n\n${link}`;
  return { subject, html: body, text: textBody, count: n };
}
