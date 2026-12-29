/* =========================================================
   StartupStory demo mode, before anything else loads (server.js imports this FIRST; services/ssDemo.js says why).
   SS_DEMO unset: does nothing, DEMO is false. SS_DEMO=1: refuses to start when MONGO_URI is set or SS_DEMO_PASSWORD
   is missing (exit code 1, the reason on stderr), else makes the environment safe and installs the outbound guard
   before any module builds an email, payment or push client. server.js then skips .env, starts the in-memory
   database and seeds it.
========================================================= */
import { demoCheck, installOutboundGuard, prepareDemoEnv } from "./ssDemo.js";

const check = process.env.TTFC_IMPORT_ONLY === "1" ? { on: false } : demoCheck(process.env);
if (check.error) {
  console.error(`❌ ${check.error}`);
  process.exit(1);
}
if (check.on) {
  prepareDemoEnv(process.env);
  installOutboundGuard({ env: process.env });
  console.log("🧪 StartupStory DEMO MODE (SS_DEMO=1): in-memory database, fake data, no email, no payments, no outbound services.");
}

export const DEMO = check.on === true;
