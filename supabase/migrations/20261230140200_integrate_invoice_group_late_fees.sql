-- Caribex compatibility bridge for the approved seven-day late-fee policy.
--
-- This migration intentionally does not create pg_cron, reset the rollout
-- boundary, or reschedule the existing job.  It only replaces the two guards
-- and the two approved late-fee functions that otherwise become incompatible
-- with base-v2/group snapshots.
begin;

-- The workflow migration already allows workflow_rpc.  Keep that context
-- and add a narrowly-scoped late-fee context; no other monetary write path is
-- relaxed here.
create or replace function public.guard_invoice_base_v2_mutation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if current_setting('caribex.billing_write', true) in (
    'billing_rpc', 'manual_invoice_v2', 'group_snapshot',
    'workflow_rpc', 'late_fee_rpc'
  ) then
    return new;
  end if;
  if tg_op = 'UPDATE' and (
    new.billing_base_snapshot is distinct from old.billing_base_snapshot
    or new.billing_extras_snapshot is distinct from old.billing_extras_snapshot
    or new.handling_enabled is distinct from old.handling_enabled
    or new.handling_rate_snapshot is distinct from old.handling_rate_snapshot
    or new.billing_calculation_version is distinct from old.billing_calculation_version
    or new.billing_calculated_at is distinct from old.billing_calculated_at
    or new.billing_lines is distinct from old.billing_lines
    or new.billing_subtotal is distinct from old.billing_subtotal
    or new.billing_tax is distinct from old.billing_tax
    or new.billing_total is distinct from old.billing_total
  ) then
    if exists (select 1 from public.invoice_payment_group_members m where m.invoice_id = old.id) then
      raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED';
    end if;
    if old.billing_total is not null and old.billing_calculation_version is distinct from 'base-v2' then
      raise exception using errcode = 'P0001', message = 'INVOICE_BILLING_REVIEW_REQUIRED';
    end if;
    if new.billing_total is not null and new.billing_calculation_version is distinct from 'base-v2' then
      raise exception using errcode = '42501', message = 'INVOICE_BILLING_SNAPSHOT_REQUIRED';
    end if;
    if old.billing_calculation_version = 'base-v2' then
      raise exception using errcode = '42501', message = 'INVOICE_BILLING_RPC_REQUIRED';
    end if;
    -- Legacy rows may be explicitly reviewed by the billing RPC, but no
    -- direct snapshot-only or monetary write is an approved fallback.
    raise exception using errcode = '42501', message = 'INVOICE_BILLING_RPC_REQUIRED';
  end if;
  return new;
end;
$$;

-- Fail closed even for owner/service-role direct DML.  The approved group
-- creation/payment/late-fee functions set group_rpc transaction-locally.
create or replace function public.prevent_invoice_payment_group_mutation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op <> 'INSERT'
     and current_setting('caribex.group_write', true) is distinct from 'group_rpc' then
    raise exception using errcode = '42501', message = 'Invoice payment groups are immutable';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- Late-fee application may revise only the payable/all-invoice snapshots.  It
-- can never move a member, change its ordinal, change the group, or delete a
-- member.  Normal writes retain the original post-ledger freeze behavior.
create or replace function public.guard_invoice_payment_group_membership()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('caribex.billing_write', true) = 'late_fee_rpc' then
      raise exception using errcode = '42501', message = 'INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED';
    end if;
    if exists (
      select 1 from public.invoice_payment_entries e
      where e.payment_group_id = old.group_id
    ) then
      raise exception using errcode = '42501', message = 'INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED';
    end if;
    return old;
  end if;

  if current_setting('caribex.billing_write', true) = 'late_fee_rpc' then
    if new.group_id is distinct from old.group_id
       or new.invoice_id is distinct from old.invoice_id
       or new.ordinal is distinct from old.ordinal
       or new.billing_tax_snapshot is distinct from old.billing_tax_snapshot
       or new.created_at is distinct from old.created_at then
      raise exception using errcode = '42501', message = 'INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED';
    end if;
    return new;
  end if;

  if exists (
    select 1 from public.invoice_payment_entries e
    where e.payment_group_id = old.group_id
  ) then
    raise exception using errcode = '42501', message = 'INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED';
  end if;
  return new;
end;
$$;

drop trigger if exists invoice_payment_group_membership_guard on public.invoice_payment_group_members;
create trigger invoice_payment_group_membership_guard
before update or delete on public.invoice_payment_group_members
for each row execute function public.guard_invoice_payment_group_membership();

-- One row is returned for both ungrouped and grouped applications.  For a
-- group, ordinal 1 is the stable parent/anchor established by ensure_invoice_group.
-- The complete fee is anchored there; this is cent-exact, deterministic, and
-- avoids inventing child-level late fees.  Child check-ins receive a zero-dollar
-- explanatory marker solely to make the group application idempotent.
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
  v_anchor public.paquetes_registro%rowtype;
  v_group public.invoice_payment_groups%rowtype;
  v_group_id uuid;
  v_checkin public.paquetes_checkin%rowtype;
  v_member record;
  v_paid numeric(14,2);
  v_balance numeric(14,2);
  v_fee numeric(14,2);
  v_line text;
  v_child_line text;
  v_boundary timestamptz;
  v_previous_group_total numeric(14,2);
  v_previous_anchor_allocation numeric(14,2);
  v_anchor_is_v2 boolean;
  v_lines jsonb;
  v_member_count integer;
  v_checkin_count integer;
begin
  if p_invoice_id is null then
    raise exception using errcode = '22023', message = 'INVOICE_ID_REQUIRED';
  end if;

  -- Group payment RPCs lock the group before members.  Taking that same group
  -- lock first prevents a second late-fee caller from observing a half update.
  select m.group_id
    into v_group_id
  from public.invoice_payment_group_members m
  where m.invoice_id = p_invoice_id
  limit 1;

  if v_group_id is not null then
    select * into v_group
    from public.invoice_payment_groups
    where id = v_group_id
    for update;
    if not found then
      raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_GROUP_NOT_FOUND';
    end if;

    -- Lock all member invoices in UUID order, while retaining ordinal 1 as the
    -- application anchor.  No ledger row is updated or rewritten.
    for v_member in
      select m.invoice_id, m.ordinal
      from public.invoice_payment_group_members m
      where m.group_id = v_group_id
      order by m.invoice_id
      for update
    loop
      perform 1
      from public.paquetes_registro p
      where p.id = v_member.invoice_id
      for update;
    end loop;

    select p.* into v_invoice
    from public.paquetes_registro p
    where p.id = p_invoice_id;
    if not found then
      raise exception using errcode = 'P0001', message = 'INVOICE_NOT_FOUND';
    end if;
    select p.* into v_anchor
    from public.invoice_payment_group_members m
    join public.paquetes_registro p on p.id = m.invoice_id
    where m.group_id = v_group_id and m.ordinal = 1;
    if not found then
      raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_GROUP_NOT_FOUND';
    end if;
    if exists (
      select 1
      from public.invoice_payment_group_members m
      join public.paquetes_registro p on p.id = m.invoice_id
      where m.group_id = v_group_id
        and p.numero_cliente_id is distinct from v_anchor.numero_cliente_id
    ) or (v_group.customer_id is not null and v_group.customer_id is distinct from v_anchor.numero_cliente_id) then
      raise exception using errcode = 'P0001', message = 'INVALID_BILLING_INPUT';
    end if;
  else
    select * into v_invoice
    from public.paquetes_registro
    where id = p_invoice_id
    for update;
    if not found then
      raise exception using errcode = 'P0001', message = 'INVOICE_NOT_FOUND';
    end if;
    v_anchor := v_invoice;
  end if;

  select c.enabled_after
    into v_boundary
  from public.invoice_late_fee_automation_config c
  where c.singleton = true;
  if not found or v_boundary is null then
    raise exception using errcode = 'P0001', message = 'INVOICE_LATE_FEE_AUTOMATION_CONFIG_MISSING';
  end if;

  -- Match the approved policy exactly: the send day is day zero and the
  -- America/Tegucigalpa calendar date is authoritative.
  if v_invoice.invoice_sent_at is null then
    raise exception using errcode = 'P0001', message = 'INVOICE_SENT_TIMESTAMP_REQUIRED';
  end if;
  if v_invoice.invoice_sent_at <= v_boundary then
    raise exception using errcode = 'P0001', message = 'INVOICE_SENT_BEFORE_LATE_FEE_ROLLOUT';
  end if;
  if timezone('America/Tegucigalpa', v_invoice.invoice_sent_at)::date + 7
      > timezone('America/Tegucigalpa', clock_timestamp())::date then
    raise exception using errcode = 'P0001', message = 'INVOICE_NOT_SEVEN_DAYS_OVERDUE';
  end if;

  if v_group_id is not null then
    -- A grouped application is eligible only when every member belongs to the
    -- existing rollout and seven-day boundary; this prevents a child from
    -- advancing a group whose other invoice is still pre-rollout/not overdue.
    if exists (
      select 1
      from public.invoice_payment_group_members m
      join public.paquetes_registro p on p.id = m.invoice_id
      where m.group_id = v_group_id
        and (p.invoice_sent_at is null or p.invoice_sent_at <= v_boundary)
    ) then
      raise exception using errcode = 'P0001', message = 'INVOICE_SENT_BEFORE_LATE_FEE_ROLLOUT';
    end if;
    if exists (
      select 1
      from public.invoice_payment_group_members m
      join public.paquetes_registro p on p.id = m.invoice_id
      where m.group_id = v_group_id
        and timezone('America/Tegucigalpa', p.invoice_sent_at)::date + 7
            > timezone('America/Tegucigalpa', clock_timestamp())::date
    ) then
      raise exception using errcode = 'P0001', message = 'INVOICE_NOT_SEVEN_DAYS_OVERDUE';
    end if;
  end if;

  if v_group_id is null then
    if v_invoice.billing_total is null or v_invoice.billing_total < 0
       or v_invoice.billing_subtotal is null then
      raise exception using errcode = 'P0001', message = 'INVOICE_TOTAL_REQUIRED';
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
    if exists (
      select 1 from public.paquetes_checkin c
      where c.paquete_id = p_invoice_id
        and coalesce(c.cargos_adicionales, '') ~* 'late\s+fee\s*\(\s*5\s*%\s*\)'
    ) then
      raise exception using errcode = 'P0001', message = 'LATE_FEE_ALREADY_APPLIED';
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

    v_fee := round(v_invoice.billing_total * 0.05, 2)::numeric(14,2);
    if v_fee <= 0 then
      raise exception using errcode = 'P0001', message = 'LATE_FEE_AMOUNT_TOO_SMALL';
    end if;
    v_line := 'Late fee (5%) (+$' || to_char(v_fee, 'FM999999999999990.00') || ')';

    perform set_config('caribex.billing_write', 'late_fee_rpc', true);
    update public.paquetes_checkin
    set cargos_adicionales = case
      when nullif(btrim(coalesce(v_checkin.cargos_adicionales, '')), '') is null then v_line
      else btrim(v_checkin.cargos_adicionales) || ', ' || v_line
    end
    where id = v_checkin.id;

    v_anchor_is_v2 := v_invoice.billing_calculation_version = 'base-v2'
      and v_invoice.billing_base_snapshot is not null
      and v_invoice.billing_extras_snapshot is not null
      and v_invoice.handling_enabled is not null
      and v_invoice.handling_rate_snapshot is not null;
    if v_anchor_is_v2 then
      v_lines := case
        when jsonb_typeof(v_invoice.billing_lines) = 'array' then
          coalesce(v_invoice.billing_lines, '[]'::jsonb)
            || jsonb_build_array(jsonb_build_object('type', 'LATE_FEE', 'description', 'Late fee (5%)', 'amount', v_fee))
        when jsonb_typeof(v_invoice.billing_lines) = 'object' then
          coalesce(v_invoice.billing_lines, '{}'::jsonb)
            || jsonb_build_object('late_fee', jsonb_build_object('type', 'LATE_FEE', 'description', 'Late fee (5%)', 'amount', v_fee))
        else
          jsonb_build_array(jsonb_build_object('type', 'LATE_FEE', 'description', 'Late fee (5%)', 'amount', v_fee))
      end;
      update public.paquetes_registro p
      set billing_extras_snapshot = p.billing_extras_snapshot + v_fee,
          billing_subtotal = p.billing_subtotal + v_fee,
          billing_total = p.billing_total + v_fee,
          billing_lines = v_lines
      where p.id = p_invoice_id
      returning p.* into v_invoice;
    else
      -- Legacy rows intentionally retain NULL base-v2 snapshots.
      update public.paquetes_registro p
      set billing_subtotal = p.billing_subtotal + v_fee,
          billing_total = p.billing_total + v_fee
      where p.id = p_invoice_id
      returning p.* into v_invoice;
    end if;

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
    return;
  end if;

  -- Group guard: a PAID member or a fully paid group remains ineligible, but a
  -- legitimately partially paid group may receive its one-time fee.
  if exists (
    select 1
    from public.invoice_payment_group_members m
    join public.paquetes_registro p on p.id = m.invoice_id
    where m.group_id = v_group_id
      and upper(coalesce(p.invoice_status::text, '')) = 'PAID'
  ) then
    raise exception using errcode = 'P0001', message = 'INVOICE_ALREADY_PAID';
  end if;
  if v_group.total_amount is null or v_group.total_amount < 0
     or v_anchor.billing_subtotal is null then
    raise exception using errcode = 'P0001', message = 'INVOICE_TOTAL_REQUIRED';
  end if;

  select count(*) into v_member_count
  from public.invoice_payment_group_members m
  where m.group_id = v_group_id;
  select count(*) into v_checkin_count
  from public.invoice_payment_group_members m
  where m.group_id = v_group_id
    and exists (select 1 from public.paquetes_checkin c where c.paquete_id = m.invoice_id);
  if v_checkin_count <> v_member_count then
    raise exception using errcode = 'P0001', message = 'INVOICE_CHECKIN_REQUIRED';
  end if;
  if exists (
    select 1
    from public.invoice_payment_group_members m
    join public.paquetes_checkin c on c.paquete_id = m.invoice_id
    where m.group_id = v_group_id
      and coalesce(c.cargos_adicionales, '') ~* 'late\s+fee\s*\(\s*5\s*%\s*\)'
  ) then
    raise exception using errcode = 'P0001', message = 'LATE_FEE_ALREADY_APPLIED';
  end if;

  select coalesce(sum(public.invoice_ledger_paid(m.invoice_id)), 0)::numeric(14,2)
    into v_paid
  from public.invoice_payment_group_members m
  where m.group_id = v_group_id;
  v_balance := greatest(v_group.total_amount - v_paid, 0)::numeric(14,2);
  if v_balance <= 0 then
    raise exception using errcode = 'P0001', message = 'INVOICE_NO_OUTSTANDING_BALANCE';
  end if;

  -- The group total is the only fee base.  Apply it once and anchor all cents
  -- to ordinal 1; other members receive zero-dollar explanatory markers.
  v_fee := round(v_group.total_amount * 0.05, 2)::numeric(14,2);
  if v_fee <= 0 then
    raise exception using errcode = 'P0001', message = 'LATE_FEE_AMOUNT_TOO_SMALL';
  end if;
  v_previous_group_total := v_group.total_amount;
  v_line := 'Late fee (5%) (+$' || to_char(v_fee, 'FM999999999999990.00') || ')';
  v_child_line := 'Late fee (5%) (+$0.00; included in group fee applied to parent (+$'
    || to_char(v_fee, 'FM999999999999990.00') || '))';

  perform set_config('caribex.billing_write', 'late_fee_rpc', true);
  for v_member in
    select m.*, p.*
    from public.invoice_payment_group_members m
    join public.paquetes_registro p on p.id = m.invoice_id
    where m.group_id = v_group_id
    order by m.ordinal
  loop
    select c.* into v_checkin
    from public.paquetes_checkin c
    where c.paquete_id = v_member.invoice_id
    order by c.creado_en desc nulls last, c.id desc
    limit 1
    for update;
    if not found then
      raise exception using errcode = 'P0001', message = 'INVOICE_CHECKIN_REQUIRED';
    end if;
    update public.paquetes_checkin
    set cargos_adicionales = case
      when nullif(btrim(coalesce(v_checkin.cargos_adicionales, '')), '') is null
        then case when v_member.ordinal = 1 then v_line else v_child_line end
      else btrim(v_checkin.cargos_adicionales) || ', '
        || case when v_member.ordinal = 1 then v_line else v_child_line end
    end
    where id = v_checkin.id;
  end loop;

  select m.allocation into v_previous_anchor_allocation
  from public.invoice_payment_group_members m
  where m.group_id = v_group_id and m.ordinal = 1;
  if not found then
    raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_GROUP_NOT_FOUND';
  end if;

  -- Update the payable allocation and its snapshots atomically.  Adding the
  -- cent-exact fee to the raw numeric snapshots preserves values such as 2.875
  -- on non-anchor children; handling/tax snapshots and the immutable ledger are
  -- untouched.
  update public.invoice_payment_group_members m
  set allocation = m.allocation + v_fee,
      billing_subtotal_snapshot = m.billing_subtotal_snapshot + v_fee,
      billing_total_snapshot = m.billing_total_snapshot + v_fee
  where m.group_id = v_group_id and m.ordinal = 1;

  v_anchor_is_v2 := v_anchor.billing_calculation_version = 'base-v2'
    and v_anchor.billing_base_snapshot is not null
    and v_anchor.billing_extras_snapshot is not null
    and v_anchor.handling_enabled is not null
    and v_anchor.handling_rate_snapshot is not null;
  if v_anchor_is_v2 then
    v_lines := case
      when jsonb_typeof(v_anchor.billing_lines) = 'array' then
        coalesce(v_anchor.billing_lines, '[]'::jsonb)
          || jsonb_build_array(jsonb_build_object('type', 'LATE_FEE', 'description', 'Late fee (5%)', 'amount', v_fee))
      when jsonb_typeof(v_anchor.billing_lines) = 'object' then
        coalesce(v_anchor.billing_lines, '{}'::jsonb)
          || jsonb_build_object('late_fee', jsonb_build_object('type', 'LATE_FEE', 'description', 'Late fee (5%)', 'amount', v_fee))
      else
        jsonb_build_array(jsonb_build_object('type', 'LATE_FEE', 'description', 'Late fee (5%)', 'amount', v_fee))
    end;
    update public.paquetes_registro p
    set billing_extras_snapshot = p.billing_extras_snapshot + v_fee,
        billing_subtotal = p.billing_subtotal + v_fee,
        billing_total = p.billing_total + v_fee,
        billing_lines = v_lines
    where p.id = v_anchor.id
    returning p.* into v_anchor;
  else
    -- Legacy grouped rows retain NULL base-v2 snapshots.
    update public.paquetes_registro p
    set billing_subtotal = p.billing_subtotal + v_fee,
        billing_total = p.billing_total + v_fee
    where p.id = v_anchor.id
    returning p.* into v_anchor;
  end if;

  -- The group table has its own immutable trigger.  This marker is reached
  -- only after the late-fee validation and member/snapshot writes above.
  perform set_config('caribex.group_write', 'group_rpc', true);
  update public.invoice_payment_groups g
  set total_amount = g.total_amount + v_fee
  where g.id = v_group_id;

  insert into public.invoice_payment_group_audit(group_id, actor_id, action, details)
  values (
    v_group_id,
    v_group.created_by,
    'GROUP_LATE_FEE_APPLIED',
    jsonb_build_object(
      'source', 'apply_invoice_late_fee',
      'anchor_invoice_id', v_anchor.id,
      'late_fee_amount', v_fee,
      'previous_group_total', v_previous_group_total,
      'group_total', v_group.total_amount + v_fee,
      'previous_anchor_allocation', v_previous_anchor_allocation,
      'anchor_allocation', v_previous_anchor_allocation + v_fee,
      'child_marker_amount', 0
    )
  );

  select coalesce(sum(public.invoice_ledger_paid(m.invoice_id)), 0)::numeric(14,2)
    into v_paid
  from public.invoice_payment_group_members m
  where m.group_id = v_group_id;
  v_balance := greatest((v_group.total_amount + v_fee) - v_paid, 0)::numeric(14,2);

  return query select v_anchor.id, v_anchor.tracking::text, v_fee,
    v_anchor.billing_subtotal::numeric, v_anchor.billing_tax::numeric,
    v_anchor.billing_total::numeric, v_paid::numeric, v_balance::numeric,
    v_anchor.invoice_sent_at;
end;
$$;

revoke all on function public.apply_invoice_late_fee(uuid) from public, anon, authenticated, service_role;
grant execute on function public.apply_invoice_late_fee(uuid) to service_role;

-- Keep the existing cron entry point and its return contract.  The grouped
-- branch intentionally remains row-oriented: the first member applies the
-- group fee, and later member candidates safely skip on the marker.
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
  v_boundary timestamptz;
begin
  select c.enabled_after
    into v_boundary
  from public.invoice_late_fee_automation_config c
  where c.singleton = true;
  if not found or v_boundary is null then
    raise exception using errcode = 'P0001', message = 'INVOICE_LATE_FEE_AUTOMATION_CONFIG_MISSING';
  end if;

  for v_candidate in
    select p.id
    from public.paquetes_registro p
    left join public.invoice_payment_group_members gm on gm.invoice_id = p.id
    left join public.invoice_payment_groups gg on gg.id = gm.group_id
    left join public.invoice_payment_balances b on b.invoice_id = p.id
    where p.invoice_sent_at > v_boundary
      and timezone('America/Tegucigalpa', p.invoice_sent_at)::date + 7
          <= timezone('America/Tegucigalpa', clock_timestamp())::date
      and p.billing_subtotal is not null
      and upper(coalesce(p.invoice_status::text, '')) <> 'PAID'
      and exists (
        select 1 from public.paquetes_checkin c
        where c.paquete_id = p.id
      )
      and not exists (
        select 1 from public.paquetes_checkin c
        where c.paquete_id = p.id
          and coalesce(c.cargos_adicionales, '') ~* 'late\s+fee\s*\(\s*5\s*%\s*\)'
      )
      and (
        (gm.group_id is null and p.billing_total is not null and p.billing_total >= 0
          and round(p.billing_total * 0.05, 2) > 0 and coalesce(b.balance, 0) > 0)
        or
        (gm.group_id is not null and gg.total_amount is not null
          and round(gg.total_amount * 0.05, 2) > 0
          and coalesce((
            select greatest(gg.total_amount - coalesce(sum(public.invoice_ledger_paid(gm2.invoice_id)), 0), 0)
            from public.invoice_payment_group_members gm2
            where gm2.group_id = gm.group_id
          ), 0) > 0)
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
      -- Preserve the approved caller audit shape.  Group application returns
      -- its stable anchor once, so only one staff audit is emitted.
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
          'automation_enabled_after', v_boundary,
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

commit;
