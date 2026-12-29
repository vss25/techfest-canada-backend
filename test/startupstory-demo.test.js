/* StartupStory demo mode (services/ssDemo.js, services/ssDemoBoot.js): it refuses to start next to a real database or
   without its password, scrubs outbound keys, never sends email, blocks outbound hosts, and seeds the promised data.
   No database or network: the seed is checked as data (buildDemoData); the boot refusals run server.js in a child
   process that exits before anything connects. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEMO_ACCOUNTS, DEMO_RESEND_KEY, buildDemoData, demoCheck, demoHostAllowed, describeEmail, installOutboundGuard, prepareDemoEnv } from "../services/ssDemo.js";
import { originAllowed } from "../services/corsOrigins.js";
import { CELL_IDS } from "../services/ssTaxonomy.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const boot = (env) => spawnSync(process.execPath, ["server.js"], { cwd: root, env: { PATH: process.env.PATH, ...env }, encoding: "utf8", timeout: 60000 });

test("demoCheck: off unless SS_DEMO=1; refuses with MONGO_URI set or without a password", () => {
  assert.deepEqual(demoCheck({}), { on: false });
  assert.deepEqual(demoCheck({ SS_DEMO: "true", MONGO_URI: "mongodb://real" }), { on: false });
  assert.match(demoCheck({ SS_DEMO: "1", MONGO_URI: "mongodb+srv://real.example.net/db", SS_DEMO_PASSWORD: "long enough password" }).error, /MONGO_URI/);
  assert.match(demoCheck({ SS_DEMO: "1" }).error, /SS_DEMO_PASSWORD/);
  assert.match(demoCheck({ SS_DEMO: "1", SS_DEMO_PASSWORD: "short" }).error, /SS_DEMO_PASSWORD/);
  assert.deepEqual(demoCheck({ SS_DEMO: "1", SS_DEMO_PASSWORD: "long enough password" }), { on: true });
});

test("server.js with SS_DEMO=1 refuses to start (exit 1) when MONGO_URI is set, and without SS_DEMO_PASSWORD", () => {
  const withDb = boot({ SS_DEMO: "1", MONGO_URI: "mongodb://127.0.0.1:1/never", SS_DEMO_PASSWORD: "a long demo password" });
  assert.equal(withDb.status, 1, withDb.stderr);
  assert.match(withDb.stderr, /refuses to start while MONGO_URI is set/);
  assert.doesNotMatch(withDb.stdout, /MongoDB connected|Server running/);
  const noPassword = boot({ SS_DEMO: "1" });
  assert.equal(noPassword.status, 1, noPassword.stderr);
  assert.match(noPassword.stderr, /needs SS_DEMO_PASSWORD/);
});

test("prepareDemoEnv: outbound keys gone, Resend faked, StartupStory's Sanity token only off production", () => {
  const env = prepareDemoEnv({ STRIPE_SECRET_KEY: "sk_live_x", RESEND_API_KEY: "re_live", EXPLEE_API_KEY: "e", SANITY_WRITE_TOKEN: "ttfc", VAPID_PRIVATE_KEY: "v",
    ANTHROPIC_API_KEY: "kept", SS_SANITY_WRITE_TOKEN: "ss", JWT_SECRET: "" });
  assert.equal(env.STRIPE_SECRET_KEY, "sk_test_demo_blocked");
  for (const k of ["EXPLEE_API_KEY", "SANITY_WRITE_TOKEN", "VAPID_PRIVATE_KEY", "SS_SANITY_WRITE_TOKEN"]) assert.equal(env[k], undefined, k);
  assert.equal(env.RESEND_API_KEY, DEMO_RESEND_KEY);
  assert.equal(env.ANTHROPIC_API_KEY, "kept");
  assert.equal(env.INTEL_AUTOREFRESH, "false");
  assert.ok(env.JWT_SECRET.length >= 32);
  assert.equal(prepareDemoEnv({ SS_SANITY_WRITE_TOKEN: "ss", SS_SANITY_DATASET: "production" }).SS_SANITY_WRITE_TOKEN, undefined);
  assert.equal(prepareDemoEnv({ SS_SANITY_WRITE_TOKEN: "ss", SS_SANITY_DATASET: "demo" }).SS_SANITY_WRITE_TOKEN, "ss");
});

test("outbound hosts: localhost, StartupStory's Sanity, the site, Mongo's download; AssemblyAI / Anthropic only with keys", () => {
  const env = { SS_SITE_URL: "https://startupstory-web-git-x-ttfc-projects.vercel.app" };
  for (const h of ["localhost", "127.0.0.1:5000", "jqlny6yt.api.sanity.io", "jqlny6yt.apicdn.sanity.io", "startupstory-web-git-x-ttfc-projects.vercel.app", "fastdl.mongodb.org"]) assert.ok(demoHostAllowed(h, env), h);
  for (const h of ["api.stripe.com", "api.resend.com", "021qtoci.api.sanity.io", "api.push.apple.com", "fcm.googleapis.com", "api.apify.com", "api.anthropic.com", "api.assemblyai.com", ""]) assert.equal(demoHostAllowed(h, env), false, h);
  assert.ok(demoHostAllowed("api.anthropic.com", { ANTHROPIC_API_KEY: "k" }));
  assert.ok(demoHostAllowed("api.assemblyai.com", { ASSEMBLYAI_API_KEY: "k" }));
});

test("the email stub: Resend is never called; the email is logged (to, subject) and answered with a fake id; other hosts are blocked", async () => {
  const lines = [];
  const log = { log: (m) => lines.push(m), warn: (m) => lines.push(m) };
  const env = { RESEND_API_KEY: DEMO_RESEND_KEY };
  process.env.RESEND_API_KEY = DEMO_RESEND_KEY; // as prepareDemoEnv leaves it
  const state = installOutboundGuard({ env, log });
  const { Resend } = await import("resend");
  const out = await new Resend(DEMO_RESEND_KEY).emails.send({ from: "x@startupstory.ca", to: ["founder@example.com"], subject: "Your claim link", html: "<p>secret body</p>" });
  assert.equal(out.error, null);
  assert.match(out.data.id, /^demo_/);
  assert.equal(state.emails.length, 1);
  assert.match(lines.join("\n"), /email NOT sent .*to=founder@example\.com subject="Your claim link"/);
  assert.doesNotMatch(lines.join("\n"), /secret body/);
  // StartupStory's own mailer goes the same way.
  const { ssEmailDeps } = await import("../services/ssEmail.js");
  await ssEmailDeps.send({ to: ["team@example.com"], subject: "New Get featured submission", html: "<p>x</p>" });
  assert.equal(state.emails.length, 2);
  await assert.rejects(fetch("https://api.stripe.com/v1/charges"), /blocked/);
  assert.throws(() => https.request("https://api.push.apple.com/3/device/x"), /blocked/);
  assert.throws(() => https.get({ hostname: "fcm.googleapis.com", path: "/" }), /blocked/);
  assert.deepEqual(state.blocked, ["api.stripe.com", "api.push.apple.com", "fcm.googleapis.com"]);
  assert.equal(describeEmail([{ to: "a@b.c", subject: "S" }, {}]), 'to=a@b.c subject="S" (+1 more)');
});

test("CORS in demo mode: the team's Vercel previews and localhost on any port; nothing new otherwise", () => {
  const demo = { SS_DEMO: "1" };
  for (const o of ["https://techfest-canada-frontend-git-feat-startupstory-admin-ttfc-projects.vercel.app", "https://startupstory-web-abc123-ttfc-projects.vercel.app",
    "http://localhost:5199", "http://127.0.0.1:3001"]) assert.ok(originAllowed(o, demo), o);
  assert.equal(originAllowed("https://evil-ttfc-projects.vercel.app.example.com", demo), false);
  assert.equal(originAllowed("https://someone-else.vercel.app", demo), false);
  assert.equal(originAllowed("http://localhost:5199", {}), false);
  assert.equal(originAllowed("https://anything-ttfc-projects.vercel.app", {}), false);
});

test("the seed: 30 fictional startups over provinces and 5x5 cells, 15 rounds, 10 submissions with leads, placements, an interview, four accounts", () => {
  let n = 0;
  const oid = () => (++n).toString(16).padStart(24, "0");
  const d = buildDemoData({ oid, passwordHash: "$2a$10$hash", now: Date.parse("2026-12-29T12:00:00Z") });
  assert.equal(d.startups.length, 30);
  assert.ok(d.startups.every((s) => s.name.endsWith("(demo)") && s.website.endsWith(".example.com")));
  assert.equal(new Set(d.startups.map((s) => s.slug)).size, 30);
  assert.equal(d.startups.filter((s) => s.status === "published").length, 28);
  assert.ok(new Set(d.startups.map((s) => s.province)).size >= 8, "many provinces");
  assert.ok(new Set(d.startups.map((s) => `${s.pillar}-${s.sector}`)).size >= 12, "many cells");
  assert.ok(d.startups.every((s) => CELL_IDS.includes(`${s.pillar}-${s.sector}`)));
  assert.ok(d.startups.filter((s) => s.status === "published" && s.pillar === "ai" && s.sector === "health").length >= 3, "the ai-health hub has startups");
  assert.equal(d.rounds.length, 15);
  assert.ok(d.rounds.filter((r) => r.status === "published" && Date.parse("2026-12-29T12:00:00Z") - r.announcedAt < 7 * 86400000).length >= 3, "a Funding Desk week");
  assert.equal(d.submissions.length, 10);
  assert.equal(d.leads.length, 10);
  assert.deepEqual([...new Set(d.leads.map((l) => l.ssStage))].sort(), ["contacted", "lost", "new", "nurture", "proposal", "won"]);
  assert.ok(d.leads.every((l) => l.brand === "startupstory" && l.source === "startupstory-feature"));
  assert.ok(d.submissions.every((s) => s.form === "startupstory-feature" && s.leadId && s.startupId && s.fields.consent === true));
  assert.ok(d.leads.some((l) => l.assignedTo === d.writerId), "the writer has a lead of their own");
  assert.deepEqual([...new Set(d.placements.map((p) => p.status))].sort(), ["awaiting-payment", "live", "scheduled"]);
  assert.equal(d.interviews.length, 1);
  const iv = d.interviews[0];
  assert.equal(iv.writerId, d.writerId);
  assert.equal(iv.status, "drafted");
  assert.ok(iv.transcript.segments.length >= 6 && iv.draft.bodyMarkdown.length > 100);
  assert.deepEqual(d.users.map((u) => u.email), DEMO_ACCOUNTS.map((a) => a.email));
  assert.deepEqual(d.users.map((u) => u.brandRole || u.role), ["admin", "editor", "writer", "admin"]);
  assert.ok(d.users.every((u) => u.email.endsWith("@demo.startupstory.ca") && u.password === "$2a$10$hash"));
  assert.equal(d.cmsChanges.length, 2);
  assert.ok(d.cmsChanges.some((c) => c.ownerId === d.writerId));
});
