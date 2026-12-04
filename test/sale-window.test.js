import test from "node:test";
import assert from "node:assert/strict";
import { saleWindow, saleState, torontoDayStart } from "../services/saleWindow.js";

test("a day means the whole Toronto day", () => {
  const type = { salesStart: "2027-01-10T00:00:00.000Z", salesEnd: "2027-01-31T00:00:00.000Z" };
  const w = saleWindow(type);
  assert.equal(new Date(w.opensAt).toISOString(), "2027-01-10T05:00:00.000Z");   // EST
  assert.equal(new Date(w.closesAt).toISOString(), "2027-02-01T04:59:59.999Z");
  assert.equal(saleState(type, "2027-01-10T04:59:00Z"), "early");
  assert.equal(saleState(type, "2027-01-10T05:00:00Z"), "");
  assert.equal(saleState(type, "2027-01-31T23:00:00-05:00"), "");               // the last evening still sells
  assert.equal(saleState(type, "2027-02-01T00:00:00-05:00"), "late");
});

test("summer days use daylight time; exact times are kept; empty = no limit", () => {
  assert.equal(new Date(torontoDayStart(Date.UTC(2027, 6, 1))).toISOString(), "2027-07-01T04:00:00.000Z");
  const exact = { salesEnd: "2027-03-01T17:30:00.000Z" };
  assert.equal(saleWindow(exact).closesAt, Date.parse(exact.salesEnd));
  assert.deepEqual(saleWindow({}), { opensAt: null, closesAt: null });
  assert.equal(saleState({}, Date.now()), "");
});
