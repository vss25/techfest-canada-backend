/* =========================================================
   POST /api/forms/startupstory-feature: StartupStory's Get featured form (Dec 29 2026, docs/startupstory.md §3).
   Mounted in routes/forms.js before TTFC's /:form, so TTFC's forms are untouched.
     1. Validate (services/ssStartups.js validateFeatureSubmission; consent must be true). Bots (the hidden _hp
        field) get the same { ok: true } and nothing is saved.
     2. Save the FormSubmission (form "startupstory-feature"; TTFC's admin list never shows these).
     3. Find the startup (website domain, then name) or make a draft one (source "submission").
     4. Make a Lead (brand "startupstory", ssStage "new", source "startupstory-feature"), or reuse this person's open
        lead for the same startup.
     5. Answer { ok: true }; email the team (SS_INBOX) in the background.
   The storage and the mailer are passed in (makeSsFeatureHandler) so tests use fakes.
========================================================= */

import { makeLimiter } from "./ticketAccess.js";
import { isHoneypotFilled } from "./brochureDownloads.js";
import { leadFromSubmission, matchStartup, newStartupFromSubmission, slugify, submissionDoc, validateFeatureSubmission } from "./ssStartups.js";
import { buildSubmissionEmail } from "./ssEmail.js";

export const SS_TOO_MANY = "Too many requests. Please try again later.";
export const SS_FAILED = "Something went wrong. Please try again in a few minutes.";

/**
 * deps: saveSubmission(doc) → { _id }, updateSubmission(id, set), findStartups(v) → candidates, createStartup(doc) → { _id, slug },
 *       slugTaken(slug) → bool, findOpenLead({ email, startupId }) → lead | null, createLead(doc) → { _id }, send(msg), inbox(), adminUrl
 */
export function makeSsFeatureHandler(deps, {
  ipLimiter = makeLimiter({ max: 6, windowMs: 15 * 60 * 1000 }),
  emailLimiter = makeLimiter({ max: 3, windowMs: 60 * 60 * 1000 }),
  background = () => {},
  log = console,
} = {}) {
  async function startupFor(v) {
    const found = matchStartup(v, await deps.findStartups(v));
    if (found) return found;
    const doc = newStartupFromSubmission(v);
    let slug = doc.slug || slugify(v.company) || "startup";
    for (let i = 2; await deps.slugTaken(slug) && i < 50; i++) slug = `${doc.slug}-${i}`;
    return deps.createStartup({ ...doc, slug });
  }

  return async function ssFeatureSubmit(req, res) {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      if (isHoneypotFilled(body)) return res.json({ ok: true }); // a bot: the same answer, nothing kept
      if (!ipLimiter.hit(String(req.ip || "unknown"))) return res.status(429).json({ ok: false, error: SS_TOO_MANY });
      const check = validateFeatureSubmission(body);
      if (!check.ok) return res.status(400).json({ ok: false, field: check.field, error: check.error });
      const v = check.value;
      if (!emailLimiter.hit(v.email)) return res.status(429).json({ ok: false, error: SS_TOO_MANY });

      const sub = await deps.saveSubmission(submissionDoc(v, { userAgent: req.headers?.["user-agent"], page: body.page, referrer: body.referrer }));
      let startup = null, lead = null;
      try {
        startup = await startupFor(v);
        lead = await deps.findOpenLead({ email: v.email, startupId: startup._id });
        if (!lead) lead = await deps.createLead(leadFromSubmission(v, { startupId: startup._id }));
        await deps.updateSubmission(sub._id, { startupId: startup._id, leadId: lead._id });
      } catch (err) {
        // The submission is kept whatever happens; staff can link it by hand.
        log.error?.("SS FEATURE LINK ERROR:", err?.message || "error");
      }
      res.json({ ok: true });
      const mail = buildSubmissionEmail(v, { adminUrl: deps.adminUrl || "" });
      const job = Promise.resolve()
        .then(() => deps.send({ to: [deps.inbox()], ...mail }))
        .then((r) => deps.updateSubmission(sub._id, { emailStatus: "sent", emailTo: [deps.inbox()], emailedAt: new Date(), emailId: String(r?.id || "") }))
        .catch((err) => { log.error?.("SS FEATURE EMAIL ERROR:", err?.message || "error"); return deps.updateSubmission(sub._id, { emailStatus: "failed", emailError: String(err?.message || err).slice(0, 300) }).catch(() => {}); });
      background(job);
      return undefined;
    } catch (err) {
      log.error?.("SS FEATURE SUBMIT ERROR:", err?.message || "error");
      if (!res.headersSent) res.status(500).json({ ok: false, error: SS_FAILED });
      return undefined;
    }
  };
}
