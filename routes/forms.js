import express from "express";
import FormSubmission from "../models/FormSubmission.js";
import { sendFormSubmissionEmail } from "../services/emailService.js";
import { makeFormSubmitHandler } from "../services/formSubmitHandler.js";
import { makeSessionLookup, makeSessionPrepare } from "../services/sessionApply.js";
import Startup from "../models/Startup.js";
import Lead from "../models/Lead.js";
import { makeSsFeatureHandler } from "../services/ssFeatureForm.js";
import { SS_FEATURE_FORM, domainOf, nameKeyOf } from "../services/ssStartups.js";
import { ssEmailDeps, ssInbox } from "../services/ssEmail.js";

/* =========================================================
   Website forms — mounted at /api/forms
   POST /api/forms/:form   form = volunteer | speaker | exhibit | sponsor | partnership | inquiry | session
     session = apply to a roundtable or a case study (services/sessionApply.js): { name, email, phone?, message,
       sessionId, eventId?, linkedin?, interests?, consent: true }. Emailed to enquire@ (SESSION_INBOX overrides);
       the applicant's confirmation names the event and the session and repeats their details.
     { name? | firstName + lastName, email, phone?, company?, jobTitle?, message?,
       fields?: { …anything else the form collects }, page?, referrer?, _hp, elapsedMs }
   ---------------------------------------------------------
   Saved first (FormSubmission), answered 201 straight away, then
   emailed in the background to FORMS_INBOX (default
   baldeep@thetechfestival.com) with reply-to set to the visitor.
   The visitor also gets a short confirmation (never a copy of what
   they typed).
   Replaces EmailJS. Staff list: Admin → Leads → Form submissions
   (routes/console.js). Logic: services/formSubmitHandler.js and
   services/formSubmissions.js.
========================================================= */

const router = express.Router();

const site = String(process.env.FRONTEND_URL || "https://www.thetechfestival.com").replace(/\/+$/, "");

/* StartupStory's Get featured form (Dec 29 2026, services/ssFeatureForm.js): its own handler and answer
   ({ ok: true }), its own inbox (SS_INBOX). Before /:form, so TTFC's forms are exactly as they were. */
const escRx = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
router.post(`/${SS_FEATURE_FORM}`, makeSsFeatureHandler({
  saveSubmission: (doc) => FormSubmission.create(doc),
  updateSubmission: (id, set) => FormSubmission.updateOne({ _id: id }, { $set: set }),
  findStartups: (v) => {
    const or = [];
    const key = nameKeyOf(v.company);
    if (key) or.push({ nameKey: key });
    const d = domainOf(v.website);
    if (d) or.push({ website: new RegExp(`^https?://(www\\.)?${escRx(d)}(/|$)`, "i") });
    return or.length ? Startup.find({ $or: or }).select("_id slug name nameKey website").limit(20).lean() : [];
  },
  slugTaken: async (slug) => !!(await Startup.exists({ slug })),
  createStartup: (doc) => Startup.create(doc),
  findOpenLead: ({ email, startupId }) => Lead.findOne({ brand: "startupstory", email, startupId, ssStage: { $nin: ["won", "lost"] } }).lean(),
  createLead: (doc) => Lead.create(doc),
  send: (msg) => ssEmailDeps.send(msg),
  inbox: () => ssInbox(),
  adminUrl: `${site}/admin/startupstory/submissions`,
}));

router.post("/:form", makeFormSubmitHandler({
  save: (doc) => FormSubmission.create(doc),
  update: (id, set) => FormSubmission.updateOne({ _id: id }, { $set: set }),
  send: (msg) => sendFormSubmissionEmail(msg),
  // The visitor's short "we received your message" (Nov 26 2026). FORMS_CONFIRM=0 turns it off.
  sendConfirmation: (msg) => sendFormSubmissionEmail(msg),
  prepare: { session: makeSessionPrepare({ lookup: makeSessionLookup() }) },
  adminUrl: `${site}/admin/form-submissions`,
}));

export default router;
