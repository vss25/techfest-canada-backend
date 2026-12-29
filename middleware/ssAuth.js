import jwt from "jsonwebtoken";
import User from "../models/User.js";
import { passwordSignIn, signedInWithoutPassword, PASSWORD_REQUIRED, PASSWORD_REQUIRED_CODE } from "../services/signInMethod.js";
import { BRAND_ROLE, SS_ROLES, brandOf, refuseBrand, ssRank, ssRoleOfBrandUser } from "../services/brandAccess.js";

/* =========================================================
   StartupStory's guard (Dec 29 2026, startupstory.ca; docs/startupstory.md): /api/console/ss and /api/cms-ss only.

   Who comes in:
     - TTFC staff (role "admin") exactly as requireAdmin lets them in (password sign-in): StartupStory "admin",
       isTtfcStaff true.
     - A StartupStory editor account: role "brand", brand "startupstory", signed in with its password, not
       suspended. Its User.brandRole is its rank (unset = writer).
   Everyone else is refused: volunteers 403 volunteer_forbidden, ON:SITE's editor 403 brand_forbidden, attendees
   403 "Admin only". A StartupStory account is still refused by requireAdmin / requirePanel (it is a brand
   account), so every TTFC staff route stays closed to it (test/startupstory-access.test.js sweeps them).

   requireSS(minRole) also checks the rank: writer < editor < admin. Too low → 403 { code: "ss_role" }.
   Sets req.ssRole, req.ssUser ({ id, name, email, isTtfcStaff }) and req.user.
   Each guard carries .ssMinRole, so the access test can tell what every route needs.
========================================================= */

export const SS_ROLE_FORBIDDEN_CODE = "ss_role";
const ROLE_WORDS = { writer: "a writer", editor: "an editor", admin: "an admin" };
export const ssRoleForbidden = (minRole) => `This needs ${ROLE_WORDS[minRole] || "an admin"} on StartupStory.`;

/** Who is this, for StartupStory? → { role, user, isTtfcStaff } or { status, body } to refuse. Pure but for the lookup. */
export function ssAccessOf(decoded, user) {
  if (!user) return { status: 403, body: { error: "Admin only" } };
  if (user.role === "volunteer") return { status: 403, body: { error: "Volunteer accounts can only look up people.", code: "volunteer_forbidden" } };
  if (user.role === "admin") {
    if (signedInWithoutPassword(decoded)) return { status: 403, body: { error: PASSWORD_REQUIRED, code: PASSWORD_REQUIRED_CODE } };
    return { role: "admin", user, isTtfcStaff: true };
  }
  if (user.role === BRAND_ROLE) {
    if (!passwordSignIn(decoded, user)) return { status: 403, body: { error: PASSWORD_REQUIRED, code: PASSWORD_REQUIRED_CODE } };
    if (user.banned) return { status: 403, body: { error: "This account is suspended.", code: "suspended" } };
    const role = ssRoleOfBrandUser(user);
    if (!role) return { status: 403, body: null, brand: brandOf(user) || "unknown" }; // ON:SITE or an unknown brand
    return { role, user, isTtfcStaff: false };
  }
  return { status: 403, body: { error: "Admin only" } };
}

export function requireSS(minRole = "writer") {
  const need = SS_ROLES.includes(minRole) ? minRole : "admin";
  const guard = async function requireSSGuard(req, res, next) {
    let decoded;
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader) return res.status(401).json({ error: "No token" });
      decoded = jwt.verify(authHeader.split(" ")[1], process.env.JWT_SECRET);
    } catch { return res.status(401).json({ error: "Unauthorized" }); }
    let user;
    try { user = await User.findById(decoded.id); }
    catch (err) {
      console.error("SS AUTH ERROR:", err?.name || "error");
      return res.status(503).json({ error: "We couldn't check your sign-in just now. Please try again.", code: "try_again" });
    }
    const access = ssAccessOf(decoded, user);
    if (access.status) return access.body ? res.status(access.status).json(access.body) : refuseBrand(res);
    if (ssRank(access.role) < ssRank(need)) return res.status(403).json({ error: ssRoleForbidden(need), code: SS_ROLE_FORBIDDEN_CODE });
    req.user = access.user;
    req.ssRole = access.role;
    req.ssUser = { id: String(access.user._id), name: access.user.name || "", email: access.user.email || "", isTtfcStaff: access.isTtfcStaff };
    if (access.isTtfcStaff) req.staffPanel = true;
    next();
  };
  guard.ssMinRole = need;
  return guard;
}

/** After requireSS: is this person at least `role`? */
export const ssAtLeast = (req, role) => ssRank(req?.ssRole) >= ssRank(role);

/** After requireSS (already loaded): refuse unless at least `role`. For routes inside a router guarded at "writer". */
export function ssNeeds(minRole) {
  const fn = (req, res, next) => (ssAtLeast(req, minRole) ? next() : res.status(403).json({ error: ssRoleForbidden(minRole), code: SS_ROLE_FORBIDDEN_CODE }));
  fn.ssMinRole = minRole;
  return fn;
}
