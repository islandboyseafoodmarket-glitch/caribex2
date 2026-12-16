begin;

alter table public.paquetes_registro
  add column if not exists invoice_email_opened_at timestamptz;

comment on column public.paquetes_registro.invoice_email_opened_at is
  'First estimated time an invoice email tracking image was requested; email clients may block or prefetch images. Distinct from authenticated portal invoice_viewed_at.';

create table if not exists public.invoice_email_open_tracking (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  invoice_ids uuid[] not null,
  opened_at timestamptz,
  created_at timestamptz not null default now(),
  constraint invoice_email_open_tracking_invoice_ids_nonempty
    check (cardinality(invoice_ids) > 0)
);

comment on table public.invoice_email_open_tracking is
  'Maps an opaque per-email tracking token to invoice records; stores only a one-time open timestamp and no recipient or user-agent data.';

alter table public.invoice_email_open_tracking enable row level security;
revoke all on table public.invoice_email_open_tracking from anon, authenticated;
grant all on table public.invoice_email_open_tracking to service_role;

commit;
