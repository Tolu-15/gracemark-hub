begin;

alter table public.payment_invoices add column if not exists discount_amount numeric(10,2) not null default 0 check (discount_amount >= 0);
alter table public.payment_invoices add column if not exists discount_kind text;

create table if not exists public.student_fee_adjustments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.payment_invoices(id),
  previous_amount numeric(10,2) not null,
  amount numeric(10,2) not null check (amount >= 0),
  kind text not null check (kind in ('discount', 'scholarship')),
  reason text not null check (length(btrim(reason)) between 3 and 1000),
  approved_by uuid not null references public.users(id),
  created_at timestamptz not null default now()
);
alter table public.student_fee_adjustments enable row level security;
revoke all on public.student_fee_adjustments from anon, authenticated;
revoke update, delete, truncate on public.student_fee_adjustments from service_role;
grant select, insert on public.student_fee_adjustments to service_role;
create index if not exists student_fee_adjustments_invoice_idx on public.student_fee_adjustments(invoice_id);
create index if not exists student_fee_adjustments_approver_idx on public.student_fee_adjustments(approved_by);
revoke insert, update, delete on public.payment_invoices from anon, authenticated;

-- Lock the bill so approval and its history commit together. A stale approval cannot
-- overwrite another administrator's adjustment or reduce fees below payments received.
create or replace function public.approve_student_fee_adjustment(
  p_invoice uuid, p_previous numeric, p_amount numeric, p_kind text, p_reason text, p_actor uuid
) returns void language plpgsql security invoker set search_path = '' as $$
declare bill public.payment_invoices; net numeric; next_status public.payment_invoices.status%type;
begin
  if p_amount is null or p_amount < 0 or p_amount <> round(p_amount, 2)
     or p_kind is null or p_kind not in ('discount','scholarship')
     or p_reason is null or length(btrim(p_reason)) not between 3 and 1000 then
    raise exception 'Enter a valid amount, adjustment type and reason';
  end if;
  if not exists (select 1 from public.users where id=p_actor and role='admin') then
    raise exception 'Administrator approval required';
  end if;
  select * into bill from public.payment_invoices where id=p_invoice for update;
  if not found or bill.status not in ('issued','overdue','partially_paid','paid') then
    raise exception 'Choose an issued invoice';
  end if;
  if p_previous is distinct from bill.discount_amount then
    raise exception 'Adjustment changed. Refresh the account and try again';
  end if;
  net := bill.total_amount + bill.discount_amount - p_amount;
  if net < 0 or net < bill.amount_paid then
    raise exception 'Reduction exceeds unpaid fees. Resolve any refund separately';
  end if;
  if net <= bill.amount_paid then next_status := 'paid';
  elsif bill.amount_paid > 0 then next_status := 'partially_paid';
  elsif bill.due_date < current_date then next_status := 'overdue';
  else next_status := 'issued'; end if;
  update public.payment_invoices set
    total_amount=net, discount_amount=p_amount, discount_kind=p_kind,
    status=next_status,
    updated_at=now()
  where id=p_invoice;
  insert into public.student_fee_adjustments(invoice_id,previous_amount,amount,kind,reason,approved_by)
    values(p_invoice,bill.discount_amount,p_amount,p_kind,btrim(p_reason),p_actor);
end;
$$;
revoke all on function public.approve_student_fee_adjustment(uuid,numeric,numeric,text,text,uuid) from public, anon, authenticated;
grant execute on function public.approve_student_fee_adjustment(uuid,numeric,numeric,text,text,uuid) to service_role;
notify pgrst, 'reload schema';
commit;
