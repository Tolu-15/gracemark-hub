-- Empty disposable PostgreSQL database only. Never run on a portal database.
\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
create function auth.uid() returns uuid language sql as $$select '00000000-0000-4000-8000-000000000001'::uuid$$;
create function fixture_id(n integer) returns uuid language sql immutable as $$select md5(n::text)::uuid$$;
create type payment_status_enum as enum ('draft','issued','partially_paid','paid','overdue','cancelled');
create type term_code_enum as enum ('term1','term2','term3');
create type enrollment_status_enum as enum ('active','withdrawn','promoted','graduated');
create table users(id uuid primary key, auth_id uuid,role text,is_restricted_admin boolean default false);
insert into users values(fixture_id(1),auth.uid(),'admin',false);
create table students(id uuid primary key,name text,admission_no text);
insert into students select fixture_id(n),'Test '||n,'S'||n from generate_series(1,1010) n;
create table classes(id uuid primary key,name text);
insert into classes values (fixture_id(1),'A'),(fixture_id(2),'B'),(fixture_id(3),'C');
create table academic_sessions(id uuid primary key,name text,is_current boolean);
insert into academic_sessions values (fixture_id(1),'2025/2026',false),(fixture_id(2),'2026/2027',true),(fixture_id(3),'2027/2028',false);
create table app_settings(current_session_id uuid,current_term term_code_enum);
insert into app_settings values(fixture_id(2),'term2');
create table student_enrollments(id uuid primary key default gen_random_uuid(),student_id uuid,academic_session_id uuid,class_id uuid,status enrollment_status_enum default 'active',unique(student_id,academic_session_id));
create table fee_structures(id uuid primary key,academic_session_id uuid,term term_code_enum,class_id uuid,
 tuition_amount numeric(10,2),development_levy numeric default 0,exam_levy numeric default 0,
 total_amount numeric(10,2) generated always as (tuition_amount+development_levy+exam_levy) stored,
 due_date date,unique(academic_session_id,term,class_id));
create table payment_invoices(id uuid primary key default gen_random_uuid(),invoice_number text unique,
 enrollment_id uuid references student_enrollments(id),student_id uuid references students(id),fee_structure_id uuid references fee_structures(id),
 total_amount numeric(10,2) check(total_amount>=0),amount_paid numeric(10,2) default 0,status payment_status_enum default 'issued',
 due_date date,issued_at timestamptz default now(),updated_at timestamptz,unique(enrollment_id,fee_structure_id));
create table payment_transactions(id uuid primary key default gen_random_uuid(),invoice_id uuid references payment_invoices(id),amount numeric(10,2),paid_at timestamptz default now(),gateway text,status text,payment_reference text unique,receipt_number text unique,verified_by uuid,gateway_response jsonb);
create function sync_invoice_payment_status() returns trigger language plpgsql as $$begin return new;end$$;
create trigger trg_sync_invoice_payment_status after insert or update of status,amount or delete on payment_transactions for each row execute function sync_invoice_payment_status();
create table fee_payment_resolutions(transaction_id uuid primary key,amount numeric,kind text,note text,recorded_by uuid,recorded_at timestamptz);
create table audit_logs(id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),actor_user_id uuid,actor_role text,action text,entity_type text,entity_id text,summary text,metadata jsonb);
grant select,insert,update on all tables in schema public to service_role;
\ir ../supabase/migrations/20261214132437_custom_fee_items.sql
\ir ../supabase/migrations/20261214193231_student_fee_adjustments.sql
\ir ../supabase/migrations/20261215104027_school_fee_checkouts.sql
\ir ../supabase/migrations/20261215210501_fee_accounting.sql
insert into student_enrollments(student_id,academic_session_id,class_id)
 select fixture_id(n),fixture_id(2),fixture_id(1) from generate_series(1,1000) n;
insert into student_enrollments(student_id,academic_session_id,class_id,status) values
 (fixture_id(1001),fixture_id(2),fixture_id(2),'active'),(fixture_id(1002),fixture_id(2),fixture_id(1),'withdrawn');
insert into fee_structures(id,academic_session_id,term,class_id,fee_items)
 select fixture_id(n),fixture_id(2),('term'||n)::term_code_enum,fixture_id(1),'[{"name":"Tuition","amount":100.25}]'::jsonb from generate_series(1,3)n;
\ir ../supabase/migrations/20261215223000_automatic_student_billing.sql
create function check_fixture(ok boolean,description text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Failed: %',description; end if; end $$;
select check_fixture(count(*)=1000,'initial backfill') from payment_invoices;
insert into payment_transactions(invoice_id,amount,gateway,status,payment_reference,receipt_number,gateway_response)
 select id,60.10,'paystack','success','GMF-SCHOOL-fixture','receipt-1',
 jsonb_build_object('fee_payment',jsonb_build_object('student_id',student_id,'invoice_id',id))
 from payment_invoices where student_id=fixture_id(1);
select record_fee_refund(id,'fixture-refund','manual','completed',10,'Confirmed refund',fixture_id(1),60.10) from payment_transactions;
select approve_student_fee_adjustment(id,0,20,'scholarship','Approved funding',fixture_id(1)) from payment_invoices where student_id=fixture_id(1);
create temporary table original_bills as select * from payment_invoices;
create temporary table receipts as select * from payment_transactions;
create temporary table refunds as select * from fee_refund_events;
create temporary table adjustments as select * from student_fee_adjustments;
\ir ../supabase/migrations/20261216001000_billing_coverage.sql
\ir ../supabase/migrations/20261216001000_billing_coverage.sql
select check_fixture(count(*)=2000,'future issuance once, no prior term debt') from payment_invoices;
select check_fixture(not exists(table original_bills except table payment_invoices),'prior bills untouched');
set role service_role;
select check_fixture(jsonb_array_length(fee_books()->'unbilled')=1,'missing schedule visible');
reset role;
insert into fee_structures(id,academic_session_id,term,class_id,tuition_amount)
 values(fixture_id(4),fixture_id(2),'term2',fixture_id(2),200);
insert into student_enrollments(student_id,academic_session_id,class_id) values(fixture_id(1003),fixture_id(2),fixture_id(2));
update student_enrollments set status='active' where student_id=fixture_id(1002);
update student_enrollments set class_id=fixture_id(2) where student_id=fixture_id(1);
select check_fixture(count(*)=2004,'late admission, reactivation and transfer') from payment_invoices;
select check_fixture(jsonb_array_length(fee_books()->'unbilled')=0,'class transfer covered');
update fee_structures set fee_items='[{"name":"Tuition","amount":120.75}]',due_date='2031-08-03' where id=fixture_id(2);
select check_fixture(total_amount=100.75 and amount_paid=50.10 and discount_amount=20 and discount_kind='scholarship'
 and status='partially_paid' and due_date='2031-08-03','preserve net credit and scholarship')
 from payment_invoices where student_id=fixture_id(1) and fee_structure_id=fixture_id(2);
select check_fixture(count(*)=1001,'every changed invoice audited') from audit_logs where action='finance.fee_revision' and actor_user_id=fixture_id(1);
do $$begin
 begin
  update fee_structures set fee_items='[{"name":"Tuition","amount":30}]' where id=fixture_id(2);
  raise exception 'unexpected success';
 exception when raise_exception then if sqlerrm not like 'Fee reduction conflicts%' then raise; end if; end;
 begin
  update student_enrollments set academic_session_id=fixture_id(3) where student_id=fixture_id(1);
  raise exception 'unexpected success';
 exception when raise_exception then if sqlerrm not like 'Create a separate%' then raise; end if; end;
end$$;
select check_fixture(sum(total_amount)=1001*120.75-20,'atomic rollback') from payment_invoices where fee_structure_id=fixture_id(2);
select approve_student_fee_adjustment(id,0,120.75,'discount','Full reduction',fixture_id(1)) from payment_invoices where student_id=fixture_id(2) and fee_structure_id=fixture_id(2);
select check_fixture(count(*)=1,'adjustment audit') from audit_logs where action='finance.student_adjustment';
create temporary table old_session as select * from payment_invoices;
update student_enrollments set status='promoted' where student_id=fixture_id(1);
insert into fee_structures(id,academic_session_id,term,class_id,tuition_amount) values(fixture_id(5),fixture_id(3),'term1',fixture_id(3),150);
insert into student_enrollments(student_id,academic_session_id,class_id) values(fixture_id(1),fixture_id(3),fixture_id(3));
update app_settings set current_session_id=fixture_id(3),current_term='term1';
select check_fixture(count(*)=2005,'promotion once') from payment_invoices;
select check_fixture(not exists(table old_session except table payment_invoices),'historical bills unchanged');
select check_fixture(not exists(table receipts except table payment_transactions) and not exists(table refunds except table fee_refund_events)
 and not exists(table adjustments except table student_fee_adjustments),'preserved financial history');
select check_fixture(not has_function_privilege('authenticated','public.fee_books()','execute')
 and not has_schema_privilege('authenticated','gracemark_billing_private','usage')
 and not has_function_privilege('service_role','gracemark_billing_private.issue_schedule(uuid,uuid)','execute'),'restricted operations');
