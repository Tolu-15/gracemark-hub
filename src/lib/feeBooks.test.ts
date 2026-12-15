import assert from "node:assert/strict";
import test from "node:test";
import { books, report, exportRows, type Books } from "./feeBooks";

const at = "2026-01-05T08:00:00Z";
const bill = {
  id: "i",
  invoice_number: "invoice",
  student_id: "s",
  issued_at: at,
  status: "paid",
  total_amount: 200,
  amount_paid: 200,
  discount_amount: 0,
  term: "term1",
  session: "2025/2026",
  class: "JSS 1",
};
function fixture(): Books {
  return {
    students: [{ id: "s", name: "Student", admission: "001" }],
    bills: [{ ...bill }],
    payments: [100, 100, 50].map((amount, i) => ({
      id: String(i),
      amount,
      excess: i === 2 ? 50 : 0,
      invoice_id: "i",
      paid_at: at,
      payment_reference: "ref" + i,
      receipt_number: "receipt" + i,
      gateway: i === 1 ? "manual" : "paystack",
      status: "success",
    })),
    checkouts: [],
    refunds: [],
    legacy: [],
    adjustments: [],
  };
}
const refund = {
  transaction_id: "2",
  reference: "refund001",
  method: "manual",
  actor: "admin",
  reason: "Excess",
  created_at: "2026-01-06T09:00:00Z",
  amount: 50,
  excess: 50,
  status: "completed",
};
test("Two legitimate ₦100 payments and a refunded ₦50 excess retain all receipts", () => {
  const data = fixture();
  assert.deepEqual(
    books(data).attention.map((r) => r.Remaining),
    [5000],
  );
  data.refunds.push(refund);
  const model = books(data, { student: "s" });
  assert.deepEqual(model.totals, {
    Billed: 20000,
    Gross: 25000,
    Net: 20000,
    Online: 15000,
    Manual: 10000,
    Refunded: 5000,
    Pending: 0,
    Unallocated: 0,
    Outstanding: 0,
    "Fully paid": 1,
    "Partially paid": 0,
    Unpaid: 0,
  });
  assert.equal(model.attention.length, 0);
  assert.deepEqual(
    model.ledger.filter((r) => r.Status === "success").map((r) => r.Receipt),
    ["receipt0", "receipt1", "receipt2"],
  );
  assert.equal(model.history[0].Via, "Manual record");
  assert.equal(model.history[0].Scope, "Full");
  assert.equal(model.statement.at(-1)?.Balance, 0);
  assert.equal(model.audit.length, 5);
  assert.equal(books(data, { from: "2026-01-06" }).totals.Net, -5000);
  assert.equal(books(data, { Method: "manual" }).totals.Gross, 10000);
  assert.deepEqual(
    exportRows(report(model.ledger, "Weekly"), [
      "Period",
      "Gross",
      "Refunded",
      "Net",
    ]),
    [["2026-01-05", 250, 50, 200]],
  );
  assert.deepEqual(
    exportRows([{ Student: "=cmd", Received: 1021 }], ["Student", "Received"]),
    [["'=cmd", 10.21]],
  );
});
test("Pending, failed and partial excess refunds never inflate collections", () => {
  const data = fixture();
  data.refunds.push({ ...refund, status: "pending" });
  assert.equal(books(data).totals.Pending, 5000);
  assert.equal(books(data).attention[0].Resolution, "Pending");
  data.refunds.push({ ...refund, status: "failed" });
  assert.equal(books(data).totals.Pending, 0);
  assert.equal(books(data).attention[0].Resolution, "Failed");
  data.refunds.push({
    ...refund,
    reference: "other",
    amount: 20,
    excess: 20,
    method: "paystack",
  });
  const m = books(data);
  assert.equal(m.attention[0].Remaining, 3000);
  assert.equal(m.history.length, 2);
  assert.equal(m.events.length, 3);
  assert.equal(m.totals.Net, 23000);
  assert.equal(m.history[1].Via, "Paystack confirmed");
  assert.equal(m.history[1].Scope, "Partial");
});
test("One receipt spanning sessions attributes only its allocation to each period", () => {
  const data = fixture();
  data.payments.pop();
  data.bills[0].total_amount = 100;
  data.bills[0].amount_paid = 100;
  data.bills.push({
    ...data.bills[0],
    id: "ii",
    invoice_number: "other",
    session: "2026/2027",
    class: "JSS 2",
  });
  data.payments[1].invoice_id = "ii";
  for (const p of data.payments) {
    p.gateway = "paystack";
    p.batch = {
      reference: "ref0",
      receipt: "receipt0",
      student_id: "s",
      amount: 200,
    };
  }
  const m = books(data);
  assert.equal(m.ledger.length, 1);
  assert.equal(m.ledger[0].Received, 20000);
  assert.equal(books(data, { Session: "2025/2026" }).totals.Gross, 10000);
  assert.equal(books(data, { Class: "JSS 2" }).totals.Gross, 10000);
  assert.equal(report(m.selected, "Class").length, 2);
  assert.equal(m.issues.length, 0);
});
test("Adjustments and reversed credits agree with invoice balances, pending checkouts and cancelled bills excluded", () => {
  const data = fixture();
  data.payments.splice(1);
  data.bills[0] = {
    ...bill,
    discount_amount: 25,
    total_amount: 175,
    amount_paid: 80,
  };
  data.bills.push({
    ...bill,
    id: "cancel",
    invoice_number: "cancel",
    status: "cancelled",
  });
  data.adjustments.push({
    invoice_id: "i",
    previous_amount: 0,
    amount: 25,
    kind: "discount",
    approved_by: "admin",
    reason: "Discount",
    created_at: at,
  });
  data.refunds.push({ ...refund, transaction_id: "0", amount: 20, excess: 0 });
  data.checkouts.push({
    reference: "pending",
    invoice_id: "i",
    student_id: "s",
    amount_kobo: 10000,
    created_at: at,
  });
  const m = books(data, { student: "s" });
  assert.equal(m.totals.Outstanding, 9500);
  assert.equal(m.statement.at(-1)?.Balance, 9500);
  assert.equal(m.totals.Net, 8000);
  assert.equal(m.issues[0].Issue, "Unconfirmed checkout");
  assert.equal(m.issues.length, 1);
});
test("Historical manual resolutions close only the associated excess", () => {
  const data = fixture();
  data.legacy.push({
    transaction_id: "2",
    kind: "refund",
    amount: 50,
    note: "paid",
    recorded_by: "admin",
    recorded_at: at,
  });
  assert.equal(books(data).attention.length, 0);
  assert.equal(books(data).totals.Net, 20000);
});
