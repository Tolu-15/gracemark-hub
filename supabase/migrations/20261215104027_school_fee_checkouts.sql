create table public.school_fee_checkouts (
 reference text primary key,
 student_id uuid not null references public.students(id),
 invoice_id uuid not null references public.payment_invoices(id),
 amount_kobo bigint not null check (amount_kobo >= 10000),
 mode text not null check (mode in ('test','live')),
 created_at timestamptz not null default now()
);
alter table public.school_fee_checkouts enable row level security;
revoke all on public.school_fee_checkouts from public, anon, authenticated, service_role;
grant select, insert on public.school_fee_checkouts to service_role;
notify pgrst, 'reload schema';
