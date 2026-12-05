-- New prepaid accounts use Caribex's current standard rate.
alter table if exists public.numero_cliente
  alter column prepaid_rate_per_cubic_foot set default 18.00;
