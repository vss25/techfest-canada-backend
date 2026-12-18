import express from "express";
import FormSubmission from "../models/FormSubmission.js";
import { sendFormSubmissionEmail } from "../services/emailService.js";
import { makeFormSubmitHandler } from "../services/formSubmitHandler.js";
import { makeSessionLookup, makeSessionPrepare } from "../services/sessionApply.js";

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
