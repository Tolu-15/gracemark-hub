begin;

-- Automatic billing operates on the canonical fee schedule/enrollment tables.
-- No public RPC or browser access to invoice writes is introduced.
create schema if not exists gracemark_billing_private;
revoke all on schema gracemark_billing_private from public, anon, authenticated, service_role;

create or replace function gracemark_billing_private.current_period()
returns table(session_id uuid, session_name text, term_code text)
language sql stable set search_path = '' as $$
  select a.id, a.name, coalesce(s.current_term::text, 'term1')
  from public.app_settings s
  join public.academic_sessions a on a.id = s.current_session_id
    or (s.current_session_id is null and a.name = to_jsonb(s)->>'current_session')
    or (s.current_session_id is null and nullif(to_jsonb(s)->>'current_session','') is null and a.is_current)
  limit 1
$$;

-- All callers are trusted table triggers or the migration owner. Use the existing
-- enrollment/schedule unique key and do not create a second bill for a class transfer.
create or replace function gracemark_billing_private.issue_schedule(p_fee uuid, p_enrollment uuid default null)
returns integer language plpgsql set search_path = '' as $$
declare f public.fee_structures; period record; inserted integer;
begin
  select * into f from public.fee_structures where id = p_fee;
  if not found or f.total_amount <= 0 then return 0; end if;
  select * into period from gracemark_billing_private.current_period();
  if not found then return 0; end if;
  -- Never create new historical debt automatically. Future explicitly saved
  -- schedules may be issued, but historical periods require separate review.
  if not exists (
    select 1 from public.academic_sessions a where a.id=f.academic_session_id
    and (a.name > period.session_name or
      (a.id=period.session_id and f.term::text >= period.term_code))
  ) then return 0; end if;

  insert into public.payment_invoices
    (invoice_number,enrollment_id,student_id,fee_structure_id,total_amount,due_date,status)
  select 'INV-' || replace(f.academic_session_id::text,'-','') || '-' ||
    upper(f.term::text) || '-' || upper(replace(gen_random_uuid()::text,'-','')),
    e.id,e.student_id,f.id,f.total_amount,f.due_date,
    (case when f.due_date < current_date then 'overdue' else 'issued' end)::public.payment_status_enum
  from public.student_enrollments e
  where e.academic_session_id=f.academic_session_id and e.class_id=f.class_id
    and e.status='active' and (p_enrollment is null or e.id=p_enrollment)
    and not exists (
      select 1 from public.payment_invoices i
      join public.fee_structures old_fee on old_fee.id=i.fee_structure_id
      where i.enrollment_id=e.id and old_fee.academic_session_id=f.academic_session_id
        and old_fee.term=f.term
    )
  on conflict (enrollment_id,fee_structure_id) do nothing;
  get diagnostics inserted = row_count;
  if inserted > 0 then
    insert into public.audit_logs(action,entity_type,entity_id,actor_role,summary,metadata)
    values ('finance.auto_billing','fee_structures',f.id::text,current_user,
      'Automatically issued student invoices',jsonb_build_object('count',inserted,'term',f.term));
  end if;
  return inserted;
end $$;

create or replace function gracemark_billing_private.on_fee_saved()
returns trigger language plpgsql security definer set search_path = '' as $$
declare bill public.payment_invoices; net numeric; next_status public.payment_status_enum;
begin
  -- Serialize billing reconciliation across schedule/enrollment/period events.
  perform pg_advisory_xact_lock(183540, 1);
  if tg_op='UPDATE' then
    if (new.academic_session_id,new.class_id,new.term) is distinct from
       (old.academic_session_id,old.class_id,old.term)
       and exists(select 1 from public.payment_invoices where fee_structure_id=new.id)
    then raise exception 'Cannot move a billed fee to another class, term or session'; end if;

    if new.total_amount is distinct from old.total_amount or new.due_date is distinct from old.due_date then
      for bill in select * from public.payment_invoices where fee_structure_id=new.id
        and status not in ('draft','cancelled') order by id for update
      loop
        net := greatest(0,new.total_amount-bill.discount_amount);
        if net < bill.amount_paid then
          raise exception 'Fee reduction would put an invoice below credited payments; reconcile refunds first';
        end if;
        if net <= bill.amount_paid then next_status := 'paid';
        elsif bill.amount_paid > 0 then next_status := 'partially_paid';
        elsif new.due_date < current_date then next_status := 'overdue';
        else next_status := 'issued'; end if;
        update public.payment_invoices set total_amount=net,due_date=new.due_date,
          status=next_status,updated_at=now() where id=bill.id;
      end loop;
    end if;
  end if;
  perform gracemark_billing_private.issue_schedule(new.id);
  return new;
end $$;

create or replace function gracemark_billing_private.on_enrollment_saved()
returns trigger language plpgsql security definer set search_path = '' as $$
declare f record;
begin
  if new.status <> 'active' then return new; end if;
  perform pg_advisory_xact_lock(183540, 1);
  for f in select id from public.fee_structures
    where academic_session_id=new.academic_session_id and class_id=new.class_id order by id
  loop
    perform gracemark_billing_private.issue_schedule(f.id,new.id);
  end loop;
  return new;
end $$;

create or replace function gracemark_billing_private.issue_current_period()
returns void language plpgsql set search_path = '' as $$
declare f record;
begin
  perform pg_advisory_xact_lock(183540, 1);
  for f in select fs.id from public.fee_structures fs
    join gracemark_billing_private.current_period() p
      on fs.academic_session_id=p.session_id and fs.term::text=p.term_code
    order by fs.id
  loop
    perform gracemark_billing_private.issue_schedule(f.id);
  end loop;
end $$;

create or replace function gracemark_billing_private.on_period_saved()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform gracemark_billing_private.issue_current_period();
  return new;
end $$;

revoke all on all functions in schema gracemark_billing_private from public, anon, authenticated, service_role;
drop trigger if exists gracemark_auto_bill_fee on public.fee_structures;
create trigger gracemark_auto_bill_fee after insert or update on public.fee_structures
for each row execute function gracemark_billing_private.on_fee_saved();
drop trigger if exists gracemark_auto_bill_enrollment on public.student_enrollments;
create trigger gracemark_auto_bill_enrollment after insert or update of status,class_id,academic_session_id on public.student_enrollments
for each row execute function gracemark_billing_private.on_enrollment_saved();
drop trigger if exists gracemark_auto_bill_period on public.app_settings;
create trigger gracemark_auto_bill_period after insert or update on public.app_settings
for each row execute function gracemark_billing_private.on_period_saved();

-- Backfill only the current period, leaving all existing invoices untouched.
do $$ begin
  if not exists(select 1 from gracemark_billing_private.current_period())
    and exists(select 1 from public.fee_structures) then
    raise exception 'Configure the current academic session and term before automatic billing';
  end if;
end $$;
select gracemark_billing_private.issue_current_period();

commit;
