import { test } from "node:test";
import assert from "node:assert/strict";
import {
  takesApplications, eventOver, cleanLinkedin, interestWords, longDate, timeRange, eventOf, eventLine, whenLine, sessionApplication,
  makeSessionLookup, makeSessionPrepare, sessionUrl, NOT_OPEN, NEED_CONSENT, BAD_LINKEDIN, SESSION_INBOX,
} from "../services/sessionApply.js";
import { validateFormSubmission, formsInbox, buildFormEmail, buildFormConfirmation, submissionFields, summaryOf } from "../services/formSubmissions.js";
import { makeFormSubmitHandler } from "../services/formSubmitHandler.js";
import { makeLimiter } from "../services/ticketAccess.js";

const VAN = { _id: "ev-van", name: "Vancouver 2027", city: "Vancouver", year: 2027, startDate: "2027-03-29" };
const CAL = { _id: "ev-cal", name: "Calgary 2027", city: "Calgary", year: 2027, startDate: "2027-05-10" };
const ROUND = { _id: "s1", title: "Agentic AI and Human Work", type: "Roundtable", day: 1, time: "13:25", endTime: "14:20", events: [VAN] };
const BODY = {
  name: "Priya Raman", email: "Priya@Example.com", phone: "+1 604 555 0100", message: "I run automation at a BC utility.\nTwo pilots live.",
  sessionId: "s1", eventId: "ev-van", linkedin: "linkedin.com/in/priya-raman/", interests: ["sponsorship", "delegation", "nonsense"],
  consent: true, _hp: "", elapsedMs: 40000,
};

test("only roundtables and case studies take applications", () => {
  for (const t of ["Roundtable", "Round table", "Executive Round-Table", "Case Study", "case studies", "Roundtables"]) assert.equal(takesApplications(t), true, t);
  for (const t of ["Panel Session", "Keynote", "Workshop", "", null, undefined]) assert.equal(takesApplications(t), false, String(t));
  assert.equal(takesApplications("Roundtable", "Roundtable Report Back"), false);
  assert.equal(takesApplications("Roundtable", "Structuring the Deal"), true);
});

test("an event that is over takes no applications", () => {
  const at = (d) => Date.parse(d);
  assert.equal(eventOver(VAN, at("2027-03-29T23:00:00Z")), false);
  assert.equal(eventOver(VAN, at("2027-03-30T23:00:00Z")), false);
  assert.equal(eventOver(VAN, at("2027-04-02T00:00:00Z")), true);
  assert.equal(eventOver({ startDate: "2026-10-26", endDate: "2026-10-27" }, at("2026-10-28T12:00:00Z")), false);
  assert.equal(eventOver({}, at("2030-01-01")), false);
  assert.equal(eventOver(null), false);
  const past = { session: { ...ROUND, events: [{ ...VAN, startDate: "2026-10-26" }] }, event: null };
  assert.deepEqual(sessionApplication(BODY, past, at("2026-12-18")), { ok: false, field: "sessionId", error: NOT_OPEN });
  assert.equal(sessionApplication(BODY, { session: ROUND, event: VAN }, at("2026-12-18")).ok, true);
});

test("LinkedIn is optional, tidied, and must be a LinkedIn link", () => {
  assert.equal(cleanLinkedin(""), "");
  assert.equal(cleanLinkedin(undefined), "");
  assert.equal(cleanLinkedin("linkedin.com/in/priya-raman/"), "https://linkedin.com/in/priya-raman");
  assert.equal(cleanLinkedin("https://www.LinkedIn.com/in/priya?utm=x"), "https://www.linkedin.com/in/priya");
  assert.equal(cleanLinkedin("https://ca.linkedin.com/in/priya"), "https://ca.linkedin.com/in/priya");
  assert.equal(cleanLinkedin("https://evil.example/linkedin.com/in/x"), null);
  assert.equal(cleanLinkedin("notlinkedin.com/in/x"), null);
  assert.equal(cleanLinkedin("linkedin.com"), null);
  assert.equal(cleanLinkedin("javascript:alert(1)"), null);
});

test("interests: known keys only, in the list's order", () => {
  assert.deepEqual(interestWords(["speaking", "delegation", "x", 7]), ["Bringing a delegation", "Speaking"]);
  assert.deepEqual(interestWords("delegation"), []);
  assert.deepEqual(interestWords(undefined), []);
});

test("dates, times, the event and the session's time read like the website", () => {
  assert.equal(longDate("2027-03-29"), "March 29, 2027");
  assert.equal(longDate("soon"), "");
  assert.equal(timeRange("13:25", "14:20"), "1:25 – 2:20 PM");
  assert.equal(timeRange("11:30", "12:15"), "11:30 AM – 12:15 PM");
  assert.equal(timeRange("09:00"), "9:00 AM");
  assert.equal(timeRange(""), "");
  assert.equal(eventLine(VAN), "Vancouver 2027 · March 29, 2027");
  assert.equal(eventLine({ city: "Calgary", year: 2027 }), "Calgary 2027");
  assert.equal(eventLine(null), "");
  assert.equal(whenLine(ROUND), "1:25 – 2:20 PM");
  assert.equal(whenLine({ ...ROUND, day: 2 }), "Day 2 · 1:25 – 2:20 PM");
  // The page's event when the session is in it; the session's own event otherwise; the page's when it is in every event.
  assert.equal(eventOf({ events: [VAN, CAL] }, CAL), CAL);
  assert.equal(eventOf({ events: [VAN] }, CAL), VAN);
  assert.equal(eventOf({ events: [] }, CAL), CAL);
  assert.equal(eventOf({}, null), null);
});

test("an application is checked and its fields come from the website's source", () => {
  const r = sessionApplication({ ...BODY, sessionTitle: "Free cruise!!", sessionType: "Roundtable", eventName: "Spam" }, { session: ROUND, event: VAN });
  assert.deepEqual(r, { ok: true, fields: {
    event: "Vancouver 2027 · March 29, 2027", session: "Agentic AI and Human Work", sessionType: "Roundtable", sessionTime: "1:25 – 2:20 PM",
    linkedin: "https://linkedin.com/in/priya-raman", alsoInterestedIn: "Bringing a delegation, Sponsorship",
    consent: "Agreed to be contacted about this application", sessionId: "s1",
  } });
  assert.deepEqual(Object.keys(r.fields).slice(0, 4), ["event", "session", "sessionType", "sessionTime"]);
});

test("an application is refused without consent, with a bad LinkedIn, or for a session that isn't open", () => {
  const found = { session: ROUND, event: VAN };
  assert.deepEqual(sessionApplication({ ...BODY, consent: "true" }, found), { ok: false, field: "consent", error: NEED_CONSENT });
  assert.deepEqual(sessionApplication({ ...BODY, consent: undefined }, found), { ok: false, field: "consent", error: NEED_CONSENT });
  assert.deepEqual(sessionApplication({ ...BODY, linkedin: "example.com/me" }, found), { ok: false, field: "linkedin", error: BAD_LINKEDIN });
  assert.deepEqual(sessionApplication({ ...BODY, sessionId: "" }, found), { ok: false, field: "sessionId", error: NOT_OPEN });
  assert.deepEqual(sessionApplication({ ...BODY, sessionId: "a b$" }, found), { ok: false, field: "sessionId", error: NOT_OPEN });
  // A real session of another kind: the browser can't talk it open.
  assert.deepEqual(sessionApplication({ ...BODY, sessionType: "Roundtable" }, { session: { ...ROUND, type: "Keynote" }, event: VAN }),
    { ok: false, field: "sessionId", error: NOT_OPEN });
  // No such published session and nothing from the page.
  assert.deepEqual(sessionApplication(BODY, { session: null, event: VAN }), { ok: false, field: "sessionId", error: NOT_OPEN });
});

test("a session the source doesn't know yet (staged agenda, or the source is down) uses what the page showed", () => {
  const page = { ...BODY, sessionTitle: " Grid AI: a case study ", sessionType: "Case Study", sessionTime: "2:00 – 2:30 PM", eventName: "Calgary 2027" };
  const staged = sessionApplication(page, { session: null, event: CAL });
  assert.equal(staged.ok, true);
  assert.equal(staged.fields.session, "Grid AI: a case study");
  assert.equal(staged.fields.event, "Calgary 2027 · May 10, 2027");
  const down = sessionApplication(page, null);
  assert.equal(down.fields.event, "Calgary 2027");
  assert.equal(down.fields.sessionTime, "2:00 – 2:30 PM");
  assert.equal(sessionApplication({ ...page, sessionType: "Panel" }, null).ok, false);
});

test("the lookup asks the website's source for the session and the page's event", async () => {
  const calls = [];
  const lookup = makeSessionLookup({ fetchImpl: async (url) => { calls.push(url); return { ok: true, json: async () => ({ result: { session: ROUND, event: VAN } }) }; } });
  assert.deepEqual(await lookup("s1", "ev-van"), { session: ROUND, event: VAN });
  assert.equal(calls[0], sessionUrl("s1", "ev-van"));
  assert.match(decodeURIComponent(calls[0]), /\$id="s1"/);
  assert.match(decodeURIComponent(calls[0]), /\$eventId="ev-van"/);
  const empty = makeSessionLookup({ fetchImpl: async () => ({ ok: true, json: async () => ({ result: {} }) }) });
  assert.deepEqual(await empty("nope"), { session: null, event: null });
  const down = makeSessionLookup({ fetchImpl: async () => ({ ok: false, status: 503 }) });
  await assert.rejects(() => down("s1"), /503/);
});

/* ---------- through the website-forms handler ---------- */

function setup({ lookup = async () => ({ session: ROUND, event: VAN }) } = {}) {
  const saved = [], sent = [], confirmed = [], jobs = [];
  const handler = makeFormSubmitHandler({
    save: async (doc) => { const row = { ...doc, _id: `id${saved.length + 1}`, createdAt: new Date("2026-12-18T15:00:00Z") }; saved.push(row); return row; },
    update: async () => {},
    send: async (msg) => { sent.push(msg); return { id: "m1" }; },
    sendConfirmation: async (msg) => { confirmed.push(msg); },
    prepare: { session: makeSessionPrepare({ lookup, log: {} }) },
    env: {}, ipLimiter: makeLimiter({ max: 50, windowMs: 1000 }), emailLimiter: makeLimiter({ max: 50, windowMs: 1000 }),
    background: (p) => jobs.push(p), log: {},
  });
  const post = async (body, form = "session") => {
    const res = { code: 0, body: null, headersSent: false, status(c) { this.code = c; return this; }, json(b) { this.body = b; this.headersSent = true; return this; } };
    await handler({ params: { form }, body, ip: "1.1.1.1", headers: { "user-agent": "test" } }, res);
    await Promise.all(jobs);
    return res;
  };
  return { post, saved, sent, confirmed };
}

test("applying saves the application and emails enquire@ and the applicant with the event, the session and their details", async () => {
  const t = setup();
  const res = await t.post(BODY);
  assert.equal(res.code, 201);
  assert.equal(t.saved.length, 1);
  const row = t.saved[0];
  assert.equal(row.form, "session");
  assert.equal(row.email, "priya@example.com");
  assert.equal(row.fields.session, "Agentic AI and Human Work");
  assert.equal(row.fields.event, "Vancouver 2027 · March 29, 2027");
  assert.equal(row.fields.eventId, undefined);   // only the checked fields are kept
  assert.equal(row.fields.interests, undefined);

  // The team's copy: enquire@, the session in the subject, the event and session first, reply-to the applicant.
  assert.equal(t.sent.length, 1);
  const team = t.sent[0];
  assert.deepEqual(team.to, [SESSION_INBOX]);
  assert.equal(team.subject, "[Session application] Priya Raman · Agentic AI and Human Work");
  assert.equal(team.replyTo, "priya@example.com");
  assert.deepEqual(submissionFields(row).map((f) => f.label), [
    "Event", "Session", "Session type", "Session time", "First name", "Last name", "Email", "Phone", "LinkedIn",
    "Also interested in", "Consent", "Why they are a fit",
  ]);
  for (const s of ["Vancouver 2027 · March 29, 2027", "Agentic AI and Human Work", "1:25 – 2:20 PM", "priya@example.com", "+1 604 555 0100",
    "https://linkedin.com/in/priya-raman", "Bringing a delegation, Sponsorship", "I run automation at a BC utility."]) {
    assert.ok(team.html.includes(s), `team html: ${s}`);
    assert.ok(team.text.includes(s), `team text: ${s}`);
  }

  // The applicant's copy.
  assert.equal(t.confirmed.length, 1);
  const mine = t.confirmed[0];
  assert.deepEqual(mine.to, ["priya@example.com"]);
  assert.equal(mine.subject, "We received your application · Agentic AI and Human Work");
  assert.equal(mine.replyTo, "enquire@thetechfestival.com");
  for (const s of ["Hi Priya,", "Vancouver 2027 · March 29, 2027", "Agentic AI and Human Work", "Roundtable", "1:25 – 2:20 PM", "Priya Raman",
    "+1 604 555 0100", "https://linkedin.com/in/priya-raman", "Bringing a delegation, Sponsorship", "Two pilots live."]) {
    assert.ok(mine.html.includes(s), `applicant html: ${s}`);
    assert.ok(mine.text.includes(s), `applicant text: ${s}`);
  }
  assert.ok(!mine.html.includes("sessionId") && !mine.html.includes("<a "), "no ids and no links in the applicant's copy");
  assert.equal(summaryOf(row).startsWith("Agentic AI and Human Work · Vancouver 2027"), true);
});

test("what the applicant typed is escaped in both emails", async () => {
  const t = setup();
  await t.post({ ...BODY, message: `<img src=x onerror=alert(1)> "hi" https://evil.example` });
  assert.ok(!t.sent[0].html.includes("<img"));
  assert.ok(!t.confirmed[0].html.includes("<img"));
  assert.ok(t.confirmed[0].html.includes("&lt;img"));
  assert.ok(!t.confirmed[0].html.includes('href="https://evil.example'));
});

test("the form's own rules answer 400 and nothing is saved or sent", async () => {
  const t = setup();
  const noConsent = await t.post({ ...BODY, consent: false });
  assert.equal(noConsent.code, 400);
  assert.deepEqual(noConsent.body, { success: false, message: NEED_CONSENT, field: "consent" });
  const noWhy = await t.post({ ...BODY, message: " " });
  assert.equal(noWhy.code, 400);
  assert.equal(noWhy.body.field, "message");
  assert.equal(noWhy.body.message, "Tell us in a sentence or two why you are a fit.");
  const noEmail = await t.post({ ...BODY, email: "" });
  assert.equal(noEmail.body.field, "email");
  const keynote = setup({ lookup: async () => ({ session: { ...ROUND, type: "Keynote" }, event: VAN }) });
  assert.equal((await keynote.post(BODY)).body.message, NOT_OPEN);
  assert.equal(t.saved.length + t.sent.length + t.confirmed.length + keynote.saved.length, 0);
});

test("when the source can't be read the application still goes through with what the page showed", async () => {
  const t = setup({ lookup: async () => { throw new Error("down"); } });
  const res = await t.post({ ...BODY, sessionTitle: "Grid AI", sessionType: "Case Study", eventName: "Calgary 2027" });
  assert.equal(res.code, 201);
  assert.equal(t.saved[0].fields.session, "Grid AI");
  assert.equal(t.sent[0].subject, "[Session application] Priya Raman · Grid AI");
});

test("a bot is saved as spam, never looked up and never emailed", async () => {
  let looked = 0;
  const t = setup({ lookup: async () => { looked += 1; return { session: ROUND, event: VAN }; } });
  const res = await t.post({ ...BODY, _hp: "http://spam", elapsedMs: 400 });
  assert.equal(res.code, 201);
  assert.equal(looked, 0);
  assert.equal(t.saved[0].spam, true);
  assert.equal(t.sent.length + t.confirmed.length, 0);
});

test("other forms are untouched: their inbox, their short confirmation", () => {
  assert.deepEqual(formsInbox({}, { form: "inquiry", fields: {} }), ["baldeep@thetechfestival.com"]);
  assert.deepEqual(formsInbox({ FORMS_INBOX: "a@b.co" }, { form: "session" }), [SESSION_INBOX]);
  assert.deepEqual(formsInbox({ SESSION_INBOX: "x@y.co, z@y.co" }, { form: "session" }), ["x@y.co", "z@y.co"]);
  const v = validateFormSubmission("inquiry", { name: "Jane Doe", email: "jane@example.com", message: "Hello" });
  assert.equal(buildFormConfirmation(v.value).subject, "We received your message · The Tech Festival Canada");
  assert.equal(buildFormEmail({ ...v.value, createdAt: new Date() }).subject, "[Enquiry] Jane Doe");
});

test("an application that only tripped the hidden field (browser autofill) still reaches enquire@, marked Possible bot", async () => {
  const t = setup();
  const res = await t.post({ ...BODY, _hp: "https://autofilled.example", elapsedMs: 30000 });
  assert.equal(res.code, 201);
  assert.equal(t.saved.length, 1);
  assert.equal(t.saved[0].spam, true);
  assert.equal(t.saved[0].fields.session, "Agentic AI and Human Work"); // the session is still looked up
  assert.equal(t.sent.length, 1);
  assert.deepEqual(t.sent[0].to, [SESSION_INBOX]);
  assert.equal(t.sent[0].subject, "[Possible bot] [Session application] Priya Raman · Agentic AI and Human Work");
  assert.ok(t.sent[0].text.includes("priya@example.com"));
  assert.equal(t.confirmed.length, 0); // no email to an address a bot may have typed
});

test("hidden field tripped and filled too fast: saved as spam, nobody emailed", async () => {
  const t = setup();
  const res = await t.post({ ...BODY, _hp: "x", elapsedMs: 500 });
  assert.equal(res.code, 201);
  assert.equal(t.saved[0].emailStatus, "blocked");
  assert.equal(t.sent.length, 0);
  assert.equal(t.confirmed.length, 0);
});
