/* =========================================================
   POST /api/forms/:form — the request handler, with its storage
   and mailer passed in so tests can use fakes
   (test/form-submissions.test.js). routes/forms.js wires the real
   FormSubmission model and Resend.

   Order of events:
     1. Validate. Unknown form → 404, bad input → 400.
     2. Save (FormSubmission). Bots are saved as spam and never emailed, except when the hidden field is the only
        sign (browser autofill fills it too): still saved as spam, but the team is emailed, marked "Possible bot".
     3. Answer 201 straight away.
     4. Then, in the background, email FORMS_INBOX and record the outcome, and send the visitor a short
        confirmation (deps.sendConfirmation; never for bots; its failure is logged and changes nothing).
   If the save fails the email is sent before answering; only when both
   fail does the visitor get a 500.
========================================================= */

import { makeLimiter } from "./ticketAccess.js";
import { cleanText } from "./brochureDownloads.js";
import { validateFormSubmission, formBotReason, isPossibleBot, isHoneypotFilled, formsInbox, buildFormEmail, buildFormConfirmation } from "./formSubmissions.js";

export const FALLBACK_EMAIL = "baldeep@thetechfestival.com";
export const TOO_MANY = `Too many requests. Please try again later or email ${FALLBACK_EMAIL}.`;
export const FAILED = `Something went wrong. Please try again, or email ${FALLBACK_EMAIL}.`;
const OK = { success: true, message: "Thanks! We received your submission." };

/**
 * @param {object} deps
 * @param {(doc: object) => Promise<object>} deps.save            create a FormSubmission, resolves to the saved doc (with _id)
 * @param {(id: any, set: object) => Promise<any>} deps.update    record the email outcome
 * @param {(msg: object) => Promise<{id?: string}>} deps.send     send { to, subject, html, text, replyTo }; throws on failure
 * @param {(msg: object) => Promise<any>} [deps.sendConfirmation] send the visitor's confirmation; omitted = none is sent
 * @param {Record<string, (v: object, body: object) => Promise<object>>} [deps.prepare]  per form: an extra check after the
 *        usual ones, answering { ok: true, value } (what is saved) or { ok: false, field, error } (a 400). Never run for bots.
 * @param {object} [deps.env]                                     for FORMS_INBOX
 * @param {object} [deps.ipLimiter] / [deps.emailLimiter]         makeLimiter() instances
 * @param {(p: Promise) => void} [deps.background]                tests await this to see the background email
 */
export function makeFormSubmitHandler({
  save, update, send, sendConfirmation = null, prepare = {}, env = process.env,
  ipLimiter = makeLimiter({ max: 10, windowMs: 15 * 60 * 1000 }),
  emailLimiter = makeLimiter({ max: 5, windowMs: 60 * 60 * 1000 }),
  adminUrl = "",
  background = () => {},
  log = console,
}) {
  async function deliver(doc, { possibleBot = false } = {}) {
    const to = formsInbox(env, doc);
    const mail = buildFormEmail(doc, { adminUrl, possibleBot });
    try {
      const r = await send({ to, ...mail });
      return { ok: true, set: { emailStatus: "sent", emailTo: to, emailedAt: new Date(), emailId: cleanText(r?.id), emailError: "" } };
    } catch (err) {
      const emailError = String(err?.message || err).slice(0, 300);
      log.error?.("FORM EMAIL ERROR:", emailError);
      return { ok: false, set: { emailStatus: "failed", emailTo: to, emailError } };
    }
  }

  // The visitor's "we received your message". Its own try: a failure here never touches the submission.
  async function confirm(doc) {
    if (!sendConfirmation || String(env.FORMS_CONFIRM || "") === "0") return;
    const mail = buildFormConfirmation(doc);
    if (!mail) return;
    try { await sendConfirmation(mail); } catch (err) { log.error?.("FORM CONFIRMATION ERROR:", String(err?.message || err).slice(0, 300)); }
  }

  return async function submitForm(req, res) {
    try {
      const form = String(req.params?.form || "");
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const check = validateFormSubmission(form, body);
      const honeypot = isHoneypotFilled(body);
      const ipOk = ipLimiter.hit(String(req.ip || "unknown"));

      if (!check.ok) {
        if (check.status === 404) return res.status(404).json({ success: false, message: check.error });
        // A bot that filled the hidden field gets the same answer as a person, so it doesn't adapt.
        if (honeypot) return res.status(201).json(OK);
        if (!ipOk) return res.status(429).json({ success: false, message: TOO_MANY });
        return res.status(400).json({ success: false, message: check.error, field: check.field });
      }

      let v = check.value;
      const bot = formBotReason(v, body);
      const emailOk = v.email ? emailLimiter.hit(`${form}:${v.email}`) : true;
      if (!ipOk || !emailOk) {
        if (bot) return res.status(201).json(OK);
        return res.status(429).json({ success: false, message: TOO_MANY });
      }

      // Only the hidden field was tripped: maybe a person whose browser autofilled it. The team still hears of it.
      let suspect = !!bot && isPossibleBot(v, body);

      // A form's own rules (a session application: the session, consent). Bots skip it and are saved as spam below.
      if ((!bot || suspect) && Object.prototype.hasOwnProperty.call(prepare, form)) {
        const extra = await prepare[form](v, body);
        if (extra.ok) v = extra.value;
        else if (suspect) suspect = false; // fails the form's own rules too: a plain bot, quiet answer
        else return res.status(400).json({ success: false, message: extra.error, field: extra.field });
      }

      const userAgent = cleanText(req.headers?.["user-agent"]).slice(0, 300);
      let doc = null;
      try {
        doc = await save({
          ...v, userAgent, source: "website", status: "new",
          emailStatus: bot && !suspect ? "blocked" : "sending", spam: !!bot, spamReason: bot,
        });
      } catch (err) {
        log.error?.("FORM SAVE ERROR (emailing anyway):", err?.message || err);
      }

      // Possible bot: the same quiet answer as any bot, the team's email marked as such, no confirmation to the sender.
      if (suspect) {
        res.status(201).json(OK);
        const job = deliver(doc || { ...v, createdAt: new Date() }, { possibleBot: true })
          .then(({ set }) => (doc ? update(doc._id, set) : null))
          .catch((err) => log.error?.("FORM EMAIL STATUS SAVE ERROR:", err?.message || err));
        background(job);
        return undefined;
      }

      // Bots: saved for review, never emailed.
      if (bot) return res.status(201).json(OK);

      if (doc) {
        res.status(201).json({ ...OK, id: String(doc._id ?? "") });
        const job = deliver(doc).then(({ set }) => update(doc._id, set))
          .catch((err) => log.error?.("FORM EMAIL STATUS SAVE ERROR:", err?.message || err));
        background(job);
        background(confirm(doc));
        return undefined;
      }

      // Not saved: the email is the only copy, so wait for it.
      const sent = await deliver({ ...v, createdAt: new Date() });
      if (sent.ok) { background(confirm(v)); return res.status(201).json(OK); }
      return res.status(500).json({ success: false, message: FAILED });
    } catch (err) {
      log.error?.("FORM SUBMIT ERROR:", err);
      if (!res.headersSent) res.status(500).json({ success: false, message: FAILED });
      return undefined;
    }
  };
}
