begin;

-- Canonical fee_structures schema. NULL preserves schedules created by older code.
alter table public.fee_structures add column if not exists fee_items jsonb;

create or replace function public.validate_custom_fee_items()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  item jsonb;
  label text;
  value numeric;
  total numeric := 0;
  names text[] := array[]::text[];
  normalized jsonb := '[]'::jsonb;
begin
  if new.fee_items is null then
    return new;
  end if;
  if jsonb_typeof(new.fee_items) <> 'array' then
    raise exception 'Fee items must be a list' using errcode = '23514';
  end if;
  if jsonb_array_length(new.fee_items) not between 1 and 100 then
    raise exception 'Add between 1 and 100 fee items' using errcode = '23514';
  end if;
  for item in select * from jsonb_array_elements(new.fee_items)
  loop
    if jsonb_typeof(item) <> 'object' or
       jsonb_typeof(item->'name') is distinct from 'string' or
       jsonb_typeof(item->'amount') is distinct from 'number' then
      raise exception 'Each fee item needs a name and numeric amount' using errcode = '23514';
    end if;
    label := btrim(item->>'name');
    if length(label) not between 1 and 100 or lower(label) = any(names) then
      raise exception 'Fee names must be distinct and between 1 and 100 characters' using errcode = '23514';
    end if;
    value := (item->>'amount')::numeric;
    if value <= 0 or value <> round(value, 2) then
      raise exception 'Fee amounts must be positive with at most two decimal places' using errcode = '23514';
    end if;
    total := total + value;
    names := array_append(names, lower(label));
    normalized := normalized || jsonb_build_array(jsonb_build_object('name', label, 'amount', value));
  end loop;
  if total > 99999999.99 then
    raise exception 'Fee total exceeds the supported maximum' using errcode = '23514';
  end if;
  new.fee_items := normalized;
  -- Keep the existing generated total and dependent reports intact.
  -- Custom item names are always read from fee_items, never these legacy columns.
  new.tuition_amount := total;
  new.development_levy := 0;
  new.exam_levy := 0;
  return new;
end;
$$;

revoke all on function public.validate_custom_fee_items() from public;

drop trigger if exists validate_custom_fee_items on public.fee_structures;
create trigger validate_custom_fee_items
before insert or update on public.fee_structures
for each row execute function public.validate_custom_fee_items();

notify pgrst, 'reload schema';
commit;
