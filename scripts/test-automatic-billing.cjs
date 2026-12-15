const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require(process.argv[2] || "@electric-sql/pglite");

async function main() {
  const db = new PGlite();
  const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12,"0");
  const session=id(1), old=id(2), a=id(3), b=id(4), fee=id(5), feeB=id(6), past=id(7);
  const enrol=(n,cls=a,status="active",year=session) =>
    db.query("insert into student_enrollments values ($1,$2,$3,$4,$5)",[id(n),id(n+100),year,cls,status]);
  const addFee=(fid,cls,term,year=session) =>
    db.query("insert into fee_structures values ($1,$2,$3,$4,10000,null)",[fid,year,term,cls]);
  const bills=async()=> (await db.query("select * from payment_invoices order by enrollment_id,fee_structure_id")).rows;
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create type payment_status_enum as enum ('draft','issued','partially_paid','paid','overdue','cancelled');
      create table academic_sessions(id uuid primary key,name text,is_current boolean);
      create table app_settings(current_session_id uuid,current_term text);
      create table student_enrollments(id uuid primary key,student_id uuid,academic_session_id uuid,class_id uuid,status text);
      create table fee_structures(id uuid primary key,academic_session_id uuid,term text,class_id uuid,total_amount numeric,due_date date);
      create table payment_invoices(id uuid primary key default gen_random_uuid(), invoice_number text unique,
        enrollment_id uuid,student_id uuid,fee_structure_id uuid,total_amount numeric,amount_paid numeric default 0,
        discount_amount numeric default 0,status payment_status_enum default 'issued',due_date date,updated_at timestamptz,
        unique(enrollment_id,fee_structure_id));
      create table audit_logs(action text,entity_type text,entity_id text,actor_role text,summary text,metadata jsonb);
      insert into academic_sessions values ('${session}','2026/2027',true),('${old}','2025/2026',false);
      insert into app_settings values ('${session}','term2');
    `);
    await enrol(10); await enrol(11); await enrol(12,b); await enrol(13,a,"withdrawn"); await enrol(14,a,"active",old);
    await addFee(fee,a,"term2"); await addFee(past,a,"term1",old);
    const sql=fs.readFileSync(path.join(__dirname,"../supabase/migrations/20261215223000_automatic_student_billing.sql"),"utf8");
    await db.exec(sql);
    assert.deepEqual((await bills()).map(x=>x.enrollment_id),[id(10),id(11)]);
    await db.exec(sql); // idempotent backfill
    assert.equal((await bills()).length,2);
    await addFee(feeB,b,"term2"); // immediately bills class B
    await enrol(15); // late admission automatically billed
    assert.equal((await bills()).length,4);
    await db.query("update student_enrollments set class_id=$1 where id=$2",[b,id(10)]);
    assert.equal((await bills()).length,4); // transfer cannot double-bill
    await db.query("update payment_invoices set amount_paid=2000,discount_amount=1000,total_amount=9000 where enrollment_id=$1",[id(11)]);
    await db.query("update fee_structures set total_amount=12000 where id=$1",[fee]);
    const paid=(await bills()).find(x=>x.enrollment_id===id(11));
    assert.equal(Number(paid.total_amount),11000);
    assert.equal(Number(paid.amount_paid),2000);
    assert.equal(Number(paid.discount_amount),1000);
    assert.equal(paid.status,"partially_paid");
    await assert.rejects(db.query("update fee_structures set total_amount=1000 where id=$1",[fee]));
    assert.equal(Number((await bills()).find(x=>x.enrollment_id===id(11)).total_amount),11000);
    await assert.rejects(db.query("update fee_structures set term='term3' where id=$1",[fee]));
    await db.exec("set role authenticated");
    await assert.rejects(db.query("select gracemark_billing_private.issue_schedule($1)",[fee]));
    await db.exec("reset role");
    console.log("Automatic billing regression checks passed.");
  } finally { await db.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
