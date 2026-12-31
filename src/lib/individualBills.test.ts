import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBillCommand, billOutstanding } from "./individualBills";

const invoice = "11111111-1111-4111-8111-111111111111";
const create = { action: "create", invoice, amount: 2500.25, description: " Lost textbook ", due: "2027-01-15" };

test("individual bill commands validate amounts, descriptions and dates", () => {
  assert.equal(parseBillCommand(create)?.description, "Lost textbook");
  for (const change of [{ amount: 0 }, { amount: -1 }, { amount: 1.001 }, { amount: Infinity },
    { description: "  " }, { due: "2027-02-30" }, { invoice: "bad" }]) {
    assert.equal(parseBillCommand({ ...create, ...change }), null);
  }
});

test("edits and cancellations require a version and overrides can be reset", () => {
  assert.equal(parseBillCommand({ ...create, action: "edit" }), null);
  const expected = "2026-12-31T10:00:00.123456Z";
  assert.equal(parseBillCommand({ action: "override", invoice, expected, amount: null })?.amount, null);
  assert.equal(parseBillCommand({ action: "override", invoice, expected, amount: 0 })?.amount, 0);
  assert.equal(parseBillCommand({ action: "cancel", invoice, expected })?.action, "cancel");
});

test("outstanding balances respect partial payments and cancelled bills", () => {
  assert.equal(billOutstanding({ total_amount: 2500.25, amount_paid: 1000.10, status: "partially_paid" }), 1500.15);
  assert.equal(billOutstanding({ total_amount: 2500, amount_paid: 2500, status: "paid" }), 0);
  assert.equal(billOutstanding({ total_amount: 2500, amount_paid: 0, status: "cancelled" }), 0);
});
