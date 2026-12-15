begin;
set local lock_timeout = '5s';
lock table public.payment_transactions, public.fee_payment_resolutions, public.payment_invoices in share row exclusive mode;

-- Freeze the original split. Later reversals must never move excess to another bill.
create table public.fee_allocations (
 transaction_id uuid primary key references public.payment_transactions(id),
 excess numeric(10,2) not null check(excess>=0),
 legacy_test_confirmed_at timestamptz check (legacy_test_confirmed_at is null or excess=0)
);
insert into public.fee_allocations(transaction_id,excess)
select t.id, greatest(0,least(t.amount,sum(t.amount) over
 (partition by t.invoice_id order by t.paid_at,t.id rows unbounded preceding)-i.total_amount))
from public.payment_transactions t join public.payment_invoices i on i.id=t.invoice_id
where t.status='success';

-- Optional, migration-local attestation. Never infer a test from a payment
-- amount or from the absence of excess. Retain the original record untouched.
do $$
declare approved text := nullif(current_setting('gracemark.confirmed_test_digest',true),'');
begin
 if approved is not null then
   update public.fee_allocations a set legacy_test_confirmed_at=transaction_timestamp()
   from public.fee_payment_resolutions r join public.payment_transactions t on t.id=r.transaction_id
   where a.transaction_id=r.transaction_id and a.excess=0 and r.kind='refund'
     and encode(sha256(convert_to(jsonb_build_array(r.transaction_id,r.kind,r.amount,r.note,r.recorded_by,extract(epoch from r.recorded_at),t.payment_reference,t.receipt_number,t.amount)::text,'UTF8')),'hex')=approved;
   if not found then raise exception 'Confirmed test resolution no longer matches'; end if;
   insert into public.audit_logs(action,entity_type,entity_id,actor_role,summary,metadata)
   select 'finance.test_resolution','fee_payment_resolutions',r.transaction_id::text,current_user,
     'Portal test only. Operator confirmed no money was returned.',
     jsonb_build_object('reference',t.payment_reference,'original_actor',r.recorded_by,
       'original_time',r.recorded_at,'amount',r.amount,'evidence_digest',approved)
   from public.fee_allocations a join public.fee_payment_resolutions r using(transaction_id)
   join public.payment_transactions t on t.id=a.transaction_id where a.legacy_test_confirmed_at is not null;
 end if;
end $$;

-- Abort on drift instead of silently reallocating a prior resolution or losing
-- unrepresented credits when the next receipt is posted.
do $$ begin
 if exists(select from public.fee_payment_resolutions r left join public.fee_allocations a on a.transaction_id=r.transaction_id
   where a.legacy_test_confirmed_at is null and a.excess is distinct from r.amount)
 or exists(select from public.payment_invoices i left join (
   select invoice_id,sum(amount) gross from public.payment_transactions where status='success' group by invoice_id
 ) t on i.id=t.invoice_id where i.status not in ('draft','cancelled')
 and least(i.amount_paid,i.total_amount)<>least(coalesce(t.gross,0),i.total_amount))
 then raise exception 'Reconcile historical fee credits and resolutions before upgrading'; end if;
 if not exists(select from pg_index ix join pg_attribute a on a.attrelid=ix.indrelid and a.attnum=ix.indkey[0]
 where ix.indrelid='public.payment_transactions'::regclass and ix.indisunique and ix.indisvalid
 and ix.indnkeyatts=1 and ix.indpred is null and a.attname='payment_reference')
 then raise exception 'Canonical unique payment reference required'; end if;
end $$;

create table public.fee_refund_events (
 id uuid primary key default gen_random_uuid(),
 transaction_id uuid not null references public.fee_allocations(transaction_id),
 reference text not null check(length(btrim(reference)) between 3 and 100),
 method text not null check(method in ('manual','paystack')),
 status text not null check(status in ('pending','completed','failed')),
 amount numeric(10,2) not null check(amount>0),
 excess numeric(10,2) not null check(excess between 0 and amount),
 reason text not null check(length(btrim(reason)) between 3 and 500),
 actor uuid not null references public.users(id),
 created_at timestamptz not null default clock_timestamp()
);
create unique index fee_refund_once on public.fee_refund_events(method,lower(reference),(status='pending'));
create index fee_refund_history on public.fee_refund_events(transaction_id,created_at);
alter table public.fee_refund_events enable row level security;
alter table public.fee_allocations enable row level security;
revoke all on public.fee_refund_events,public.fee_allocations from public,anon,authenticated,service_role;
grant select on public.fee_refund_events,public.fee_allocations to service_role;
revoke insert,update,delete,truncate on public.fee_payment_resolutions from service_role;
revoke update,delete,truncate on public.payment_transactions from service_role;
revoke insert,update,delete,truncate on public.payment_transactions,public.payment_invoices from anon,authenticated;

create function public.refresh_fee_balance(bill uuid) returns void
language plpgsql security definer set search_path='' as $$
declare paid numeric;
begin
 select coalesce(sum(t.amount-a.excess-coalesce(r.reversed,0)),0) into paid
 from public.payment_transactions t join public.fee_allocations a on a.transaction_id=t.id
 left join lateral (select sum(e.amount-e.excess) reversed from public.fee_refund_events e
   where e.transaction_id=t.id and e.status='completed') r on true
 where t.invoice_id=bill and t.status='success';
 update public.payment_invoices set amount_paid=paid,updated_at=now(),
 status=(case when paid>=total_amount then 'paid' when paid>0 then 'partially_paid'
 when due_date<current_date then 'overdue' else 'issued' end)::public.payment_status_enum
 where id=bill and status not in ('cancelled','draft');
end $$;
revoke all on function public.refresh_fee_balance(uuid) from public,anon,authenticated,service_role;

-- Canonical AFTER trigger. The invoice lock serializes distinct references too.
create or replace function public.sync_invoice_payment_status() returns trigger
language plpgsql security definer set search_path='' as $$
declare bill public.payment_invoices; extra numeric; group_info jsonb;
begin
 if tg_op='DELETE' or (tg_op='UPDATE' and old.status='success') then
   raise exception 'Use a refund event for posted receipts';
 end if;
 if new.status<>'success' then return new; end if;
 select * into strict bill from public.payment_invoices where id=new.invoice_id for update;
 group_info:=new.gateway_response->'fee_payment';
 if bill.status in ('cancelled','draft') or bill.student_id::text is distinct from (group_info->>'student_id')
 or not exists(select from public.payment_invoices where id=(group_info->>'invoice_id')::uuid and student_id=bill.student_id)
 then raise exception 'Invalid fee allocation'; end if;
 extra:=greatest(0,new.amount-greatest(0,bill.total_amount-bill.amount_paid));
 if extra>0 and new.gateway='manual' then raise exception 'Balance changed. Refresh the invoice.'; end if;
 insert into public.fee_allocations(transaction_id,excess) values(new.id,extra);
 perform public.refresh_fee_balance(bill.id);
 return new;
end $$;
do $$ begin
 if not exists(select from pg_trigger where tgrelid='public.payment_transactions'::regclass
 and tgfoid='public.sync_invoice_payment_status()'::regprocedure and tgenabled='O') then
 raise exception 'Canonical payment sync trigger required'; end if;
end $$;

-- A pending event reserves its slice until a matching terminal event.
create function public.record_fee_refund(p_tx uuid,p_reference text,p_method text,p_status text,
 p_amount numeric,p_reason text,p_actor uuid,p_expected numeric) returns uuid
language plpgsql security definer set search_path='' as $$
declare tx public.payment_transactions; base public.fee_refund_events; used numeric; used_extra numeric;
 available numeric; extra numeric; result uuid;
begin
 if not exists(select from public.users where id=p_actor and role='admin' and not coalesce(is_restricted_admin,false))
 or p_amount is null or p_amount<>round(p_amount,2) then raise exception 'Invalid refund'; end if;
 select * into strict tx from public.payment_transactions where id=p_tx and status='success' for update;
 perform 1 from public.payment_invoices where id=tx.invoice_id for update;
 if p_method='paystack' and tx.gateway<>'paystack' then raise exception 'Wrong source'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_method||lower(btrim(p_reference)),0));
 p_reference:=btrim(p_reference);
 select * into base from public.fee_refund_events where method=p_method and lower(reference)=lower(p_reference)
 order by (status='pending') asc limit 1;
 if found then
   if base.transaction_id<>p_tx or base.amount<>p_amount or base.status<>'pending' or p_status='pending'
   then raise exception 'Refund reference already recorded'; end if;
   extra:=base.excess;
 else
   select coalesce(sum(amount),0),coalesce(sum(excess),0) into used,used_extra
   from public.fee_refund_events where transaction_id=p_tx and status='completed';
   if exists(select from public.fee_refund_events e where e.transaction_id=p_tx and e.status='pending'
      and not exists(select from public.fee_refund_events f where f.method=e.method and lower(f.reference)=lower(e.reference)
        and f.status<>'pending')) then raise exception 'Resolve pending refund first'; end if;
   select used+coalesce(sum(amount),0),used_extra+coalesce(sum(amount),0) into used,used_extra
    from public.fee_payment_resolutions r join public.fee_allocations a using(transaction_id)
    where r.transaction_id=p_tx and a.legacy_test_confirmed_at is null;
   available:=tx.amount-used;
   if available is distinct from p_expected or p_amount>available then raise exception 'Refund balance changed'; end if;
   select least(p_amount,greatest(0,excess-used_extra)) into strict extra from public.fee_allocations where transaction_id=p_tx;
 end if;
 insert into public.fee_refund_events(transaction_id,reference,method,status,amount,excess,reason,actor)
 values(p_tx,btrim(p_reference),p_method,p_status,p_amount,extra,btrim(p_reason),p_actor) returning id into result;
 if p_status='completed' and p_amount>extra then perform public.refresh_fee_balance(tx.invoice_id); end if;
 return result;
end $$;
revoke all on function public.record_fee_refund(uuid,text,text,text,numeric,text,uuid,numeric) from public,anon,authenticated;
grant execute on function public.record_fee_refund(uuid,text,text,text,numeric,text,uuid,numeric) to service_role;

-- Keep the existing evidence trail for full excess credits issued externally.
-- Serialize the previous admin endpoint against the new refund workflow.
create function public.check_fee_resolution() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.payment_transactions where id=new.transaction_id for update;
 if not exists(select from public.users where id=new.recorded_by and role='admin' and not coalesce(is_restricted_admin,false))
 or not exists(select from public.fee_allocations where transaction_id=new.transaction_id and excess=new.amount and excess>0)
 or exists(select from public.fee_refund_events where transaction_id=new.transaction_id)
 then raise exception 'Excess has changed or already entered refund processing'; end if;
 return new;
end $$;
revoke all on function public.check_fee_resolution() from public,anon,authenticated;
create trigger validate_fee_resolution before insert on public.fee_payment_resolutions
 for each row execute function public.check_fee_resolution();
grant insert on public.fee_payment_resolutions to service_role;

-- The previous portal still reads this view during the application rollout.
create or replace view public.duplicate_fee_payments with (security_invoker=true) as
with ledger as (
 select t.id,t.payment_reference as reference,t.paid_at as created_at,t.invoice_id,
 lag(t.payment_reference) over (partition by t.invoice_id order by t.paid_at,t.id) as original_reference
 from public.payment_transactions t where t.status='success'
)
select l.id,i.student_id,s.name as student_name,a.name as session,f.term as term_code,l.reference,l.original_reference,
 x.excess::numeric as amount,
 case when r.kind='refund' then r.amount else 0 end as refunded_amount,r.kind as resolution,r.note as resolution_note,l.created_at
 from ledger l join public.payment_invoices i on i.id=l.invoice_id join public.students s on s.id=i.student_id
 join public.fee_structures f on f.id=i.fee_structure_id join public.academic_sessions a on a.id=f.academic_session_id
 join public.fee_allocations x on x.transaction_id=l.id
 left join public.fee_payment_resolutions r on r.transaction_id=l.id
 where x.excess>0 and x.legacy_test_confirmed_at is null;
revoke all on public.duplicate_fee_payments from public,anon,authenticated;
grant select on public.duplicate_fee_payments to service_role;

-- One MVCC snapshot across all books. Exclude raw gateway payloads and credentials.
create function public.fee_books() returns jsonb language sql stable security invoker set search_path='' as $$
select jsonb_build_object(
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
