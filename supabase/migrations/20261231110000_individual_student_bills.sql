begin;
set local lock_timeout = '5s';
select pg_advisory_xact_lock(183540,1);
alter table public.payment_invoices
 add column bill_kind text not null default 'school_fee' check (bill_kind in ('school_fee','individual')),
 add column description text,
 add column fee_override_amount numeric(10,2) check (fee_override_amount >= 0),
 add constraint individual_bill_description check (bill_kind <> 'individual' or (description is not null and length(btrim(description)) between 3 and 500));
alter table public.payment_invoices drop constraint uq_enrollment_fee_structure;
create unique index invoice_school_schedule_unique on public.payment_invoices(enrollment_id,fee_structure_id) where bill_kind='school_fee';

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
       where i.bill_kind='school_fee' and i.enrollment_id=e.id and prior.academic_session_id=f.academic_session_id and prior.term=f.term
     )
   on conflict (enrollment_id,fee_structure_id) where bill_kind='school_fee' do nothing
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
       and bill_kind='school_fee' and status not in ('draft','cancelled') order by id for update;
     if exists(select from public.payment_invoices where fee_structure_id=new.id
       and bill_kind='school_fee' and status not in ('draft','cancelled') and coalesce(fee_override_amount,new.total_amount) < amount_paid+discount_amount) then
       raise exception 'Fee reduction conflicts with existing credits or approved reductions';
     end if;
     actor:=gracemark_billing_private.actor_id();
     with prior as materialized (
       select id,total_amount,due_date,coalesce(fee_override_amount,new.total_amount)-discount_amount as net
       from public.payment_invoices where fee_structure_id=new.id and bill_kind='school_fee' and status not in ('draft','cancelled')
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
   where i.bill_kind='school_fee' and i.enrollment_id=e.id and fs.academic_session_id=e.academic_session_id and fs.term::text=p.term_code
   order by (i.status not in ('draft','cancelled')) desc limit 1
 ) held on true
 where held.status is null or held.status in ('draft','cancelled')
)
select jsonb_build_object(
 'period',(select to_jsonb(p) from period p),
 'unbilled',array(select to_jsonb(g) from gaps g),
 'billingEvents',array(select jsonb_build_object('date',a.created_at,'actor',coalesce(a.actor_user_id::text,a.actor_role),
   'invoice',a.entity_id,'action',a.action,'previous',a.metadata->'previous','amount',a.metadata->'amount',
   'due',a.metadata->'due','previous_due',a.metadata->'previous_due','operation',a.metadata->>'operation','description',a.metadata->>'description')
   from public.audit_logs a where a.entity_type='payment_invoices'
   and a.action in ('finance.auto_billing','finance.fee_revision','finance.individual_bill','finance.fee_override') order by a.created_at,a.id),
 'students',array(select jsonb_build_object('id',s.id,'name',coalesce(to_jsonb(s)->>'full_name',to_jsonb(s)->>'name'),'admission',s.admission_no) from public.students s order by coalesce(to_jsonb(s)->>'full_name',to_jsonb(s)->>'name'),s.id),
 'bills',array(select to_jsonb(b) from (
 select i.id,i.student_id,i.invoice_number,i.issued_at,i.status,i.total_amount,i.amount_paid,i.discount_amount,i.bill_kind,i.description,i.fee_override_amount,i.updated_at,i.due_date,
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

-- Individual charges share the existing invoice, receipt and checkout ledger.
-- An anchor identifies the enrollment and academic period without altering the class schedule.
create or replace function public.manage_individual_bill(
 p_action text,p_invoice uuid,p_amount numeric,p_description text,p_due date,
 p_expected timestamptz,p_actor uuid
) returns uuid language plpgsql security invoker set search_path='' as $$
declare b public.payment_invoices; result uuid; net numeric; next_status public.payment_status_enum;
begin
 if not exists(select from public.users where id=p_actor and role='admin' and not coalesce(is_restricted_admin,false))
 then raise exception 'Administrator approval required'; end if;
 select * into b from public.payment_invoices where id=p_invoice for update;
 if not found or b.status in ('draft','cancelled') then raise exception 'Choose an issued invoice'; end if;
 if p_action='create' then
   if b.bill_kind<>'school_fee' then raise exception 'Choose a school-fee invoice as the period anchor'; end if;
   if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) or p_amount>99999999.99
      or p_description is null or length(btrim(p_description)) not between 3 and 500
   then raise exception 'Enter a description and valid amount'; end if;
   insert into public.payment_invoices(invoice_number,enrollment_id,student_id,fee_structure_id,
     bill_kind,description,total_amount,due_date,status)
   values ('IND-'||upper(replace(gen_random_uuid()::text,'-','')),b.enrollment_id,b.student_id,
     b.fee_structure_id,'individual',btrim(p_description),p_amount,p_due,
     (case when p_due<current_date then 'overdue' else 'issued' end)::public.payment_status_enum)
   returning id into result;
 else
   if p_expected is null or b.updated_at is distinct from p_expected then
     raise exception 'Invoice changed. Refresh and try again';
   end if;
   if p_action not in ('edit','cancel','override') or p_action is null then raise exception 'Unknown action'; end if;
   if (p_action in ('edit','cancel') and b.bill_kind<>'individual')
      or (p_action='override' and b.bill_kind<>'school_fee') then raise exception 'Invoice type does not match'; end if;
   -- A checkout may already have collected money at the gateway. Resolve it first.
   if exists(select from public.school_fee_checkouts c where c.invoice_id=b.id
      and not exists(select from public.payment_transactions t where t.payment_reference=c.reference and t.status='success'))
   then raise exception 'Resolve the pending checkout before changing this invoice'; end if;
   if p_action='cancel' then
     if b.amount_paid<>0 or exists(select from public.payment_transactions where invoice_id=b.id)
     then raise exception 'Invoices with payment history cannot be cancelled'; end if;
     update public.payment_invoices set status='cancelled',updated_at=clock_timestamp() where id=b.id;
   else
     if p_action='edit' and (p_amount is null or p_amount<=0 or p_description is null
       or length(btrim(p_description)) not between 3 and 500) then raise exception 'Enter a description and valid amount'; end if;
     if p_amount is not null and (p_amount<0 or p_amount>99999999.99 or p_amount<>round(p_amount,2))
     then raise exception 'Enter a valid amount'; end if;
     if p_action='override' then
       select coalesce(p_amount,f.total_amount)-b.discount_amount into net from public.fee_structures f where f.id=b.fee_structure_id;
     else net:=p_amount-b.discount_amount; end if;
     if net is null or net<b.amount_paid or net<0 then raise exception 'Amount cannot be below credited payments and reductions'; end if;
     if net=b.amount_paid then next_status:='paid';
     elsif b.amount_paid>0 then next_status:='partially_paid';
     elsif (case when p_action='edit' then p_due else b.due_date end)<current_date then next_status:='overdue';
     else next_status:='issued'; end if;
     update public.payment_invoices set total_amount=net,status=next_status,updated_at=clock_timestamp(),
       fee_override_amount=case when p_action='override' then p_amount else fee_override_amount end,
       description=case when p_action='edit' then btrim(p_description) else description end,
       due_date=case when p_action='edit' then p_due else due_date end where id=b.id;
   end if;
   result:=b.id;
 end if;
 insert into public.audit_logs(action,entity_type,entity_id,actor_user_id,actor_role,summary,metadata)
 values (case when p_action='override' then 'finance.fee_override' else 'finance.individual_bill' end,
   'payment_invoices',result::text,p_actor,'admin','Individual invoice '||p_action,
   jsonb_build_object('operation',p_action,'reference',(select invoice_number from public.payment_invoices where id=result),
    'student_id',b.student_id,'previous',case when p_action='create' then null else b.total_amount end,
    'amount',(select total_amount from public.payment_invoices where id=result),'description',p_description,'due',p_due,'previous_override',b.fee_override_amount));
 return result;
end $$;
revoke all on function public.manage_individual_bill(text,uuid,numeric,text,date,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.manage_individual_bill(text,uuid,numeric,text,date,timestamptz,uuid) to service_role;
-- Serialize checkout registration with invoice changes. A gateway session is exposed only after registration.
create or replace function public.check_individual_checkout() returns trigger
language plpgsql security invoker set search_path='' as $$
declare b public.payment_invoices;
begin
 select * into strict b from public.payment_invoices where id=new.invoice_id for update;
 if b.student_id<>new.student_id or b.status in ('draft','cancelled') or
   (b.bill_kind='individual' and (b.status='paid' or new.amount_kobo>round((b.total_amount-b.amount_paid)*100)))
 then raise exception 'Invoice balance changed'; end if;
 return new;
end $$;
create trigger check_individual_checkout before insert on public.school_fee_checkouts
for each row execute function public.check_individual_checkout();
notify pgrst,'reload schema';
commit;
