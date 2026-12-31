import * as deviceTrust from "./otp";
import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import * as db from "./supabase/server";
import * as financeService from "./financeServer";
import { PATCH as setSchoolDays } from "../app/api/admin/term-setup/route";
import { POST as save } from "../app/api/results/save/route";
import { GET as attendance, POST as register } from "../app/api/teacher/attendance/route";
import { POST as publish } from "../app/api/admin/results/publish/route";
import { POST as promote } from "../app/api/admin/promotions/execute/route";
import { GET as finance } from "../app/api/student/finance/route";
import { POST as collect } from "../app/api/admin/finance/manual-payment/route";
import { GET as report } from "../app/api/student/report/route";
import { GET as printClass } from "../app/api/admin/reports/bulk/route";
import { POST as feedback } from "../app/api/feedback/route";
import { GET as optouts } from "../app/api/results/optouts/route";
import { emptyRawScores } from "./gradingEngine";

function request(path: string, body?: unknown, signedIn = true) {
  return new NextRequest("http://localhost" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: signedIn ? { authorization: "Bearer fixture" } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// In-memory fixtures implement only the filters exercised by these handlers.
// Every recorded write is test-local; unexpected data access fails the test.
function fixture(t: import("node:test").TestContext, role: string) {
  t.mock.method(deviceTrust, "trustsDevice", () => true);
  const tables: Record<string, Record<string, any>[]> = {
    users: [{ id: "profile", auth_id: "viewer", role }], system_settings: [],
    students: [{ id: "pupil", user_id: "viewer", class_id: "A", portal_access_status: "open" }],
    app_settings: [{ current_term: "term1", current_session: "now" }],
    classes: [{ id: "A", name: "JSS 1" }], class_teacher_assignments: [],
    academic_sessions: [{ id: "now-id", name: "now", is_current: true }, { id: "old-id", name: "old" }],
    subject_teacher_assignments: [{ id: "assignment", teacher_user_id: "profile", class_id: "A",
      subject_id: "maths", academic_session_id: "now-id", status: "active" }],
    scratch_card_history: [], scratch_cards: [], scratch_card_purchases: [], audit_logs: [], payment_invoices: [],
    results: [], academic_terms: [], student_subject_optouts: [], payment_transactions: [], school_fee_checkouts: [], fee_structures: [],
    portal_access_settings: [],
    attendance_records: [], attendance_summaries: [],
    student_enrollments: [{ id: "enr", student_id: "pupil", class_id: "A", academic_session_id: "old-id",
      academic_sessions: { name: "old" }, classes: { name: "JSS 1" } }],
    result_snapshots: [{ enrollment_id: "enr", term: "term1", report_type: "PR1", snapshot_data: { frozen: true } }],
  };
  const writes: { table: string; value: any }[] = [];
  const service = { auth: { getUser: async (token: string) => ({
    data: { user: token === "fixture" ? { id: "viewer", email: "student@example.test", user_metadata: { role: "admin" } } : null },
  }) },
    async rpc(name: string, args: { p_records: unknown[] }) {
      if (name === "record_fee_refund") {
        writes.push({ table: name, value: args });
        return { error: null };
      }
      if (name === "set_current_school_days") {
        writes.push({ table: "school_days", value: args });
        return { error: null };
      }
      if (name === "save_attendance_day" || name === "save_manual_attendance") {
        writes.push({ table: name, value: JSON.parse(JSON.stringify(args)) });
        return { error: null };
      }
      assert.equal(name, "save_score_edits");
      writes.push({ table: "results", value: args.p_records });
      return { error: null };
    }, from(table: string) {
    assert.ok(table in tables, "Unexpected database access to " + table);
    let rows = tables[table];
    let patch: Record<string, unknown> | undefined;
    let error: { code: string } | null = null;
    const q = {
      select() { return q; }, order() { return q; }, limit(n: number) { rows = rows.slice(0, n); return q; },
      range(start: number, end: number) { rows = rows.slice(start, end + 1); return q; },
      eq(k: string, v: unknown) { rows = rows.filter(r => r[k] === v); return q; },
      in(k: string, vs: unknown[]) { rows = rows.filter(r => vs.includes(r[k])); return q; },
      lt(k: string, v: string) { rows = rows.filter(r => typeof r[k] === "string" && r[k] < v); return q; },
      is(k: string, v: null) { rows = rows.filter(r => (r[k] ?? null) === v); return q; },
      maybeSingle: async () => {
        if (patch && !error) rows.forEach(row => Object.assign(row, patch));
        return { data: rows[0] ?? null, error };
      },
      single: async () => ({ data: rows[0], error: error ?? (rows.length === 1 ? null : "Expected one row") }),
      upsert: async (value: any) => { writes.push({ table, value }); return { error: null }; },
      insert(value: any) {
        if (table === "payment_transactions") {
          const parts = Array.isArray(value) ? value : [value];
          if (parts.some(p => tables[table].some(row => row.payment_reference === p.payment_reference))) {
            error = { code: "23505" };
            return q;
          }
          for (const part of parts) {
            const invoice = tables.payment_invoices.find(i => i.id === part.invoice_id);
            assert.ok(invoice);
            const entry = { id: "payment-" + tables[table].length, ...part };
            tables[table].push(entry);
            invoice.payment_transactions.push(entry);
            if (part.status === "success") invoice.amount_paid += part.amount;
          }
          return q;
        }
        if (value.payment_reference && tables[table].some(row => row.payment_reference === value.payment_reference)) {
          error = { code: "23505" };
        } else {
          const row = { id: table + "-" + tables[table].length, ...value };
          if (table === "payment_invoices") {
            const fee = tables.fee_structures.find(f => f.id === row.fee_structure_id);
            row.fee_structures = { term: fee?.term, academic_sessions: tables.academic_sessions.find(s => s.id === fee?.academic_session_id) };
            row.amount_paid = 0;
            row.status = "issued";
            row.payment_transactions = [];
          }
          tables[table].push(row);
          rows = [row];
        }
        return q;
      },
      update(value: Record<string, unknown>) { patch = value; return q; },
      throwOnError() {
        if (error) throw error;
        if (patch) rows.forEach(row => Object.assign(row, patch));
        return Promise.resolve({ data: rows, error: null });
      },
      then(resolve: (v: unknown) => unknown) {
        if (patch && !error) rows.forEach(row => Object.assign(row, patch));
        return Promise.resolve({ data: rows, error }).then(resolve);
      },
    };
    return q;
  } };
  t.mock.method(db, "getServiceClient", () => service);
  return { tables, writes };
}

const score = { student_id: "pupil", class_id: "A", subject_id: "maths", session: "now", term: "term1",
  score_breakdown: { ...emptyRawScores(), exam: "0" }, grade: "A", exam: 70 };

test("an anonymous request and a student cannot publish, promote, collect cash or print a class", async t => {
  fixture(t, "student");
  for (const handler of [publish, promote, collect, printClass]) {
    assert.equal((await handler(request("/", undefined, false))).status, 401);
    assert.equal((await handler(request("/"))).status, 403);
  }
});

test("teachers cannot open another class register, edit its attendance or read its opt-outs", async t => {
  fixture(t, "teacher");
  assert.equal((await attendance(request("/?class_id=B&session=now"))).status, 403);
  assert.equal((await register(request("/", { action: "save_daily", records: [{ ...score, class_id: "B" }] }))).status, 403);
  assert.equal((await optouts(request("/?class_id=B&subject_id=maths&session=now"))).status, 403);
});

test("attendance keeps unrecorded dates blank and uses weekday marks over stale totals", async t => {
  const { tables, writes } = fixture(t, "admin");
  const daily = { enrollment_id: "enr", term: "term1" };
  tables.attendance_records.push(
    { ...daily, date: "2026-12-04", am_present: false, pm_present: false },
    { ...daily, date: "2026-12-05", am_present: true, pm_present: true },
    { ...daily, date: "2026-12-07", am_present: true, pm_present: true },
    { ...daily, date: "2026-12-08", am_present: null, pm_present: true },
  );
  tables.attendance_summaries.push({ ...daily, times_present: 0, times_opened: 120 });
  const readDay = async (date: string) => {
    const response = await attendance(request("/?class_id=A&session=old&term=term1&date=" + date));
    assert.equal(response.status, 200);
    return (await response.json()).students[0];
  };
  const resetDay = await readDay("2026-12-04");
  assert.equal(resetDay.hasSavedDay, true);
  assert.equal(resetDay.dailyMarkedCount, 5);
  assert.deepEqual([resetDay.am, resetDay.pm, resetDay.timesPresent], [false, false, 3]);
  const otherDay = await readDay("2026-12-07");
  assert.deepEqual([otherDay.am, otherDay.pm, otherDay.timesPresent], [true, true, 3]);
  const partialDay = await readDay("2026-12-08");
  assert.deepEqual([partialDay.hasSavedDay, partialDay.am, partialDay.pm], [true, null, true]);
  const unrecorded = await readDay("2026-12-09");
  assert.deepEqual([unrecorded.hasSavedDay, unrecorded.am, unrecorded.pm], [false, null, null]);

  const base = { student_id: "pupil", class_id: "A", session: "old", term: "term1" };
  const send = (records: unknown[]) => register(request("/", { action: "save_daily", records }));
  const expected = { ...base, date: "2026-12-04", am_present: null, expected_am: false };
  for (const invalid of [
    [{ ...expected, date: "2026-12-05" }],
    [{ ...expected, expected_am: "false" }],
    [{ ...expected, am_present: "false" }],
    [{ ...expected, expected_pm: null }],
    [expected, expected],
    [expected, { ...expected, student_id: "unknown", date: "2026-12-08" }],
  ]) {
    assert.equal((await send(invalid)).status, 400);
  }
  assert.equal((await send([{ ...base, date: "2026-12-04", am_present: true, pm_present: false }])).status, 409);
  assert.equal((await register(request("/", {
    action: "save_summary", records: [{ ...base, times_opened: 120, times_present: 60 }],
  }))).status, 409);
  assert.equal(writes.length, 0);
  assert.equal((await send([expected])).status, 200);
  assert.deepEqual(writes[0], {
    table: "save_attendance_day",
    value: {
      p_term: "term1", p_session_id: "old-id", p_class_id: "A", p_teacher: false,
      p_date: "2026-12-04", p_recorded_by: "profile",
      p_records: [{ enrollment_id: "enr", am_present: null, expected_am: false }],
    },
  });
  const summaryResponse = await register(request("/", {
    action: "save_summary", records: [{
      ...base, times_opened: 0, times_present: 0, expected_opened: null, expected_present: null,
    }],
  }));
  assert.equal(summaryResponse.status, 200);
  assert.deepEqual(writes[1].value.p_records, [
    { enrollment_id: "enr", times_opened: 0, times_present: 0, expected_opened: null, expected_present: null },
  ]);
});

const newVersion = "00000000-0000-4000-8000-000000000001";
const oldVersion = "00000000-0000-4000-8000-000000000002";
const edit = { student_id: "pupil", expected: null as string | null, next: newVersion,
  changes: [{ field: "exam", index: 0, value: "0" }], clear: false };
const sheet = { class_id: "A", subject_id: "maths", session: "now", term: "term1" };
const payload = { protocol: 2, sheet, edits: [edit], submit: false };

test("score patches enforce the assignment and roster, preserve zero and reject old clients", async t => {
  const { writes } = fixture(t, "teacher");
  assert.equal((await save(request("/", { records: [score] }))).status, 409);
  for (const override of [{ class_id: "B" }, { session: "old" }]) {
    assert.equal((await save(request("/", { ...payload, sheet: { ...sheet, ...override } }))).status, 403);
  }
  assert.equal((await save(request("/", { ...payload, edits: [{ ...edit, student_id: "another" }] }))).status, 403);
  assert.equal(writes.length, 0);
  assert.equal((await save(request("/", payload))).status, 200);
  assert.equal(writes[0].value[0].exam, 0);
  assert.equal(writes[0].value[0].grade, "F");
});

test("a stale patch is rejected and a current patch preserves other assessments", async t => {
  const { tables, writes } = fixture(t, "teacher");
  const raw = emptyRawScores();
  raw.cw[7] = 8;
  tables.results.push({ ...score, score_version: oldVersion, score_breakdown: raw });
  assert.equal((await save(request("/", payload))).status, 409);
  assert.equal(writes.length, 0);
  assert.equal((await save(request("/", { ...payload, edits: [{ ...edit, expected: oldVersion }] }))).status, 200);
  assert.equal(writes[0].value[0].score_breakdown.cw[7], 8);
  assert.equal(writes[0].value[0].score_breakdown.exam, "0");
});

test("clearing a published row and invalid test indices are rejected", async t => {
  const { tables, writes } = fixture(t, "admin");
  tables.results.push({ ...score, score_version: oldVersion, tr_status: "published" });
  const send = (changes: unknown[]) => save(request("/", { ...payload, edits: [{ ...edit, expected: oldVersion, clear: true, changes }] }));
  assert.equal((await send([{ field: "exam", index: 0, value: "" }])).status, 409);
  assert.equal((await send([{ field: "tests", index: 3, value: 2 }])).status, 400);
  assert.equal(writes.length, 0);
});

test("student finance rejects another pupil and report lookup uses the signed-in pupil's enrollment", async t => {
  const { tables } = fixture(t, "student");
  tables.students[0].class_id = "B";
  tables.classes.push({ id: "B", name: "JSS 2" });
  tables.student_enrollments[0].status = "promoted";
  assert.equal((await finance(request("/?student_id=another"))).status, 403);
  const response = await report(request("/?student_id=another&session=old&term=term1"));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.student.id, "pupil");
  assert.equal(data.student.className, "JSS 1");
  assert.equal(data.reports.PR1.frozen, true);
  assert.equal(data.reports.TR, null);
});

test("invalid feedback is rejected before contacting the verification or email provider", async () => {
  assert.equal((await feedback(request("/", { feedback_type: "suggestion", message: "" }))).status, 400);
  assert.equal((await feedback(request("/", null))).status, 400);
});

function schoolFees(t: import("node:test").TestContext) {
  const { tables } = fixture(t, "admin");
  tables.app_settings[0] = { current_session_id: "now-id", current_term: "term2" };
  tables.academic_sessions[0].name = "2026/2027";
  tables.student_enrollments[0] = {
    id: "enr", student_id: "pupil", class_id: "A", academic_session_id: "now-id", status: "active",
  };
  tables.fee_structures.push({ id: "fee2", class_id: "A", academic_session_id: "now-id", term: "term2", total_amount: 60000 });
  tables.payment_invoices.push({
    id: "first", bill_kind: "school_fee", student_id: "pupil", status: "partially_paid", total_amount: 50000, amount_paid: 30000,
    fee_structures: { term: "term1", academic_sessions: { name: "2026/2027" } }, payment_transactions: [],
  });
  // The database billing trigger has already issued the current-term invoice.
  tables.payment_invoices.push({
    id: "second", bill_kind: "school_fee", enrollment_id: "enr", student_id: "pupil", fee_structure_id: "fee2",
    status: "issued", total_amount: 60000, amount_paid: 0, payment_transactions: [],
    fee_structures: { term: "term2", academic_sessions: { name: "2026/2027" } },
  });
  return tables;
}

test("retrying a manual payment returns the original receipt and rejects a changed amount", async t => {
  const tables = schoolFees(t);
  const send = (amount: number) => {
    const req = request("/", { student_id: "pupil", amount, method: "cash" });
    req.headers.set("Idempotency-Key", "00000000-0000-4000-8000-000000000001");
    return collect(req);
  };
  const first = await send(100);
  const retry = await send(100);
  assert.equal(first.status, 200);
  assert.equal(retry.status, 200);
  assert.equal((await first.json()).receipt_number, (await retry.json()).receipt_number);
  assert.equal((await send(200)).status, 409);
  assert.equal(tables.payment_transactions.length, 1);
  assert.equal(tables.payment_transactions[0].invoice_id, "first");
  assert.equal(tables.payment_invoices[0].amount_paid, 30100);
});

test("manual payment settles first-term arrears and only the remainder reduces second term", async t => {
  const tables = schoolFees(t);
  const summary = async () => (await (await finance(request("/?student_id=pupil"))).json()).finance;
  const before = await summary();
  assert.equal(before.balanceBroughtForward, 20000);
  assert.deepEqual(before.previousBalances, [{ term: "First Term", session: "2026/2027", balance: 20000 }]);
  assert.equal(before.outstandingBalance, 80000);
  assert.equal(before.invoice.total_amount, 60000);
  const send = (amount: number) => {
    const req = request("/", { student_id: "pupil", amount, method: "bank_transfer" });
    req.headers.set("Idempotency-Key", "00000000-0000-4000-8000-000000000002");
    return collect(req);
  };
  assert.equal((await send(80001)).status, 409);
  const response = await (await send(25000)).json();
  assert.equal(response.outstanding_balance, 55000);
  assert.equal((await (await send(25000)).json()).receipt_number, response.receipt_number);
  assert.deepEqual(tables.payment_transactions.map(p => p.amount), [20000, 5000]);
  const after = await summary();
  assert.equal(after.balanceBroughtForward, 0);
  assert.equal(after.amountPaid, 5000);
  assert.equal(after.status, "PARTIALLY PAID");
  const history = await (await finance(request("/?student_id=pupil&history=1"))).json();
  assert.equal(history.payments.length, 1);
  assert.equal(history.payments[0].amount, 25000);
  assert.equal(history.payments[0].allocations.length, 2);
  assert.equal(history.payments[0].receipt_number, response.receipt_number);
  assert.equal(history.invoices.length, 2);
  tables.app_settings[0].current_term = "term3";
  const third = await summary();
  assert.equal(third.balanceBroughtForward, 55000);
  assert.equal(third.currentTermAmount, 0);
  assert.equal(third.invoice.term, "Second Term");
  assert.equal(third.outstandingBalance, 55000);
});

test("Paystack callback and webhook use one reference when a payment clears two terms", async t => {
  const tables = schoolFees(t);
  const service = db.getServiceClient()!;
  const before = await financeService.buildStudentFinance(service, "pupil");
  const invoiceId = before!.invoice!.id;
  const txn = { reference: "GMF-SCHOOL-verified", domain: "test", status: "success", currency: "NGN", requested_amount: 8000000, amount: 8000253, fees: 253, metadata: { invoice_id: invoiceId } };
  assert.equal((await financeService.applySchoolFeePayment(service, txn)).ok, false);
  tables.school_fee_checkouts.push({ reference: txn.reference, invoice_id: invoiceId, student_id: "pupil", amount_kobo: txn.requested_amount, mode: "test" });
  for (const mismatch of [{amount: 10000}, {domain: "live"}, {metadata: {invoice_id: "other"}}]) {
    assert.equal((await financeService.applySchoolFeePayment(service, {...txn, ...mismatch})).ok, false);
  }
  const callback = await financeService.applySchoolFeePayment(service, txn, { invoiceId, studentId: "pupil" });
  const webhook = await financeService.applySchoolFeePayment(service, txn);
  assert.ok(callback.ok && webhook.ok);
  assert.equal(callback.receipt_number, webhook.receipt_number);
  assert.equal(callback.outstanding_balance, 0);
  assert.equal(callback.status, "FULLY PAID");
  assert.deepEqual(tables.payment_invoices.map(i => i.amount_paid), [50000, 60000]);
  assert.equal(tables.payment_transactions.length, 2);
  tables.app_settings[0].current_term = "term3";
  const third = await financeService.buildStudentFinance(service, "pupil");
  assert.equal(third?.balanceBroughtForward, 0);
  assert.equal(third?.status, "FULLY PAID");
});

test("student fees show the selected class's custom items and deadline alongside arrears", async t => {
  const tables = schoolFees(t);
  const items = [{ name: "Books and materials", amount: 18000 }, { name: "Bus service", amount: 42000 }];
  tables.fee_structures[0].fee_items = items;
  tables.fee_structures[0].due_date = "2027-01-15";
  tables.payment_invoices[1].due_date = "2027-01-15";
  tables.fee_structures.push({
    id: "other-fee", class_id: "B", academic_session_id: "now-id", term: "term2",
    total_amount: 99999, fee_items: [{ name: "Different class fee", amount: 99999 }],
  });
  const service = db.getServiceClient()!;
  const before = await financeService.buildStudentFinance(service, "pupil");
  assert.deepEqual(before?.feeStructure?.fee_items, items);
  assert.equal(before?.feeStructure?.due_date, "2027-01-15");
  assert.equal(before?.currentTermAmount, 60000);
  assert.equal(before?.balanceBroughtForward, 20000);
  const invoice = tables.payment_invoices.find(i => i.id === before?.invoice?.id)!;
  invoice.amount_paid = 10000;
  tables.fee_structures[0].fee_items = [{ name: "Books and materials", amount: 18000 }];
  tables.fee_structures[0].total_amount = 18000;
  tables.fee_structures[0].due_date = "2027-01-30";
  // Simulate the database schedule-update trigger, not a write during GET.
  invoice.total_amount = 18000;
  invoice.due_date = "2027-01-30";
  invoice.status = "partially_paid";
  const after = await financeService.buildStudentFinance(service, "pupil");
  assert.equal(after?.invoice?.due_date, "2027-01-30");
  assert.equal(after?.currentTermAmount, 18000);
  assert.equal(after?.amountPaid, 10000);
  assert.equal(after?.outstandingBalance, 28000);
});

test("approved fee reductions survive invoice refreshes and class fee edits", async t => {
  const tables = schoolFees(t);
  const service = db.getServiceClient()!;
  const before = await financeService.buildStudentFinance(service, "pupil");
  const invoice = tables.payment_invoices.find(i => i.id === before?.invoice?.id)!;
  invoice.discount_amount = 10000;
  invoice.discount_kind = "scholarship";
  invoice.total_amount = 50000;
  assert.equal((await financeService.buildStudentFinance(service, "pupil"))?.currentTermAmount, 50000);
  tables.fee_structures[0].total_amount = 65000;
  invoice.total_amount = 55000;
  assert.equal((await financeService.buildStudentFinance(service, "pupil"))?.currentTermAmount, 55000);
  invoice.discount_amount = 65000;
  invoice.total_amount = 0;
  invoice.status = "paid";
  tables.payment_invoices[0].amount_paid = 50000;
  const sponsored = await financeService.buildStudentFinance(service, "pupil");
  assert.equal(sponsored?.outstandingBalance, 0);
  assert.equal(sponsored?.statusCode, "paid");
});

test("reading student finance does not issue missing invoices", async t => {
  const tables = schoolFees(t);
  tables.payment_invoices.pop();
  const service = db.getServiceClient()!;
  const before = JSON.stringify(tables.payment_invoices);
  await financeService.buildStudentFinance(service, "pupil");
  assert.equal(JSON.stringify(tables.payment_invoices), before);
});

test("fee adjustment approval rejects students", async t => {
  const { POST: approve } = await import("../app/api/admin/finance/adjustments/route");
  fixture(t, "student");
  assert.equal((await approve(request("/", {}))).status, 403);
});

test("a view-only administrator cannot publish, promote or record payments", async t => {
  const { tables, writes } = fixture(t, "admin");
  tables.users[0].is_restricted_admin = true;
  const { POST: approve } = await import("../app/api/admin/finance/adjustments/route");
  for (const handler of [publish, promote, collect, approve]) assert.equal((await handler(request("/", {}))).status, 403);
  assert.deepEqual(writes, []);
});

test("profile sync returns only the authenticated account's provisioned profile", async t => {
  const { POST: sync } = await import("../app/api/auth/sync-profile/route");
  const { tables, writes } = fixture(t, "student");
  assert.equal((await sync(request("/", {}, false))).status, 401);
  const expired = request("/", {});
  expired.headers.set("authorization", "Bearer expired-fixture");
  assert.equal((await sync(expired)).status, 401);
  const response = await sync(request("/", { authId: "other" }));
  const { profile } = await response.json();
  assert.equal(profile.auth_id, "viewer");
  assert.equal(profile.role, "student");
  tables.users = [];
  assert.equal((await sync(request("/", {}))).status, 403);
  assert.deepEqual(writes, []);
});

test("a restricted admin can read the permitted leaderboard but cannot read finance records", async t => {
  const { requireApiActor } = await import("./apiAuth");
  const { tables } = fixture(t, "admin");
  tables.users[0].is_restricted_admin = true;
  assert.ok("actor" in await requireApiActor(request("/api/admin/leaderboard"), ["admin"]));
  const denied = await requireApiActor(request("/api/admin/finance/payments"), ["admin"]);
  assert.ok("response" in denied);
  assert.equal(denied.response.status, 403);
});
test("checkout uses the order price and reference and returns the test checkout URL", async t => {
  const { POST: start } = await import("../app/api/student/scratch-card/start/route");
  const { tables } = fixture(t, "student");
  tables.result_snapshots[0].report_type = "TR";
  tables.scratch_cards = [];
  tables.scratch_card_purchases = [];
  const settings = await import("./systemSettings");
  settings.clearSettingsCache();
  tables.system_settings.push({ key: "scratch_card", value: { price: 1000, onlineEnabled: true } });
  const oldKey = process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY;
  process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY = "sk_test_fixture";
  t.after(() => {
    if (oldKey === undefined) delete process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY;
    else process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY = oldKey;
    settings.clearSettingsCache();
  });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.paystack.co/transaction/initialize");
    const body = JSON.parse(String(init.body));
    assert.equal(body.amount, 100000);
    assert.equal(body.currency, "NGN");
    assert.equal(body.reference, tables.scratch_card_purchases[0].reference);
    return Response.json({status: true, data: {authorization_url: "https://checkout.paystack.com/fixture"}});
  });
  const response = await start(request("/", {session: "old", term: "term1", amount: 1}));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).authorizationUrl, "https://checkout.paystack.com/fixture");
  assert.equal(tables.scratch_cards.length, 0);
});

test("a restored card opens the published report repeatedly for its assigned term", async t => {
  const { POST: view } = await import("../app/api/student/scratch-card/view/route");
  const { tables } = fixture(t, "student");
  tables.result_snapshots[0].report_type = "TR";
  tables.scratch_cards = [{ id: "card", student_id: "pupil", academic_session_id: "old-id", term_code: "term1",
    status: "exhausted", views_used: 5, views_allowed: 5 }];
  tables.scratch_card_views = [];
  tables.audit_logs = [];
  for (let i = 0; i < 7; i++) {
    const response = await view(request("/", {session: "old", term: "term1"}));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).charged, false);
  }
  assert.equal(tables.scratch_cards[0].views_used, 5);
  tables.scratch_cards[0].status = "revoked";
  tables.scratch_cards.push({ ...tables.scratch_cards[0], id: "older", status: "exhausted" });
  assert.equal((await view(request("/", {session: "old", term: "term1"}))).status, 402);
});

test("a report saved in tab memory requires the same currently active card", async () => {
  const { getOpenedTr, openedTrKey, rememberOpenedTr, clearOpenedTr } = await import("./openedTrCache");
  const key = openedTrKey("pupil", "old", "term1");
  const card = { id: "card", serial: "fixture", status: "active", viewsAllowed: 5, viewsUsed: 5, viewsLeft: 0 };
  rememberOpenedTr(key, { report: { published: true }, card });
  assert.ok(getOpenedTr(key, card));
  assert.equal(getOpenedTr(key, null), null);
  assert.equal(getOpenedTr(key, { ...card, status: "revoked" }), null);
  assert.equal(getOpenedTr(key, { ...card, id: "replacement" }), null);
  clearOpenedTr();
});

test("returning to a term after checkout recovers the paid order even without a callback", async t => {
  const { POST: verify } = await import("../app/api/student/scratch-card/verify/route");
  const { POST: start } = await import("../app/api/student/scratch-card/start/route");
  const settings = await import("./systemSettings");
  const { tables } = fixture(t, "student");
  const reference = "GMC-paid";
  const order = { reference, amount: 1000, student_id: "pupil", academic_session_id: "old-id",
    term_code: "term1", status: "pending", created_at: new Date().toISOString() };
  tables.scratch_card_purchases = [
    { ...order, reference: "GMC-other-term", term_code: "term2" },
    { ...order, reference: "GMC-other-student", student_id: "other" }, order,
  ];
  tables.result_snapshots[0].report_type = "TR";
  tables.scratch_cards = [];
  tables.audit_logs = [];
  tables.system_settings.push({ key: "scratch_card", value: { price: 1000, onlineEnabled: true } });
  settings.clearSettingsCache();
  const oldKey = process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY;
  process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY = "sk_test_fixture";
  t.after(() => {
    if (oldKey === undefined) delete process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY;
    else process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY = oldKey;
    settings.clearSettingsCache();
  });
  let paid = false;
  const gateway = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "https://api.paystack.co/transaction/verify/" + reference);
    return Response.json({ status: true, data: { reference, currency: "NGN", amount: 100000, status: paid ? "success" : "pending" } });
  });
  const unpaid = await report(request("/api/student/report?session=old&term=term1"));
  const unpaidInfo = (await unpaid.json()).tr;
  assert.equal(unpaidInfo.pendingReference, undefined);
  assert.equal(unpaidInfo.card, null);
  const retry = await start(request("/api/student/scratch-card/start", { session: "old", term: "term1" }));
  assert.equal(retry.status, 409);
  assert.equal((await retry.json()).pendingReference, reference);
  assert.equal(tables.scratch_card_purchases.length, 3);
  paid = true;
  const result = await report(request("/api/student/report?session=old&term=term1"));
  assert.equal(result.status, 200);
  const paidInfo = (await result.json()).tr;
  assert.equal(paidInfo.card.status, "active");
  assert.equal(paidInfo.pendingReference, undefined);
  assert.equal(gateway.mock.callCount(), 3);
  assert.deepEqual(tables.scratch_card_purchases.map(row => row.status), ["pending", "pending", "success"]);
  assert.equal((await verify(request("/api/student/scratch-card/verify", { reference }))).status, 200);
  assert.equal((await start(request("/api/student/scratch-card/start", { session: "old", term: "term1" }))).status, 409);
  assert.equal(tables.scratch_cards.length, 1);
  assert.equal(tables.scratch_card_purchases.length, 3);
});

test("canceled scratch-card attempts clear while unresolved attempts still require verification", async t => {
  const { PATCH } = await import("../app/api/admin/scratch-cards/route");
  const cards = await import("./scratchCards");
  const { tables } = fixture(t, "student");
  const order = { amount: 1000, student_id: "pupil", academic_session_id: "old-id", term_code: "term1",
    status: "pending", card_id: null, created_at: new Date().toISOString() };
  const legacy = { ...order, id: "order-legacy", reference: "GMC-legacy" };
  const canceled = { ...order, id: "order-canceled", reference: "GMC-canceled" };
  tables.scratch_card_purchases.push(canceled, legacy);
  tables.result_snapshots[0].report_type = "TR";
  const oldKey = process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY;
  process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY = "sk_test_fixture";
  t.after(() => {
    if (oldKey === undefined) delete process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY;
    else process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY = oldKey;
  });
  let legacyStatus: string | null = "ongoing";
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const reference = url.split("/").at(-1);
    const status = reference === canceled.reference ? " Abandoned " : legacyStatus;
    return status
      ? Response.json({ status: true, data: { reference, currency: "NGN", amount: 100000, status } })
      : Response.json({ status: false, message: "Transaction reference not found" }, { status: 404 });
  });
  const getReport = () => report(request("/api/student/report?session=old&term=term1"));
  const close = (confirmedUnpaid: boolean) => PATCH(new NextRequest("http://localhost/api/admin/scratch-cards", {
    method: "PATCH", headers: { authorization: "Bearer fixture" },
    body: JSON.stringify({ action: "close_unpaid", reference: legacy.reference, confirmedUnpaid }),
  }));

  assert.equal((await (await getReport()).json()).tr.pendingReference, undefined);
  assert.equal(legacy.status, "pending");
  assert.equal(canceled.status, "failed");
  assert.equal((await close(true)).status, 403);
  tables.users[0].role = "admin";
  t.mock.method(cards, "isCardIssuer", () => true);
  assert.equal((await close(false)).status, 400);
  assert.equal((await close(true)).status, 409);
  assert.equal(legacy.status, "pending");
  legacyStatus = null;
  assert.equal((await close(true)).status, 200);
  assert.equal(legacy.status, "failed");
  assert.equal((await close(true)).status, 200);
  assert.equal(tables.audit_logs.length, 1);

  tables.users[0].role = "student";
  const cleared = await (await getReport()).json();
  assert.equal(cleared.tr.pendingReference, undefined);
  assert.equal(cleared.tr.card, null);
});

test("checkout retries recover stale missing references without clearing active or new attempts", async t => {
  const { POST: start } = await import("../app/api/student/scratch-card/start/route");
  const { POST: verify } = await import("../app/api/student/scratch-card/verify/route");
  const { clearSettingsCache } = await import("./systemSettings");
  const { tables } = fixture(t, "student");
  const reference = "GMC-retry";
  const order = {
    id: "purchase-old", reference, amount: 1000, student_id: "pupil", academic_session_id: "old-id",
    term_code: "term1", status: "pending", card_id: null, refunded_amount: 0,
    academic_sessions: { name: "old" }, created_at: new Date(Date.now() - 3_600_000).toISOString(),
  };
  tables.scratch_card_purchases.push(order);
  tables.result_snapshots[0].report_type = "TR";
  tables.system_settings.push({ key: "scratch_card", value: { price: 1000, onlineEnabled: true } });
  clearSettingsCache();
  const oldKey = process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY;
  process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY = "sk_test_fixture";
  t.after(() => {
    if (oldKey === undefined) delete process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY;
    else process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY = oldKey;
    clearSettingsCache();
  });

  let gatewayStatus = "processing";
  let initializations = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url === "https://api.paystack.co/transaction/initialize") {
      const checkout = JSON.parse(String(init?.body));
      assert.equal(checkout.metadata.cancel_action, "http://localhost/student/result?session=old&term=term1");
      assert.equal(checkout.callback_url, "http://localhost/student/scratch-card-payment");
      initializations++;
      return Response.json({ status: true, data: { authorization_url: "https://checkout.paystack.com/retry-fixture" } });
    }
    assert.equal(url, "https://api.paystack.co/transaction/verify/" + reference);
    if (gatewayStatus === "unavailable") return new Response(null, { status: 503 });
    if (gatewayStatus === "unknown-404") {
      return Response.json({ status: false, message: "Service unavailable" }, { status: 404 });
    }
    if (gatewayStatus === "missing") {
      return Response.json({ status: false, code: "transaction_not_found" }, { status: 400 });
    }
    return Response.json({ status: true, data: { reference, status: gatewayStatus, amount: 100000, currency: "NGN" } });
  });

  const tryCheckout = () => start(request("/api/student/scratch-card/start", { session: "old", term: "term1" }));
  for (const status of ["processing", "unavailable", "unknown-404"]) {
    gatewayStatus = status;
    assert.equal((await tryCheckout()).status, 409);
    assert.equal(order.status, "pending");
  }

  gatewayStatus = "missing";
  const oldCreatedAt = order.created_at;
  order.created_at = new Date().toISOString();
  assert.equal((await tryCheckout()).status, 409);
  assert.equal(order.status, "pending");
  assert.equal(initializations, 0);

  order.created_at = oldCreatedAt;
  const opened = await tryCheckout();
  assert.equal(opened.status, 200);
  assert.notEqual((await opened.json()).reference, reference);
  assert.equal(order.status, "failed");
  assert.equal(initializations, 1);
  const closed = await verify(request("/api/student/scratch-card/verify", { reference }));
  assert.deepEqual(await closed.json(), { ok: true, status: "closed", session: "old", term: "term1" });
  assert.equal(order.refunded_amount, 0);
  assert.equal(tables.scratch_cards.length, 0);

  // A late success for the old reference must still be recorded.
  gatewayStatus = "success";
  assert.equal((await verify(request("/api/student/scratch-card/verify", { reference }))).status, 200);
  assert.equal(order.status, "success");
  assert.equal(tables.scratch_cards.length, 1);
  assert.equal(tables.scratch_cards[0].payment_reference, reference);
});

test("students see their scratch-card receipt but only admins see duplicate payment records", async t => {
  const { POST: verify } = await import("../app/api/student/scratch-card/verify/route");
  const { GET: resolutions } = await import("../app/api/payment-resolutions/route");
  const { tables } = fixture(t, "student");
  const order = { amount: 1000, student_id: "pupil", term_code: "term1", updated_at: "2026-12-10T00:00:00Z" };
  const original = { ...order, reference: "GMC-original", status: "success" };
  const extra = { ...order, reference: "GMC-extra", status: "duplicate" };
  tables.scratch_card_purchases.push(original, extra, { ...original, reference: "GMC-other", student_id: "other" });
  tables.duplicate_card_payments = [{ id: "extra", reference: extra.reference, amount: extra.amount }];
  tables.duplicate_fee_payments = [];

  const history = await (await verify(request("/", {}))).json();
  assert.deepEqual(history.receipts.map((receipt: { reference: string }) => receipt.reference), [original.reference]);
  const receipt = await (await verify(request("/", { reference: original.reference }))).json();
  assert.equal(receipt.receipt.reference, original.reference);
  assert.deepEqual(await (await verify(request("/", { reference: extra.reference }))).json(), { ok: true, status: "received" });
  assert.equal((await resolutions(request("/api/payment-resolutions"))).status, 403);

  tables.users[0].role = "admin";
  const adminResponse = await resolutions(request("/api/payment-resolutions"));
  assert.equal(adminResponse.status, 200);
  const { rows } = await adminResponse.json();
  assert.equal(rows[0].reference, extra.reference);
  assert.equal(rows[0].source, "card");
});

test("student finance history includes confirmed scratch card payments separately from school fee invoices", async t => {
  const { tables } = fixture(t, "student");
  const paidAt = "2026-12-10T07:23:27Z";
  const order = { reference: "GMC-paid", student_id: "pupil", status: "success", amount: "100.00",
    term_code: "term1", updated_at: paidAt, academic_sessions: { name: "2026/2027" } };
  tables.scratch_card_purchases.push(
    order,
    { ...order, reference: "GMC-duplicate", status: "duplicate" },
    { ...order, reference: "GMC-canceled", status: "failed" },
    { ...order, reference: "GMC-pending", status: "pending" },
    { ...order, reference: "GMC-other", student_id: "another-student" },
  );
  tables.payment_invoices.push({ id: "school-fees", student_id: "pupil", total_amount: 5000, amount_paid: 1000,
    payment_transactions: [{ id: "school-payment", amount: 1000, status: "success", paid_at: paidAt }] });
  const response = await finance(request("/api/student/finance?history=1"));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data.scratchCardPayments, [{
    reference: order.reference, session: "2026/2027", term: "First Term", amount: 100, paidAt,
  }]);
  assert.equal(data.invoices.length, 1);
  assert.equal(data.invoices[0].amount_paid, 1000);
  assert.deepEqual(data.payments.map((payment: { id: string }) => payment.id), ["school-payment"]);
});

test("scratch-card refunds preserve access, enforce the amount received and reject stale edits", async t => {
  const { tables } = fixture(t, "admin");
  const { PATCH } = await import("../app/api/admin/scratch-cards/route");
  const cards = await import("./scratchCards");
  const row = { entry_id: "card", card_id: "card", purchase_id: null, received: 1000, refunded: 0 };
  tables.scratch_card_history.push(row);
  tables.scratch_cards.push({ id: "card", refunded_amount: 0, status: "revoked" });
  const record = (previous: number, refunded: number) => PATCH(new NextRequest("http://localhost/api/admin/scratch-cards", {
    method: "PATCH", headers: { authorization: "Bearer fixture" },
    body: JSON.stringify({ action: "record_refund", entryId: "card", previous, refunded })
  }));
  t.mock.method(cards, "isCardIssuer", () => false);
  assert.equal((await record(0, 250)).status, 403);
  t.mock.method(cards, "isCardIssuer", () => true);
  assert.equal((await record(0, 1001)).status, 400);
  assert.equal((await record(0, 250)).status, 200);
  row.refunded = 250;
  assert.equal((await record(0, 250)).status, 200);
  assert.equal((await record(0, 500)).status, 409);
  assert.deepEqual(tables.scratch_cards[0], { id: "card", refunded_amount: 250, status: "revoked" });
  assert.equal(tables.audit_logs.length, 1);
  tables.users[0].is_restricted_admin = true;
  assert.equal((await record(250, 500)).status, 403);
});

test("school days can be edited without advancing the term", async t => {
  const { writes } = fixture(t, "admin");
  const change = (school_days: unknown) => setSchoolDays(new NextRequest("http://localhost/api/admin/term-setup", {
    method: "PATCH", headers: { authorization: "Bearer fixture" },
    body: JSON.stringify({ session: "now", term: "term1", school_days }),
  }));
  for (const bad of [0, 251, 1.5, "92"]) assert.equal((await change(bad)).status, 400);
  assert.equal((await change(92)).status, 200);
  assert.deepEqual(writes, [{ table: "school_days", value: { p_session: "now", p_term: "term1", p_days: 92 } }]);
});


test("finance books reject students and restricted administrator writes", async t => {
  const books = await import("../app/api/admin/finance/books/route");
  const { tables } = fixture(t, "student");
  const path = "/api/admin/finance/books";
  assert.equal((await books.GET(request(path))).status, 403);
  Object.assign(tables.users[0], { role: "admin", is_restricted_admin: true });
  assert.equal((await books.POST(request(path, { action: "refund" }))).status, 403);
});

test("signed school webhook recovers interrupted checkout and races a callback without duplicating receipts", async t => {
  const { createHmac } = await import("node:crypto");
  const { POST: webhook } = await import("../app/api/paystack/webhook/route");
  const features = await import("./features");
  const prior = process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY;
  const enabled = features.PAYMENTS_ENABLED;
  const secret = "sk_test_school_fixture";
  process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY = secret;
  Object.assign(features, { PAYMENTS_ENABLED: true });
  t.after(() => {
    Object.assign(features, { PAYMENTS_ENABLED: enabled });
    if (prior === undefined) delete process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY;
    else process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY = prior;
  });
  const tables = schoolFees(t);
  const service = db.getServiceClient()!;
  const invoice = (await financeService.buildStudentFinance(service, "pupil"))!.invoice!;
  const txn = { reference: "GMF-SCHOOL-closed", domain: "test", status: "success", currency: "NGN", requested_amount: 10000, amount: 10253, fees: 253 };
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), "https://api.paystack.co/transaction/verify/" + txn.reference);
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer " + secret);
    return Response.json({ status: true, data: txn });
  });
  const deliver = () => {
    const body = JSON.stringify({ event: "charge.success", data: { reference: txn.reference } });
    return webhook(new NextRequest("http://localhost/api/paystack/webhook", {method:"POST",body,headers:{"x-paystack-signature":createHmac("sha512",secret).update(body).digest("hex")}}));
  };
  for (const reference of ["GMF-SCHOOL-closed", "GMF-SCHOOL-race"]) {
    txn.reference = reference;
    tables.school_fee_checkouts.push({ reference, invoice_id: invoice.id, student_id: "pupil", amount_kobo: 10000, mode: "test" });
    const [a,b,c] = await Promise.all([deliver(),deliver(),reference.endsWith("race") ? financeService.applySchoolFeePayment(service,txn) : null]);
    assert.equal(a.status,200);
    assert.equal(b.status,200);
    if (c) assert.equal(c.ok,true);
    assert.equal((await deliver()).status,200);
  }
  assert.deepEqual(tables.payment_transactions.map(p=>p.amount),[100,100]);
});

test("admin comparison and refund confirmation use only school Paystack GETs and match principal", async t => {
  const books = await import("../app/api/admin/finance/books/route");
  const { tables, writes } = fixture(t, "admin");
  const path = "/api/admin/finance/books";
  const previous = process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY;
  process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY = "sk_test_school";
  t.after(() => {
    if (previous === undefined) delete process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY;
    else process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY = previous;
  });
  const reference = "GMF-SCHOOL-example";
  tables.payment_transactions.push({id:"tx",gateway:"paystack",payment_reference:reference,status:"success",amount:100});
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(init?.method || "GET","GET");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer sk_test_school");
    if (url.pathname === "/transaction") {
      return Response.json({status:true,meta:{pageCount:1},data:[reference,"GMF-SCHOOL-lost","GMC-CARD-ignored"].map(ref=>({
        reference:ref,amount:10253,requested_amount:10000,currency:"NGN",status:"success",paid_at:"2026-01-05T08:00:00Z"
      }))});
    }
    assert.equal(url.pathname,"/refund/123");
    return Response.json({status:true,data:{id:123,amount:5000,currency:"NGN",status:"processed",transaction:{reference}}});
  });
  const result = await books.GET(request(path+"?scan=1"));
  assert.deepEqual((await result.json()).rows.map((r:{Reference:string})=>r.Reference),["GMF-SCHOOL-lost"]);
  const event = {action:"refund",method:"paystack",id:"tx",amount:5000,expected:10000,reference:"123",status:"pending",reason:"Test"};
  assert.equal((await books.POST(request(path,{...event,amount:5001}))).status,409);
  assert.equal(writes.length,0);
  assert.equal((await books.POST(request(path,event))).status,200);
  assert.deepEqual(writes[0].value,{p_tx:"tx",p_reference:"123",p_method:"paystack",p_status:"completed",p_amount:50,p_expected:100,p_reason:"Test",p_actor:"profile"});
});

test("a confirmed portal-only refund test leaves the payer receipt unchanged", async t => {
  const tables = schoolFees(t);
  const invoice = tables.payment_invoices[0];
  const entry = {
    id: "receipt", amount: 100, status: "success", payment_reference: "GMF-SCHOOL-fixture",
    paid_at: "2026-01-01T00:00:00Z", gateway: "paystack",
    fee_allocations: { excess: 0, legacy_test_confirmed_at: "2026-01-02T00:00:00Z" },
    fee_payment_resolutions: { kind: "refund", amount: 50 },
  };
  invoice.payment_transactions = [entry];
  const read = () => financeService.getStudentHistory(db.getServiceClient()!, "pupil");
  const history = await read();
  assert.equal(history.payments[0].amount, 100);
  assert.equal(history.payments[0].allocations[0].refunded, 0);
  assert.equal(history.payments[0].fee_payment_resolutions, null);
  invoice.payment_transactions = [{ ...entry, fee_allocations: { excess: 50 } }];
  assert.equal((await read()).payments[0].allocations[0].refunded, 50);
});


test("school-fee checkout initializes on the school account, not the public or scratch-card key", async t => {
  const features = await import("./features");
  const enabled = features.PAYMENTS_ENABLED;
  Object.assign(features, { PAYMENTS_ENABLED: true });
  t.after(() => Object.assign(features, { PAYMENTS_ENABLED: enabled }));
  const tables = schoolFees(t);
  tables.users[0].role = "student";
  tables.students[0].guardian_email = "guardian@example.test";
  const checkout = await import("../app/api/student/finance/checkout/route");
  const verify = await import("../app/api/verify-paystack-payment/route");
  const previous = process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY;
  process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY = "sk_test_school";
  t.after(() => { if (previous === undefined) delete process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY; else process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY = previous; });
  let calls = 0;
  let rejectKey = false;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    assert.equal(String(input), "https://api.paystack.co/transaction/initialize");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer sk_test_school");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.amount, 45000);
    assert.equal(body.currency, "NGN");
    assert.equal(body.email, "guardian@example.test");
    assert.deepEqual(body.channels, ["bank_transfer", "bank"]);
    assert.equal(JSON.parse(body.metadata).invoice_id, "second");
    assert.equal(new URL(body.callback_url).searchParams.get("reference"), body.reference);
    if (rejectKey) return Response.json({ status: false, code: "invalid_key" }, { status: 401 });
    return Response.json({ status: true, data: { reference: body.reference, access_code: "example_access", authorization_url: "https://checkout.paystack.com/example_access" } });
  });
  const req = (invoiceId = "second", amount = 450) => request("/api/student/finance/checkout", { invoiceId, amount });
  assert.equal((await checkout.POST(req("wrong"))).status, 409);
  assert.equal(calls, 0);
  const result = await checkout.POST(req());
  assert.equal(result.status, 200);
  const data = await result.json();
  assert.equal(data.accessCode, "example_access");
  assert.equal(data.amountKobo, 45000);
  assert.equal(data.publicKey, undefined);
  assert.equal(tables.school_fee_checkouts[0].reference, data.reference);
  assert.equal(tables.school_fee_checkouts[0].mode, "test");
  assert.equal(tables.school_fee_checkouts[0].student_id, "pupil");
  assert.equal(tables.school_fee_checkouts[0].invoice_id, "second");
  rejectKey = true;
  assert.equal((await checkout.POST(req())).status, 502);
  assert.equal(tables.school_fee_checkouts.length, 1);
  assert.equal((await verify.POST(request("/api/verify-paystack-payment", { reference: "GMF-SCHOOL-other" }))).status, 404);
  assert.equal((await verify.POST(request("/api/verify-paystack-payment", { reference: data.reference, invoice_id: "wrong" }))).status, 404);
  assert.equal(calls, 2);
});
test("an individual payment credits its own bill instead of older school fees", async t => {
  const tables = schoolFees(t);
  tables.payment_invoices.push({
    id: "individual", bill_kind: "individual", enrollment_id: "enr", student_id: "pupil",
    fee_structure_id: "fee2", status: "issued", total_amount: 2500, amount_paid: 0, payment_transactions: [],
    fee_structures: { term: "term2", academic_sessions: { name: "2026/2027" } },
  });
  const result = await financeService.recordFeePayment(db.getServiceClient()!, {
    studentId: "pupil", invoiceId: "individual", reference: "MAN-individual", amount: 1000,
    gateway: "manual", response: { method: "cash" }, verifiedBy: "admin",
  });
  assert.equal(result.ok, true);
  assert.equal(tables.payment_transactions.length, 1);
  assert.equal(tables.payment_transactions[0].invoice_id, "individual");
  assert.equal(tables.payment_transactions[0].amount, 1000);
});
