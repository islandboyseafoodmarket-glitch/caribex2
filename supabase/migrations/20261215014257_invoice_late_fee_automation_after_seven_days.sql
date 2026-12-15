begin;

create extension if not exists pg_cron;

-- This timestamp defines the rollout boundary: only invoices sent afterward
-- can receive the new automatic or manual late-fee behavior.
create table if not exists public.invoice_late_fee_automation_config (
  singleton boolean primary key default true check (singleton),
  enabled_after timestamptz not null default clock_timestamp()
);
alter table public.invoice_late_fee_automation_config enable row level security;
revoke all on table public.invoice_late_fee_automation_config from public, anon, authenticated, service_role;
insert into public.invoice_late_fee_automation_config (singleton)
values (true)
on conflict (singleton) do nothing;

create or replace function public.apply_invoice_late_fee(p_invoice_id uuid)
returns table (
  invoice_id uuid,
  tracking text,
  late_fee_amount numeric,
  billing_subtotal numeric,
  billing_tax numeric,
  billing_total numeric,
  paid numeric,
  balance numeric,
  invoice_sent_at timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_invoice public.paquetes_registro%rowtype;
  v_checkin public.paquetes_checkin%rowtype;
  v_paid numeric(14,2);
  v_balance numeric(14,2);
  v_fee numeric(14,2);
  v_line text;
  v_automation_enabled_after timestamptz;
begin
  if p_invoice_id is null then
    raise exception using errcode = '22023', message = 'INVOICE_ID_REQUIRED';
  end if;

  -- The invoice lock serializes late-fee calls with one another and with ledger
  -- payment RPCs, which acquire the same row lock before changing payment state.
  select * into v_invoice
  from public.paquetes_registro
  where id = p_invoice_id
  for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'INVOICE_NOT_FOUND';
  end if;

  if v_invoice.billing_total is null or v_invoice.billing_total < 0
     or v_invoice.billing_subtotal is null then
    raise exception using errcode = 'P0001', message = 'INVOICE_TOTAL_REQUIRED';
  end if;
  if v_invoice.invoice_sent_at is null then
    raise exception using errcode = 'P0001', message = 'INVOICE_SENT_TIMESTAMP_REQUIRED';
  end if;
  select c.enabled_after
    into v_automation_enabled_after
  from public.invoice_late_fee_automation_config c
  where c.singleton = true;
  if not found or v_automation_enabled_after is null then
    raise exception using errcode = 'P0001', message = 'INVOICE_LATE_FEE_AUTOMATION_CONFIG_MISSING';
  end if;
  if v_invoice.invoice_sent_at <= v_automation_enabled_after then
    raise exception using errcode = 'P0001', message = 'INVOICE_SENT_BEFORE_LATE_FEE_ROLLOUT';
  end if;
  -- Match the app's America/Tegucigalpa calendar date; the send day is day zero.
  if timezone('America/Tegucigalpa', v_invoice.invoice_sent_at)::date + 7
      > timezone('America/Tegucigalpa', clock_timestamp())::date then
    raise exception using errcode = 'P0001', message = 'INVOICE_NOT_SEVEN_DAYS_OVERDUE';
  end if;
  if upper(coalesce(v_invoice.invoice_status::text, '')) = 'PAID' then
    raise exception using errcode = 'P0001', message = 'INVOICE_ALREADY_PAID';
  end if;

  select b.paid, b.balance
    into v_paid, v_balance
  from public.invoice_payment_balances b
  where b.invoice_id = p_invoice_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_BALANCE_MISSING';
  end if;
  if coalesce(v_balance, 0) <= 0 then
    raise exception using errcode = 'P0001', message = 'INVOICE_NO_OUTSTANDING_BALANCE';
  end if;

  select c.* into v_checkin
  from public.paquetes_checkin c
  where c.paquete_id = p_invoice_id
  order by c.creado_en desc nulls last, c.id desc
  limit 1
  for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'INVOICE_CHECKIN_REQUIRED';
  end if;
  if exists (
    select 1 from public.paquetes_checkin as c
    where c.paquete_id = p_invoice_id
      and coalesce(c.cargos_adicionales, '') ~* 'late\s+fee\s*\(\s*5\s*%\s*\)'
  ) then
    raise exception using errcode = 'P0001', message = 'LATE_FEE_ALREADY_APPLIED';
  end if;

  -- Keep cent precision and do not alter billing_tax: this surcharge is not
  -- subject to the handling/tax percentage again.
  v_fee := round(v_invoice.billing_total * 0.05, 2)::numeric(14,2);
  if v_fee <= 0 then
    raise exception using errcode = 'P0001', message = 'LATE_FEE_AMOUNT_TOO_SMALL';
  end if;
  v_line := 'Late fee (5%) (+$' || to_char(v_fee, 'FM999999999999990.00') || ')';

  update public.paquetes_checkin
  set cargos_adicionales = case
    when nullif(btrim(coalesce(v_checkin.cargos_adicionales, '')), '') is null then v_line
    else btrim(v_checkin.cargos_adicionales) || ', ' || v_line
  end
  where id = v_checkin.id;

  update public.paquetes_registro as p
  set billing_subtotal = p.billing_subtotal + v_fee,
      billing_total = p.billing_total + v_fee
  where p.id = p_invoice_id
  returning p.* into v_invoice;

  -- Re-read the view after the total update so the returned balance reflects
  -- the late fee while paid remains the immutable ledger sum.
  select b.paid, b.balance
    into v_paid, v_balance
  from public.invoice_payment_balances b
  where b.invoice_id = p_invoice_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_BALANCE_MISSING';
  end if;

  return query select v_invoice.id, v_invoice.tracking::text, v_fee,
    v_invoice.billing_subtotal::numeric, v_invoice.billing_tax::numeric,
    v_invoice.billing_total::numeric, v_paid::numeric, v_balance::numeric,
    v_invoice.invoice_sent_at;
end;
$$;

revoke all on function public.apply_invoice_late_fee(uuid) from public, anon, authenticated, service_role;
grant execute on function public.apply_invoice_late_fee(uuid) to service_role;

create or replace function public.run_invoice_late_fee_automation()
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_candidate record;
  v_result record;
  v_applied_count integer := 0;
  v_skipped_count integer := 0;
  v_fee_applied boolean;
  v_automation_enabled_after timestamptz;
begin
  select c.enabled_after
    into v_automation_enabled_after
  from public.invoice_late_fee_automation_config c
  where c.singleton = true;
  if not found or v_automation_enabled_after is null then
    raise exception using errcode = 'P0001', message = 'INVOICE_LATE_FEE_AUTOMATION_CONFIG_MISSING';
  end if;

  for v_candidate in
    select p.id
    from public.paquetes_registro p
    join public.invoice_payment_balances b on b.invoice_id = p.id
    where p.invoice_sent_at > v_automation_enabled_after
      and timezone('America/Tegucigalpa', p.invoice_sent_at)::date + 7
          <= timezone('America/Tegucigalpa', clock_timestamp())::date
      and p.billing_total is not null
      and p.billing_total >= 0
      and round(p.billing_total * 0.05, 2) > 0
      and p.billing_subtotal is not null
      and upper(coalesce(p.invoice_status::text, '')) <> 'PAID'
      and coalesce(b.balance, 0) > 0
      and exists (
        select 1 from public.paquetes_checkin c
        where c.paquete_id = p.id
      )
      and not exists (
        select 1 from public.paquetes_checkin c
        where c.paquete_id = p.id
          and coalesce(c.cargos_adicionales, '') ~* 'late\s+fee\s*\(\s*5\s*%\s*\)'
      )
    order by p.invoice_sent_at, p.id
  loop
    v_fee_applied := false;
    begin
      select * into v_result
      from public.apply_invoice_late_fee(v_candidate.id);
      v_fee_applied := found;
    exception when sqlstate 'P0001' then
      -- A payment/status/fee race or a newly ineligible invoice is a safe skip.
      v_skipped_count := v_skipped_count + 1;
    end;

    if v_fee_applied then
      -- Keep the charge and its system audit record in the same transaction.
      insert into public.staff_action_logs (
        actor_id, actor_name, actor_email, actor_role, action, entity_type,
        entity_id, tracking, success, details
      ) values (
        null,
        'Invoice late-fee automation',
        null,
        'system',
        'invoice_late_fee_applied',
        'paquetes_registro',
        v_result.invoice_id,
        v_result.tracking,
        true,
        jsonb_build_object(
          'source', 'database_cron_invoice_late_fee_automation',
          'late_fee_amount', v_result.late_fee_amount,
          'billing_subtotal', v_result.billing_subtotal,
          'billing_tax', v_result.billing_tax,
          'billing_total', v_result.billing_total,
          'paid', v_result.paid,
          'balance', v_result.balance,
          'invoice_sent_at', v_result.invoice_sent_at,
          'automation_enabled_after', v_automation_enabled_after,
          'overdue_days', 7
        )
      );
      v_applied_count := v_applied_count + 1;
    end if;
  end loop;

  raise notice 'Invoice late-fee automation finished: % applied, % skipped.',
    v_applied_count, v_skipped_count;
  return v_applied_count;
end;
$$;

revoke all on function public.run_invoice_late_fee_automation() from public, anon, authenticated, service_role;

-- Supabase Cron replaces the existing job when the same name is scheduled again.
select cron.schedule(
  'caribex_invoice_late_fee_automation',
  '0 * * * *',
  'select public.run_invoice_late_fee_automation();'
);

commit;
