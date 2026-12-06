import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret";
const { default: User } = await import("../models/User.js");
const { requireAdmin, requirePanel } = await import("../middleware/adminAuth.js");

const res = () => {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const req = (token) => ({ headers: { authorization: `Bearer ${token}` } });

test("a database hiccup during the staff check is a 503 (keep the sign-in), a bad token is a 401", async (t) => {
  const good = jwt.sign({ id: "64b000000000000000000001" }, process.env.JWT_SECRET);
  t.mock.method(User, "findById", () => Promise.reject(Object.assign(new Error("slow"), { name: "MongoNetworkError" })));
  for (const guard of [requireAdmin, requirePanel]) {
    let r = res(); let passed = false;
    await guard(req(good), r, () => { passed = true; });
    assert.equal(passed, false);
    assert.equal(r.code, 503, guard.name);
    assert.equal(r.body.code, "try_again");
    r = res();
    await guard(req("not-a-token"), r, () => { passed = true; });
    assert.equal(r.code, 401, guard.name);
  }
});
