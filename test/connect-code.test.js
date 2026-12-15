/* Proof that a connect QR was really scanned (Dec 10 2026, the owner: "Scan-to-connect still accepts any person's
   ID"), the pure parts: services/connectCode.js makes a person's signed code, in the Connect format the installed apps
   and the door already read, and refuses forged, expired, rotated and other people's codes. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONNECT_CODE_TTL_MS, CONNECT_CODE_ERRORS, PROOF_PREFIX, connectCodeSecret, issueConnectCode, readConnectCode, verifyConnectCode,
} from "../services/connectCode.js";
import { connectCheck, parseConnectQr } from "../services/connectQr.js";

const secret = "unit-test-secret";
const NOW = Date.parse("2027-03-01T15:00:00Z");
const ada = { _id: "64f1a2b3c4d5e6f708192a3b", name: "Ada O'Brien | CTO", jobTitle: "R&D Lead", organization: "Café Labs", connectCodeVersion: 0 };
const bob = { _id: "64f1a2b3c4d5e6f708192a3c", name: "Bob", connectCodeVersion: 0 };
const issue = (u, o = {}) => issueConnectCode(u, { now: NOW, secret, ...o });
const verify = (code, u, o = {}) => verifyConnectCode(readConnectCode(code), u, { now: NOW, secret, ...o });
/** The code with one field changed and the apps' (public) check digit worked out again, as anyone could. */
const edited = (code, index, value) => {
  const fields = code.split("|").slice(0, -1);
  fields[index] = typeof value === "function" ? value(fields[index]) : value;
  return [...fields, connectCheck(fields)].join("|");
};

test("a person's code: the Connect format the installed apps and the door read, no email, a proof in the LinkedIn slot", () => {
  const { code, expiresAt, refreshAfter } = issue(ada);
  const parts = code.split("|");
  assert.equal(parts.length, 9);
  assert.deepEqual(parts.slice(0, 2), ["TTFC2026", "C"]);
  assert.equal(parts[2], "Ada O%27Brien %7C CTO");   // escaped as the apps do, so a "|" in a name can't break it
  assert.equal(parts[4], "Caf%C3%A9 Labs");
  assert.ok(parts[5].startsWith(PROOF_PREFIX));
  assert.equal(parts[6], "");
  assert.equal(parts[7], ada._id);
  assert.deepEqual(parseConnectQr(code), { ok: true, userId: ada._id, email: "", legacy: false });
  assert.equal(expiresAt.getTime(), NOW + CONNECT_CODE_TTL_MS);
  assert.ok(refreshAfter.getTime() > NOW && refreshAfter.getTime() < expiresAt.getTime());
  assert.deepEqual(readConnectCode(` ${code}\n`), { userId: ada._id, exp: (NOW + CONNECT_CODE_TTL_MS) / 1000, sig: parts[5].split(".")[1] });
  assert.throws(() => issue({ name: "No id" }));
});

test("verify: the person's own current code only", () => {
  const { code } = issue(ada);
  assert.deepEqual(verify(code, ada), { ok: true });
  assert.deepEqual(verify(code, { ...ada, _id: ada._id.toUpperCase() }), { ok: true });
  // Someone else's account, another server key, a missing person.
  assert.deepEqual(verify(code, bob), { ok: false, reason: "bad_code" });
  assert.deepEqual(verify(code, ada, { secret: "another" }), { ok: false, reason: "bad_code" });
  assert.deepEqual(verify(code, null), { ok: false, reason: "bad_code" });
  assert.deepEqual(verifyConnectCode(null, ada, { now: NOW, secret }), { ok: false, reason: "bad_code" });
});

test("forged: the public check digit can be redone, the signature can't", () => {
  const { code } = issue(ada);
  // Ada's proof pasted onto Bob's id.
  const onBob = edited(code, 7, bob._id);
  assert.deepEqual(parseConnectQr(onBob).ok, true, "the apps' check passes: it proves nothing");
  assert.deepEqual(verify(onBob, bob), { ok: false, reason: "bad_code" });
  // A later expiry with the old signature; a made-up signature; a changed one.
  const later = edited(code, 5, (slot) => `${PROOF_PREFIX}${(Math.floor(NOW / 1000) + 10 * 86400).toString(36)}.${slot.split(".")[1]}`);
  assert.deepEqual(verify(later, ada), { ok: false, reason: "bad_code" });
  assert.deepEqual(verify(edited(code, 5, (slot) => `${slot.split(".")[0]}.AAAAAAAAAAAAAAAAAAAAAA`), ada), { ok: false, reason: "bad_code" });
  assert.deepEqual(verify(edited(code, 5, (slot) => `${slot}x`), ada), { ok: false, reason: "bad_code" });
  // The name on it isn't signed (the server never uses it): changing it changes nothing.
  assert.deepEqual(verify(edited(code, 2, "Somebody Else"), ada), { ok: true });
});

test("expired after 24 hours; rotated away at once", () => {
  const { code } = issue(ada);
  assert.deepEqual(verify(code, ada, { now: NOW + CONNECT_CODE_TTL_MS - 1000 }), { ok: true });
  assert.deepEqual(verify(code, ada, { now: NOW + CONNECT_CODE_TTL_MS }), { ok: false, reason: "expired_code" });
  const rotated = { ...ada, connectCodeVersion: 1 };
  assert.deepEqual(verify(code, rotated), { ok: false, reason: "bad_code" });
  assert.deepEqual(verify(issue(rotated).code, rotated), { ok: true });
  assert.notEqual(issue(rotated).code, code);
});

test("no proof to read: the codes older apps draw, other QRs, junk in the slot", () => {
  const old = ["TTFC2026", "C", "Ada", "CTO", "Acme", "linkedin.com/in/ada", "ada@example.com", ada._id];
  assert.equal(readConnectCode([...old, connectCheck(old)].join("|")), null);
  const noId = old.slice(0, 7);
  assert.equal(readConnectCode([...noId, connectCheck(noId)].join("|")), null);
  const { code } = issue(ada);
  assert.equal(readConnectCode(code.slice(0, -1) + (code.endsWith("0") ? "1" : "0")), null, "a wrong check digit");
  for (const slot of [`${PROOF_PREFIX}`, `${PROOF_PREFIX}abc`, `${PROOF_PREFIX}.sig`, `${PROOF_PREFIX}zz zz.sig`, `${PROOF_PREFIX}-5.sig`, `${PROOF_PREFIX}1a.b.c`, `${PROOF_PREFIX}01a.sig`]) {
    assert.equal(readConnectCode(edited(code, 5, slot)), null, slot);
  }
  for (const raw of ["", null, undefined, "TECHFEST:a1b2c3d4e5f6", ada._id, "ttfc://session/d1/live"]) assert.equal(readConnectCode(raw), null);
});

test("the signing key: its own secret, else derived from JWT_SECRET, never JWT_SECRET itself", () => {
  assert.equal(connectCodeSecret({ CONNECT_CODE_SECRET: "own", JWT_SECRET: "jwt" }), "own");
  const derived = connectCodeSecret({ JWT_SECRET: "jwt" });
  assert.match(derived, /^[a-f0-9]{64}$/);
  assert.notEqual(derived, "jwt");
  assert.notEqual(derived, connectCodeSecret({ JWT_SECRET: "jwt2" }));
  assert.throws(() => connectCodeSecret({}));
});

test("the refusals say nothing about the person", () => {
  for (const e of Object.values(CONNECT_CODE_ERRORS)) {
    assert.ok([400, 403].includes(e.status) && e.code && e.error);
    assert.ok(!/@|[a-f0-9]{24}/.test(e.error));
  }
});
