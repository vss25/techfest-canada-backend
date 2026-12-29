/* StartupStory access through the REAL app (server.js imported with TTFC_IMPORT_ONLY=1, every router as production
   mounts them), like test/brand-access.test.js:
   1. A StartupStory account (writer, editor or admin) gets 403 from every TTFC admin route: only GET /api/console/me
      and its own /api/console/ss and /api/cms-ss are open to it.
   2. ON:SITE's editor, volunteers and attendees get nothing of StartupStory's.
   3. Ranks: every /api/console/ss route that needs an editor or an admin (its ssMinRole) refuses a writer (and the
      admin-only ones an editor) with 403 ss_role, before touching any data; the same for /api/cms-ss.
   4. Writers' leads have no dealSize; the public startup routes answer only whitelisted fields, with the cache header.
   No database and no network: User.findById answers from the accounts below, the few models a test reads are stubbed,
   every outside call is refused. Fictional people, example.com addresses. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import jwt from "jsonwebtoken";

process.env.TTFC_IMPORT_ONLY = "1";
process.env.JWT_SECRET ||= "local-test-only";
process.env.RESEND_API_KEY ||= "re_dummy";
process.env.APIFY_API_TOKEN ||= "apify_dummy_test";
process.env.INTEL_AUTOREFRESH = "false";
delete process.env.GEMINI_API_KEY;
delete process.env.SS_SANITY_WRITE_TOKEN;

const ID = {
  writer: "64b0000000000000000005a1", editor: "64b0000000000000000005a2", ssAdmin: "64b0000000000000000005a3",
  onsite: "64b0000000000000000005b1", staff: "64b0000000000000000005c1", volunteer: "64b0000000000000000005d1", attendee: "64b0000000000000000005e1",
};
const ACCOUNTS = {
  [ID.writer]: { _id: ID.writer, name: "Wren Writer", email: "wren@example.com", role: "brand", brand: "startupstory", brandRole: "writer", password: "hash" },
  [ID.editor]: { _id: ID.editor, name: "Eda Editor", email: "eda@example.com", role: "brand", brand: "startupstory", brandRole: "editor", password: "hash" },
  [ID.ssAdmin]: { _id: ID.ssAdmin, name: "Ari Admin", email: "ari@example.com", role: "brand", brand: "startupstory", brandRole: "admin", password: "hash" },
  [ID.onsite]: { _id: ID.onsite, name: "Ona Editor", email: "ona@example.com", role: "brand", brand: "onsite", password: "hash" },
  [ID.staff]: { _id: ID.staff, name: "Sam Staff", email: "sam@example.com", role: "admin", staffRole: "staff", password: "hash" },
  [ID.volunteer]: { _id: ID.volunteer, name: "Val Volunteer", email: "val@example.com", role: "volunteer", password: "hash" },
  [ID.attendee]: { _id: ID.attendee, name: "Ann Attendee", email: "ann@example.com", role: "user", password: "hash" },
};
const tokenFor = (id, extra = {}) => jwt.sign({ id, role: ACCOUNTS[id].role, ...extra }, process.env.JWT_SECRET);

let app, server, base, realFetch, models = {};
const outside = [];

/** A Mongoose-like query that resolves to `value` whatever is chained on it. */
function q(value) {
  const p = Promise.resolve(value);
  const chain = new Proxy(p, { get(t, k) { if (k === "then" || k === "catch" || k === "finally") return t[k].bind(t); return () => chain; } });
  return chain;
}

before(async () => {
  const { default: mongoose } = await import("mongoose");
  mongoose.set("bufferCommands", false);
  const { default: express } = await import("express");
  const proto = express.Router.prototype;
  const use = proto.use;
  proto.use = function recordMount(...args) {
    const from = this.stack.length;
    const out = use.apply(this, args);
    const first = args[0];
    const mount = typeof first === "string" || first instanceof RegExp || Array.isArray(first) ? first : "/";
    for (let i = from; i < this.stack.length; i++) this.stack[i].__mount = mount;
    return out;
  };
  const { default: User } = await import("../models/User.js");
  User.findById = (id) => q(ACCOUNTS[String(id)] || null);
  for (const name of ["Lead", "Startup", "FundingRound", "Placement", "PlacementType"]) models[name] = (await import(`../models/${name}.js`)).default;
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith(base)) return realFetch(url, init);
    outside.push(u);
    throw new Error("no network in this test");
  };
  const hadStripe = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY ||= "sk_test_dummy_ss_access";
  ({ default: app } = await import("../server.js"));
  if (!hadStripe) delete process.env.STRIPE_SECRET_KEY;
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { if (realFetch) globalThis.fetch = realFetch; if (server) { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); } });

async function call(method, path, { token, body } = {}) {
  let res;
  try { res = await realFetch(base + path, { signal: AbortSignal.timeout(8000), method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined && method !== "GET" ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined && method !== "GET" ? JSON.stringify(body) : undefined });
  } catch (err) { return { status: 0, text: `no answer: ${err?.name || err}`, body: null, headers: new Headers() }; }
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* text */ }
  return { status: res.status, text, body: json, headers: res.headers };
}

/* ---------- the route list (as test/brand-access.test.js reads it) ---------- */

const joinPath = (a, b) => (`${a}/${b}`).replace(/\/+/g, "/");
let adminAuth;
function guardOf(fn) {
  if (typeof fn !== "function") return false;
  if ([adminAuth.requireAdmin, adminAuth.requireManagementAdmin, adminAuth.requireManagement, adminAuth.requirePanel, adminAuth.requireBrandPages, adminAuth.requireMe].includes(fn)) return true;
  return /\brequire(Admin|ManagementAdmin|Panel)\s*\(/.test(Function.prototype.toString.call(fn));
}
function routesOf(appInstance) {
  const routes = [];
  const walk = (stack, prefix, guards) => {
    const mine = [...guards];
    for (const layer of stack) {
      const mount = layer.__mount && layer.__mount !== "/" ? String(layer.__mount) : "";
      if (layer.route) {
        const handlers = layer.route.stack.map((l) => l.handle);
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        const methods = Object.keys(layer.route.methods);
        const minRole = handlers.map((h) => h.ssMinRole).filter(Boolean).pop() || "";
        for (const p of paths) {
          const full = joinPath(prefix, p) || "/";
          const guarded = mine.some((g) => full.startsWith(g.prefix) && g.guard) || handlers.some(guardOf);
          for (const m of methods.includes("_all") ? ["get", "post", "put", "patch", "delete"] : methods) {
            if (m === "head" && methods.includes("get")) continue;
            routes.push({ method: m, path: full, guarded, minRole });
          }
        }
      } else if (layer.handle?.stack) walk(layer.handle.stack, joinPath(prefix, mount), mine);
      else mine.push({ prefix: joinPath(prefix, mount), guard: guardOf(layer.handle) });
    }
  };
  walk(appInstance.router.stack, "", []);
  return routes;
}
const SAMPLE_ID = "64b000000000000000000001";
const concrete = (p) => p.replace(/\{[^}]*\}/g, "").replace(/:[A-Za-z_][A-Za-z0-9_]*/g, SAMPLE_ID).replace(/\*[A-Za-z_][A-Za-z0-9_]*/g, "x") || "/";
const key = (r) => `${r.method} ${r.path}`;
const ADMIN_PREFIXES = [/^\/api\/console(\/|$)/, /^\/api\/cms(\/|$)/, /^\/api\/admin(\/|$)/, /^\/api\/leads(\/|$)/, /^\/api\/campaigns(\/|$)/];
const PUBLIC_UNDER_ADMIN = new Set(["get /api/admin/inventory/public"]);
const IN_APP_UNDER_CONSOLE = [/^\/api\/console\/sos(\/|$)/, /^\/api\/checkin\/desk(\/|$)/];
const SS_OWN = [/^\/api\/console\/ss(\/|$)/, /^\/api\/cms-ss(\/|$)/];

/* ---------- 1. TTFC stays closed ---------- */

test("the sweep: a StartupStory writer, editor or admin gets 403 from every TTFC admin route", async () => {
  adminAuth = await import("../middleware/adminAuth.js");
  const routes = routesOf(app);
  const ttfc = routes.filter((r) => (ADMIN_PREFIXES.some((rx) => rx.test(r.path)) || r.guarded) && !SS_OWN.some((rx) => rx.test(r.path))
    && !PUBLIC_UNDER_ADMIN.has(key(r)) && !IN_APP_UNDER_CONSOLE.some((rx) => rx.test(r.path)) && key(r) !== "get /api/console/me");
  assert.ok(ttfc.length > 250, `TTFC admin routes found: ${ttfc.length}`);
  for (const k of ["get /api/leads/", "get /api/console/form-submissions", "get /api/cms/:type", "post /api/cms/:type", "get /api/console/staff"]) {
    assert.ok(ttfc.some((r) => key(r) === k), `missing from the sweep: ${k}`);
  }
  for (const who of [ID.writer, ID.editor, ID.ssAdmin]) {
    const token = tokenFor(who);
    const failures = [];
    for (const r of ttfc) {
      const res = await call(r.method.toUpperCase(), concrete(r.path), { token, body: {} });
      if (res.status !== 403) failures.push(`${key(r)} → ${res.status} ${res.text.slice(0, 80)}`);
    }
    assert.deepEqual(failures, [], ACCOUNTS[who].brandRole);
  }
  // /api/console/me says what it is (a brand account), as for ON:SITE.
  const me = await call("GET", "/api/console/me", { token: tokenFor(ID.writer) });
  assert.equal(me.status, 200);
  assert.equal(me.body.brand, "startupstory");
  assert.equal(me.body.panelRole, "brand");
  assert.deepEqual(outside, []);
});

/* ---------- 2. StartupStory is closed to everyone else ---------- */

test("ON:SITE's editor, volunteers, attendees and signed-out visitors get nothing of StartupStory's", async () => {
  const ss = routesOf(app).filter((r) => SS_OWN.some((rx) => rx.test(r.path)));
  assert.ok(ss.length >= 50, `StartupStory routes: ${ss.length}`);
  const failures = [];
  for (const r of ss) {
    const path = concrete(r.path);
    const m = r.method.toUpperCase();
    const onsite = await call(m, path, { token: tokenFor(ID.onsite), body: {} });
    if (onsite.status !== 403 || onsite.body?.code !== "brand_forbidden") failures.push(`onsite ${key(r)} → ${onsite.status} ${onsite.body?.code}`);
    const vol = await call(m, path, { token: tokenFor(ID.volunteer), body: {} });
    if (vol.status !== 403 || vol.body?.code !== "volunteer_forbidden") failures.push(`volunteer ${key(r)} → ${vol.status}`);
    if ((await call(m, path, { token: tokenFor(ID.attendee), body: {} })).status !== 403) failures.push(`attendee ${key(r)}`);
    if ((await call(m, path, { body: {} })).status !== 401) failures.push(`signed out ${key(r)}`);
  }
  assert.deepEqual(failures, []);
  // Password sign-in only for StartupStory accounts; TTFC staff as the staff panel lets them in.
  for (const via of ["email", "ticket", "google", "linkedin"]) {
    assert.equal((await call("GET", "/api/console/ss/me", { token: tokenFor(ID.writer, { via }) })).body?.code, "password_required", via);
    // TTFC staff exactly as requireAdmin: the emailed code and a pass ID are refused (Google / LinkedIn are not).
    if (via === "email" || via === "ticket") assert.equal((await call("GET", "/api/console/ss/me", { token: tokenFor(ID.staff, { via }) })).body?.code, "password_required", via);
  }
});

test("/me: StartupStory roles, and TTFC staff as admins", async () => {
  assert.deepEqual((await call("GET", "/api/console/ss/me", { token: tokenFor(ID.writer) })).body, { role: "writer", name: "Wren Writer", email: "wren@example.com", isTtfcStaff: false });
  assert.equal((await call("GET", "/api/console/ss/me", { token: tokenFor(ID.editor) })).body.role, "editor");
  assert.deepEqual((await call("GET", "/api/console/ss/me", { token: tokenFor(ID.staff) })).body, { role: "admin", name: "Sam Staff", email: "sam@example.com", isTtfcStaff: true });
});

/* ---------- 3. ranks ---------- */

test("every editor- or admin-only /api/console/ss route refuses a writer (and the admin ones an editor), with ss_role", async () => {
  const ss = routesOf(app).filter((r) => /^\/api\/console\/ss\//.test(r.path));
  const ranked = ss.filter((r) => r.minRole === "editor" || r.minRole === "admin");
  const keys = new Set(ranked.map(key));
  for (const k of ["patch /api/console/ss/submissions/:id", "get /api/console/ss/placements", "post /api/console/ss/placements", "patch /api/console/ss/placements/:id",
    "delete /api/console/ss/placements/:id", "post /api/console/ss/placement-types", "patch /api/console/ss/placement-types/:key", "get /api/console/ss/staff",
    "post /api/console/ss/staff/invite", "patch /api/console/ss/staff/:id", "delete /api/console/ss/startups/:id", "delete /api/console/ss/funding/:id",
    "put /api/console/ss/taxonomy", "post /api/console/ss/startups/import", "post /api/console/ss/seed", "delete /api/console/ss/interviews/:id", "get /api/console/ss/staff/options"]) {
    assert.ok(keys.has(k), `not ranked: ${k}`);
  }
  const failures = [];
  for (const r of ranked) {
    const path = concrete(r.path);
    const w = await call(r.method.toUpperCase(), path, { token: tokenFor(ID.writer), body: {} });
    if (w.status !== 403 || w.body?.code !== "ss_role") failures.push(`writer ${key(r)} → ${w.status} ${w.body?.code}`);
    if (r.minRole === "admin") {
      const e = await call(r.method.toUpperCase(), path, { token: tokenFor(ID.editor), body: {} });
      if (e.status !== 403 || e.body?.code !== "ss_role") failures.push(`editor ${key(r)} → ${e.status} ${e.body?.code}`);
    }
  }
  assert.deepEqual(failures, []);
});

test("/api/cms-ss: writers can't stage, publish, unpublish, delete, see the changes or touch other types", async () => {
  const token = tokenFor(ID.writer);
  const id = "story-abc123";
  for (const [m, p] of [["GET", "/api/cms-ss/changes"], ["POST", `/api/cms-ss/story/${id}/stage`], ["POST", `/api/cms-ss/story/${id}/publish`],
    ["POST", `/api/cms-ss/story/${id}/unpublish`], ["DELETE", `/api/cms-ss/story/${id}`], ["GET", "/api/cms-ss/hubCell"], ["GET", "/api/cms-ss/ssSettings"], ["GET", "/api/cms-ss/ssHome/ssHome"],
    ["POST", "/api/cms-ss/section"], ["POST", "/api/cms-ss/hubCell"], ["PATCH", "/api/cms-ss/ssSettings/ssSettings"], ["POST", "/api/cms-ss/ssHome/ssHome/publish"]]) {
    const res = await call(m, p, { token, body: { title: "x" } });
    assert.equal(res.status, 403, `${m} ${p} → ${res.status} ${res.text.slice(0, 80)}`);
    assert.equal(res.body?.code, "ss_role", `${m} ${p}`);
  }
  // Editors may stage; an editor's delete is still refused (admins only).
  assert.equal((await call("DELETE", `/api/cms-ss/story/${id}`, { token: tokenFor(ID.editor) })).body?.code, "ss_role");
  // Status works without Sanity's token, and says it isn't configured.
  const st = await call("GET", "/api/cms-ss/status", { token });
  assert.equal(st.status, 200);
  assert.equal(st.body.configured, false);
  assert.equal(st.body.project, "jqlny6yt");
  assert.deepEqual(outside, []);
});

/* ---------- 4. what comes back ---------- */

test("/api/cms-ss: writers may list published sections and authors (the story editor's pickers), not their unsent work", async () => {
  for (const p of ["/api/cms-ss/section", "/api/cms-ss/author?drafts=1"]) {
    const res = await call("GET", p, { token: tokenFor(ID.writer) });
    assert.notEqual(res.body?.code, "ss_role", p);
  }
  const asked = outside.splice(0);
  assert.equal(asked.length, 2, "both went to Sanity (no network here)");
  assert.ok(asked.every((u) => u.startsWith("https://jqlny6yt.api.sanity.io/")), asked.join(" "));
  assert.ok(asked.every((u) => decodeURIComponent(u).replace(/\+/g, " ").includes('!(_id in path("drafts.**"))')), "published documents only");
});

test("writers' leads: their own only, never dealSize; editors see it", async () => {
  const seen = [];
  const rows = [{ _id: "64b0000000000000000006f1", leadName: "Lee Lead", companyName: "Acme", email: "lee@acme.example.com", brand: "startupstory", ssStage: "proposal", dealSize: 4800, ownerId: ID.writer }];
  const realFind = models.Lead.find, realCount = models.Lead.countDocuments;
  models.Lead.find = (f) => { seen.push(f); return q(rows); };
  models.Lead.countDocuments = async () => rows.length;
  try {
    const w = await call("GET", "/api/console/ss/leads", { token: tokenFor(ID.writer) });
    assert.equal(w.status, 200);
    assert.equal(w.body.items.length, 1);
    assert.ok(!("dealSize" in w.body.items[0]));
    assert.ok(!w.text.includes("4800"));
    assert.deepEqual(seen[0].brand, "startupstory");
    assert.deepEqual(seen[0].$and[0].$or, [{ ownerId: ID.writer }, { assignedTo: ID.writer }], "own leads only");
    const e = await call("GET", "/api/console/ss/leads", { token: tokenFor(ID.editor) });
    assert.equal(e.body.items[0].dealSize, 4800);
    assert.equal(seen[1].$and, undefined, "editors see every StartupStory lead");
    // Writers can't set the deal size.
    assert.equal((await call("PATCH", `/api/console/ss/leads/${rows[0]._id}`, { token: tokenFor(ID.writer), body: { dealSize: 1 } })).status, 403);
  } finally { models.Lead.find = realFind; models.Lead.countDocuments = realCount; }
});

test("TTFC's /api/leads lists TTFC's leads only", async () => {
  const seen = [];
  const realFind = models.Lead.find, realCount = models.Lead.countDocuments;
  models.Lead.find = (f) => { seen.push(f); return q([]); };
  models.Lead.countDocuments = async () => 0;
  try {
    const res = await call("GET", "/api/leads?status=new", { token: tokenFor(ID.staff) });
    assert.equal(res.status, 200);
    assert.deepEqual(seen[0], { brand: { $in: [null, ""] }, status: "new" });
  } finally { models.Lead.find = realFind; models.Lead.countDocuments = realCount; }
});

test("public startup routes: whitelisted fields only, featured first, cached", async () => {
  const S = models.Startup, P = models.Placement, PT = models.PlacementType, FR = models.FundingRound;
  const real = { sFind: S.find, sCount: S.countDocuments, sOne: S.findOne, pFind: P.find, ptFind: PT.find, frFind: FR.find };
  const secret = { claimedByEmail: "owner@acme.example.com", createdBy: "Sam Staff", source: "submission", nameKey: "zed", status: "published", brands: ["startupstory"] };
  const rows = [{ _id: "64b0000000000000000007a1", slug: "alpha", name: "Alpha", city: "Ottawa", province: "ON", ...secret },
    { _id: "64b0000000000000000007a2", slug: "zed", name: "Zed", city: "Toronto", province: "ON", ...secret }];
  S.find = (f) => q(f?.slug?.$in ? rows.filter((r) => f.slug.$in.includes(r.slug)) : f?.slug?.$nin ? rows.filter((r) => !f.slug.$nin.includes(r.slug)) : rows);
  S.countDocuments = async () => rows.length;
  S.findOne = (f) => q(f.slug === "zed" ? { ...rows[1], description: "D", founders: [{ name: "Zoe", email: "zoe@acme.example.com", personId: "p" }] } : null);
  P.find = () => q([{ _id: "64b0000000000000000007b1", typeKey: "featured-profile", targetType: "startup", targetId: "zed", status: "live", leadId: "64b0000000000000000007c1", notes: "paid by card" }]);
  PT.find = () => q([]); // a fresh database: the seed's types
  FR.find = () => q([{ _id: "64b0000000000000000007d1", startupId: rows[1]._id, stage: "seed", amountCad: 1e6, status: "published", createdBy: "Sam Staff" }]);
  try {
    const list = await call("GET", "/api/public/ss/startups");
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.items.map((c) => [c.slug, c.featured]), [["zed", true], ["alpha", false]]);
    assert.deepEqual(list.body.items[0].placementLabel, { en: "Featured", fr: "En vedette" });
    assert.equal(list.body.total, 2);
    assert.match(list.headers.get("cache-control"), /s-maxage=300, stale-while-revalidate=600/);
    const one = await call("GET", "/api/public/ss/startups/zed");
    assert.equal(one.status, 200);
    assert.deepEqual(one.body.placements, [{ typeKey: "featured-profile", targetType: "startup", targetId: "zed", sponsorName: "", label: { en: "Featured", fr: "En vedette" } }]);
    assert.equal(one.body.rounds.length, 1);
    assert.equal(one.body.rounds[0].startup.slug, "zed", "a profile's rounds carry their startup, as /funding's do (the site's FundingTable links it)");
    for (const res of [list, one]) {
      for (const leak of ["@", "claimedBy", "Sam Staff", "createdBy", "paid by card", "leadId", "personId", "nameKey", "submission"]) assert.ok(!res.text.includes(leak), `leaked ${leak}`);
    }
    assert.equal((await call("GET", "/api/public/ss/startups/nobody")).status, 404);
    assert.equal((await call("GET", "/api/public/ss/startups/Bad%20Slug")).status, 404);
    const tax = await call("GET", "/api/public/taxonomy/5x5");
    // No database here: the taxonomy read fails, and the answer is a plain 500 without details.
    assert.ok([200, 500].includes(tax.status));
    assert.equal((await call("GET", "/api/public/ss/placements?targetType=nothing")).status, 400);
    assert.equal((await call("GET", "/api/public/ss/cells/ai-space/startups")).status, 404);
  } finally {
    Object.assign(S, { find: real.sFind, countDocuments: real.sCount, findOne: real.sOne });
    P.find = real.pFind; PT.find = real.ptFind; FR.find = real.frFind;
  }
  assert.deepEqual(outside, []);
});

test("the public POST routes check their input first and are rate-limited", async () => {
  const sub = await call("POST", "/api/subscriptions", { body: { list: "dailystory", email: "reader@example.com" } });
  assert.equal(sub.status, 400);
  assert.equal(sub.body.field, "consent");
  assert.equal((await call("POST", "/api/subscriptions", { body: { list: "other", email: "reader@example.com", consent: true } })).body.error, "Unknown list");
  const form = await call("POST", "/api/forms/startupstory-feature", { body: { company: "Acme", founderName: "Ada", email: "ada@example.com", consent: false } });
  assert.equal(form.status, 400);
  assert.equal(form.body.field, "consent");
  assert.equal((await call("POST", "/api/public/ss/claims/verify", { body: { token: "forged.token" } })).status, 400);
  const claims = [];
  for (let i = 0; i < 7; i++) claims.push((await call("POST", "/api/public/ss/startups/acme/claim", { body: { email: `c${i}@example.com` } })).status);
  assert.ok(claims.includes(429), `claims: ${claims.join(",")}`);
});
