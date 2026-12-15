const assert = require("node:assert/strict");
const { PGlite } = require(process.argv[2] || "@electric-sql/pglite");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
async function run() {
  const db = new PGlite();
  const student = randomUUID(),
    admin = randomUUID(),
    bill = randomUUID(),
    one = randomUUID(),
    two = randomUUID(),
    extra = randomUUID();
  await db.exec(`
create role anon;create role authenticated;create role service_role bypassrls;
create type payment_status_enum as enum('draft','issued','paid','partially_paid','overdue','cancelled');
create table users(id uuid primary key,role text,is_restricted_admin boolean);
insert into users values('${admin}','admin',false),('${student}','student',false);
create table students(id uuid,name text,admission_no text);
insert into students values('${student}','Test Student','A1');
create table classes(id int,name text); insert into classes values(1,'Class 1');
create table academic_sessions(id int,name text);insert into academic_sessions values(1,'2025/2026');
create table fee_structures(id int,term text,class_id int,academic_session_id int);insert into fee_structures values(1,'term1',1,1);
create table payment_invoices(id uuid primary key,student_id uuid,invoice_number text,issued_at timestamptz,status payment_status_enum,total_amount numeric,amount_paid numeric,discount_amount numeric,fee_structure_id int,due_date date,updated_at timestamptz);
insert into payment_invoices values('${bill}','${student}','INV',now(),'partially_paid',200,100,0,1,null,now());
create table payment_transactions(id uuid primary key,invoice_id uuid,amount numeric,paid_at timestamptz,gateway text,status text,payment_reference text unique,receipt_number text unique,verified_by uuid,gateway_response jsonb);
create table audit_logs(created_at timestamptz default now(),metadata jsonb,summary text,actor_user_id uuid,action text,actor_role text,entity_type text,entity_id text);
create table fee_payment_resolutions(transaction_id uuid primary key,amount numeric,recorded_by uuid,kind text default 'refund',note text default 'fixture',recorded_at timestamptz default now());
create table school_fee_checkouts(reference text);
create table student_fee_adjustments(id uuid);
grant select,insert,update on all tables in schema public to service_role;
create function sync_invoice_payment_status() returns trigger language plpgsql as $$begin return new;end$$;
create trigger trg_sync_invoice_payment_status after insert or update of status,amount or delete on payment_transactions for each row execute function sync_invoice_payment_status();
`);
  const pay = (id, amount, gateway = "paystack", owner = student) =>
    db.query(
      "insert into payment_transactions values($1,$2,$3,clock_timestamp(),$4,'success',$5,$6,null,$7)",
      [
        id,
        bill,
        amount,
        gateway,
        "GMF-" + id,
        "REC-" + id,
        JSON.stringify({
          fee_payment: {
            student_id: owner,
            invoice_id: bill,
            reference: "GMF-" + id,
            amount,
          },
        }),
      ],
    );
  await pay(one, 100);
  await db.query("insert into fee_payment_resolutions values($1,50,$2)", [
    one,
    admin,
  ]);
  const migration = fs.readFileSync(
    "supabase/migrations/20261215210501_fee_accounting.sql",
    "utf8",
  );
  await assert.rejects(db.exec(migration), /Reconcile historical/);
  await db.exec("rollback");
  const digest = (
    await db.query(
      "select encode(sha256(convert_to(jsonb_build_array(r.transaction_id,r.kind,r.amount,r.note,r.recorded_by,extract(epoch from r.recorded_at),t.payment_reference,t.receipt_number,t.amount)::text,'UTF8')),'hex') as digest from fee_payment_resolutions r join payment_transactions t on t.id=r.transaction_id",
    )
  ).rows[0].digest;
  await assert.rejects(
    db.exec(
      migration.replace(
        "begin;",
        "begin; set local gracemark.confirmed_test_digest='invalid';",
      ),
    ),
    /no longer matches/,
  );
  await db.exec("rollback");
  await db.exec(
    migration.replace(
      "begin;",
      "begin; set local gracemark.confirmed_test_digest='" + digest + "';",
    ),
  );
  assert.equal(
    (await db.query("select * from fee_payment_resolutions")).rows.length,
    1,
  );
  assert.equal(
    (await db.query("select * from duplicate_fee_payments")).rows.length,
    0,
  );
  await db.exec("set role service_role");
  const snapshot = async () =>
    (await db.query("select fee_books() as data")).rows[0].data;
  const refund = (
    ref,
    status,
    amount,
    expected = 50,
    id = extra,
    actor = admin,
  ) =>
    db.query(
      "select record_fee_refund($1,$2,'manual',$3,$4,'Test refund',$5,$6)",
      [id, ref, status, amount, actor, expected],
    );
  assert.equal((await snapshot()).legacy.length, 0);
  assert.equal((await snapshot()).verification[0].Type, "Test correction");
  await refund("test-available", "failed", 100, 100, one);
  await pay(two, 100, "manual");
  await assert.rejects(pay(two, 100));
  await assert.rejects(pay(randomUUID(), 100, "manual"));
  await assert.rejects(pay(randomUUID(), 50, "paystack", admin));
  await pay(extra, 50);
  assert.deepEqual(
    (await snapshot()).payments.map((t) => t.excess),
    [0, 0, 50],
  );
  await assert.rejects(refund("bad", "completed", 51));
  await assert.rejects(refund("bad", "completed", 10, 50, extra, student));
  await refund("first", "pending", 20);
  await assert.rejects(refund("second", "completed", 20));
  await assert.rejects(
    db.query("insert into fee_payment_resolutions values($1,50,$2)", [
      extra,
      admin,
    ]),
  );
  await refund("first", "failed", 20);
  await refund("second", "completed", 20);
  await assert.rejects(refund("second", "completed", 20, 30));
  await assert.rejects(refund("third", "completed", 30, 50));
  await refund("third", "pending", 30, 30);
  await refund("third", "completed", 30, 30);
  const data = await snapshot();
  assert.equal(data.bills[0].amount_paid, 200);
  assert.equal(
    data.payments.reduce((s, t) => s + t.amount, 0),
    250,
  );
  assert.equal(
    data.refunds
      .filter((r) => r.status === "completed")
      .reduce((s, r) => s + r.amount, 0),
    50,
  );
  assert.deepEqual(
    data.payments.map((p) => p.receipt_number),
    [one, two, extra].map((id) => "REC-" + id),
  );
  await refund("allocated", "completed", 25, 100, two);
  assert.equal((await snapshot()).bills[0].amount_paid, 175);
  await pay(randomUUID(), 25);
  assert.equal((await snapshot()).bills[0].amount_paid, 200);
  const credit = randomUUID();
  await pay(credit, 15);
  await db.query("insert into fee_payment_resolutions values($1,15,$2)", [
    credit,
    admin,
  ]);
  await assert.rejects(refund("after-credit", "completed", 15, 15, credit));
  await db.exec("set role authenticated");
  await assert.rejects(snapshot());
  await assert.rejects(refund("another", "completed", 10, 100, one));
  await assert.rejects(db.query("select * from fee_refund_events"));
  await db.close();
  console.log("Fee accounting SQL passed");
}
run().catch((e) => {
  console.error(e.message, e.where, e.detail);
  process.exitCode = 1;
});
