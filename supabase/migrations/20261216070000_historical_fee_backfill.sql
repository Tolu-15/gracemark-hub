begin;
set local lock_timeout='5s';
select pg_advisory_xact_lock(183540,1);

-- Do not silently create older debts on an installation that lacks the
-- canonical term/enrollment data or the audited billing-coverage upgrade.
do $$ begin
 if not exists(select from gracemark_billing_private.current_period()) then
   raise exception 'Configure the current academic period';
 end if;
 if to_regprocedure('gracemark_billing_private.actor_id()') is null then
   raise exception 'Apply billing coverage migration first';
 end if;
end $$;

-- Session enrollment is not by itself proof of earlier-term eligibility.
-- Use a recorded enrollment date within the term, or recorded attendance
-- / a published academic report for that exact enrollment and term.
-- Dates entered by legacy imports may be incomplete; review unresolved rows.
create or replace function gracemark_billing_private.prior_term_eligible(p_enrollment uuid,p_term public.term_code_enum)
returns boolean language sql stable set search_path='' as $$
 select exists(
   select 1 from public.student_enrollments e
   where e.id=p_enrollment and (
     exists(select 1 from public.academic_terms t
       where t.academic_session_id=e.academic_session_id and t.term_code=p_term
         and t.end_date is not null
         and (e.enrolled_at at time zone 'Africa/Lagos')::date<=t.end_date)
     or exists(select 1 from public.attendance_records a
       where a.enrollment_id=e.id and a.term=p_term
         and (a.am_present is true or a.pm_present is true))
     or exists(select 1 from public.result_snapshots r
       where r.enrollment_id=e.id and r.term=p_term)
   )
 )
$$;

create or replace function gracemark_billing_private.issue_schedule(p_fee uuid,p_enrollment uuid default null)
returns integer language plpgsql set search_path='' as $$
declare f public.fee_structures; inserted integer; actor uuid; is_prior boolean;
begin
 select fs.* into f from public.fee_structures fs
 join public.academic_sessions s on s.id=fs.academic_session_id
 cross join gracemark_billing_private.current_period() p
 where fs.id=p_fee and fs.total_amount>0
   and (s.name>p.session_name or s.id=p.session_id);
 if not found then return 0; end if;
 select f.academic_session_id=p.session_id and f.term::text<p.term_code into is_prior
 from gracemark_billing_private.current_period() p;
 actor:=gracemark_billing_private.actor_id();
 with issued as (
   insert into public.payment_invoices
    (invoice_number,enrollment_id,student_id,fee_structure_id,total_amount,due_date,status)
   select 'INV-'||upper(f.term::text)||'-'||upper(replace(gen_random_uuid()::text,'-','')),
    e.id,e.student_id,f.id,f.total_amount,f.due_date,
    (case when f.due_date<current_date then 'overdue' else 'issued' end)::public.payment_status_enum
   from public.student_enrollments e
   where e.academic_session_id=f.academic_session_id and e.class_id=f.class_id
     and e.status='active' and (p_enrollment is null or e.id=p_enrollment)
     and (not is_prior or gracemark_billing_private.prior_term_eligible(e.id,f.term))
     and not exists (
       select from public.payment_invoices i join public.fee_structures prior on prior.id=i.fee_structure_id
       where i.enrollment_id=e.id and prior.academic_session_id=f.academic_session_id and prior.term=f.term
     )
   on conflict (enrollment_id,fee_structure_id) do nothing
   returning id,invoice_number,total_amount
 )
 insert into public.audit_logs(action,entity_type,entity_id,actor_user_id,actor_role,summary,metadata)
 select 'finance.auto_billing','payment_invoices',id::text,actor,
   case when actor is null then 'system' else 'admin' end,'Issued invoice automatically',
   jsonb_build_object('reference',invoice_number,'schedule',f.id,'amount',total_amount,'term',f.term,'historical_backfill',is_prior)
 from issued;
 get diagnostics inserted=row_count;
 return inserted;
end $$;


-- Period changes reconcile current and earlier eligible terms in the same
-- session. The existing period trigger calls this helper transactionally.
create or replace function gracemark_billing_private.issue_current_period()
returns void language plpgsql set search_path='' as $$
declare fee record;
begin
 perform pg_advisory_xact_lock(183540,1);
 for fee in select f.id from public.fee_structures f
   join gracemark_billing_private.current_period() p on f.academic_session_id=p.session_id
   where f.term::text<=p.term_code order by f.term,f.id
 loop
   perform gracemark_billing_private.issue_schedule(fee.id);
 end loop;
end $$;

-- Apply the same guarded reconciliation at installation.
select gracemark_billing_private.issue_current_period();
revoke all on function gracemark_billing_private.issue_current_period()
 from public,anon,authenticated,service_role;

revoke all on function gracemark_billing_private.prior_term_eligible(uuid,public.term_code_enum)
 from public,anon,authenticated,service_role;
revoke all on function gracemark_billing_private.issue_schedule(uuid,uuid)
 from public,anon,authenticated,service_role;

commit;
