create sequence if not exists public.invoice_number_sequence;
alter sequence public.invoice_number_sequence restart with 300;

create or replace function public.allocate_invoice_number(
  p_account_number bigint,
  p_invoice_date timestamptz default now()
)
returns text
language sql
security definer
set search_path = public
as $$
  select format(
    '#INV-%s-%s-%s',
    p_account_number,
    to_char(coalesce(p_invoice_date, now()) at time zone 'America/Tegucigalpa', 'MMDDYYYY'),
    nextval('public.invoice_number_sequence')
  );
$$;

revoke all on function public.allocate_invoice_number(bigint, timestamptz) from public;
grant execute on function public.allocate_invoice_number(bigint, timestamptz) to service_role;

with ranked as (
  select
    p.id,
    format(
      '#INV-%s-%s-%s',
      coalesce(n.numero_cliente::text, 'unknown'),
      to_char(coalesce(p.invoice_sent_at, p.creado_en, now()) at time zone 'America/Tegucigalpa', 'MMDDYYYY'),
      299 + row_number() over (order by coalesce(p.invoice_sent_at, p.creado_en, now()), p.id)
    ) as new_invoice_number
  from public.paquetes_registro p
  left join public.numero_cliente n on n.id = p.numero_cliente_id
  where p.invoice_number is not null
)
update public.paquetes_registro p
set invoice_number = ranked.new_invoice_number
from ranked
where p.id = ranked.id;

select setval(
  'public.invoice_number_sequence',
  greatest(299, 299 + (select count(*) from public.paquetes_registro where invoice_number is not null)),
  true
);
