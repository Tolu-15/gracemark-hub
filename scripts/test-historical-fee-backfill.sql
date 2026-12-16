-- Empty disposable PostgreSQL database only.
\set ON_ERROR_STOP on
\ir test-billing-coverage.sql

-- Add canonical historical eligibility evidence to the earlier coverage fixture.
alter table student_enrollments add column enrolled_at timestamptz not null default '2026-12-15T10:00:00Z';
create table academic_terms(academic_session_id uuid,term_code term_code_enum,end_date date,unique(academic_session_id,term_code));
create table attendance_records(enrollment_id uuid,term term_code_enum,am_present boolean,pm_present boolean);
create table result_snapshots(enrollment_id uuid,term term_code_enum);
update app_settings set current_session_id=fixture_id(2),current_term='term2';
insert into academic_terms values(fixture_id(2),'term1','2026-12-01');
update student_enrollments set enrolled_at='2026-09-01' where student_id=fixture_id(2);
insert into attendance_records select id,'term1',true,false from student_enrollments where student_id=fixture_id(3);
insert into result_snapshots select id,'term1' from student_enrollments where student_id=fixture_id(4);
create temp table before_history as select * from payment_invoices;
create temp table before_history_receipts as select * from payment_transactions;
\ir ../supabase/migrations/20261216070000_historical_fee_backfill.sql
select check_fixture(count(*)=3,'only evidenced earlier-term enrollments billed')
 from payment_invoices where fee_structure_id=fixture_id(1);
select check_fixture(not exists(select 1 from payment_invoices where fee_structure_id=fixture_id(1)
 and student_id=fixture_id(5)),'late admission not billed for earlier term');
select check_fixture(not exists(table before_history except table payment_invoices)
 and not exists(table before_history_receipts except table payment_transactions),'existing invoices and receipts untouched');
\ir ../supabase/migrations/20261216070000_historical_fee_backfill.sql
select check_fixture(count(*)=3,'repeat backfill creates no duplicates')
 from payment_invoices where fee_structure_id=fixture_id(1);

-- Adding a previous-term schedule also uses the new eligibility rule.
update student_enrollments set enrolled_at='2026-09-02' where student_id=fixture_id(1001);
insert into fee_structures(id,academic_session_id,term,class_id,tuition_amount)
 values(fixture_id(6),fixture_id(2),'term1',fixture_id(2),5000);
select check_fixture(count(*)=1,'new historical schedule issued only to eligible enrollment')
 from payment_invoices where fee_structure_id=fixture_id(6);
select check_fixture(not has_function_privilege('authenticated',
 'gracemark_billing_private.prior_term_eligible(uuid,public.term_code_enum)','execute'),'eligibility helper private');
