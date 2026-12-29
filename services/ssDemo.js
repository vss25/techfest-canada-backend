/* =========================================================
   StartupStory demo mode (Dec 29 2026): SS_DEMO=1, for a staging server that shows the StartupStory admin and site
   working on fake data. docs/startupstory.md "Demo mode" has the setup.

   Safety first, in this order (services/ssDemoBoot.js runs it before any other module loads):
     1. demoCheck: refuse to start when MONGO_URI is set (demo mode never touches a real database) or when
        SS_DEMO_PASSWORD is missing / shorter than 10 characters (the demo accounts' password; env only).
     2. prepareDemoEnv: every outbound service's key is removed or faked (Stripe, Explee, Apify, APNs, FCM, web push, Gemini,
        DeepCleer, the Muse bridge, LinkedIn, Apple Wallet, TTFC's Sanity token) and Resend gets a fake key, so
        modules load as in the tests. ANTHROPIC_API_KEY and ASSEMBLYAI_API_KEY are kept only if set. StartupStory's
        Sanity token is kept only for a non-"production" dataset (a demo must never publish to startupstory.ca).
     3. installOutboundGuard: fetch and node's http(s).request refuse every host but localhost, StartupStory's
        Sanity project, the site's revalidate hook, AssemblyAI / Anthropic (only with their keys) and MongoDB's
        binary download. Email to Resend is never sent: it is logged (to, subject) and answered with a fake id.
   Then server.js starts an in-memory MongoDB (mongodb-memory-server-core, an optional dependency; small WiredTiger
   cache for a 512 MB instance), seeds buildDemoData() and starts StartupStory's own minute job only.
   Pure parts (demoCheck, prepareDemoEnv, demoHostAllowed, buildDemoData) are tested: test/startupstory-demo.test.js.
========================================================= */

import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PLACEMENT_TYPE_SEED } from "./ssPlacements.js";

export const DEMO_DOMAIN = "demo.startupstory.ca";
export const DEMO_ACCOUNTS = Object.freeze([
  { key: "admin", email: `admin@${DEMO_DOMAIN}`, name: "Ada Admin (demo)", role: "brand", brand: "startupstory", brandRole: "admin" },
  { key: "editor", email: `editor@${DEMO_DOMAIN}`, name: "Eden Editor (demo)", role: "brand", brand: "startupstory", brandRole: "editor" },
  { key: "writer", email: `writer@${DEMO_DOMAIN}`, name: "Wren Writer (demo)", role: "brand", brand: "startupstory", brandRole: "writer" },
  // TTFC staff (role admin, not management): StartupStory admin through the staff route, as on production.
  { key: "staff", email: `staff@${DEMO_DOMAIN}`, name: "Terry Staff (demo)", role: "admin", staffRole: "staff" },
]);

export const demoOn = (env = process.env) => String(env.SS_DEMO || "") === "1";

/** → { on: false } | { on: true } | { on: true, error } (never start). Pure. */
export function demoCheck(env = process.env) {
  if (!demoOn(env)) return { on: false };
  if (String(env.MONGO_URI || "").trim()) {
    return { on: true, error: "SS_DEMO=1 refuses to start while MONGO_URI is set: demo mode runs on its own in-memory database and never touches a real one. Unset MONGO_URI (or SS_DEMO)." };
  }
  if (String(env.SS_DEMO_PASSWORD || "").length < 10) {
    return { on: true, error: "SS_DEMO=1 needs SS_DEMO_PASSWORD (at least 10 characters): the password of the demo accounts. Set it in the server's environment, never in a file." };
  }
  return { on: true };
}

/** Keys removed in demo mode: every outbound service but AssemblyAI and Anthropic. */
export const DEMO_SCRUB = Object.freeze([
  "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "EXPLEE_API_KEY", "EXPLEE_PROJECT_ID", "APNS_KEY", "APNS_KEY_ID", "APNS_TEAM_ID",
  "FCM_SERVICE_ACCOUNT", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "GEMINI_API_KEY", "DEEPCLEER_ACCESS_KEY", "MUSE_BRIDGE_ENABLED",
  "MUSE_BRIDGE_KEY", "LINKEDIN_CLIENT_SECRET", "WALLET_SIGNER_KEY_PASS", "SANITY_WRITE_TOKEN", "ADMIN_EXPORT_KEY",
]);
export const DEMO_RESEND_KEY = "re_demo_never_sent";

/** Make the environment safe for demo mode (mutates and returns env). Pure but for the env object. */
export function prepareDemoEnv(env = process.env) {
  for (const k of DEMO_SCRUB) delete env[k];
  env.RESEND_API_KEY = DEMO_RESEND_KEY;          // modules build their Resend client at load; nothing is ever sent
  env.APIFY_API_TOKEN = "apify_demo_blocked";    // ditto (the outbound guard refuses Apify)
  env.STRIPE_SECRET_KEY = "sk_test_demo_blocked"; // Stripe's client needs a key to load; the guard refuses api.stripe.com
  env.STRIPE_WEBHOOK_SECRET = `whsec_demo_${crypto.randomBytes(12).toString("hex")}`; // no real Stripe event can be signed with it
  env.INTEL_AUTOREFRESH = "false";
  const ds = String(env.SS_SANITY_DATASET || "");
  if (env.SS_SANITY_WRITE_TOKEN && (!ds || ds === "production")) delete env.SS_SANITY_WRITE_TOKEN;
  if (!env.JWT_SECRET) env.JWT_SECRET = crypto.randomBytes(32).toString("hex"); // sign-ins last until a restart
  return env;
}

/** May demo mode reach this host? Pure. */
export function demoHostAllowed(host, env = process.env) {
  const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/:\d+$/, "");
  if (!h) return false;
  if (["localhost", "127.0.0.1", "::1", "0.0.0.0"].includes(h)) return true;
  const project = String(env.SS_SANITY_PROJECT_ID || "jqlny6yt").toLowerCase();
  if (h === `${project}.api.sanity.io` || h === `${project}.apicdn.sanity.io`) return true;
  if (h === "fastdl.mongodb.org" || h === "downloads.mongodb.org") return true;
  if (env.ASSEMBLYAI_API_KEY && h === "api.assemblyai.com") return true;
  if (env.ANTHROPIC_API_KEY && h === "api.anthropic.com") return true;
  try { if (env.SS_SITE_URL && new URL(env.SS_SITE_URL).hostname.toLowerCase() === h) return true; } catch { /* not a URL */ }
  return false;
}

const RESEND_HOST = "api.resend.com";

/** What a blocked Resend email looks like in the log: who and what, never the body. */
export function describeEmail(body) {
  let b = body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
  const one = Array.isArray(b) ? b[0] || {} : b || {};
  const to = [].concat(one.to || []).join(", ");
  return `to=${to || "?"} subject=${JSON.stringify(String(one.subject || "").slice(0, 120))}${Array.isArray(b) ? ` (+${b.length - 1} more)` : ""}`;
}

let installed = null;
/** Patch fetch and http(s).request (idempotent). → { blocked: [], emails: [] } for tests. */
export function installOutboundGuard({ env = process.env, log = console } = {}) {
  if (installed) return installed;
  const state = { blocked: [], emails: [] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async function demoFetch(input, init = {}) {
    const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
    if (url.hostname === RESEND_HOST) {
      const line = describeEmail(init?.body);
      state.emails.push(line);
      log.log?.(`[demo] email NOT sent (demo mode): ${line}`);
      const id = `demo_${crypto.randomBytes(6).toString("hex")}`;
      return new Response(JSON.stringify(url.pathname.includes("batch") ? { data: [{ id }] } : { id }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (!demoHostAllowed(url.hostname, env)) {
      state.blocked.push(url.hostname);
      log.warn?.(`[demo] blocked outbound request to ${url.hostname}`);
      throw new TypeError(`demo mode: outbound requests to ${url.hostname} are blocked`);
    }
    return realFetch(input, init);
  };
  for (const mod of [http, https]) {
    for (const fn of ["request", "get"]) {
      const real = mod[fn];
      mod[fn] = function demoRequest(...args) {
        const a = args[0];
        const host = typeof a === "string" || a instanceof URL ? new URL(String(a)).hostname : a?.hostname || a?.host || "localhost";
        if (!demoHostAllowed(host, env)) {
          state.blocked.push(String(host));
          log.warn?.(`[demo] blocked outbound request to ${host}`);
          throw new Error(`demo mode: outbound requests to ${host} are blocked`);
        }
        return real.apply(this, args);
      };
    }
  }
  syncBuiltinESMExports(); // `import { request } from "node:https"` elsewhere sees the guard too
  installed = state;
  return state;
}

/** Where the mongod binary is kept: inside the project (Render keeps the project folder from build to run, not ~/.cache). */
export const DEMO_BINARY_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".cache", "mongodb-binaries");

async function memoryServer() {
  process.env.MONGOMS_DOWNLOAD_DIR ||= DEMO_BINARY_DIR;
  try { return await import("mongodb-memory-server-core"); }
  catch { throw new Error("SS_DEMO=1 needs the optional dependency mongodb-memory-server-core (npm install). It isn't installed."); }
}

/** Download the mongod binary now (`npm run demo:prepare`, in the staging server's build command) → its path. */
export async function prepareDemoBinary() {
  const { MongoBinary } = await memoryServer();
  return MongoBinary.getPath();
}

/** An in-memory MongoDB → { uri, stop }. Small cache: Render's free instance has 512 MB. */
export async function startDemoMongo({ log = console } = {}) {
  const { MongoMemoryServer } = await memoryServer();
  const server = await MongoMemoryServer.create({ instance: { dbName: "startupstory-demo", args: ["--wiredTigerCacheSizeGB", "0.25"] } });
  log.log?.("[demo] in-memory MongoDB started (data is lost on restart)");
  return { uri: server.getUri(), stop: () => server.stop() };
}

/* ---------- the demo data (fictional; every name says "(demo)") ---------- */

const PROVINCE_CITIES = [["ON", "Toronto"], ["QC", "Montréal"], ["BC", "Vancouver"], ["AB", "Calgary"], ["ON", "Waterloo"], ["QC", "Québec"], ["NS", "Halifax"],
  ["MB", "Winnipeg"], ["AB", "Edmonton"], ["SK", "Saskatoon"], ["ON", "Ottawa"], ["BC", "Victoria"], ["NB", "Fredericton"], ["NL", "St. John's"], ["PE", "Charlottetown"]];
const PILLARS = ["ai", "quantum", "robotics", "cleantech", "cyber"];
const SECTORS = ["health", "manufacturing", "defence", "energy", "finance"];
const STAGES = ["pre-seed", "seed", "series-a", "series-b", "growth", "bootstrapped"];
const NAMES = ["Northwind Robotics", "Aurora Diagnostics", "Maplecore Quantum", "Boreal Grid", "Tundra Shield", "Lakeshore Health AI", "Prairie Forge",
  "Coastline Defence Systems", "Glacier Ledger", "Spruce Analytics", "Cariboo Qubits", "Fundy Tidal Power", "Laurentian Secure", "Muskoka Medtech",
  "Okanagan Automation", "Rideau Risk Labs", "Saguenay Hydrogen", "Kootenay Vision", "Algonquin Sensors", "Niagara Payments", "Yukon Photonics",
  "Gatineau CyberWorks", "Chinook Carbon", "Haida Sea Robotics", "Superior Quantum Fab", "Cabot Clinical AI", "Assiniboine Agritech", "Thousand Islands Trust",
  "Bay of Fundy Bio", "Red River Fintech"];
const INVESTORS = ["Maple Leaf Ventures (demo)", "Northern Lights Capital (demo)", "Boreal Seed Fund (demo)", "Great Lakes Partners (demo)", "Pacific Rim Angels (demo)",
  "Laurentide Growth (demo)", "Prairie Angels (demo)", "Atlantic Venture Co. (demo)"];

const slugOf = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const day = 86400000;

/**
 * Every demo row, with fixed ObjectIds so the rows link up. `oid()` makes an id (Mongoose's ObjectId in server use;
 * tests pass a counter). `passwordHash` is the bcrypt hash of SS_DEMO_PASSWORD (never the password itself). Pure.
 */
export function buildDemoData({ oid, passwordHash, now = Date.now() }) {
  const users = DEMO_ACCOUNTS.map(({ key, ...u }) => ({ _key: key, _id: oid(), ...u, password: passwordHash, provider: "local" }));
  const by = Object.fromEntries(users.map((u) => [u._key, u]));
  const writerId = String(by.writer._id), editorId = String(by.editor._id);

  // 30 startups: the first 28 published across provinces and 5x5 cells (ai-health has three), the last two drafts
  // made by Get featured submissions.
  const cells = PILLARS.flatMap((p) => SECTORS.map((s) => [p, s]));
  const startups = NAMES.map((base, i) => {
    const name = `${base} (demo)`;
    const [province, city] = PROVINCE_CITIES[i % PROVINCE_CITIES.length];
    const [pillar, sector] = i < 3 ? ["ai", "health"] : cells[(i * 7) % cells.length];
    const draft = i >= 28;
    return {
      _id: oid(), slug: slugOf(name), name, nameKey: slugOf(base).replace(/-/g, ""),
      tagline: `A fictional ${pillar === "ai" ? "AI" : pillar} company for ${sector} (demo data).`,
      taglineFr: `Une entreprise fictive (${pillar}, ${sector}) : données de démonstration.`,
      description: `${name} is sample data for the StartupStory staging site. It is not a real company; every detail here is made up.`,
      descriptionFr: `${name} est un exemple pour le site de démonstration de StartupStory. Ce n'est pas une vraie entreprise.`,
      website: `https://${slugOf(base)}.example.com`, logoUrl: "", stage: STAGES[i % STAGES.length], foundedYear: 2015 + (i % 10),
      city, province, teamSize: 4 + ((i * 13) % 120), totalRaisedCad: i % 4 === 3 ? null : (1 + (i % 9)) * 750000,
      pillar, sector, founders: [{ name: `Founder ${i + 1} (demo)`, title: "CEO", linkedin: "" }], socials: { linkedin: "", x: "" },
      verified: i % 3 === 0, status: draft ? "draft" : "published", source: draft ? "submission" : i % 5 === 0 ? "import" : "manual",
      brands: ["startupstory"], createdBy: by.editor.name, createdAt: new Date(now - ((i * 7) % 40 + 1) * day), updatedAt: new Date(now - ((i * 7) % 40 + 1) * day),
    };
  });

  // 15 funding rounds: 13 published (four in the last week, for The Funding Desk), two drafts.
  const rounds = Array.from({ length: 15 }, (_, i) => {
    const st = startups[(i * 2) % 28];
    const amountCad = (i % 5 + 1) * 1_250_000 + (i % 3) * 500_000;
    const usd = i % 4 === 1;
    return {
      _id: oid(), startupId: st._id, stage: ["pre-seed", "seed", "series-a", "series-b"][i % 4], amountCad, currency: usd ? "USD" : "CAD",
      amountOriginal: usd ? Math.round(amountCad * 0.73) : null, investors: [INVESTORS[i % INVESTORS.length], INVESTORS[(i + 3) % INVESTORS.length]],
      announcedAt: new Date(now - (i < 4 ? i + 1 : i * 4) * day), sourceUrl: `https://example.com/news/demo-round-${i + 1}`, storySlug: "",
      status: i >= 13 ? "draft" : "published", createdBy: by.writer.name,
    };
  });

  // 10 Get featured submissions, each with its lead (ssStage spread over every stage); two made the draft startups.
  const stages = ["new", "new", "new", "contacted", "contacted", "proposal", "proposal", "won", "nurture", "lost"];
  const subStatus = ["new", "new", "new", "shortlisted", "shortlisted", "shortlisted", "new", "shortlisted", "declined", "spam"];
  const submissions = [], leads = [];
  for (let i = 0; i < 10; i++) {
    const st = i < 2 ? startups[28 + i] : startups[3 + i * 2];
    const email = `founder${i + 1}@${new URL(st.website).hostname}`;
    const leadId = oid(), subId = oid();
    const assigned = i === 3 || i === 5 ? by.writer : i === 6 ? by.editor : null;
    leads.push({
      _id: leadId, leadName: `Founder ${i + 1} (demo)`, companyName: st.name, email, website: st.website, city: st.city, country: "Canada",
      brand: "startupstory", ssStage: stages[i], source: "startupstory-feature", startupId: st._id, status: "new",
      offeringKeys: stages[i] === "proposal" || stages[i] === "won" ? ["featured-profile"] : undefined,
      dealSize: stages[i] === "proposal" ? 588 : stages[i] === "won" ? 1250 : 0,
      assignedTo: assigned ? String(assigned._id) : null, assignedToName: assigned ? assigned.name : null, ownerId: i === 3 ? writerId : undefined,
      followUpDate: i < 6 ? new Date(now + (i + 1) * day).toISOString().slice(0, 10) : "", notes: "",
      contactLog: i === 3 ? [{ date: new Date(now - day).toISOString().slice(0, 10), method: "Note", notes: `${by.writer.name}: left a voicemail (demo)` }] : [],
      createdAt: new Date(now - (12 - i) * day),
    });
    submissions.push({
      _id: subId, form: "startupstory-feature", name: `Founder ${i + 1} (demo)`, email, company: st.name, message: "Sample answer (demo).",
      fields: { website: st.website, city: st.city, province: st.province, stage: st.stage, pillar: st.pillar, sector: st.sector,
        prompt1: "What problem do you solve? (demo answer)", prompt2: "Who are your customers? (demo answer)", prompt3: "Why now? (demo answer)",
        prompt4: "What's next? (demo answer)", prompt5: "Anything else? (demo answer)", consent: true },
      locale: i % 3 === 2 ? "fr" : "en", source: "website", status: subStatus[i], spam: subStatus[i] === "spam", emailStatus: "skipped",
      startupId: st._id, leadId, createdAt: new Date(now - (12 - i) * day),
    });
  }

  const typeKeys = new Set(PLACEMENT_TYPE_SEED.map((t) => t.key));
  const placements = [
    { typeKey: "featured-profile", targetType: "startup", targetId: startups[0].slug, sponsorName: startups[0].name, status: "live", startsAt: new Date(now - 10 * day), endsAt: new Date(now + 20 * day), leadId: leads[7]._id },
    { typeKey: "featured-profile", targetType: "startup", targetId: startups[4].slug, sponsorName: startups[4].name, status: "scheduled", startsAt: new Date(now + 3 * day), endsAt: new Date(now + 33 * day) },
    { typeKey: "featured-profile", targetType: "startup", targetId: startups[6].slug, sponsorName: startups[6].name, status: "awaiting-payment", startsAt: new Date(now - day), endsAt: new Date(now + 29 * day), leadId: leads[5]._id },
    { typeKey: "hub-sponsor", targetType: "hub", targetId: "ai-health", sponsorName: "Aurora Health Capital (demo)", status: "live", startsAt: new Date(now - 5 * day), endsAt: new Date(now + 85 * day) },
    { typeKey: "homepage-slot", targetType: "homepage", targetId: "rail-1", sponsorName: "Great Lakes Partners (demo)", status: "scheduled", startsAt: new Date(now - day), endsAt: new Date(now + 6 * day) },
    { typeKey: "newsletter-sponsor", targetType: "newsletter", targetId: new Date(now + 7 * day).toISOString().slice(0, 10), sponsorName: "Prairie Angels (demo)", status: "awaiting-payment", startsAt: new Date(now + 7 * day), endsAt: new Date(now + 8 * day) },
  ].filter((p) => typeKeys.has(p.typeKey)).map((p) => ({ _id: oid(), notes: "Demo booking", createdBy: by.editor.name, ...p }));

  // One interview (the writer's), transcribed and drafted; the quotes in the draft are in the transcript.
  const segments = [
    [0, 9, "A", "Thanks for making the time. Tell me how Northwind started."],
    [9, 31, "B", "We started in a garage in Toronto with two arms and a borrowed laptop. Honestly, we just wanted robots that could work next to people safely."],
    [31, 40, "A", "Who bought the first one?"],
    [40, 66, "B", "A hospital supply room. They had nurses walking eleven kilometres a shift to fetch things, and our robot cut that in half in the first month."],
    [66, 74, "A", "What was hard?"],
    [74, 101, "B", "Hiring. Every good robotics engineer gets three offers from the States. We win when people want to build something they can see in their own city."],
    [101, 110, "A", "What's next?"],
    [110, 134, "B", "Ten more hospitals in Ontario next year, then Quebec. We want every robot we ship to be made in Canada."],
  ].map(([start, end, speaker, text]) => ({ start, end, speaker, text }));
  const interviews = [{
    _id: oid(), startupId: startups[0]._id, storySlug: "", writerId, writerName: by.writer.name, audioUrl: "", durationSec: 134,
    consentAt: new Date(now - 3 * day), status: "drafted", error: "", transcript: { speakers: ["A", "B"], segments },
    draft: {
      headlines: ["Northwind Robotics wants robots that work next to people (demo)", "From a Toronto garage to the hospital supply room (demo)"],
      dek: "A fictional founder on safe robots, hiring at home and shipping made-in-Canada machines. Demo content.",
      bodyMarkdown: [
        "Northwind Robotics (demo) began the way many Canadian hardware companies do: small, and close to home.",
        "\"We started in a garage in Toronto with two arms and a borrowed laptop,\" the founder said.",
        "## The first customer",
        "The first buyer was a hospital supply room, where nurses walked eleven kilometres a shift. \"Our robot cut that in half in the first month,\" the founder said.",
        "## What comes next",
        "\"We want every robot we ship to be made in Canada.\"",
      ].join("\n\n"),
      pullQuotes: [{ text: "We want every robot we ship to be made in Canada.", start: 110 }], pillar: "robotics", sector: "health", section: "feature",
    },
    draftVersion: 1, storyId: "", deleteAfter: new Date(now + 180 * day),
  }];

  // Two stories in the panel (unsent work; there is no Sanity token in demo mode): one the writer's, one the editor's.
  const story = (id, owner, title, slug, text) => ({
    docId: id, type: "story", ownerId: String(owner._id), ownerName: owner.name, wipAt: new Date(now - day), wipBy: { id: String(owner._id), name: owner.name },
    wip: { _id: id, _type: "story", language: "en", title, slug: { _type: "slug", current: slug }, dek: "Demo story: not real news.",
      body: [{ _type: "block", _key: "b1", style: "normal", markDefs: [], children: [{ _type: "span", _key: "s1", text, marks: [] }] }],
      section: { _type: "reference", _ref: "section-feature" }, pillar: "robotics", sector: "health", startupSlugs: [startups[0].slug], fr: { status: "none" } },
  });
  const cmsChanges = [
    story("story-demo-writer1", by.writer, "Inside Northwind Robotics (demo)", "inside-northwind-robotics-demo", "A sample story a writer saved as a draft. Demo content."),
    story("story-demo-editor1", by.editor, "Five Canadian quantum startups to watch (demo)", "five-quantum-startups-demo", "A sample story an editor is working on. Demo content."),
  ];

  // A few Daily Story subscribers (fictional addresses).
  const subscribers = Array.from({ length: 5 }, (_, i) => ({ email: `reader${i + 1}@${DEMO_DOMAIN}`, list: "dailystory", subscribed: true, consentAt: new Date(now - i * day), locale: i % 2 ? "fr" : "en", source: "demo" }));

  for (const u of users) delete u._key;
  return { users, startups, rounds, submissions, leads, placements, interviews, cmsChanges, subscribers, writerId, editorId };
}

/** Insert the demo data (on an empty in-memory database). → counts per collection. */
export async function seedDemo({ password, log = console }) {
  const [{ default: mongoose }, { default: bcrypt }] = await Promise.all([import("mongoose"), import("bcryptjs")]);
  const models = Object.fromEntries(await Promise.all(Object.entries({
    User: "../models/User.js", Startup: "../models/Startup.js", FundingRound: "../models/FundingRound.js", FormSubmission: "../models/FormSubmission.js",
    Lead: "../models/Lead.js", Placement: "../models/Placement.js", PlacementType: "../models/PlacementType.js", Interview: "../models/Interview.js",
    SsCmsChange: "../models/SsCmsChange.js", SsSubscriber: "../models/SsSubscriber.js", Taxonomy: "../models/Taxonomy.js",
  }).map(async ([k, p]) => [k, (await import(p)).default])));
  const { loadTaxonomy } = await import("./ssTaxonomy.js");
  const data = buildDemoData({ oid: () => new mongoose.Types.ObjectId(), passwordHash: await bcrypt.hash(password, 10) });
  await loadTaxonomy(models.Taxonomy);
  await models.PlacementType.insertMany(PLACEMENT_TYPE_SEED.map((t) => ({ ...t, offeringKey: t.key, active: true })));
  const write = async (Model, rows) => (rows.length ? (await Model.insertMany(rows, { ordered: true })).length : 0);
  const counts = {
    placementTypes: PLACEMENT_TYPE_SEED.length,
    users: await write(models.User, data.users),
    startups: await write(models.Startup, data.startups),
    fundingRounds: await write(models.FundingRound, data.rounds),
    submissions: await write(models.FormSubmission, data.submissions),
    leads: await write(models.Lead, data.leads),
    placements: await write(models.Placement, data.placements),
    interviews: await write(models.Interview, data.interviews),
    stories: await write(models.SsCmsChange, data.cmsChanges),
    subscribers: await write(models.SsSubscriber, data.subscribers),
  };
  log.log?.(`[demo] seeded: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}`);
  log.log?.(`[demo] sign in with ${DEMO_ACCOUNTS.map((a) => a.email).join(", ")} and SS_DEMO_PASSWORD`);
  return counts;
}
