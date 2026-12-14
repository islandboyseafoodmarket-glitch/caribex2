alter table public.paquetes_registro
  add column if not exists invoice_date date,
  add column if not exists invoice_number text;

update public.paquetes_registro
set invoice_date = coalesce(invoice_date, (creado_en at time zone 'America/Tegucigalpa')::date),
    invoice_number = coalesce(
      invoice_number,
      'INV-' || to_char((coalesce(creado_en, now()) at time zone 'America/Tegucigalpa')::date, 'YYYYMMDD') || '-' || upper(substr(md5(id::text), 1, 8))
    )
where (upper(coalesce(tipo_paquete, '')) = 'MANUAL_INVOICE'
       or lower(coalesce(nombre_paqueteria, '')) = 'manual invoice'
       or upper(coalesce(tracking, '')) like 'MANUAL-%')
  and (invoice_date is null or invoice_number is null);

create unique index if not exists paquetes_registro_invoice_number_unique
  on public.paquetes_registro (invoice_number)
  where invoice_number is not null;

comment on column public.paquetes_registro.invoice_date is
  'Customer-facing invoice date; manual invoices may use a date selected at creation.';
comment on column public.paquetes_registro.invoice_number is
  'Customer-facing invoice number, separate from shipment tracking.';
