-- Customer-facing manual invoice date. Invoice number allocation and its unique index
-- are already provided by the existing invoice-number schema migration.
alter table public.paquetes_registro
  add column if not exists invoice_date date;

update public.paquetes_registro
set invoice_date = (coalesce(creado_en, now()) at time zone 'America/Tegucigalpa')::date
where invoice_date is null
  and (upper(coalesce(tipo_paquete, '')) = 'MANUAL_INVOICE'
       or lower(coalesce(nombre_paqueteria, '')) = 'manual invoice'
       or upper(coalesce(tracking, '')) like 'MANUAL-%');

comment on column public.paquetes_registro.invoice_date is
  'Customer-facing invoice date; manual invoices may use a date selected at creation.';
