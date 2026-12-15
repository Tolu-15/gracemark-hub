import assert from "node:assert/strict";
import { test } from "node:test";
import { allocateFees, feeBalance, studentFeeStatus, type FeeInvoice } from "./feeBalances";

const session = "2026/2027";
test("unbilled periods differ from unpaid bills and fully sponsored bills", () => {
  assert.equal(studentFeeStatus(feeBalance([], session, "term2")), "NOT BILLED");
  assert.equal(studentFeeStatus(feeBalance([invoice("old", "term1", 100, 100)], session, "term2")), "NOT BILLED");
  assert.equal(studentFeeStatus(feeBalance([invoice("debt", "term1", 100, 0)], session, "term2")), "UNPAID");
  assert.equal(studentFeeStatus(feeBalance([invoice("sponsored", "term2", 0, 0)], session, "term2")), "FULLY PAID");
  assert.equal(studentFeeStatus(feeBalance([invoice("partial", "term2", 100, 50)], session, "term2")), "PARTIALLY PAID");
  assert.equal(studentFeeStatus(feeBalance([{ ...invoice("draft", "term2", 100, 0), status: "draft" }], session, "term2")), "NOT BILLED");
});
function invoice(id: string, term: string, total: number, paid: number, name = session): FeeInvoice {
  return {
    id, total_amount: total, amount_paid: paid,
    status: paid >= total ? "paid" : paid ? "partially_paid" : "issued",
    fee_structures: { term, academic_sessions: { name } },
  };
}

test("the previous unpaid portion appears once, separate from the new term and its payments", () => {
  const first = invoice("first", "term1", 50000, 30000);
  const second = invoice("second", "term2", 60000, 5000);
  const result = feeBalance([second, first], session, "term2");
  assert.equal(result.balanceBroughtForward, 20000);
  assert.equal(result.currentTermAmount, 60000);
  assert.equal(result.totalAmount, 80000);
  assert.equal(result.amountPaid, 5000);
  assert.equal(result.outstandingBalance, 75000);
  assert.deepEqual(allocateFees(result.open, 25000), {
    parts: [{ invoice_id: "first", amount: 20000 }, { invoice_id: "second", amount: 5000 }], remaining: 0,
  });
  assert.equal(second.total_amount, 60000);
  assert.deepEqual(feeBalance([first, second], session, "term2"), result);
});

test("third term includes multiple unpaid terms and excludes settled, future and void charges", () => {
  const rows = [
    invoice("second", "term2", 70000, 25000),
    invoice("old", "term3", 10000, 9999.95, "2025/2026"),
    invoice("paid", "term2", 85000, 85000, "2025/2026"),
    invoice("future", "term1", 80000, 0, "2027/2028"),
    { ...invoice("draft", "term1", 50000, 0), status: "draft" },
    { ...invoice("void", "term1", 50000, 0), status: "cancelled" },
    invoice("first", "term1", 60000, 55000),
    invoice("current", "term3", 50000, 50000),
  ];
  const result = feeBalance(rows, session, "term3");
  assert.equal(result.balanceBroughtForward, 50000.05);
  assert.equal(result.outstandingBalance, 50000.05);
  assert.deepEqual(result.open.map(b => b.row.id), ["old", "first", "second"]);
  assert.deepEqual(allocateFees(result.open, 50000.05).parts.map(p => p.amount), [0.05, 5000, 45000]);
});

test("an unbilled term shows only arrears, never a later term or a prior overpayment", () => {
  const rows = [
    invoice("future", "term3", 45000, 0),
    invoice("over", "term3", 40000, 50000, "2025/2026"),
    invoice("first", "term1", 10000, 4000),
  ];
  const result = feeBalance(rows, session, "term2");
  assert.equal(result.currentTermAmount, 0);
  assert.equal(result.outstandingBalance, 6000);
  assert.equal(allocateFees(result.open, 7000).remaining, 100000);
  assert.equal(feeBalance(rows, session, "term1").balanceBroughtForward, 0);
  rows[2].amount_paid = 10000;
  assert.equal(feeBalance(rows, session, "term2").outstandingBalance, 0);
});
