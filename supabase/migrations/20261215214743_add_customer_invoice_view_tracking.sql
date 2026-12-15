begin;

alter table public.paquetes_registro
  add column if not exists invoice_viewed_at timestamptz;

comment on column public.paquetes_registro.invoice_viewed_at is
  'First timestamp when the authenticated customer explicitly opened this invoice in the customer portal; email delivery or staff previews do not set it.';

commit;
