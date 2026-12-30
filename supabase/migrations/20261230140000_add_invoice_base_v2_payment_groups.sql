-- Caribex base-v2 invoice billing and grouped append-only payments.
-- Additive only. No historical monetary values are backfilled.
begin;

alter table public.paquetes_registro
  add column if not exists billing_base_snapshot numeric,
  add column if not exists billing_extras_snapshot numeric,
  add column if not exists handling_enabled boolean,
  add column if not exists handling_rate_snapshot numeric,
  add column if not exists billing_calculation_version text,
  add column if not exists billing_calculated_at timestamptz,
  add column if not exists billing_lines jsonb;

-- A complete snapshot is either absent (legacy/ambiguous) or complete base-v2.
alter table public.paquetes_registro
  drop constraint if exists paquetes_registro_billing_base_v2_snapshot_check;
alter table public.paquetes_registro
  add constraint paquetes_registro_billing_base_v2_snapshot_check check (
    (
      billing_base_snapshot is null
      and billing_extras_snapshot is null
      and handling_enabled is null
      and handling_rate_snapshot is null
      and billing_calculation_version is null
      and billing_calculated_at is null
    )
    or (
      billing_base_snapshot is not null
      and billing_extras_snapshot is not null
      and handling_enabled is not null
      and handling_rate_snapshot is not null
      and billing_calculation_version is not null
      and billing_calculation_version = 'base-v2'
      and billing_calculated_at is not null
      and billing_base_snapshot >= 0
      and billing_base_snapshot <> 'NaN'::numeric
      and billing_base_snapshot::text not in ('Infinity', '-Infinity')
      and billing_extras_snapshot >= -billing_base_snapshot
      and billing_extras_snapshot <> 'NaN'::numeric
      and billing_extras_snapshot::text not in ('Infinity', '-Infinity')
      and handling_rate_snapshot >= 0
      and handling_rate_snapshot <= 1
      and handling_rate_snapshot <> 'NaN'::numeric
      and (billing_lines is null or jsonb_typeof(billing_lines) in ('array', 'object'))
    )
  );

create or replace function public.guard_invoice_base_v2_mutation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if current_setting('caribex.billing_write', true) in ('billing_rpc', 'manual_invoice_v2', 'group_snapshot') then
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
    if old.billing_calculation_version = 'base-v2'
       and (new.billing_subtotal is distinct from old.billing_subtotal
         or new.billing_tax is distinct from old.billing_tax
         or new.billing_total is distinct from old.billing_total) then
      raise exception using errcode = '42501', message = 'INVOICE_BILLING_RPC_REQUIRED';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists invoice_base_v2_mutation_guard on public.paquetes_registro;
create trigger invoice_base_v2_mutation_guard
before update of billing_subtotal, billing_tax, billing_total,
  billing_base_snapshot, billing_extras_snapshot, handling_enabled,
  handling_rate_snapshot, billing_calculation_version, billing_calculated_at,
  billing_lines on public.paquetes_registro
for each row execute function public.guard_invoice_base_v2_mutation();

-- Group rows freeze the saved invoice total and the cent payable allocation.
create table if not exists public.invoice_payment_groups (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  locked_at timestamptz,
  total_amount numeric(14,2) not null check (total_amount >= 0 and total_amount = round(total_amount, 2))
);

create table if not exists public.invoice_payment_group_members (
  group_id uuid not null references public.invoice_payment_groups(id) on delete restrict,
  invoice_id uuid not null references public.paquetes_registro(id) on delete restrict,
  allocation numeric(14,2) not null check (allocation >= 0 and allocation = round(allocation, 2)),
  ordinal integer not null check (ordinal > 0),
  billing_subtotal_snapshot numeric not null check (billing_subtotal_snapshot >= 0),
  billing_tax_snapshot numeric not null check (billing_tax_snapshot >= 0),
  billing_total_snapshot numeric not null check (billing_total_snapshot >= 0),
  created_at timestamptz not null default now(),
  primary key (group_id, invoice_id),
  unique (group_id, ordinal),
  constraint invoice_payment_group_member_total_check check (billing_total_snapshot >= 0)
);

alter table public.invoice_payment_group_members
  add constraint invoice_payment_group_members_invoice_unique unique (invoice_id);

create index if not exists invoice_payment_group_members_invoice_idx
  on public.invoice_payment_group_members(invoice_id);
create index if not exists invoice_payment_group_members_group_ordinal_idx
  on public.invoice_payment_group_members(group_id, ordinal);

create table if not exists public.invoice_payment_group_audit (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.invoice_payment_groups(id) on delete restrict,
  actor_id uuid not null,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists invoice_payment_group_audit_group_idx
  on public.invoice_payment_group_audit(group_id, created_at desc);

-- A group operation has one public idempotency key and can fan out to many ledger rows.
create table if not exists public.invoice_group_payment_operations (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.invoice_payment_groups(id) on delete restrict,
  operation_type text not null check (operation_type in ('PAYMENT', 'REVERSAL')),
  original_operation_id uuid references public.invoice_group_payment_operations(id) on delete restrict,
  idempotency_key uuid not null unique,
  request_fingerprint text not null,
  actor_id uuid,
  response jsonb,
  created_at timestamptz not null default now(),
  constraint invoice_group_payment_operation_original_check check (
    (operation_type = 'PAYMENT' and original_operation_id is null)
    or (operation_type = 'REVERSAL' and original_operation_id is not null)
  )
);
create index if not exists invoice_group_payment_operations_group_idx
  on public.invoice_group_payment_operations(group_id, created_at, id);

alter table public.invoice_payment_entries
  add column if not exists payment_group_id uuid references public.invoice_payment_groups(id) on delete restrict,
  add column if not exists group_payment_operation_id uuid references public.invoice_group_payment_operations(id) on delete restrict;
create index if not exists invoice_payment_entries_group_idx
  on public.invoice_payment_entries(payment_group_id, created_at, id);
create index if not exists invoice_payment_entries_group_operation_idx
  on public.invoice_payment_entries(group_payment_operation_id, created_at, id);

create or replace function public.guard_invoice_payment_group_membership()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and exists (
    select 1 from public.invoice_payment_entries e
    where e.payment_group_id = old.group_id
  ) then
    raise exception using errcode = '42501', message = 'INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
drop trigger if exists invoice_payment_group_membership_guard on public.invoice_payment_group_members;
create trigger invoice_payment_group_membership_guard
before update or delete on public.invoice_payment_group_members
for each row execute function public.guard_invoice_payment_group_membership();

create or replace function public.prevent_invoice_payment_group_mutation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op <> 'INSERT' and current_setting('caribex.group_write', true) <> 'group_rpc' then
    raise exception using errcode = '42501', message = 'Invoice payment groups are immutable';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
drop trigger if exists invoice_payment_groups_immutable_trigger on public.invoice_payment_groups;
create trigger invoice_payment_groups_immutable_trigger
before update or delete on public.invoice_payment_groups
for each row execute function public.prevent_invoice_payment_group_mutation();

drop trigger if exists invoice_payment_group_audit_immutable_trigger on public.invoice_payment_group_audit;
create or replace function public.prevent_invoice_payment_group_audit_mutation()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin raise exception using errcode = '42501', message = 'Invoice payment group audit is append-only'; end;
$$;
create trigger invoice_payment_group_audit_immutable_trigger
before update or delete or truncate on public.invoice_payment_group_audit
for each statement execute function public.prevent_invoice_payment_group_audit_mutation();

alter table public.invoice_payment_groups enable row level security;
alter table public.invoice_payment_group_members enable row level security;
alter table public.invoice_payment_group_audit enable row level security;
alter table public.invoice_group_payment_operations enable row level security;
revoke all on table public.invoice_payment_groups, public.invoice_payment_group_members,
  public.invoice_payment_group_audit, public.invoice_group_payment_operations from public, anon, authenticated, service_role;
grant select on table public.invoice_payment_groups, public.invoice_payment_group_members to service_role;

create or replace function public.invoice_payment_group_json(p_group_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'group', jsonb_build_object(
      'id', g.id,
      'customer_id', g.customer_id,
      'total_amount', g.total_amount,
      'locked_at', g.locked_at,
      'created_at', g.created_at
    ),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
        'invoice_id', m.invoice_id,
        'allocation', m.allocation,
        'ordinal', m.ordinal,
        'billing_subtotal', m.billing_subtotal_snapshot,
        'billing_tax', m.billing_tax_snapshot,
        'billing_total', m.billing_total_snapshot,
        'tracking', p.tracking,
        'invoice_status', p.invoice_status,
        'paid', coalesce(x.paid, 0)::numeric(14,2),
        'balance', greatest(m.allocation - coalesce(x.paid, 0), 0)::numeric(14,2)
      ) order by m.ordinal, m.invoice_id)
      from public.invoice_payment_group_members m
      join public.paquetes_registro p on p.id = m.invoice_id
      left join lateral (
        select coalesce(sum(case when e.entry_type = 'PAYMENT' then e.amount else -e.amount end), 0)::numeric(14,2) as paid
        from public.invoice_payment_entries e where e.invoice_id = m.invoice_id
      ) x on true
      where m.group_id = g.id
    ), '[]'::jsonb)
  )
  from public.invoice_payment_groups g
  where g.id = p_group_id;
$$;

create or replace function public.get_invoice_payment_group(p_group_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_result jsonb;
begin
  v_result := public.invoice_payment_group_json(p_group_id);
  if v_result is null then raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_GROUP_NOT_FOUND'; end if;
  return v_result;
end;
$$;

create or replace function public.lookup_invoice_payment_group(p_invoice_id uuid)
returns jsonb language sql security definer set search_path = pg_catalog, public as $$
  select public.invoice_payment_group_json(m.group_id)
  from public.invoice_payment_group_members m
  where m.invoice_id = p_invoice_id
  limit 1;
$$;

create or replace function public.invoice_payable_total(p_invoice_id uuid)
returns numeric
language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce((select m.allocation from public.invoice_payment_group_members m where m.invoice_id = p_invoice_id limit 1),
                  (select p.billing_total from public.paquetes_registro p where p.id = p_invoice_id));
$$;

create or replace function public.invoice_ledger_paid(p_invoice_id uuid)
returns numeric
language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce(sum(case when e.entry_type = 'PAYMENT' then e.amount else -e.amount end), 0)::numeric(14,2)
  from public.invoice_payment_entries e where e.invoice_id = p_invoice_id;
$$;

-- Deterministic cent allocation. Supplied allocations are an object keyed by invoice UUID;
-- omitted allocations use largest remainder with UUID/ordinal tie-breaking.
create or replace function public.create_invoice_payment_group(
  p_actor_id uuid,
  p_member_ids uuid[],
  p_allocations jsonb default null,
  p_customer_id uuid default null
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_group_id uuid := gen_random_uuid();
  v_count integer;
  v_idx integer := 0;
  v_total numeric := 0;
  v_target_cents bigint;
  v_floor_cents bigint := 0;
  v_remaining bigint;
  v_min_fraction numeric := -1;
  v_pick integer;
  v_invoice_id uuid;
  v_customer uuid;
  v_raw numeric;
  v_alloc numeric(14,2);
  v_paid numeric(14,2);
  v_ids uuid[] := array[]::uuid[];
  v_floors bigint[] := array[]::bigint[];
  v_fracs numeric[] := array[]::numeric[];
  v_allocs numeric[] := array[]::numeric[];
  v_used boolean[] := array[]::boolean[];
  v_row record;
  v_json jsonb;
begin
  if p_actor_id is null or not (exists(select 1 from public.administradores where id = p_actor_id)
     or exists(select 1 from public.personal where id = p_actor_id)) then
    raise exception using errcode = '42501', message = 'ADMIN_ACTOR_REQUIRED';
  end if;
  if p_member_ids is null or cardinality(p_member_ids) = 0 or cardinality(p_member_ids) > 100 then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;
  select count(distinct x) into v_count from unnest(p_member_ids) x;
  if v_count <> cardinality(p_member_ids) then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;

  for v_row in select p.* from public.paquetes_registro p where p.id = any(p_member_ids) order by p.id for update loop
    v_idx := v_idx + 1;
    v_invoice_id := v_row.id;
    if v_row.billing_total is null or v_row.billing_total < 0 then
      raise exception using errcode = 'P0001', message = 'INVOICE_TOTAL_REQUIRED';
    end if;
    if upper(coalesce(v_row.invoice_status, '')) = 'PAID' or public.invoice_ledger_paid(v_row.id) > 0 then
      raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_LOCKED';
    end if;
    if p_customer_id is not null and v_row.numero_cliente_id is distinct from p_customer_id then
      raise exception using errcode = 'P0001', message = 'INVALID_BILLING_INPUT';
    end if;
    if v_customer is null then v_customer := v_row.numero_cliente_id; elsif v_customer is distinct from v_row.numero_cliente_id then
      raise exception using errcode = 'P0001', message = 'INVALID_BILLING_INPUT';
    end if;
    v_raw := v_row.billing_total;
    v_total := v_total + v_raw;
    v_ids := array_append(v_ids, v_row.id);
    v_floors := array_append(v_floors, floor(v_raw * 100)::bigint);
    v_fracs := array_append(v_fracs, (v_raw * 100) - floor(v_raw * 100));
    v_allocs := array_append(v_allocs, floor(v_raw * 100)::numeric / 100);
    v_used := array_append(v_used, false);
  end loop;
  if v_idx <> cardinality(p_member_ids) then raise exception using errcode = 'P0001', message = 'INVOICE_NOT_FOUND'; end if;
  -- The invoice row locks above serialize this check with both payment writes
  -- and another group creator.  Never inspect membership before those locks.
  if exists (
    select 1
    from public.invoice_payment_group_members m
    where m.invoice_id = any(v_ids)
  ) then
    raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED';
  end if;
  v_target_cents := round(v_total * 100)::bigint;

  if p_allocations is not null then
    if jsonb_typeof(p_allocations) <> 'object' then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    for v_invoice_id in select key::uuid from jsonb_each(p_allocations) loop
      if not (v_invoice_id = any(v_ids)) then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    end loop;
    v_floor_cents := 0;
    for v_idx in 1..cardinality(v_ids) loop
      if not (p_allocations ? v_ids[v_idx]::text) then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
      v_alloc := (p_allocations ->> v_ids[v_idx]::text)::numeric;
      if v_alloc < 0 or v_alloc <> round(v_alloc, 2) then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
      v_allocs[v_idx] := v_alloc;
      v_floor_cents := v_floor_cents + round(v_alloc * 100)::bigint;
    end loop;
    if v_floor_cents <> v_target_cents then raise exception using errcode = 'P0001', message = 'INVALID_BILLING_INPUT'; end if;
  else
    v_floor_cents := 0;
    for v_idx in 1..cardinality(v_ids) loop v_floor_cents := v_floor_cents + v_floors[v_idx]; end loop;
    v_remaining := v_target_cents - v_floor_cents;
    while v_remaining > 0 loop
      v_pick := null;
      v_min_fraction := -1;
      for v_idx in 1..cardinality(v_ids) loop
        if not v_used[v_idx] and (v_pick is null or v_fracs[v_idx] > v_min_fraction) then
          v_pick := v_idx; v_min_fraction := v_fracs[v_idx];
        end if;
      end loop;
      if v_pick is null then v_pick := 1; end if;
      v_allocs[v_pick] := v_allocs[v_pick] + 0.01;
      v_used[v_pick] := true;
      v_remaining := v_remaining - 1;
      if v_remaining > 0 then v_used := array_fill(false, ARRAY[array_length(v_used, 1)]); end if;
    end loop;
  end if;

  perform set_config('caribex.group_write', 'group_rpc', true);
  insert into public.invoice_payment_groups(id, customer_id, created_by, total_amount)
  values (v_group_id, coalesce(p_customer_id, v_customer), p_actor_id, round(v_total, 2));
  for v_idx in 1..cardinality(v_ids) loop
    select p.billing_subtotal, p.billing_tax, p.billing_total into v_row
    from public.paquetes_registro p where p.id = v_ids[v_idx];
    insert into public.invoice_payment_group_members(
      group_id, invoice_id, allocation, ordinal, billing_subtotal_snapshot, billing_tax_snapshot, billing_total_snapshot
    ) values (v_group_id, v_ids[v_idx], v_allocs[v_idx], array_position(p_member_ids, v_ids[v_idx]), coalesce(v_row.billing_subtotal, v_row.billing_total), coalesce(v_row.billing_tax, 0), v_row.billing_total);
  end loop;
  insert into public.invoice_payment_group_audit(group_id, actor_id, action, details)
  values (v_group_id, p_actor_id, 'GROUP_CREATED', jsonb_build_object('member_ids', to_jsonb(v_ids), 'allocations', to_jsonb(v_allocs), 'total_amount', v_total));
  return public.invoice_payment_group_json(v_group_id);
end;
$$;

create or replace function public.ensure_invoice_group(
  p_invoice_id uuid,
  p_member_ids uuid[],
  p_actor_id uuid,
  p_invoice_number text default null
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_existing uuid;
  v_expected uuid[];
  v_actual uuid[];
  v_result jsonb;
  v_group jsonb;
  v_member record;
  v_subtotal numeric;
  v_tax numeric;
  v_total numeric;
  v_paid numeric(14,2);
  v_balance numeric(14,2);
  v_status text;
  v_count integer;
begin
  if p_invoice_id is null or p_member_ids is null or cardinality(p_member_ids) = 0 then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;
  if not p_invoice_id = any(p_member_ids) then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;
  select count(distinct x) into v_count from unnest(p_member_ids) x;
  if v_count <> cardinality(p_member_ids) then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;

  -- Serialize ensure callers on the anchor while preserving group-first lock
  -- ordering for an already-created group.  The create RPC itself takes the
  -- deterministic invoice row locks before checking membership.
  perform pg_advisory_xact_lock(hashtextextended(p_invoice_id::text, 0));
  select m.group_id into v_existing
  from public.invoice_payment_group_members m
  where m.invoice_id = p_invoice_id
  limit 1;
  if v_existing is null then
    -- Lock/allocation order remains UUID-based inside create; the selected
    -- parent is nevertheless the stable invoice/late-fee anchor at ordinal 1.
    v_result := public.create_invoice_payment_group(p_actor_id, array_prepend(p_invoice_id, array_remove(p_member_ids, p_invoice_id)), null, null);
    v_existing := (v_result->'group'->>'id')::uuid;
    perform set_config('caribex.group_write', 'group_rpc', true);
    update public.invoice_payment_groups set locked_at = now() where id = v_existing;
    insert into public.invoice_payment_group_audit(group_id, actor_id, action, details)
    values (v_existing, p_actor_id, 'GROUP_LOCKED_FOR_SEND', jsonb_build_object('invoice_id', p_invoice_id, 'invoice_number', p_invoice_number));
  else
    perform 1 from public.invoice_payment_groups where id = v_existing for update;
    if not found then
      raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_GROUP_NOT_FOUND';
    end if;
    v_count := 0;
    for v_member in
      select p.id
      from public.paquetes_registro p
      where p.id = any(p_member_ids)
      order by p.id
      for update
    loop
      v_count := v_count + 1;
    end loop;
    if v_count <> cardinality(p_member_ids) then
      raise exception using errcode = 'P0001', message = 'INVOICE_NOT_FOUND';
    end if;
    select array_agg(m.invoice_id order by m.invoice_id) into v_actual from public.invoice_payment_group_members m where m.group_id = v_existing;
    select array_agg(x order by x) into v_expected from unnest(p_member_ids) x;
    if v_actual is distinct from v_expected then
      raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED';
    end if;
    perform set_config('caribex.group_write', 'group_rpc', true);
    update public.invoice_payment_groups set locked_at = coalesce(locked_at, now()) where id = v_existing;
  end if;
  v_result := public.invoice_payment_group_json(v_existing);
  v_subtotal := 0; v_tax := 0; v_total := 0; v_paid := 0;
  for v_member in select * from jsonb_array_elements(v_result->'members') loop
    v_subtotal := v_subtotal + (v_member.value->>'billing_subtotal')::numeric;
    v_tax := v_tax + (v_member.value->>'billing_tax')::numeric;
    v_total := v_total + (v_member.value->>'billing_total')::numeric;
    v_paid := v_paid + (v_member.value->>'paid')::numeric;
  end loop;
  v_balance := greatest(v_total - v_paid, 0);
  select p.invoice_status into v_status from public.paquetes_registro p where p.id = p_invoice_id;
  return jsonb_build_object(
    'group_id', v_existing,
    'member_ids', coalesce((select jsonb_agg(m.value->>'invoice_id' order by (m.value->>'invoice_id')) from jsonb_array_elements(v_result->'members') m), '[]'::jsonb),
    'invoice_id', p_invoice_id,
    'invoice_number', p_invoice_number,
    'subtotal', round(v_subtotal,2), 'tax', round(v_tax,2), 'total', round(v_total,2),
    'paid', round(v_paid,2), 'balance', round(v_balance,2), 'invoice_status', v_status,
    'group', v_result->'group', 'members', v_result->'members'
  );
end;
$$;

-- Replace the balance view and the two existing single-row RPCs so grouped invoices
-- use payable allocations while retaining the historical raw row values elsewhere.
create or replace view public.invoice_payment_balances as
select
  p.id as invoice_id,
  coalesce(m.allocation, p.billing_total) as billing_total,
  coalesce(sum(case when e.entry_type = 'PAYMENT' then e.amount when e.entry_type = 'REVERSAL' then -e.amount else 0 end), 0)::numeric(14,2) as paid,
  greatest(coalesce(m.allocation, p.billing_total, 0) - coalesce(sum(case when e.entry_type = 'PAYMENT' then e.amount when e.entry_type = 'REVERSAL' then -e.amount else 0 end), 0), 0)::numeric(14,2) as balance,
  p.invoice_status
from public.paquetes_registro p
left join public.invoice_payment_group_members m on m.invoice_id = p.id
left join public.invoice_payment_entries e on e.invoice_id = p.id
group by p.id, p.billing_total, p.invoice_status, m.allocation;

create or replace function public.record_invoice_payment(
  p_invoice_id uuid, p_amount numeric, p_method text, p_reference text default null,
  p_notes text default null, p_payment_date date default current_date,
  p_idempotency_key uuid default null, p_actor uuid default null,
  p_customer_invoice_note text default null
)
returns table (entry_id uuid, invoice_id uuid, entry_type text, amount numeric, method text, reference text,
  notes text, payment_date date, created_by uuid, created_at timestamptz, original_payment_id uuid,
  idempotency_key uuid, is_legacy boolean, paid numeric, balance numeric, invoice_status text,
  billing_total numeric, replayed boolean)
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_invoice public.paquetes_registro%rowtype; v_entry public.invoice_payment_entries%rowtype;
  v_existing public.invoice_payment_entries%rowtype; v_paid numeric(14,2); v_balance numeric(14,2);
  v_total numeric(14,2); v_status text; v_fingerprint text; v_group_id uuid;
begin
  if p_actor is null or not (exists(select 1 from public.administradores where id=p_actor)
     or exists(select 1 from public.personal where id=p_actor and permissions @> '{"invoices": true}'::jsonb)) then
    raise exception using errcode='42501', message='INVOICE_PAYMENT_ACTOR_REQUIRED';
  end if;
  if p_idempotency_key is null then raise exception using errcode='22023', message='IDEMPOTENCY_KEY_REQUIRED'; end if;
  if p_method is null or p_method not in ('Zelle','PayPal','Cash','Bank Transfer / Wire','Credit granted','Bank Transfer','Wire') then raise exception using errcode='22023', message='INVALID_PAYMENT_METHOD'; end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount,2) then raise exception using errcode='22023', message='INVALID_PAYMENT_AMOUNT'; end if;
  if p_payment_date is null then raise exception using errcode='22023', message='PAYMENT_DATE_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text, 0));
  select m.group_id into v_group_id
  from public.invoice_payment_group_members m
  where m.invoice_id = p_invoice_id
  limit 1;
  if v_group_id is not null then
    -- Grouped callers take the group lock before any member invoice lock.
    perform 1 from public.invoice_payment_groups where id = v_group_id for update;
    if not found then
      raise exception using errcode='P0001', message='INVOICE_PAYMENT_GROUP_NOT_FOUND';
    end if;
  end if;
  select * into v_invoice from public.paquetes_registro where id=p_invoice_id for update;
  if not found then raise exception using errcode='P0001', message='INVOICE_NOT_FOUND'; end if;
  if v_group_id is null then
    -- A creator locks invoices before inserting members.  Recheck after the
    -- invoice lock: if membership appeared while we waited, fail closed rather
    -- than acquiring the group lock in the reverse order.
    select m.group_id into v_group_id
    from public.invoice_payment_group_members m
    where m.invoice_id = p_invoice_id
    limit 1;
    if v_group_id is not null then
      raise exception using errcode='P0001', message='INVOICE_PAYMENT_GROUP_REQUIRED';
    end if;
  else
    raise exception using errcode='P0001', message='INVOICE_PAYMENT_GROUP_REQUIRED';
  end if;
  v_total := public.invoice_payable_total(p_invoice_id)::numeric(14,2);
  if v_total is null or v_total < 0 then raise exception using errcode='P0001', message='INVOICE_TOTAL_REQUIRED'; end if;
  v_fingerprint := md5(concat_ws(chr(31), p_invoice_id::text,'PAYMENT',p_amount::numeric(14,2)::text,p_method,coalesce(p_reference,''),coalesce(p_notes,''),p_payment_date::text,coalesce(p_customer_invoice_note,'')));
  select e.* into v_existing from public.invoice_payment_entries e where e.idempotency_key=p_idempotency_key;
  if found then
    if v_existing.request_fingerprint <> v_fingerprint then raise exception using errcode='P0001', message='IDEMPOTENCY_CONFLICT'; end if;
    v_paid := public.invoice_ledger_paid(p_invoice_id)::numeric(14,2); v_balance := greatest(v_total-v_paid,0);
    return query select v_existing.id,v_existing.invoice_id,v_existing.entry_type,v_existing.amount,v_existing.method,v_existing.reference,v_existing.notes,v_existing.payment_date,v_existing.created_by,v_existing.created_at,v_existing.original_payment_id,v_existing.idempotency_key,v_existing.is_legacy,v_paid,v_balance,v_invoice.invoice_status::text,v_total,true; return;
  end if;
  v_paid := public.invoice_ledger_paid(p_invoice_id)::numeric(14,2); v_balance := greatest(v_total-v_paid,0);
  if p_amount > v_balance then raise exception using errcode='P0001', message='PAYMENT_EXCEEDS_OUTSTANDING_BALANCE'; end if;
  perform set_config('caribex.payment_ledger_write','rpc',true);
  insert into public.invoice_payment_entries(invoice_id,entry_type,amount,method,reference,notes,payment_date,created_by,idempotency_key,is_legacy,request_fingerprint,payment_group_id)
  values(p_invoice_id,'PAYMENT',p_amount::numeric(14,2),p_method,p_reference,p_notes,p_payment_date,p_actor,p_idempotency_key,false,v_fingerprint,v_group_id) returning * into v_entry;
  v_paid := (v_paid+v_entry.amount)::numeric(14,2); v_balance := greatest(v_total-v_paid,0);
  v_status := case when v_balance=0 then 'PAID' when upper(coalesce(v_invoice.invoice_status,''))='PAID' then 'PENDING' else v_invoice.invoice_status end;
  update public.paquetes_registro set invoice_status=v_status,payment_method=v_entry.method,payment_reference=v_entry.reference,payment_notes=v_entry.notes,payment_date=v_entry.payment_date,customer_invoice_note=coalesce(p_customer_invoice_note,customer_invoice_note) where id=p_invoice_id;
  return query select v_entry.id,v_entry.invoice_id,v_entry.entry_type,v_entry.amount,v_entry.method,v_entry.reference,v_entry.notes,v_entry.payment_date,v_entry.created_by,v_entry.created_at,v_entry.original_payment_id,v_entry.idempotency_key,v_entry.is_legacy,v_paid,v_balance,v_status,v_total,false;
end;
$$;

create or replace function public.reverse_invoice_payment(
  p_payment_id uuid, p_reason text, p_idempotency_key uuid, p_actor uuid, p_payment_date date default current_date
)
returns table (entry_id uuid, invoice_id uuid, entry_type text, amount numeric, method text, reference text,
  notes text, payment_date date, created_by uuid, created_at timestamptz, original_payment_id uuid,
  idempotency_key uuid, is_legacy boolean, paid numeric, balance numeric, invoice_status text,
  billing_total numeric, replayed boolean)
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_original public.invoice_payment_entries%rowtype; v_entry public.invoice_payment_entries%rowtype; v_existing public.invoice_payment_entries%rowtype;
  v_invoice public.paquetes_registro%rowtype; v_paid numeric(14,2); v_balance numeric(14,2); v_total numeric(14,2); v_status text; v_fingerprint text; v_group_id uuid; v_date date:=coalesce(p_payment_date,current_date);
begin
  if p_actor is null or not exists(select 1 from public.administradores where id=p_actor) then raise exception using errcode='42501',message='ADMIN_ACTOR_REQUIRED'; end if;
  if p_payment_id is null then raise exception using errcode='22023',message='PAYMENT_ID_REQUIRED'; end if;
  if p_idempotency_key is null then raise exception using errcode='22023',message='IDEMPOTENCY_KEY_REQUIRED'; end if;
  if p_reason is null or length(btrim(p_reason))=0 then raise exception using errcode='22023',message='REVERSAL_REASON_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text,0));
  select * into v_original
  from public.invoice_payment_entries e
  where e.id = p_payment_id and e.entry_type = 'PAYMENT';
  if not found then raise exception using errcode='P0001',message='ORIGINAL_PAYMENT_NOT_FOUND'; end if;
  v_group_id := v_original.payment_group_id;
  if v_group_id is null then
    select m.group_id into v_group_id
    from public.invoice_payment_group_members m
    where m.invoice_id = v_original.invoice_id
    limit 1;
  end if;
  if v_group_id is not null then
    -- Grouped callers take the group lock before any member invoice lock.
    perform 1 from public.invoice_payment_groups where id = v_group_id for update;
    if not found then
      raise exception using errcode='P0001',message='INVOICE_PAYMENT_GROUP_NOT_FOUND';
    end if;
  end if;
  select * into v_invoice from public.paquetes_registro where id=v_original.invoice_id for update;
  if not found then raise exception using errcode='P0001',message='INVOICE_NOT_FOUND'; end if;
  if v_group_id is null then
    -- Recheck after the invoice lock for a creator that raced an ungrouped
    -- payment.  Do not acquire a group lock after holding the invoice lock.
    select m.group_id into v_group_id
    from public.invoice_payment_group_members m
    where m.invoice_id = v_original.invoice_id
    limit 1;
    if v_group_id is not null then
      raise exception using errcode='P0001',message='INVOICE_PAYMENT_GROUP_REQUIRED';
    end if;
  else
    raise exception using errcode='P0001',message='INVOICE_PAYMENT_GROUP_REQUIRED';
  end if;
  v_total:=public.invoice_payable_total(v_original.invoice_id)::numeric(14,2);
  v_fingerprint:=md5(concat_ws(chr(31),v_original.invoice_id::text,'REVERSAL',v_original.id::text,v_original.amount::numeric(14,2)::text,btrim(p_reason),v_date::text));
  select e.* into v_existing from public.invoice_payment_entries e where e.idempotency_key=p_idempotency_key;
  if found then
    if v_existing.request_fingerprint<>v_fingerprint then raise exception using errcode='P0001',message='IDEMPOTENCY_CONFLICT'; end if;
    v_paid:=public.invoice_ledger_paid(v_original.invoice_id)::numeric(14,2); v_balance:=greatest(v_total-v_paid,0);
    return query select v_existing.id,v_existing.invoice_id,v_existing.entry_type,v_existing.amount,v_existing.method,v_existing.reference,v_existing.notes,v_existing.payment_date,v_existing.created_by,v_existing.created_at,v_existing.original_payment_id,v_existing.idempotency_key,v_existing.is_legacy,v_paid,v_balance,v_invoice.invoice_status::text,v_total,true; return;
  end if;
  if exists(select 1 from public.invoice_payment_entries e where e.original_payment_id=v_original.id and e.entry_type='REVERSAL') then raise exception using errcode='P0001',message='PAYMENT_ALREADY_REVERSED'; end if;
  perform set_config('caribex.payment_ledger_write','rpc',true);
  insert into public.invoice_payment_entries(invoice_id,entry_type,amount,notes,payment_date,created_by,original_payment_id,idempotency_key,is_legacy,request_fingerprint,payment_group_id,group_payment_operation_id)
  values(v_original.invoice_id,'REVERSAL',v_original.amount,nullif(btrim(p_reason),''),v_date,p_actor,v_original.id,p_idempotency_key,false,v_fingerprint,v_group_id,v_original.group_payment_operation_id) returning * into v_entry;
  v_paid:=public.invoice_ledger_paid(v_original.invoice_id)::numeric(14,2); v_balance:=greatest(v_total-v_paid,0);
  v_status:=case when upper(coalesce(v_invoice.invoice_status,''))='PAID' then 'PENDING' else v_invoice.invoice_status end;
  update public.paquetes_registro p set invoice_status=v_status,payment_method=latest.method,payment_reference=latest.reference,payment_notes=latest.notes,payment_date=latest.payment_date from lateral(select e.method,e.reference,e.notes,e.payment_date from public.invoice_payment_entries e where e.invoice_id=p.id and e.entry_type='PAYMENT' and not exists(select 1 from public.invoice_payment_entries r where r.original_payment_id=e.id and r.entry_type='REVERSAL') order by e.created_at desc,e.id desc limit 1) latest where p.id=v_invoice.id;
  if not found then update public.paquetes_registro set invoice_status=v_status,payment_method=null,payment_reference=null,payment_notes=null,payment_date=null where id=v_invoice.id; end if;
  return query select v_entry.id,v_entry.invoice_id,v_entry.entry_type,v_entry.amount,v_entry.method,v_entry.reference,v_entry.notes,v_entry.payment_date,v_entry.created_by,v_entry.created_at,v_entry.original_payment_id,v_entry.idempotency_key,v_entry.is_legacy,v_paid,v_balance,v_status,v_total,false;
end;
$$;

-- Group payment writes fan out while retaining one public idempotency operation.
create or replace function public.record_invoice_group_payment(
  p_group_id uuid, p_amount numeric, p_method text, p_reference text, p_notes text,
  p_payment_date date, p_idempotency_key uuid, p_actor uuid, p_customer_invoice_note text default null
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_group public.invoice_payment_groups%rowtype; v_op public.invoice_group_payment_operations%rowtype; v_op_id uuid:=gen_random_uuid();
  v_fingerprint text; v_remaining numeric(14,2); v_paid numeric(14,2); v_balance numeric(14,2); v_member record; v_entry public.invoice_payment_entries%rowtype; v_entries jsonb:='[]'::jsonb; v_amount numeric(14,2); v_member_paid numeric(14,2); v_member_balance numeric(14,2); v_total numeric(14,2);
begin
  if p_actor is null or not (exists(select 1 from public.administradores where id=p_actor) or exists(select 1 from public.personal where id=p_actor and permissions @> '{"invoices": true}'::jsonb)) then raise exception using errcode='42501',message='INVOICE_PAYMENT_ACTOR_REQUIRED'; end if;
  if p_group_id is null or p_idempotency_key is null then raise exception using errcode='22023',message='IDEMPOTENCY_KEY_REQUIRED'; end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then raise exception using errcode='22023',message='INVALID_PAYMENT_AMOUNT'; end if;
  if p_method is null or p_method not in ('Zelle','PayPal','Cash','Bank Transfer / Wire','Credit granted','Bank Transfer','Wire') then raise exception using errcode='22023',message='INVALID_PAYMENT_METHOD'; end if;
  if p_payment_date is null then raise exception using errcode='22023',message='PAYMENT_DATE_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text,0));
  select * into v_group from public.invoice_payment_groups where id=p_group_id for update;
  if not found then raise exception using errcode='P0001',message='INVOICE_PAYMENT_GROUP_NOT_FOUND'; end if;
  v_fingerprint:=md5(concat_ws(chr(31),p_group_id::text,'PAYMENT',p_amount::numeric(14,2)::text,p_method,coalesce(p_reference,''),coalesce(p_notes,''),p_payment_date::text,coalesce(p_customer_invoice_note,'')));
  select * into v_op from public.invoice_group_payment_operations where idempotency_key=p_idempotency_key;
  if found then if v_op.request_fingerprint<>v_fingerprint then raise exception using errcode='P0001',message='IDEMPOTENCY_CONFLICT'; end if; return coalesce(v_op.response,jsonb_build_object('group',public.invoice_payment_group_json(p_group_id)->'group','members',public.invoice_payment_group_json(p_group_id)->'members')) || jsonb_build_object('replayed',true); end if;
  v_total:=0; v_paid:=0;
  for v_member in select m.*, p.invoice_status from public.invoice_payment_group_members m join public.paquetes_registro p on p.id=m.invoice_id where m.group_id=p_group_id order by m.ordinal,m.invoice_id loop
    perform 1 from public.paquetes_registro where id=v_member.invoice_id for update;
    v_member_paid:=public.invoice_ledger_paid(v_member.invoice_id)::numeric(14,2); v_member_balance:=greatest(v_member.allocation-v_member_paid,0); v_total:=v_total+v_member_balance;
  end loop;
  if p_amount>v_total then raise exception using errcode='P0001',message='PAYMENT_EXCEEDS_OUTSTANDING_BALANCE'; end if;
  insert into public.invoice_group_payment_operations(group_id,operation_type,idempotency_key,request_fingerprint,actor_id) values(p_group_id,'PAYMENT',p_idempotency_key,v_fingerprint,p_actor) returning * into v_op;
  v_remaining:=p_amount;
  perform set_config('caribex.payment_ledger_write','rpc',true);
  for v_member in select m.*, p.invoice_status from public.invoice_payment_group_members m join public.paquetes_registro p on p.id=m.invoice_id where m.group_id=p_group_id order by m.ordinal,m.invoice_id loop
    exit when v_remaining<=0;
    v_member_paid:=public.invoice_ledger_paid(v_member.invoice_id)::numeric(14,2); v_member_balance:=greatest(v_member.allocation-v_member_paid,0);
    v_amount:=least(v_remaining,v_member_balance)::numeric(14,2);
    if v_amount>0 then
      insert into public.invoice_payment_entries(invoice_id,entry_type,amount,method,reference,notes,payment_date,created_by,idempotency_key,is_legacy,request_fingerprint,payment_group_id,group_payment_operation_id)
      values(v_member.invoice_id,'PAYMENT',v_amount,p_method,p_reference,p_notes,p_payment_date,p_actor,md5(v_op.id::text||':'||v_member.invoice_id::text)::uuid,false,md5(concat_ws(chr(31),v_member.invoice_id::text,'GROUP_PAYMENT',v_op.id::text,v_amount::text,p_method,coalesce(p_reference,''),coalesce(p_notes,''),p_payment_date::text)),p_group_id,v_op.id) returning * into v_entry;
      v_entries:=v_entries||jsonb_build_array(jsonb_build_object('entry_id',v_entry.id,'invoice_id',v_entry.invoice_id,'entry_type',v_entry.entry_type,'amount',v_entry.amount,'method',v_entry.method,'reference',v_entry.reference,'notes',v_entry.notes,'payment_date',v_entry.payment_date,'created_by',v_entry.created_by,'created_at',v_entry.created_at,'original_payment_id',v_entry.original_payment_id,'idempotency_key',v_entry.idempotency_key,'is_legacy',v_entry.is_legacy,'payment_group_id',v_entry.payment_group_id,'group_payment_operation_id',v_entry.group_payment_operation_id));
      v_member_paid:=v_member_paid+v_amount; update public.paquetes_registro set invoice_status=case when v_member_paid>=v_member.allocation then 'PAID' when upper(coalesce(invoice_status,''))='PAID' then 'PENDING' else invoice_status end,payment_method=p_method,payment_reference=p_reference,payment_notes=p_notes,payment_date=p_payment_date,customer_invoice_note=coalesce(p_customer_invoice_note,customer_invoice_note) where id=v_member.invoice_id;
      v_remaining:=v_remaining-v_amount;
    end if;
  end loop;
  select coalesce(sum(case when e.entry_type='PAYMENT' then e.amount else -e.amount end), 0)::numeric(14,2)
    into v_paid
    from public.invoice_payment_entries e
    where e.payment_group_id = p_group_id;
  v_balance:=greatest(v_group.total_amount-v_paid,0);
  v_op.response:=jsonb_build_object('replayed',false,'group',public.invoice_payment_group_json(p_group_id)->'group','members',public.invoice_payment_group_json(p_group_id)->'members','entries',v_entries,'paid',round(v_paid,2),'balance',round(v_balance,2));
  update public.invoice_group_payment_operations set response=v_op.response where id=v_op.id;
  insert into public.invoice_payment_group_audit(group_id,actor_id,action,details) values(p_group_id,p_actor,'GROUP_PAYMENT',jsonb_build_object('operation_id',v_op.id,'amount',p_amount,'entry_ids',(select jsonb_agg(e->>'entry_id') from jsonb_array_elements(v_entries)e)));
  return v_op.response;
end;
$$;

create or replace function public.reverse_invoice_group_payment(
  p_group_id uuid, p_payment_id uuid, p_reason text, p_idempotency_key uuid, p_actor uuid, p_payment_date date default current_date
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_group public.invoice_payment_groups%rowtype; v_original public.invoice_payment_entries%rowtype; v_op public.invoice_group_payment_operations%rowtype; v_original_op public.invoice_group_payment_operations%rowtype; v_op_id uuid:=gen_random_uuid(); v_fingerprint text; v_entries jsonb:='[]'::jsonb; v_entry public.invoice_payment_entries%rowtype; v_date date:=coalesce(p_payment_date,current_date); v_paid numeric(14,2); v_balance numeric(14,2);
begin
  if p_actor is null or not exists(select 1 from public.administradores where id=p_actor) then raise exception using errcode='42501',message='ADMIN_ACTOR_REQUIRED'; end if;
  if p_group_id is null or p_payment_id is null or p_idempotency_key is null then raise exception using errcode='22023',message='PAYMENT_ID_REQUIRED'; end if;
  if p_reason is null or length(btrim(p_reason))=0 then raise exception using errcode='22023',message='REVERSAL_REASON_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text,0));
  select * into v_group from public.invoice_payment_groups where id=p_group_id for update;
  if not found then raise exception using errcode='P0001',message='INVOICE_PAYMENT_GROUP_NOT_FOUND'; end if;
  select * into v_original from public.invoice_payment_entries where id=p_payment_id and entry_type='PAYMENT' and payment_group_id=p_group_id;
  if not found then raise exception using errcode='P0001',message='ORIGINAL_PAYMENT_NOT_FOUND'; end if;
  select * into v_original_op from public.invoice_group_payment_operations where id=v_original.group_payment_operation_id;
  if not found then raise exception using errcode='P0001',message='ORIGINAL_PAYMENT_NOT_FOUND'; end if;
  v_fingerprint:=md5(concat_ws(chr(31),p_group_id::text,'GROUP_REVERSAL',v_original_op.id::text,btrim(p_reason),v_date::text));
  select o.* into v_op from public.invoice_group_payment_operations o where o.idempotency_key=p_idempotency_key;
  if found then if v_op.request_fingerprint<>v_fingerprint then raise exception using errcode='P0001',message='IDEMPOTENCY_CONFLICT'; end if; return coalesce(v_op.response,jsonb_build_object('group',public.invoice_payment_group_json(p_group_id)->'group','members',public.invoice_payment_group_json(p_group_id)->'members')) || jsonb_build_object('replayed',true); end if;
  if exists(select 1 from public.invoice_payment_entries e join public.invoice_payment_entries original on original.id=e.original_payment_id where original.group_payment_operation_id=v_original_op.id and e.entry_type='REVERSAL') then raise exception using errcode='P0001',message='PAYMENT_ALREADY_REVERSED'; end if;
  insert into public.invoice_group_payment_operations(group_id,operation_type,original_operation_id,idempotency_key,request_fingerprint,actor_id) values(p_group_id,'REVERSAL',v_original_op.id,p_idempotency_key,v_fingerprint,p_actor) returning * into v_op;
  perform set_config('caribex.payment_ledger_write','rpc',true);
  for v_original in select e.* from public.invoice_payment_entries e where e.group_payment_operation_id=v_original_op.id and e.entry_type='PAYMENT' order by e.invoice_id for update loop
    perform 1 from public.paquetes_registro where id=v_original.invoice_id for update;
    insert into public.invoice_payment_entries(invoice_id,entry_type,amount,notes,payment_date,created_by,original_payment_id,idempotency_key,is_legacy,request_fingerprint,payment_group_id,group_payment_operation_id)
    values(v_original.invoice_id,'REVERSAL',v_original.amount,btrim(p_reason),v_date,p_actor,v_original.id,md5(v_op.id::text||':'||v_original.id::text)::uuid,false,md5(concat_ws(chr(31),v_original.invoice_id::text,'GROUP_REVERSAL',v_op.id::text,v_original.id::text,btrim(p_reason),v_date::text)),p_group_id,v_op.id) returning * into v_entry;
    v_entries:=v_entries||jsonb_build_array(jsonb_build_object('entry_id',v_entry.id,'invoice_id',v_entry.invoice_id,'entry_type',v_entry.entry_type,'amount',v_entry.amount,'notes',v_entry.notes,'payment_date',v_entry.payment_date,'created_by',v_entry.created_by,'created_at',v_entry.created_at,'original_payment_id',v_entry.original_payment_id,'idempotency_key',v_entry.idempotency_key,'is_legacy',v_entry.is_legacy,'payment_group_id',v_entry.payment_group_id,'group_payment_operation_id',v_entry.group_payment_operation_id));
    update public.paquetes_registro set invoice_status=case when upper(coalesce(invoice_status,''))='PAID' then 'PENDING' else invoice_status end where id=v_original.invoice_id;
  end loop;
  select coalesce(sum(case when e.entry_type='PAYMENT' then e.amount else -e.amount end), 0)::numeric(14,2)
    into v_balance
    from public.invoice_payment_entries e
    where e.payment_group_id = p_group_id;
  v_paid := v_balance;
  v_balance := greatest(v_group.total_amount-v_paid,0);
  v_op.response:=jsonb_build_object('replayed',false,'group',public.invoice_payment_group_json(p_group_id)->'group','members',public.invoice_payment_group_json(p_group_id)->'members','entries',v_entries,'paid',round(v_paid,2),'balance',round(v_balance,2));
  update public.invoice_group_payment_operations set response=v_op.response where id=v_op.id;
  insert into public.invoice_payment_group_audit(group_id,actor_id,action,details) values(p_group_id,p_actor,'GROUP_PAYMENT_REVERSAL',jsonb_build_object('operation_id',v_op.id,'original_operation_id',v_original_op.id,'reason',p_reason));
  return v_op.response;
end;
$$;

-- Apply a billing change atomically with the check-in charge marker and audit row.
create or replace function public.apply_invoice_billing_change(
  p_invoice_id uuid, p_actor_id uuid, p_operation text, p_extras_delta numeric default null,
  p_handling_enabled boolean default null, p_checkin_id uuid default null, p_charges text default null,
  p_expected_total numeric default null, p_review_base numeric default null, p_review_rate numeric default null,
  p_lines jsonb default null
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_invoice public.paquetes_registro%rowtype; v_checkin public.paquetes_checkin%rowtype; v_op text:=lower(btrim(coalesce(p_operation,'')));
  v_base numeric; v_extras numeric; v_enabled boolean; v_rate numeric; v_subtotal numeric; v_tax numeric; v_total numeric; v_lines jsonb; v_charges text; v_paid numeric;
  v_is_admin boolean; v_group jsonb;
begin
  v_is_admin:=exists(select 1 from public.administradores where id=p_actor_id);
  if p_actor_id is null or (not v_is_admin and not exists(select 1 from public.personal where id=p_actor_id)) then raise exception using errcode='42501',message='ADMIN_ACTOR_REQUIRED'; end if;
  if v_op not in ('add_extra','adjust_extra','apply_discount','remove_discount','toggle_handling','review') then raise exception using errcode='22023',message='INVALID_BILLING_INPUT'; end if;
  select * into v_invoice from public.paquetes_registro where id=p_invoice_id for update;
  if not found then raise exception using errcode='P0001',message='INVOICE_NOT_FOUND'; end if;
  if exists (select 1 from public.invoice_payment_group_members m where m.invoice_id = p_invoice_id) then
    raise exception using errcode='P0001',message='INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED';
  end if;
  v_paid:=public.invoice_ledger_paid(p_invoice_id);
  if v_paid>0 or upper(coalesce(v_invoice.invoice_status,'')) in ('PAID','PARTIALLY_PAID') then raise exception using errcode='P0001',message='INVOICE_PAYMENT_LOCKED'; end if;
  if p_expected_total is not null and (v_invoice.billing_total is null or round(v_invoice.billing_total,2)<>round(p_expected_total,2)) then raise exception using errcode='P0001',message='INVOICE_CONCURRENT_CHANGE'; end if;
  if v_op in ('toggle_handling','review','apply_discount','remove_discount') and not v_is_admin then raise exception using errcode='42501',message='ADMIN_ACTOR_REQUIRED'; end if;
  if v_op <> 'review' and (v_invoice.billing_calculation_version is distinct from 'base-v2' or v_invoice.billing_base_snapshot is null or v_invoice.billing_extras_snapshot is null or v_invoice.handling_rate_snapshot is null or v_invoice.handling_enabled is null) then raise exception using errcode='P0001',message='INVOICE_BILLING_REVIEW_REQUIRED'; end if;
  if v_op='review' then
    if p_review_base is null or p_review_rate is null or p_handling_enabled is null
       or p_review_base < 0 or p_review_rate < 0 or p_review_rate > 1
       or p_review_base = 'NaN'::numeric or p_review_rate = 'NaN'::numeric then
      raise exception using errcode='22023',message='INVALID_BILLING_INPUT';
    end if;
    if v_invoice.billing_extras_snapshot is not null then
      v_extras:=v_invoice.billing_extras_snapshot;
    elsif v_invoice.billing_subtotal is not null then
      v_extras:=v_invoice.billing_subtotal-p_review_base;
    else
      raise exception using errcode='P0001',message='INVOICE_BILLING_REVIEW_REQUIRED';
    end if;
    v_base:=p_review_base; v_rate:=p_review_rate; v_enabled:=p_handling_enabled;
  else
    v_base:=v_invoice.billing_base_snapshot; v_rate:=v_invoice.handling_rate_snapshot; v_enabled:=v_invoice.handling_enabled; v_extras:=v_invoice.billing_extras_snapshot;
    if v_op in ('add_extra','adjust_extra','apply_discount','remove_discount') then
      if p_extras_delta is null or p_extras_delta = 'NaN'::numeric then raise exception using errcode='22023',message='INVALID_BILLING_INPUT'; end if;
      v_extras:=v_extras+p_extras_delta;
    elsif v_op='toggle_handling' then
      if p_handling_enabled is null then raise exception using errcode='22023',message='INVALID_BILLING_INPUT'; end if;
      v_enabled:=p_handling_enabled;
    end if;
  end if;
  if v_base = 'NaN'::numeric or v_extras = 'NaN'::numeric or v_rate = 'NaN'::numeric or v_rate < 0 or v_rate > 1 or v_extras < -v_base then raise exception using errcode='22023',message='INVALID_BILLING_INPUT'; end if;
  v_subtotal:=round(v_base+v_extras,2); v_tax:=case when v_enabled then round(v_base*v_rate,2) else 0 end; v_total:=round(v_subtotal+v_tax,2);
  v_lines:=coalesce(p_lines,v_invoice.billing_lines,'[]'::jsonb);
  if jsonb_typeof(v_lines) not in ('array','object') then raise exception using errcode='22023',message='INVALID_BILLING_INPUT'; end if;
  if p_checkin_id is not null then
    select * into v_checkin from public.paquetes_checkin where id=p_checkin_id and paquete_id=p_invoice_id for update;
    if not found then raise exception using errcode='P0001',message='INVOICE_CONCURRENT_CHANGE'; end if;
  else
    select * into v_checkin from public.paquetes_checkin where paquete_id=p_invoice_id order by creado_en desc nulls last,id desc limit 1 for update;
  end if;
  if p_charges is not null then
    select string_agg(btrim(part.token), ', ' order by part.ordinality)
      into v_charges
      from regexp_split_to_table(p_charges, ',') with ordinality as part(token, ordinality)
      where btrim(part.token) <> ''
        and btrim(part.token) !~* '^(Handling fees?|Cargo de manejo)\s*(\([^)]*\))?\s*$';
    if v_enabled then v_charges:=case when nullif(v_charges,'') is null then 'Handling fees' else v_charges||', Handling fees' end; end if;
  end if;
  perform set_config('caribex.billing_write','billing_rpc',true);
  update public.paquetes_registro set billing_base_snapshot=v_base,billing_extras_snapshot=v_extras,handling_enabled=v_enabled,handling_rate_snapshot=v_rate,billing_calculation_version='base-v2',billing_calculated_at=now(),billing_lines=v_lines,billing_subtotal=v_subtotal,billing_tax=v_tax,billing_total=v_total where id=p_invoice_id returning * into v_invoice;
  if p_charges is not null and v_checkin.id is not null then update public.paquetes_checkin set cargos_adicionales=nullif(v_charges,'') where id=v_checkin.id; end if;
  insert into public.staff_action_logs(actor_id,actor_role,action,entity_type,entity_id,tracking,success,details)
  values(p_actor_id,case when v_is_admin then 'admin' else 'staff' end,'invoice_billing_changed','paquetes_registro',p_invoice_id,v_invoice.tracking,true,jsonb_build_object('operation',v_op,'subtotal',v_subtotal,'tax',v_tax,'total',v_total,'taxEnabled',v_enabled,'base',v_base,'extras',v_extras));
  return jsonb_build_object('id',v_invoice.id,'invoice_id',v_invoice.id,'tracking',v_invoice.tracking,'billing_subtotal',v_subtotal,'billing_tax',v_tax,'billing_total',v_total,'subtotal',v_subtotal,'tax',v_tax,'total',v_total,'taxEnabled',v_enabled,'handling_enabled',v_enabled,'billing_base_snapshot',v_base,'billing_extras_snapshot',v_extras,'billing_calculation_version','base-v2','billing_calculated_at',v_invoice.billing_calculated_at,'billing_lines',v_lines,'invoice_status',v_invoice.invoice_status);
end;
$$;

create or replace function public.create_manual_invoice_v2(
  p_actor_id uuid, p_customer_id uuid, p_tracking text, p_description text, p_base numeric,
  p_extras numeric, p_enabled boolean, p_rate numeric, p_charges text, p_lines jsonb,
  p_approval_status text
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_is_admin boolean; v_customer public.numero_cliente%rowtype; v_number text; v_id uuid; v_subtotal numeric; v_tax numeric; v_total numeric; v_invoice public.paquetes_registro%rowtype; v_lines jsonb:=coalesce(p_lines,'[]'::jsonb);
begin
  v_is_admin:=exists(select 1 from public.administradores where id=p_actor_id);
  if p_actor_id is null or (not v_is_admin and not exists(select 1 from public.personal where id=p_actor_id)) then raise exception using errcode='42501',message='ADMIN_ACTOR_REQUIRED'; end if;
  if not v_is_admin and p_enabled is false then raise exception using errcode='42501',message='STAFF_CANNOT_WAIVE_HANDLING'; end if;
  if p_customer_id is null or p_tracking is null or btrim(p_tracking)='' or p_base is null or p_base<0
     or p_extras is null or p_rate is null or p_rate<0 or p_rate>1 or p_enabled is null
     or p_base='NaN'::numeric or p_extras='NaN'::numeric or p_rate='NaN'::numeric then
    raise exception using errcode='22023',message='INVALID_BILLING_INPUT';
  end if;
  if jsonb_typeof(v_lines) not in ('array','object') then raise exception using errcode='22023',message='INVALID_BILLING_INPUT'; end if;
  select * into v_customer from public.numero_cliente where id=p_customer_id;
  if not found then raise exception using errcode='P0001',message='CUSTOMER_NOT_FOUND'; end if;
  v_subtotal:=round(p_base+p_extras,2); v_tax:=case when p_enabled then round(p_base*p_rate,2) else 0 end; v_total:=round(v_subtotal+v_tax,2);
  if v_subtotal<0 or v_total<0 then raise exception using errcode='22023',message='INVALID_BILLING_INPUT'; end if;
  v_number:=public.allocate_invoice_number(v_customer.numero_cliente,now());
  perform set_config('caribex.billing_write','manual_invoice_v2',true);
  insert into public.paquetes_registro(id,tracking,nombre_paqueteria,tipo_paquete,contenido,numero_cliente_id,registro,estado,billing_subtotal,billing_tax,billing_total,approval_status,invoice_status,invoice_number,billing_base_snapshot,billing_extras_snapshot,handling_enabled,handling_rate_snapshot,billing_calculation_version,billing_calculated_at,billing_lines)
  values(gen_random_uuid(),btrim(p_tracking),'Manual Invoice','MANUAL_INVOICE',p_description,p_customer_id,'Manual invoice','Descargado',v_subtotal,v_tax,v_total,coalesce(p_approval_status,'PENDING'),'PENDING',v_number,p_base,p_extras,p_enabled,p_rate,'base-v2',now(),v_lines)
  returning * into v_invoice;
  insert into public.paquetes_checkin(paquete_id,numero_cliente_id,cargos_adicionales) values(v_invoice.id,p_customer_id,nullif(btrim(p_charges),'') );
  insert into public.staff_action_logs(actor_id,actor_role,action,entity_type,entity_id,tracking,customer_name,customer_account_number,success,details)
  values(p_actor_id,case when v_is_admin then 'admin' else 'staff' end,'manual_invoice_created','paquetes_registro',v_invoice.id,v_invoice.tracking,v_customer.nombre,v_customer.numero_cliente,true,jsonb_build_object('source','create_manual_invoice_v2','description',p_description,'subtotal',v_subtotal,'tax',v_tax,'total',v_total,'handling_enabled',p_enabled));
  return to_jsonb(v_invoice);
end;
$$;

-- Group payment operation grants are deliberately service-role-only.
revoke all on function public.create_invoice_payment_group(uuid,uuid[],jsonb,uuid) from public,anon,authenticated,service_role;
revoke all on function public.ensure_invoice_group(uuid,uuid[],uuid,text) from public,anon,authenticated,service_role;
revoke all on function public.get_invoice_payment_group(uuid) from public,anon,authenticated,service_role;
revoke all on function public.lookup_invoice_payment_group(uuid) from public,anon,authenticated,service_role;
revoke all on function public.record_invoice_group_payment(uuid,numeric,text,text,text,date,uuid,uuid,text) from public,anon,authenticated,service_role;
revoke all on function public.reverse_invoice_group_payment(uuid,uuid,text,uuid,uuid,date) from public,anon,authenticated,service_role;
revoke all on function public.apply_invoice_billing_change(uuid,uuid,text,numeric,boolean,uuid,text,numeric,numeric,numeric,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.create_manual_invoice_v2(uuid,uuid,text,text,numeric,numeric,boolean,numeric,text,jsonb,text) from public,anon,authenticated,service_role;
revoke all on function public.invoice_payment_group_json(uuid) from public,anon,authenticated,service_role;
revoke all on function public.invoice_payable_total(uuid) from public,anon,authenticated,service_role;
revoke all on function public.invoice_ledger_paid(uuid) from public,anon,authenticated,service_role;
grant execute on function public.create_invoice_payment_group(uuid,uuid[],jsonb,uuid) to service_role;
grant execute on function public.ensure_invoice_group(uuid,uuid[],uuid,text) to service_role;
grant execute on function public.get_invoice_payment_group(uuid) to service_role;
grant execute on function public.lookup_invoice_payment_group(uuid) to service_role;
grant execute on function public.record_invoice_group_payment(uuid,numeric,text,text,text,date,uuid,uuid,text) to service_role;
grant execute on function public.reverse_invoice_group_payment(uuid,uuid,text,uuid,uuid,date) to service_role;
grant execute on function public.apply_invoice_billing_change(uuid,uuid,text,numeric,boolean,uuid,text,numeric,numeric,numeric,jsonb) to service_role;
grant execute on function public.create_manual_invoice_v2(uuid,uuid,text,text,numeric,numeric,boolean,numeric,text,jsonb,text) to service_role;
grant execute on function public.invoice_payment_group_json(uuid) to service_role;
grant execute on function public.invoice_payable_total(uuid) to service_role;
grant execute on function public.invoice_ledger_paid(uuid) to service_role;

commit;
