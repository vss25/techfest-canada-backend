/* Brand accounts (services/brandAccess.js; middleware/adminAuth.js requireBrandPages / requireMe): a sister site's
   editor (role "brand", brand "onsite") sees and edits that site's pages and nothing else.

   1. The rules (pure). 2. The route sweep through the REAL app (server.js imported with TTFC_IMPORT_ONLY=1, every
   router as production mounts them): every admin route answers a brand account 403, except its own pages and
   GET /api/console/me, so a route added later is covered without touching this file. 3. What it can and can't do
   on /api/cms. 4. Staff unchanged.
   No database and no network: User.findById answers from the accounts below, Sanity is answered here, every other
   outside call is refused. Fictional people, example.com addresses. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import jwt from "jsonwebtoken";
import { BRAND_FORBIDDEN_CODE, BRAND_ROLE, brandAllows, brandOf, cleanBrand, ownsPage } from "../services/brandAccess.js";

process.env.TTFC_IMPORT_ONLY = "1";
process.env.JWT_SECRET ||= "local-test-only";
process.env.RESEND_API_KEY ||= "re_dummy";
process.env.APIFY_API_TOKEN ||= "apify_dummy_test";
process.env.SANITY_WRITE_TOKEN = "sanity-test-token";
process.env.INTEL_AUTOREFRESH = "false";
delete process.env.GEMINI_API_KEY;

/* ---------- 1. the rules ---------- */

test("a brand is one we know, and only a role-brand account has one", () => {
  assert.equal(cleanBrand("onsite"), "onsite");
  assert.equal(cleanBrand(" OnSite "), "onsite");
  for (const v of ["", "ttfc", "onsite2", null, undefined, {}, ["onsite"]]) assert.equal(cleanBrand(v), "", String(v));
  assert.equal(brandOf({ role: "brand", brand: "onsite" }), "onsite");
  assert.equal(brandOf({ role: "admin", brand: "onsite" }), "");
  assert.equal(brandOf({ role: "brand" }), "");
  assert.equal(brandOf({ role: "brand", brand: "other" }), "");
  assert.equal(brandOf(null), "");
});

test("a page id belongs to a brand only with that brand's prefix", () => {
  assert.ok(ownsPage("onsite", "brandPage-onsite-home"));
  assert.ok(ownsPage("onsite", "brandPage-onsite-buyer-application"));
  for (const id of ["brandPage-other-home", "brandPage-onsite", "brandPage-onsite-", "homePage", "siteCopy", "drafts.brandPage-onsite-home",
    "brandPage-onsite-home/../x", "brandPage-onsite-Home", "speaker-1", "", null, 7]) assert.equal(ownsPage("onsite", id), false, String(id));
  assert.equal(ownsPage("other", "brandPage-other-home"), false); // not a brand we know
});

test("brandAllows: exactly the page routes of the account's own brand", () => {
  const ok = (method, path, extra = {}) => brandAllows("onsite", { method, path, query: {}, body: {}, ...extra });
  const draft = { query: { draft: "1" } };
  assert.ok(ok("GET", "/status"));
  assert.ok(ok("GET", "/brandPage"));
  assert.ok(ok("GET", "/brandPage/"));
  assert.ok(ok("POST", "/brandPage", { ...draft, body: { brand: "onsite", slug: "home" } }));
  assert.ok(ok("PATCH", "/brandPage/brandPage-onsite-home", draft));
  assert.ok(ok("POST", "/brandPage/brandPage-onsite-home/stage"));
  assert.ok(ok("POST", "/brandPage/brandPage-onsite-home/publish"));
  assert.ok(ok("DELETE", "/brandPage/brandPage-onsite-home/draft"));

  const no = [
    ["POST", "/brandPage", {}],                                                   // straight to live
    ["POST", "/brandPage", { ...draft, body: { brand: "other" } }],               // another brand
    ["POST", "/brandPage", { ...draft, body: {} }],
    ["POST", "/brandPage", { ...draft, body: { brand: " onsite" } }],
    ["PATCH", "/brandPage/brandPage-onsite-home", {}],                            // editing live
    ["PATCH", "/brandPage/brandPage-other-home", draft],
    ["DELETE", "/brandPage/brandPage-onsite-home", {}],                           // deleting a published page
    ["POST", "/brandPage/brandPage-other-home/publish", {}],
    ["POST", "/brandPage/homePage/publish", {}],
    ["GET", "/brandPage/brandPage-onsite-home/stage", {}],
    ["GET", "/speaker", {}], ["GET", "/event", {}], ["GET", "/homePage", {}], ["GET", "/siteCopy", {}],
    ["PATCH", "/speaker/brandPage-onsite-home", draft], ["POST", "/homePage/homePage/publish", {}],
    ["GET", "/changes", {}], ["POST", "/changes/stage", {}], ["POST", "/changes/publish", {}], ["POST", "/preview", {}],
    ["POST", "/upload", {}], ["POST", "/upload-file", {}], ["GET", "/publishing", {}], ["PUT", "/publishing", {}],
    ["POST", "/session/import", {}], ["POST", "/session/shift", {}], ["GET", "/video-info", {}],
    ["GET", "/", {}], ["GET", "", {}], ["GET", "/BrandPage", {}], ["GET", "/brandPage/../speaker", {}], ["GET", "/brandPage%2F..%2Fspeaker", {}],
  ];
  for (const [m, p, extra] of no) assert.equal(ok(m, p, extra), false, `${m} ${p}`);
  assert.equal(brandAllows("", { method: "GET", path: "/status" }), false);
  assert.equal(brandAllows("other", { method: "GET", path: "/status" }), false);
  assert.equal(brandAllows("onsite"), false);
});

/* ---------- the real app ---------- */

const ID = { editor: "64b0000000000000000000e1", staff: "64b0000000000000000000a1", banned: "64b0000000000000000000e2", noBrand: "64b0000000000000000000e3", noPw: "64b0000000000000000000e4" };
const ACCOUNTS = {
  [ID.editor]: { _id: ID.editor, name: "Ona Editor", email: "ona.editor@example.com", role: "brand", brand: "onsite", password: "hash" },
  [ID.staff]: { _id: ID.staff, name: "Sam Staff", email: "sam.staff@example.com", role: "admin", staffRole: "staff", password: "hash" },
  [ID.banned]: { _id: ID.banned, name: "Ban Editor", email: "ban.editor@example.com", role: "brand", brand: "onsite", password: "hash", banned: true },
  [ID.noBrand]: { _id: ID.noBrand, name: "No Brand", email: "no.brand@example.com", role: "brand", password: "hash" },
  [ID.noPw]: { _id: ID.noPw, name: "No Password", email: "no.pw@example.com", role: "brand", brand: "onsite" },
};
const tokenFor = (id, extra = {}) => jwt.sign({ id, role: ACCOUNTS[id].role, ...extra }, process.env.JWT_SECRET);

let app, adminAuth, server, base, realFetch;
const outside = [];
const PAGES = [
  { _id: "brandPage-onsite-home", _type: "brandPage", brand: "onsite", slug: "home", title: "Landing page" },
  { _id: "brandPage-other-home", _type: "brandPage", brand: "other", slug: "home", title: "Someone else's" },
];

before(async () => {
  const { default: mongoose } = await import("mongoose");
  mongoose.set("bufferCommands", false); // no database here: a query fails at once instead of waiting
  const { default: express } = await import("express");
  const proto = express.Router.prototype;
  const use = proto.use;
  proto.use = function recordMount(...args) { // Express 5 layers don't keep their mount path
    const from = this.stack.length;
    const out = use.apply(this, args);
    const first = args[0];
    const mount = typeof first === "string" || first instanceof RegExp || Array.isArray(first) ? first : "/";
    for (let i = from; i < this.stack.length; i++) this.stack[i].__mount = mount;
    return out;
  };
  const { default: User } = await import("../models/User.js");
  User.findById = (id) => { // the guards await it; some callers chain .select()
    const u = ACCOUNTS[String(id)] || null;
    const p = Promise.resolve(u);
    p.select = () => p; p.lean = () => p;
    return p;
  };
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith(base)) return realFetch(url, init);
    if (/api\.sanity\.io\/.*\/data\/query\//.test(u)) {
      return new Response(JSON.stringify({ result: /drafts\.\*\*"\)\]/.test(decodeURIComponent(u)) && !/!\(_id in path/.test(decodeURIComponent(u)) ? [] : PAGES }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    outside.push(u);
    throw new Error("no network in this test");
  };
  adminAuth = await import("../middleware/adminAuth.js");
  const hadStripe = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY ||= "sk_test_dummy_brand_access"; // only so server.js loads; nothing here reaches Stripe
  ({ default: app } = await import("../server.js"));
  if (!hadStripe) delete process.env.STRIPE_SECRET_KEY;
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { if (realFetch) globalThis.fetch = realFetch; if (server) { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); } });

async function call(method, path, { token, body } = {}) {
  let res;
  try { res = await realFetch(base + path, { signal: AbortSignal.timeout(8000),
    method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined && method !== "GET" ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined && method !== "GET" ? JSON.stringify(body) : undefined,
  }); } catch (err) { return { status: 0, text: `no answer: ${err?.name || err}`, body: null }; } // a route that never answers fails the sweep
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* text */ }
  return { status: res.status, text, body: json };
}

const ADMIN_PREFIXES = [/^\/api\/console(\/|$)/, /^\/api\/cms(\/|$)/, /^\/api\/admin(\/|$)/, /^\/api\/leads(\/|$)/, /^\/api\/campaigns(\/|$)/];
const PUBLIC_UNDER_ADMIN = new Set(["get /api/admin/inventory/public"]);
/* In-app features that go by app rights before anything else (Help & SOS responders, the check-in desk): they read
   the rights from the database, which this test doesn't have. A brand account has no app rights of its own (it is
   not staff, a volunteer or a ticket holder), and the desk's staff-only actions also need role "admin"
   (routes/checkinDesk.js staffOnly, then requireAdmin). test/volunteer-panel-db.test.js covers them with a database. */
const IN_APP_UNDER_CONSOLE = [/^\/api\/console\/sos(\/|$)/, /^\/api\/checkin\/desk(\/|$)/];
/* Everything a brand account's token opens on the admin surface. */
const ALLOW = new Set(["get /api/console/me", "get /api/cms/status", "get /api/cms/:type", "post /api/cms/:type", "patch /api/cms/:type/:id",
  "post /api/cms/:type/:id/stage", "post /api/cms/:type/:id/publish", "delete /api/cms/:type/:id/draft"]);

function guardOf(fn) {
  if (typeof fn !== "function") return false;
  if ([adminAuth.requireAdmin, adminAuth.requireManagementAdmin, adminAuth.requireManagement, adminAuth.requirePanel, adminAuth.requireBrandPages, adminAuth.requireMe].includes(fn)) return true;
  return /\brequire(Admin|ManagementAdmin|Panel)\s*\(/.test(Function.prototype.toString.call(fn));
}
const joinPath = (a, b) => (`${a}/${b}`).replace(/\/+/g, "/");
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
        for (const p of paths) {
          const full = joinPath(prefix, p) || "/";
          const guarded = mine.some((g) => full.startsWith(g.prefix) && g.guard) || handlers.some(guardOf);
          for (const m of methods.includes("_all") ? ["get", "post", "put", "patch", "delete"] : methods) {
            if (m === "head" && methods.includes("get")) continue;
            routes.push({ method: m, path: full, guarded });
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

/* ---------- 2. the sweep ---------- */

test("the route sweep: every admin route answers a brand account 403, except its own pages and /console/me", async () => {
  const routes = routesOf(app);
  const admin = routes.filter((r) => ADMIN_PREFIXES.some((rx) => rx.test(r.path)) || r.guarded);
  assert.ok(routes.length > 400, `routes found: ${routes.length}`);
  assert.ok(admin.length > 250, `admin routes found: ${admin.length}`);
  const keys = new Set(admin.map(key));
  for (const k of ["get /api/console/sales", "get /api/admin/analytics", "get /api/console/tickets", "get /api/console/staff", "post /api/console/staff",
    "get /api/console/audit", "get /api/console/search", "get /api/console/people/", "get /api/console/people/:id", "get /api/cms/changes",
    "post /api/cms/changes/publish", "post /api/cms/upload-file", "post /api/cms/upload", "post /api/cms/preview", "get /api/leads/", "get /api/campaigns/",
    "get /api/admin/promos", "put /api/console/app-rights", "delete /api/cms/:type/:id"]) assert.ok(keys.has(k), `missing from the sweep: ${k}`);
  for (const k of ALLOW) assert.ok(keys.has(k), `allow-list route missing: ${k}`);

  const token = tokenFor(ID.editor);
  const failures = [];
  let swept = 0;
  for (const r of admin) {
    if (ALLOW.has(key(r)) || PUBLIC_UNDER_ADMIN.has(key(r)) || IN_APP_UNDER_CONSOLE.some((rx) => rx.test(r.path))) continue;
    const res = await call(r.method.toUpperCase(), concrete(r.path), { token, body: {} });
    swept += 1;
    if (res.status !== 403) failures.push(`${key(r)} → ${res.status} ${res.text.slice(0, 80)}`);
  }
  assert.deepEqual(failures, []);
  assert.ok(swept > 250, `swept ${swept}`);
  assert.deepEqual(outside, [], "nothing was asked of the outside world");
});

/* ---------- 3. what it can and can't do ---------- */

test("the generic content routes open for its own pages only: every other type and brand is 403 brand_forbidden", async () => {
  const token = tokenFor(ID.editor);
  const forbidden = async (m, p, body) => {
    const res = await call(m, p, { token, body: body ?? {} });
    assert.equal(res.status, 403, `${m} ${p} → ${res.status} ${res.text.slice(0, 80)}`);
    assert.equal(res.body?.code, BRAND_FORBIDDEN_CODE, `${m} ${p}`);
  };
  for (const type of ["speaker", "partner", "event", "session", "homePage", "siteCopy", "newsroom", "siteSettings", "video", "faq"]) {
    await forbidden("GET", `/api/cms/${type}`);
    await forbidden("GET", `/api/cms/${type}?drafts=1`);
    await forbidden("POST", `/api/cms/${type}?draft=1`, { brand: "onsite" });
    await forbidden("PATCH", `/api/cms/${type}/brandPage-onsite-home?draft=1`, { title: "x" });
    await forbidden("POST", `/api/cms/${type}/brandPage-onsite-home/publish`);
    await forbidden("DELETE", `/api/cms/${type}/brandPage-onsite-home`);
  }
  await forbidden("POST", "/api/cms/brandPage", { brand: "onsite", slug: "x", title: "x" });            // not a draft
  await forbidden("POST", "/api/cms/brandPage?draft=1", { brand: "other", slug: "x", title: "x" });
  await forbidden("PATCH", "/api/cms/brandPage/brandPage-onsite-home", { title: "x" });                  // live edit
  await forbidden("PATCH", "/api/cms/brandPage/brandPage-other-home?draft=1", { title: "x" });
  await forbidden("POST", "/api/cms/brandPage/brandPage-other-home/stage");
  await forbidden("POST", "/api/cms/brandPage/brandPage-other-home/publish");
  await forbidden("DELETE", "/api/cms/brandPage/brandPage-other-home/draft");
  await forbidden("DELETE", "/api/cms/brandPage/brandPage-onsite-home");
});

test("it reads its own pages and a trimmed status; /console/me says what it is", async () => {
  const token = tokenFor(ID.editor);
  const status = await call("GET", "/api/cms/status", { token });
  assert.equal(status.status, 200);
  assert.deepEqual(status.body, { configured: true });
  const list = await call("GET", "/api/cms/brandPage", { token });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map((d) => d._id), ["brandPage-onsite-home"]);
  const me = await call("GET", "/api/console/me", { token });
  assert.equal(me.status, 200);
  assert.deepEqual(me.body, { id: ID.editor, name: "Ona Editor", email: "ona.editor@example.com", staffRole: "brand", isManagement: false, panelRole: "brand", brand: "onsite" });
});

test("a brand account comes in with its password only, not suspended, and only with a brand we know", async () => {
  for (const via of ["email", "ticket", "google", "linkedin"]) {
    const res = await call("GET", "/api/cms/brandPage", { token: tokenFor(ID.editor, { via }) });
    assert.equal(res.status, 403, via);
    assert.equal(res.body?.code, "password_required", via);
    assert.equal((await call("GET", "/api/console/me", { token: tokenFor(ID.editor, { via }) })).status, 403, via);
  }
  assert.equal((await call("GET", "/api/cms/brandPage", { token: tokenFor(ID.noPw) })).body?.code, "password_required");
  for (const p of ["/api/cms/brandPage", "/api/console/me"]) {
    assert.equal((await call("GET", p, { token: tokenFor(ID.banned) })).body?.code, "suspended", p);
    const res = await call("GET", p, { token: tokenFor(ID.noBrand) });
    assert.equal(res.status, 403, p);
    assert.equal(res.body?.code, BRAND_FORBIDDEN_CODE, p);
  }
  assert.equal((await call("GET", "/api/cms/brandPage")).status, 401);
  assert.equal((await call("GET", "/api/cms/brandPage", { token: "not-a-token" })).status, 401);
});

/* ---------- 4. staff unchanged ---------- */

test("staff see every brand's pages and the full status, as before", async () => {
  const token = tokenFor(ID.staff);
  const status = await call("GET", "/api/cms/status", { token });
  assert.equal(status.status, 200);
  assert.ok(Array.isArray(status.body.types) && status.body.types.includes("brandPage") && status.body.types.includes("speaker"));
  const list = await call("GET", "/api/cms/brandPage", { token });
  assert.deepEqual(list.body.map((d) => d._id), ["brandPage-onsite-home", "brandPage-other-home"]);
  assert.equal((await call("GET", "/api/cms/speaker", { token })).status, 200);
  const me = await call("GET", "/api/console/me", { token });
  assert.equal(me.body.staffRole, "staff");
  assert.equal(me.body.panelRole, undefined);
  // A staff token signed in with the emailed code is still refused, as before.
  assert.equal((await call("GET", "/api/cms/status", { token: tokenFor(ID.staff, { via: "email" }) })).body?.code, "password_required");
  assert.equal(BRAND_ROLE, "brand");
});
