const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require(process.argv[2] || "@electric-sql/pglite");

async function main() {
  const db = new PGlite();
  const admin = "00000000-0000-4000-8000-000000000001";
  const pupil = "00000000-0000-4000-8000-000000000002";
  const invoice = "00000000-0000-4000-8000-000000000003";
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create type public.payment_status_enum as enum ('draft','issued','overdue','partially_paid','paid','cancelled');
      create table public.users(id uuid primary key, role text);
      create table public.payment_invoices(id uuid primary key, total_amount numeric(10,2), amount_paid numeric(10,2),
        status public.payment_status_enum, due_date date, updated_at timestamptz);
      insert into users values ('${admin}', 'admin'), ('${pupil}', 'student');
      insert into payment_invoices values ('${invoice}', 10000, 2000, 'partially_paid', null, now());
      grant select on users to service_role;
      grant select, update on payment_invoices to service_role;
    `);
    const sql = fs.readFileSync(path.join(__dirname, "../supabase/migrations/20261214193231_student_fee_adjustments.sql"), "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const apply = (previous, amount, kind = "discount", reason = "Approved hardship support", actor = admin) => db.query(
      "select public.approve_student_fee_adjustment($1,$2,$3,$4,$5,$6)", [invoice, previous, amount, kind, reason, actor]);
    await db.exec("set role service_role");
    await apply(0, 3000);
    let bill = (await db.query("select * from payment_invoices")).rows[0];
    assert.equal(Number(bill.total_amount), 7000);
    assert.equal(Number(bill.amount_paid), 2000);
    assert.equal(bill.status, "partially_paid");
    await assert.rejects(apply(0, 1000)); // stale administrator
    await assert.rejects(apply(3000, 8000.01)); // cannot reduce below money paid
    await assert.rejects(apply(3000, -1));
    await assert.rejects(apply(3000, 1.001));
    await assert.rejects(apply(3000, 100, "invalid"));
    await assert.rejects(apply(3000, 100, "discount", " "));
    await assert.rejects(apply(3000, 100, "discount", "Valid reason", pupil));
    assert.equal((await db.query("select * from student_fee_adjustments")).rows.length, 1);
    await apply(3000, 8000, "scholarship");
    bill = (await db.query("select * from payment_invoices")).rows[0];
    assert.equal(Number(bill.total_amount), 2000);
    assert.equal(bill.status, "paid");
    await apply(8000, 0);
    assert.equal(Number((await db.query("select * from payment_invoices")).rows[0].total_amount), 10000);
    await db.exec("reset role; update payment_invoices set amount_paid=0; set role service_role");
    await apply(0, 10000, "scholarship");
    assert.equal((await db.query("select * from payment_invoices")).rows[0].status, "paid");
    await db.exec("reset role; set role authenticated");
    await assert.rejects(apply(10000, 0));
    await assert.rejects(db.query("select * from student_fee_adjustments"));
    await assert.rejects(db.query("update payment_invoices set discount_amount=0"));
    console.log("Student fee SQL passed: atomic history, stale approval, amount limits, full scholarship, removal, role permissions and repeat migration.");
  } finally { await db.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
