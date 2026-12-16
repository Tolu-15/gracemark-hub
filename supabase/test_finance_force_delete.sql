-- Manual migration for review/staging. Do not apply to production until tested.
begin;
create schema if not exists gracemark_finance_private;
revoke all on schema gracemark_finance_private from public, anon, authenticated;
create table if not exists gracemark_finance_private.test_fee_archives (
  id uuid primary key default gen_random_uuid(),
  archived_at timestamptz not null default now(),
  actor_id uuid not null,
  student_id uuid not null,
  fee_id uuid not null unique,
  snapshot jsonb not null
);
alter table gracemark_finance_private.test_fee_archives enable row level security;
revoke all on gracemark_finance_private.test_fee_archives from public, anon, authenticated;
grant usage on schema gracemark_finance_private to service_role;
grant select, insert on gracemark_finance_private.test_fee_archives to service_role;

-- Service role only. The route authenticates the developer and resolves an
-- independently configured student UUID; this function also checks the actor
-- and the test class and refuses mixed-student records.
create or replace function public.force_delete_test_fee(
  p_fee uuid, p_student uuid, p_actor uuid
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  f public.fee_structures;
  class_name text;
  bills uuid[];
  txs uuid[];
  archive_id uuid;
  snap jsonb;
begin
  perform set_config('lock_timeout','5s',true);
  if not exists (select 1 from public.users where id=p_actor and role::text='admin' and is_developer is true and is_restricted_admin is not true) then
    raise exception 'Developer access required';
  end if;
  -- Fail closed if the deployed schema contains additional dependencies,
  -- including cascading legacy tables that this archive does not cover.
  if exists (
    select 1 from pg_catalog.pg_constraint k
    where k.contype='f' and k.confrelid in (
      'public.fee_structures'::regclass,'public.payment_invoices'::regclass,
      'public.payment_transactions'::regclass,'public.fee_allocations'::regclass,
      'public.fee_refund_events'::regclass,'public.fee_payment_resolutions'::regclass,
      'public.student_fee_adjustments'::regclass,'public.school_fee_checkouts'::regclass
    ) and not (
      (k.confrelid='public.fee_structures'::regclass and k.conrelid='public.payment_invoices'::regclass)
      or (k.confrelid='public.payment_invoices'::regclass and k.conrelid in (
        'public.payment_transactions'::regclass,'public.student_fee_adjustments'::regclass,'public.school_fee_checkouts'::regclass))
      or (k.confrelid='public.payment_transactions'::regclass and k.conrelid in (
        'public.fee_allocations'::regclass,'public.fee_payment_resolutions'::regclass))
      or (k.confrelid='public.fee_allocations'::regclass and k.conrelid='public.fee_refund_events'::regclass)
    )
  ) then raise exception 'Unexpected finance foreign key; review archive coverage before deleting'; end if;
  perform pg_advisory_xact_lock(183540,1);
  select * into f from public.fee_structures where id=p_fee for update;
  if not found then raise exception 'Fee structure not found'; end if;
  select name into class_name from public.classes where id=f.class_id for share;
  if lower(btrim(coalesce(class_name,''))) not in ('zz class','zz test class') then
    raise exception 'Only the designated ZZ test class can be force-deleted';
  end if;
  if not exists (select 1 from public.students where id=p_student) then
    raise exception 'Configured test student not found';
  end if;
  -- Lock the existing rows before making the snapshot. FK checks prevent new
  -- references to the locked fee/invoices/transactions during this operation.
  perform 1 from public.payment_invoices where fee_structure_id=p_fee for update;
  if exists (select 1 from public.payment_invoices where fee_structure_id=p_fee and student_id<>p_student)
     or exists (select 1 from public.student_enrollments where class_id=f.class_id and academic_session_id=f.academic_session_id and student_id<>p_student and status='active') then
    raise exception 'Other students are linked to this fee structure; deletion refused';
  end if;
  select coalesce(array_agg(id),'{}'::uuid[]) into bills from public.payment_invoices where fee_structure_id=p_fee;
  perform 1 from public.payment_transactions where invoice_id=any(bills) for update;
  select coalesce(array_agg(id),'{}'::uuid[]) into txs from public.payment_transactions where invoice_id=any(bills);
  -- A single receipt can allocate money across multiple term invoices. Never
  -- remove just one fragment of such a receipt.
  if exists (
    select 1 from public.payment_transactions t
    join public.payment_transactions other
      on other.gateway_response->'fee_payment'->>'reference'=t.gateway_response->'fee_payment'->>'reference'
    where (t.id=any(txs)) <> (other.id=any(txs))
  ) or exists (
    select 1 from public.payment_transactions t
    where t.gateway_response->'fee_payment'->>'invoice_id'=any(array(select unnest(bills)::text))
      and not (t.id=any(txs))
  ) or exists (
    select 1 from public.payment_transactions t
    where t.id=any(txs) and t.gateway_response->'fee_payment'->>'invoice_id' is not null
      and not (t.gateway_response->'fee_payment'->>'invoice_id'=any(array(select unnest(bills)::text)))
  ) then raise exception 'Receipt spans multiple fee structures; reconcile the grouped payment first'; end if;

  perform 1 from public.school_fee_checkouts where invoice_id=any(bills) for update;
  perform 1 from public.fee_allocations where transaction_id=any(txs) for update;
  perform 1 from public.fee_refund_events where transaction_id=any(txs) for update;
  perform 1 from public.fee_payment_resolutions where transaction_id=any(txs) for update;
  perform 1 from public.student_fee_adjustments where invoice_id=any(bills) for update;
  snap:=jsonb_build_object(
    'fee',to_jsonb(f),
    'invoices',(select coalesce(jsonb_agg(to_jsonb(i)),'[]') from public.payment_invoices i where id=any(bills)),
    'transactions',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.payment_transactions t where id=any(txs)),
    'allocations',(select coalesce(jsonb_agg(to_jsonb(a)),'[]') from public.fee_allocations a where transaction_id=any(txs)),
    'refunds',(select coalesce(jsonb_agg(to_jsonb(r)),'[]') from public.fee_refund_events r where transaction_id=any(txs)),
    'resolutions',(select coalesce(jsonb_agg(to_jsonb(r)),'[]') from public.fee_payment_resolutions r where transaction_id=any(txs)),
    'adjustments',(select coalesce(jsonb_agg(to_jsonb(a)),'[]') from public.student_fee_adjustments a where invoice_id=any(bills)),
    'checkouts',(select coalesce(jsonb_agg(to_jsonb(c)),'[]') from public.school_fee_checkouts c where invoice_id=any(bills))
  );
  insert into gracemark_finance_private.test_fee_archives(actor_id,student_id,fee_id,snapshot)
    values(p_actor,p_student,p_fee,snap) returning id into archive_id;
  delete from public.fee_refund_events where transaction_id=any(txs);
  delete from public.fee_payment_resolutions where transaction_id=any(txs);
  delete from public.fee_allocations where transaction_id=any(txs);
  delete from public.school_fee_checkouts where invoice_id=any(bills);
  delete from public.student_fee_adjustments where invoice_id=any(bills);
  delete from public.payment_transactions where id=any(txs);
  delete from public.payment_invoices where id=any(bills);
  delete from public.fee_structures where id=p_fee;
  insert into public.audit_logs(action,entity_type,entity_id,actor_user_id,actor_role,summary,metadata)
    values('finance.test_fee_force_delete','fee_structures',p_fee::text,p_actor,'admin',
      'Archived and removed designated test fee; no gateway refund performed',
      jsonb_build_object('archive_id',archive_id,'student_id',p_student,'invoices',cardinality(bills),'transactions',cardinality(txs)));
  return jsonb_build_object('archive_id',archive_id,'invoices',cardinality(bills),'transactions',cardinality(txs));
end $$;
revoke all on function public.force_delete_test_fee(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.force_delete_test_fee(uuid,uuid,uuid) to service_role;
commit;
