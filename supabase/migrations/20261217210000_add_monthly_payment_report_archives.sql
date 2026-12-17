begin;

create table if not exists public.monthly_payment_report_archives (
  id uuid primary key default gen_random_uuid(),
  period_start date not null,
  period_end date not null,
  generated_at timestamptz not null default now(),
  generated_by text not null default 'monthly_payment_closing_cron',
  record_count integer not null default 0 check (record_count >= 0),
  payment_count integer not null default 0 check (payment_count >= 0),
  reversal_count integer not null default 0 check (reversal_count >= 0),
  payment_amount numeric(14,2) not null default 0,
  reversal_amount numeric(14,2) not null default 0,
  net_amount numeric(14,2) not null default 0,
  storage_paths jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint monthly_payment_report_archives_period_check check (period_start <= period_end),
  constraint monthly_payment_report_archives_period_unique unique (period_start, period_end)
);

comment on table public.monthly_payment_report_archives is
  'Immutable monthly closing manifests for active payment-ledger reports. Archived files are stored privately in Supabase Storage.';

create or replace function public.prevent_monthly_payment_report_archive_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  raise exception using errcode = '55000', message = 'MONTHLY_PAYMENT_REPORT_ARCHIVE_IMMUTABLE';
end;
$$;

drop trigger if exists monthly_payment_report_archives_immutable_trigger
on public.monthly_payment_report_archives;
create trigger monthly_payment_report_archives_immutable_trigger
before update or delete on public.monthly_payment_report_archives
for each row execute function public.prevent_monthly_payment_report_archive_mutation();

alter table public.monthly_payment_report_archives enable row level security;
drop policy if exists monthly_payment_report_archives_admin_select on public.monthly_payment_report_archives;
create policy monthly_payment_report_archives_admin_select
on public.monthly_payment_report_archives
for select to authenticated
using (exists (select 1 from public.administradores a where a.id = auth.uid()));

revoke all on function public.prevent_monthly_payment_report_archive_mutation() from public, anon, authenticated, service_role;
revoke all on table public.monthly_payment_report_archives from anon, authenticated;
grant select on table public.monthly_payment_report_archives to authenticated;
revoke all on table public.monthly_payment_report_archives from service_role;
grant select, insert on table public.monthly_payment_report_archives to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('monthly-payment-reports', 'monthly-payment-reports', false, 26214400, array['application/pdf', 'text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']::text[])
on conflict (id) do update set public = false, file_size_limit = 26214400, allowed_mime_types = excluded.allowed_mime_types;

create index if not exists monthly_payment_report_archives_generated_idx
  on public.monthly_payment_report_archives (generated_at desc, period_start desc);

commit;
