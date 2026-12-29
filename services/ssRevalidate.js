/* =========================================================
   Tell startupstory.ca to rebuild a page after a publish (Dec 29 2026, docs/startupstory.md §4):
   POST {SS_SITE_URL}/api/revalidate, header x-revalidate-secret: SS_REVALIDATE_SECRET, body { type, slug }.
   Skipped silently while either env var is missing; never throws (a failed revalidate only means the page
   refreshes on its own schedule). ssRevalidateDeps.fetch is swappable for tests. The secret is never logged.
========================================================= */

export const ssRevalidateDeps = { fetch: (...args) => globalThis.fetch(...args) };

export async function revalidateSite({ type, slug = "" }, env = process.env) {
  const site = String(env.SS_SITE_URL || "").trim().replace(/\/+$/, "");
  const secret = String(env.SS_REVALIDATE_SECRET || "");
  if (!site || !secret || !/^https?:\/\//.test(site)) return { skipped: true };
  try {
    const r = await ssRevalidateDeps.fetch(`${site}/api/revalidate`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-revalidate-secret": secret },
      body: JSON.stringify({ type: String(type || ""), slug: String(slug || "") }), signal: AbortSignal.timeout(8000),
    });
    return { ok: r.ok, status: r.status };
  } catch (err) {
    console.error("SS REVALIDATE ERROR:", err?.name || "error");
    return { ok: false };
  }
}
