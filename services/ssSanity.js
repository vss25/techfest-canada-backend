/* =========================================================
   StartupStory's Sanity project (Dec 29 2026): jqlny6yt / production unless SS_SANITY_PROJECT_ID /
   SS_SANITY_DATASET say otherwise (services/brandAccess.js brandConfig). Writes need SS_SANITY_WRITE_TOKEN
   (sanity.io/manage → project jqlny6yt → API → Tokens → Editor); without it reads still work (the dataset is
   public) and writes answer 503 "not configured". Never TTFC's project (021qtoci): routes/cms.js has its own client.

   One small module so tests can stub it: ssSanity.fetch is swappable (defaults to the global fetch). The token is
   only ever put in the Authorization header, never logged.
========================================================= */

import { brandConfig } from "./brandAccess.js";

export const ssSanity = {
  fetch: (...args) => globalThis.fetch(...args),
};

export function ssSanityConfig(env = process.env) {
  const c = brandConfig(env).startupstory.sanity;
  const token = env[c.tokenEnv] || "";
  return { projectId: c.projectId, dataset: c.dataset, hasToken: !!token, token };
}

export class SanityNotConfigured extends Error {
  constructor() { super("StartupStory editing isn't switched on yet: add SS_SANITY_WRITE_TOKEN on Render (docs/startupstory.md)."); this.status = 503; this.code = "not_configured"; }
}

async function call(path, init = {}, { needToken = false, apiVersion = "v2021-10-21" } = {}) {
  const c = ssSanityConfig();
  if (needToken && !c.hasToken) throw new SanityNotConfigured();
  const headers = { ...(init.headers || {}) };
  if (c.hasToken) headers.Authorization = `Bearer ${c.token}`;
  const r = await ssSanity.fetch(`https://${c.projectId}.api.sanity.io/${apiVersion}${path}`, { ...init, headers, signal: init.signal || AbortSignal.timeout(20000) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  if (!r.ok) {
    const err = new Error(json?.error?.description || json?.message || `Sanity ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return json;
}

/** GROQ → result. With the token (drafts visible) when there is one. */
export async function ssQuery(groq, params = {}, { perspective } = {}) {
  const c = ssSanityConfig();
  const qs = new URLSearchParams({ query: groq });
  if (perspective) qs.set("perspective", perspective);
  for (const [k, v] of Object.entries(params)) qs.set(`$${k}`, JSON.stringify(v));
  const out = await call(`/data/query/${c.dataset}?${qs}`, {}, { apiVersion: perspective ? "v2024-01-01" : "v2021-10-21" });
  return out?.result ?? null;
}

export async function ssMutate(mutations) {
  const c = ssSanityConfig();
  return call(`/data/mutate/${c.dataset}?returnIds=true&returnDocuments=true&visibility=sync`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mutations }),
  }, { needToken: true });
}

export async function ssUploadImage(buf, contentType, filename) {
  const c = ssSanityConfig();
  return call(`/assets/images/${c.dataset}?filename=${encodeURIComponent(filename)}`, {
    method: "POST", headers: { "Content-Type": contentType }, body: buf,
  }, { needToken: true });
}

export const ssCanWrite = () => ssSanityConfig().hasToken;
