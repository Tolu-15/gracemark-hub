begin;
set local lock_timeout = '5s';

-- Follow the automatic billing migration. Serialize with all three existing writers.
select pg_advisory_xact_lock(183540, 1);
do $$ begin
 if not exists(select from gracemark_billing_private.current_period()) then
   raise exception 'Configure an academic period before reconciling invoices';
 end if;
 if (select count(*) from pg_trigger where tgenabled='O' and
   (tgrelid,tgname) in (('public.student_enrollments'::regclass,'gracemark_auto_bill_enrollment'),
    ('public.fee_structures'::regclass,'gracemark_auto_bill_fee'),
    ('public.app_settings'::regclass,'gracemark_auto_bill_period'))) <> 3 then
   raise exception 'Verify the automatic billing triggers before upgrading';
 end if;
end $$;

create index if not exists active_billing_class_idx on public.student_enrollments
 (academic_session_id,class_id,id) where status='active';
create index if not exists billing_schedule_idx on public.payment_invoices(fee_structure_id,id);

-- Derive the actor from the authenticated session, never from fee payloads.
create or replace function gracemark_billing_private.actor_id()
returns uuid language sql stable set search_path='' as $$
 select id from public.users where auth_id=auth.uid() and role='admin' and not is_restricted_admin
$$;

-- The enrollment/schedule and student/session unique keys remain authoritative.
-- A class transfer keeps its originally issued bill, even if the new class has a fee.
create or replace function gracemark_billing_private.issue_schedule(p_fee uuid,p_enrollment uuid default null)
returns integer language plpgsql set search_path='' as $$
declare f public.fee_structures; inserted integer; actor uuid;
begin
 select fs.* into f from public.fee_structures fs
 join public.academic_sessions s on s.id=fs.academic_session_id
 cross join gracemark_billing_private.current_period() p
 where fs.id=p_fee and fs.total_amount>0
   and (s.name>p.session_name or (s.id=p.session_id and fs.term::text>=p.term_code));
 if not found then return 0; end if;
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
   jsonb_build_object('reference',invoice_number,'schedule',f.id,'amount',total_amount,'term',f.term)
 from issued;
 get diagnostics inserted=row_count;
 return inserted;
end $$;

create or replace function gracemark_billing_private.on_fee_saved()
returns trigger language plpgsql security definer set search_path='' as $$
declare actor uuid;
begin
 perform pg_advisory_xact_lock(183540,1);
 if tg_op='UPDATE' then
   if (new.academic_session_id,new.class_id,new.term) is distinct from
      (old.academic_session_id,old.class_id,old.term)
      and exists(select from public.payment_invoices where fee_structure_id=new.id) then
     raise exception 'Cannot move a billed fee to another class, term or session';
   end if;
   if (new.total_amount,new.due_date) is distinct from (old.total_amount,old.due_date) then
     -- Lock the same rows used by payment, refund and discount posting. A conflict
     -- aborts the entire fee edit, including its audit rows.
     perform id from public.payment_invoices where fee_structure_id=new.id
       and status not in ('draft','cancelled') order by id for update;
     if exists(select from public.payment_invoices where fee_structure_id=new.id
       and status not in ('draft','cancelled') and new.total_amount < amount_paid+discount_amount) then
       raise exception 'Fee reduction conflicts with existing credits or approved reductions';
     end if;
     actor:=gracemark_billing_private.actor_id();
     with prior as materialized (
       select id,total_amount,due_date,new.total_amount-discount_amount as net
       from public.payment_invoices where fee_structure_id=new.id and status not in ('draft','cancelled')
     ), changed as (
       update public.payment_invoices i set total_amount=p.net,due_date=new.due_date,updated_at=now(),
         status=(case when p.net=i.amount_paid then 'paid' when i.amount_paid>0 then 'partially_paid'
           when new.due_date<current_date then 'overdue' else 'issued' end)::public.payment_status_enum
       from prior p where i.id=p.id and (p.total_amount,p.due_date) is distinct from (p.net,new.due_date)
       returning i.id,i.invoice_number,p.total_amount as previous,p.due_date as previous_due,p.net
     )
     insert into public.audit_logs(action,entity_type,entity_id,actor_user_id,actor_role,summary,metadata)
     select 'finance.fee_revision','payment_invoices',id::text,actor,
       case when actor is null then 'system' else 'admin' end,'Updated invoice from fee schedule',
       jsonb_build_object('reference',invoice_number,'previous',previous,'amount',net,
         'previous_due',previous_due,'due',new.due_date,'schedule',new.id) from changed;
   end if;
 end if;
 perform gracemark_billing_private.issue_schedule(new.id);
 return new;
end $$;

-- A promotion creates a separate enrollment. Never reassign the owner or
-- academic year of an existing debt, even if a caller updates the row in place.
create or replace function gracemark_billing_private.protect_enrollment()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if (old.student_id,old.academic_session_id) is distinct from (new.student_id,new.academic_session_id)
   and exists(select from public.payment_invoices where enrollment_id=old.id) then
   raise exception 'Create a separate enrollment for the new academic session';
 end if;
 return new;
end $$;
create or replace trigger protect_billed_enrollment before update of student_id,academic_session_id
 on public.student_enrollments for each row execute function gracemark_billing_private.protect_enrollment();

create or replace function gracemark_billing_private.log_adjustment()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.audit_logs(action,entity_type,entity_id,actor_user_id,actor_role,summary,metadata)
 values ('finance.student_adjustment','payment_invoices',new.invoice_id::text,new.approved_by,'admin',
   'Approved student fee adjustment',jsonb_build_object('adjustment',new.id,'kind',new.kind,
   'previous',new.previous_amount,'amount',new.amount));
 return new;
end $$;
create or replace trigger audit_student_fee_adjustment after insert on public.student_fee_adjustments
 for each row execute function gracemark_billing_private.log_adjustment();

revoke all on all functions in schema gracemark_billing_private from public,anon,authenticated,service_role;
grant usage on schema gracemark_billing_private to service_role;
grant execute on function gracemark_billing_private.current_period() to service_role;

-- Only explicitly scheduled current and future periods. Never reopen cancelled
-- bills, overwrite an invoice during backfill or invent debt for past terms.
do $$ declare fee uuid;
begin
 for fee in select f.id from public.fee_structures f
   join public.academic_sessions s on s.id=f.academic_session_id
   cross join gracemark_billing_private.current_period() p
   where s.name>p.session_name or (s.id=p.session_id and f.term::text>=p.term_code)
   order by f.id
 loop
   perform gracemark_billing_private.issue_schedule(fee);
 end loop;
end $$;

-- Include enrollment gaps in the same snapshot as receipts and invoices.
-- Attendance and enrollment are session-based. Only the current roster can
-- reliably identify an unbilled student without inventing historical attendance.
create or replace function public.fee_books() returns jsonb language sql stable security invoker set search_path='' as $$
with period as (select * from gracemark_billing_private.current_period()),
gaps as (
 select e.student_id,c.name as class,p.session_name as session,p.term_code as term,
   case when held.status is not null then held.status::text
        when f.id is null or f.total_amount<=0 then 'No applicable fee' else 'Missing invoice' end as reason
 from period p join public.student_enrollments e on e.academic_session_id=p.session_id and e.status='active'
 join public.classes c on c.id=e.class_id
 left join public.fee_structures f on f.academic_session_id=e.academic_session_id
   and f.class_id=e.class_id and f.term::text=p.term_code
 left join lateral (
   select i.status from public.payment_invoices i join public.fee_structures fs on fs.id=i.fee_structure_id
   where i.enrollment_id=e.id and fs.academic_session_id=e.academic_session_id and fs.term::text=p.term_code
   order by (i.status not in ('draft','cancelled')) desc limit 1
 ) held on true
 where held.status is null or held.status in ('draft','cancelled')
)
select jsonb_build_object(
 'period',(select to_jsonb(p) from period p),
 'unbilled',array(select to_jsonb(g) from gaps g),
 'billingEvents',array(select jsonb_build_object('date',a.created_at,'actor',coalesce(a.actor_user_id::text,a.actor_role),
   'invoice',a.entity_id,'action',a.action,'previous',a.metadata->'previous','amount',a.metadata->'amount',
   'due',a.metadata->'due','previous_due',a.metadata->'previous_due')
   from public.audit_logs a where a.entity_type='payment_invoices'
   and a.action in ('finance.auto_billing','finance.fee_revision') order by a.created_at,a.id),
 'students',array(select jsonb_build_object('id',s.id,'name',coalesce(to_jsonb(s)->>'full_name',to_jsonb(s)->>'name'),'admission',s.admission_no) from public.students s order by coalesce(to_jsonb(s)->>'full_name',to_jsonb(s)->>'name'),s.id),
 'bills',array(select to_jsonb(b) from (
 select i.id,i.student_id,i.invoice_number,i.issued_at,i.status,i.total_amount,i.amount_paid,i.discount_amount,
 f.term,c.name as class,a.name as session from public.payment_invoices i
 join public.fee_structures f on f.id=i.fee_structure_id join public.classes c on c.id=f.class_id
 join public.academic_sessions a on a.id=f.academic_session_id) b),
 'payments',array(select to_jsonb(p) from (
 select t.id,t.invoice_id,t.amount,t.paid_at,t.gateway,t.status,t.payment_reference,t.receipt_number,t.verified_by,
 t.gateway_response->>'method' as channel,t.gateway_response->'fee_payment' as batch,a.excess
 from public.payment_transactions t left join public.fee_allocations a on a.transaction_id=t.id order by t.paid_at,t.id) p),
 'checkouts',array(select to_jsonb(c) from public.school_fee_checkouts c),
 'adjustments',array(select to_jsonb(d) from public.student_fee_adjustments d),
 'refunds',array(select to_jsonb(e) from public.fee_refund_events e order by e.created_at,e.id),
 'verification',array(select jsonb_build_object('Date',created_at,'Reference',metadata->>'reference',
 'Type',case when action='finance.test_resolution' then 'Test correction' else 'Verification' end,
 'Status',summary,'Administrator',coalesce(actor_user_id::text,actor_role))
 from public.audit_logs where action in ('finance.verify','finance.test_resolution')),
 'legacy',array(select to_jsonb(l) from public.fee_payment_resolutions l
 join public.fee_allocations a using(transaction_id) where a.legacy_test_confirmed_at is null)
) $$;
revoke all on function public.fee_books() from public,anon,authenticated;
grant execute on function public.fee_books() to service_role;
notify pgrst,'reload schema';
commit;
