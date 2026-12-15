/* =========================================================
   Proof that a connect QR was really scanned (Dec 10 2026)
   ---------------------------------------------------------
   The owner, Dec 10 2026: "Scan-to-connect still accepts any person's ID".
   POST /api/social/connections/in-person took a bare `toUserId` and made
   an ACCEPTED connection: the target's QR-share contact items copied onto
   it, messaging them unlocked. User ids are in the directory, and the
   Connect code's check digit (services/connectQr.js) is a public FNV salt
   that ships in all three clients, so anyone signed in could "scan" anyone.

   The fix: a code only the server can make. GET /api/social/connect-code
   gives a signed-in person their own current code to draw as their QR:

     TTFC2026|C|<name>|<title>|<org>|ttfc-proof:<exp>.<sig>||<userId>|<check>

   The same 9-part Connect code the installed apps already read (so their
   check digit passes, an older scanner still gets the name and user id, and
   the door's parseConnectQr still finds the person), with the proof in the
   slot that used to carry the LinkedIn URL (no client used that slot for a
   real account) and no email in it at all.
     <exp> = when it stops working, seconds since 1970, base 36
     <sig> = HMAC-SHA256(key, "ttfc-connect:v1|<userId>|<exp>|<version>"),
             first 16 bytes, base64url
     key   = CONNECT_CODE_SECRET, else derived from JWT_SECRET (never
             JWT_SECRET itself)
     <version> = User.connectCodeVersion: POST /connect-code/rotate adds one,
             and every code made before stops working (a leaked screenshot).
   A code lives CONNECT_CODE_TTL_MS (24 hours); the apps fetch a fresh one
   when they show the QR and may keep showing a cached one offline.

   A scanner sends the WHOLE scanned text as `code`; the route verifies it
   here against the person's current version. Without a valid `code` the
   route makes an ordinary connection request (routes/social.js).
   Pure (no database); test/connect-code.test.js
========================================================= */

import crypto from "node:crypto";
import { CONNECT_QR_TAG, connectCheck, parseConnectQr } from "./connectQr.js";

export const CONNECT_CODE_TTL_MS = 24 * 60 * 60 * 1000;
/** The apps ask again after this long when they're online (a cached code still works until it expires). */
export const CONNECT_CODE_REFRESH_MS = 60 * 60 * 1000;
export const PROOF_PREFIX = "ttfc-proof:";
const OBJECT_ID = /^[a-f0-9]{24}$/i;

/** The refusals of a scan that carried a `code` (what a scanner switches on is `code`). Nothing about the person. */
export const CONNECT_CODE_ERRORS = Object.freeze({
  bad_code: Object.freeze({ status: 400, code: "bad_code", error: "That code isn't valid. Ask them to open their QR again." }),
  expired_code: Object.freeze({ status: 400, code: "expired_code", error: "That code has expired. Ask them to open their QR again." }),
  self: Object.freeze({ status: 400, code: "self", error: "That's your own code. Scan someone else's to connect." }),
  // Dec 10 2026: an account with no pass is a sneak peek only; it can't connect in person, either side of the scan.
  no_pass: Object.freeze({ status: 403, code: "no_pass", error: "You don't have a pass yet, so you can look around but not connect in person. Connecting comes with a pass." }),
  no_pass_target: Object.freeze({ status: 403, code: "no_pass_target", error: "They don't have a pass yet, so you can't connect in person." }),
});

/** The key codes are signed with (never JWT_SECRET itself). Throws when neither secret is set. */
export function connectCodeSecret(env = process.env) {
  if (env.CONNECT_CODE_SECRET) return String(env.CONNECT_CODE_SECRET);
  if (!env.JWT_SECRET) throw new Error("JWT_SECRET isn't set");
  return crypto.createHmac("sha256", String(env.JWT_SECRET)).update("ttfc-connect-code:v1").digest("hex");
}

/** ASCII letters/digits and " -_.@:/" stay as they are, the rest percent-escaped (the apps' QRPayload, web src/app/lib/qr.js). */
function esc(s) {
  return Array.from(String(s ?? "")).map((ch) => (/[A-Za-z0-9 \-_.@:/]/.test(ch)
    ? ch
    : encodeURIComponent(ch).replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))).join("");
}

const sign = (userId, exp, version, secret) => crypto.createHmac("sha256", secret)
  .update(`ttfc-connect:v1|${String(userId).toLowerCase()}|${exp}|${Number(version) || 0}`).digest().subarray(0, 16).toString("base64url");

/**
 * A person's current code. `user`: { _id, name, jobTitle, organization, connectCodeVersion }.
 * → { code, expiresAt (Date), refreshAfter (Date) }
 */
export function issueConnectCode(user, { now = Date.now(), ttlMs = CONNECT_CODE_TTL_MS, secret = connectCodeSecret() } = {}) {
  const userId = String(user?._id || "").toLowerCase();
  if (!OBJECT_ID.test(userId)) throw new Error("issueConnectCode: no user id");
  const exp = Math.floor((now + ttlMs) / 1000);
  const proof = `${PROOF_PREFIX}${exp.toString(36)}.${sign(userId, exp, user.connectCodeVersion, secret)}`;
  const fields = [CONNECT_QR_TAG, "C", esc(String(user.name || "").slice(0, 80)), esc(String(user.jobTitle || "").slice(0, 80)),
    esc(String(user.organization || "").slice(0, 80)), proof, "", userId];
  return {
    code: [...fields, connectCheck(fields)].join("|"),
    expiresAt: new Date(exp * 1000),
    refreshAfter: new Date(now + Math.min(CONNECT_CODE_REFRESH_MS, ttlMs)),
  };
}

/**
 * The scanned text → whose code it claims to be, before the signature is checked (the route needs the person's
 * current version first).
 *   null                          not a Connect code with a proof in it (anything else, a code from an older app)
 *   { userId, exp, sig }          userId: 24 hex, lower case; exp: seconds
 */
export function readConnectCode(raw) {
  const qr = parseConnectQr(raw);
  if (!qr?.ok || !qr.userId) return null;
  const slot = String(raw).trim().split("|")[5] || "";
  if (!slot.startsWith(PROOF_PREFIX)) return null;
  const [expText, sig, ...rest] = slot.slice(PROOF_PREFIX.length).split(".");
  const exp = parseInt(expText, 36);
  if (rest.length || !sig || !Number.isSafeInteger(exp) || exp <= 0 || exp.toString(36) !== expText) return null;
  return { userId: qr.userId, exp, sig };
}

/**
 * Is `read` (readConnectCode) a code the server made for `user`, still current?
 * → { ok: true } | { ok: false, reason: "bad_code" | "expired_code" }
 * A code from before the person's last rotate reads as bad_code (its signature no longer matches).
 */
export function verifyConnectCode(read, user, { now = Date.now(), secret = connectCodeSecret() } = {}) {
  if (!read || !user || String(user._id).toLowerCase() !== read.userId) return { ok: false, reason: "bad_code" };
  const want = Buffer.from(sign(read.userId, read.exp, user.connectCodeVersion, secret));
  const got = Buffer.from(String(read.sig));
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return { ok: false, reason: "bad_code" };
  if (read.exp * 1000 <= now) return { ok: false, reason: "expired_code" };
  return { ok: true };
}
