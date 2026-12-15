/* =========================================================
   Meeting emails and the calendar file (Dec 10 2026). Pure builders;
   services/meetings.js sends. Every email carries the event's OWN name,
   dates and venue, read from EventConfig (name, startDate, endDate,
   city) and its meeting settings (venue, timezone): never the 2026
   constants in services/ticketInfo.js.
   Tests: test/meeting-rules.test.js.
========================================================= */

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const str = (v) => (v === null || v === undefined ? "" : String(v));

export const MEETINGS_URL = "https://www.thetechfestival.com/app/meetings";

/**
 * → { subject, html, text }
 *   headline: the notification's title ("Maya Chen wants to meet"), line: its body
 *   facts: { event, dates, venue, when, place, withName, withLine, note }
 */
export function buildMeetingEmail({ firstName = "", headline = "", line = "", facts = {}, url = MEETINGS_URL, button = "Open my meetings" } = {}) {
  const rows = [
    ["With", [facts.withName, facts.withLine].filter(Boolean).join(", ")],
    ["When", facts.when],
    ["Where", facts.place],
    ["Event", [facts.event, facts.dates].filter(Boolean).join(" · ")],
    ["Venue", facts.venue],
    ["Note", facts.note],
  ].filter(([, v]) => str(v).trim());
  const hi = firstName ? `Hi ${firstName},` : "Hi,";
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f2ee;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f2ee;"><tr><td align="center" style="padding:28px 14px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;">
<tr><td style="padding:28px 28px 8px;font-family:Helvetica,Arial,sans-serif;color:#14121a;">
<p style="margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#7a7385;">${esc(facts.event || "The Tech Festival Canada")}</p>
<h1 style="margin:0 0 14px;font-size:22px;line-height:28px;">${esc(headline)}</h1>
<p style="margin:0 0 6px;font-size:16px;line-height:24px;">${esc(hi)}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:24px;">${esc(line)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-top:1px solid #e7e3ee;">
${rows.map(([k, v]) => `<tr><td style="padding:10px 12px 10px 0;border-bottom:1px solid #e7e3ee;font-size:13px;color:#7a7385;width:72px;vertical-align:top;">${esc(k)}</td><td style="padding:10px 0;border-bottom:1px solid #e7e3ee;font-size:15px;line-height:22px;color:#14121a;">${esc(v)}</td></tr>`).join("\n")}
</table>
<p style="margin:22px 0 26px;"><a href="${esc(url)}" style="display:inline-block;background:#14121a;color:#ffffff;text-decoration:none;font-size:15px;font-weight:bold;padding:12px 20px;border-radius:8px;">${esc(button)}</a></p>
<p style="margin:0 0 24px;font-size:12px;line-height:18px;color:#7a7385;">You get this because of a meeting in the TTFC app. Switch these emails off in the app: Settings, Notifications, "Email me about my meetings".</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [hi, "", headline, line, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", `${button}: ${url}`, "",
    "You get this because of a meeting in the TTFC app. Switch these emails off in the app: Settings, Notifications, \"Email me about my meetings\"."].join("\n");
  return { subject: [headline, facts.event].filter(Boolean).join(" · "), html, text };
}

const icsDate = (d) => new Date(d).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
const icsText = (s) => str(s).replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");
/** Lines of at most 75 octets, continued with a space (RFC 5545). */
const fold = (l) => { const out = []; let rest = l; while (Buffer.byteLength(rest) > 74) { let n = 74; while (Buffer.byteLength(rest.slice(0, n)) > 74) n--; out.push(rest.slice(0, n)); rest = ` ${rest.slice(n)}`; } out.push(rest); return out.join("\r\n"); };

/** A confirmed meeting as an .ics file (one event, UTC times, a reminder `reminderMinutes` before). */
export function buildMeetingIcs({ id, start, end, summary, location = "", description = "", reminderMinutes = 15, now = new Date(), cancelled = false, sequence = 0 } = {}) {
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//The Tech Festival Canada//Meetings//EN", "CALSCALE:GREGORIAN", `METHOD:${cancelled ? "CANCEL" : "PUBLISH"}`,
    "BEGIN:VEVENT", `UID:meeting-${id}@thetechfestival.com`, `DTSTAMP:${icsDate(now)}`, `DTSTART:${icsDate(start)}`, `DTEND:${icsDate(end)}`,
    `SEQUENCE:${sequence}`, `STATUS:${cancelled ? "CANCELLED" : "CONFIRMED"}`, `SUMMARY:${icsText(summary)}`,
    ...(location ? [`LOCATION:${icsText(location)}`] : []), ...(description ? [`DESCRIPTION:${icsText(description)}`] : []),
    ...(!cancelled && reminderMinutes > 0 ? ["BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsText(summary)}`, `TRIGGER:-PT${reminderMinutes}M`, "END:VALARM"] : []),
    "END:VEVENT", "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}
