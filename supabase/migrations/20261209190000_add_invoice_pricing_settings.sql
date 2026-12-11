create table if not exists public.invoice_pricing_settings (
  id boolean primary key default true check (id),
  handling_fee_percent numeric(6,3) not null default 15.000 check (handling_fee_percent >= 0 and handling_fee_percent <= 100),
  business_cubic_foot_rate numeric(10,2) not null default 18.00 check (business_cubic_foot_rate > 0),
  prepaid_cubic_foot_rate numeric(10,2) not null default 18.00 check (prepaid_cubic_foot_rate > 0),
  fragile_cubic_foot_rate numeric(10,2) not null default 25.00 check (fragile_cubic_foot_rate > 0),
  consolidation_fee numeric(10,2) not null default 2.50 check (consolidation_fee >= 0),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

insert into public.invoice_pricing_settings (id)
values (true)
on conflict (id) do nothing;

alter table public.invoice_pricing_settings enable row level security;

create policy "Admins can read invoice pricing settings"
  on public.invoice_pricing_settings for select
  using (exists (select 1 from public.administradores where id = auth.uid()));

create policy "Admins can update invoice pricing settings"
  on public.invoice_pricing_settings for update
  using (exists (select 1 from public.administradores where id = auth.uid()))
  with check (exists (select 1 from public.administradores where id = auth.uid()));
