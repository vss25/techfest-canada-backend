/* =========================================================
   Brand accounts (Dec 15 2026). The owner, about the sister site meetonsite.com (ON:SITE × The Tech
   Festival): "I want to limit access of the ON:SITE person to TTFC admin. They shouldn't be able to see
   anything. TTFC folks can see/edit the ON:SITE details in admin."

   A brand account is a User with role "brand" and brand "onsite". It is not staff: requireAdmin and
   requirePanel refuse it, so every staff-only API (and any new one) is closed to it by default. It
   can do exactly what brandAllows lists below, on its own brand's pages (content type brandPage, ids
   "brandPage-<brand>-<slug>"), and read GET /api/console/me. TTFC staff edit the same pages as before.
   Pure: no database, no network. Tests: test/brand-access.test.js.
========================================================= */

export const BRAND_ROLE = "brand";
export const BRANDS = ["onsite"];
export const BRAND_LABELS = { onsite: "ON:SITE" };

export const BRAND_FORBIDDEN = "This account can only edit its own website's pages.";
export const BRAND_FORBIDDEN_CODE = "brand_forbidden";
export const refuseBrand = (res) => res.status(403).json({ error: BRAND_FORBIDDEN, code: BRAND_FORBIDDEN_CODE });

/** A brand from the console, or "" when it isn't one of BRANDS. */
export const cleanBrand = (v) => { const b = typeof v === "string" ? v.trim().toLowerCase() : ""; return BRANDS.includes(b) ? b : ""; };

/** Is this account a usable brand account? (role "brand" and a brand we know) */
export const brandOf = (user) => (user?.role === BRAND_ROLE ? cleanBrand(user.brand) : "");

/** Does this document id belong to the brand's pages? */
export function ownsPage(brand, id) {
  const b = cleanBrand(brand);
  return !!b && typeof id === "string" && id.startsWith(`brandPage-${b}-`) && /^brandPage-[a-z0-9]+(-[a-z0-9]+)+$/.test(id);
}

/* What a brand account may call under /api/cms (path = the path inside that router). Anything not
   listed is refused, whatever the content type:
     GET    /status                     is editing switched on (the answer is trimmed for them)
     GET    /brandPage                  their pages (the list is filtered to their brand)
     POST   /brandPage?draft=1          save a new page of THEIR brand as unsent work
     PATCH  /brandPage/<id>?draft=1     save changes to one of their pages as unsent work
     POST   /brandPage/<id>/stage       send it to staging
     POST   /brandPage/<id>/publish     publish it
     DELETE /brandPage/<id>/draft       throw away their unsent or staged changes
   Never: deleting a published page, editing live without a draft, any other type, uploads, the list of
   everyone's changes, previews. */
export function brandAllows(brand, { method, path, query, body } = {}) {
  const b = cleanBrand(brand);
  if (!b) return false;
  const m = String(method || "").toUpperCase();
  const p = String(path || "").replace(/\/$/, "");
  const draft = query?.draft === "1";
  if (m === "GET" && p === "/status") return true;
  if (m === "GET" && p === "/brandPage") return true;
  if (m === "POST" && p === "/brandPage") return draft && cleanBrand(body?.brand) === b && body?.brand === b;
  const one = /^\/brandPage\/([^/]+)(\/(stage|publish|draft))?$/.exec(p);
  if (!one || !ownsPage(b, one[1])) return false;
  if (!one[3]) return m === "PATCH" && draft;
  if (one[3] === "draft") return m === "DELETE";
  return m === "POST";
}
