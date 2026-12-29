/* =========================================================
   StartupStory's emails (Dec 29 2026): the team's note about a Get featured submission (to SS_INBOX), a founder's
   "verify your claim" link, and a new editor's invitation (the staff panel's password link, as for TTFC staff:
   services/passwordReset.js). Sent with Resend (RESEND_API_KEY) from SS_FROM, default
   "StartupStory <enquire@thetechfestival.com>" (TTFC's verified sender) until startupstory.ca is verified in Resend.
   ssEmailDeps.send is swappable: tests never send. Every value is HTML-escaped. Never throws to the caller of the
   background sends; send() itself throws on a refusal so the caller can record it.
========================================================= */

import { Resend } from "resend";
import { brandConfig } from "./brandAccess.js";

let client = null;
const resend = () => (client ||= new Resend(process.env.RESEND_API_KEY));

export const ssEmailDeps = {
  async send({ to, subject, html, text, replyTo = "" }) {
    if (!process.env.RESEND_API_KEY) { const err = new Error("Email isn't set up (RESEND_API_KEY)."); err.status = 503; throw err; }
    const { data, error } = await resend().emails.send({ from: ssFrom(), to, subject, html, text, ...(replyTo ? { reply_to: replyTo } : {}) });
    if (error) throw new Error(error.message || "Resend refused the email");
    return data;
  },
};

export const ssFrom = (env = process.env) => String(env.SS_FROM || "StartupStory <enquire@thetechfestival.com>");
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const wrap = (body) => `<!doctype html><html><body style="margin:0;background:#f6f5f1;font-family:Inter,Arial,sans-serif;color:#121212;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px;">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e3e1da;">
<tr><td style="padding:18px 24px;border-bottom:3px solid #c8102e;font-family:Georgia,serif;font-weight:700;font-size:20px;">StartupStory</td></tr>
<tr><td style="padding:24px;font-size:15px;line-height:1.55;">${body}</td></tr></table></td></tr></table></body></html>`;
const button = (href, label) => `<p style="margin:22px 0;"><a href="${esc(href)}" style="background:#c8102e;color:#ffffff;padding:12px 20px;text-decoration:none;font-weight:600;">${esc(label)}</a></p>`;

/** The team's note about a new Get featured submission. Pure. */
export function buildSubmissionEmail(v, { adminUrl = "" } = {}) {
  const rows = [["Company", v.company], ["Founder", v.founderName], ["Email", v.email], ["Website", v.website], ["City", [v.city, v.province].filter(Boolean).join(", ")],
    ["Stage", v.stage], ["Pillar", v.pillar], ["Sector", v.sector], ["Language", v.locale === "fr" ? "French" : "English"]].filter(([, x]) => x);
  const prompts = [1, 2, 3, 4, 5].map((i) => v[`prompt${i}`]).filter(Boolean);
  const html = wrap(`<p style="margin:0 0 12px;font-weight:600;">New Get featured submission</p>
<table cellpadding="4" cellspacing="0" style="font-size:14px;">${rows.map(([l, x]) => `<tr><td style="color:#6b6a64;">${esc(l)}</td><td>${esc(x)}</td></tr>`).join("")}</table>
${prompts.map((p) => `<p style="white-space:pre-wrap;border-left:3px solid #e3e1da;padding-left:10px;">${esc(p)}</p>`).join("")}
${adminUrl ? button(adminUrl, "Open in the admin") : ""}`);
  const text = [`New Get featured submission`, ...rows.map(([l, x]) => `${l}: ${x}`), ...prompts, adminUrl].filter(Boolean).join("\n");
  return { subject: `Get featured: ${v.company}`.slice(0, 150), html, text, replyTo: v.email };
}

/** "Verify your claim of <startup>". Pure. */
export function buildClaimEmail({ name, startupName, link, locale = "en" }) {
  const fr = locale === "fr";
  const hello = name ? (fr ? `Bonjour ${esc(name)},` : `Hi ${esc(name)},`) : (fr ? "Bonjour," : "Hi,");
  const html = wrap(`<p>${hello}</p><p>${fr ? `Confirmez que vous représentez <strong>${esc(startupName)}</strong> pour gérer son profil sur StartupStory.`
    : `Confirm that you represent <strong>${esc(startupName)}</strong> to manage its profile on StartupStory.`}</p>
${button(link, fr ? "Confirmer" : "Confirm")}<p style="color:#6b6a64;font-size:13px;">${fr ? "Ce lien est valide 48 heures. Vous n'avez rien demandé ? Ignorez ce courriel." : "The link works for 48 hours. Didn't ask for this? Ignore this email."}</p>`);
  return { subject: fr ? `Confirmez votre profil : ${startupName}` : `Confirm your profile: ${startupName}`, html,
    text: `${fr ? "Confirmez" : "Confirm"}: ${link}` };
}

/** A new StartupStory editor's invitation: set a password, then sign in to the admin. Pure. */
export function buildInviteEmail({ name, role, link }) {
  const html = wrap(`<p>${name ? `Hi ${esc(name)},` : "Hi,"}</p><p>You've been added to StartupStory's newsroom as ${esc(role === "admin" ? "an admin" : role === "editor" ? "an editor" : "a writer")}.
Choose your password to sign in to the admin.</p>${button(link, "Choose my password")}<p style="color:#6b6a64;font-size:13px;">The link works for 1 hour and only once. Ask for a new one from the sign-in page's "Forgot password".</p>`);
  return { subject: "You're invited to StartupStory's admin", html, text: `Choose your password: ${link}` };
}

export const ssInbox = (env = process.env) => brandConfig(env).startupstory.inbox;
