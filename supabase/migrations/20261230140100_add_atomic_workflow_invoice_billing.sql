-- Caribex atomic scanner consolidation and workflow measurement billing.
-- Service-role RPCs only. Historical rows are never bulk-repriced.
begin;

create or replace function public.guard_invoice_base_v2_mutation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if current_setting('caribex.billing_write', true) in ('billing_rpc', 'manual_invoice_v2', 'group_snapshot', 'workflow_rpc') then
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

create or replace function public.caribex_workflow_charge_amount(p_line text)
returns numeric
language plpgsql immutable strict
set search_path = pg_catalog, public
as $$
declare
  v_match text[];
begin
  v_match := regexp_match(coalesce(p_line, ''), '\(\s*\+?\s*\$?\s*(-?[0-9]+(?:\.[0-9]+)?)\s*\)');
  if v_match is null then return 0; end if;
  return v_match[1]::numeric;
exception when others then
  raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
end;
$$;

create or replace function public.caribex_workflow_charge_description(p_line text)
returns text
language sql immutable
set search_path = pg_catalog, public
as $$
  select btrim(regexp_replace(coalesce(p_line, ''), '\s*\(\s*\+?\s*\$?-?[0-9]+(?:\.[0-9]+)?\s*\)\s*$', '', 'g'));
$$;

-- One atomic check-in measurement write. The server caller must still validate
-- the active scanner session and scanner permission before invoking this RPC.
create or replace function public.apply_workflow_invoice_measurements(
  p_actor_id uuid,
  p_invoice_id uuid,
  p_checkin jsonb,
  p_expected_total numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_invoice public.paquetes_registro%rowtype;
  v_checkin public.paquetes_checkin%rowtype;
  v_customer public.numero_cliente%rowtype;
  v_settings record;
  v_type text;
  v_account text;
  v_height numeric;
  v_width numeric;
  v_length numeric;
  v_volume numeric;
  v_rate numeric;
  v_handling_rate numeric;
  v_base numeric;
  v_extras numeric := 0;
  v_subtotal numeric;
  v_tax numeric;
  v_total numeric;
  v_enabled boolean;
  v_lines jsonb := '[]'::jsonb;
  v_charge_lines jsonb := '[]'::jsonb;
  v_charge_text text := null;
  v_charge text;
  v_amount numeric;
  v_description text;
  v_has_explicit_charges boolean := false;
  v_is_fragile boolean := false;
  v_is_physical boolean;
  v_is_v2 boolean;
  v_paid numeric := 0;
  v_sent_or_issued boolean := false;
  v_late_fee boolean := false;
  v_grouped boolean := false;
  v_is_admin boolean;
  v_json jsonb;
  v_item jsonb;
  v_audit_id uuid;
begin
  v_is_admin := exists (select 1 from public.administradores a where a.id = p_actor_id);
  if p_actor_id is null
     or (not v_is_admin and not exists (select 1 from public.personal s where s.id = p_actor_id)) then
    raise exception using errcode = '42501', message = 'ADMIN_ACTOR_REQUIRED';
  end if;
  if p_checkin is null or jsonb_typeof(p_checkin) <> 'object' then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;

  select * into v_invoice
  from public.paquetes_registro p
  where p.id = p_invoice_id
  for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'INVOICE_NOT_FOUND';
  end if;

  select * into v_checkin
  from public.paquetes_checkin c
  where c.paquete_id = p_invoice_id
  order by c.creado_en desc nulls last, c.id desc
  limit 1
  for update;
  if not found then
    insert into public.paquetes_checkin(paquete_id, numero_cliente_id)
    values (p_invoice_id, v_invoice.numero_cliente_id)
    returning * into v_checkin;
  end if;
  if v_checkin.parent_box_id is not null then
    raise exception using errcode = 'P0001', message = 'INVOICE_BILLING_REVIEW_REQUIRED';
  end if;

  v_paid := public.invoice_ledger_paid(p_invoice_id);
  v_grouped := exists (select 1 from public.invoice_payment_group_members m where m.invoice_id = p_invoice_id);
  if v_paid > 0
     or upper(replace(coalesce(v_invoice.invoice_status, ''), ' ', '_')) in ('PAID', 'PARTIALLY_PAID', 'PARTIAL') then
    raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_LOCKED';
  end if;
  if v_grouped then
    raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED';
  end if;
  if p_expected_total is not null
     and (v_invoice.billing_total is null or round(v_invoice.billing_total, 2) <> round(p_expected_total, 2)) then
    raise exception using errcode = 'P0001', message = 'INVOICE_CONCURRENT_CHANGE';
  end if;

  v_json := to_jsonb(v_invoice);
  v_sent_or_issued := upper(coalesce(v_invoice.invoice_status, '')) in ('SENT', 'ISSUED')
    or coalesce(v_json ->> 'invoice_sent_at', '') <> '';
  v_late_fee := lower(coalesce(v_json ->> 'late_fee_applied', 'false')) in ('true', 't', '1', 'yes')
    or lower(coalesce(v_json ->> 'late_fee_amount', '0')) not in ('', '0', '0.00');
  if v_sent_or_issued or v_late_fee then
    raise exception using errcode = 'P0001', message = 'INVOICE_BILLING_REVIEW_REQUIRED';
  end if;

  v_type := upper(btrim(coalesce(v_invoice.tipo_paquete, '')));
  v_is_physical := v_type like '%BOX%' or v_type like '%CAJA%' or v_type like '%PACKAGE%' or v_type like '%PAQUETE%';
  if not v_is_physical then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;
  if p_checkin ? 'parent_box_id' and nullif(btrim(p_checkin ->> 'parent_box_id'), '') is not null then
    raise exception using errcode = 'P0001', message = 'INVOICE_BILLING_REVIEW_REQUIRED';
  end if;
  if p_checkin ? 'numero_cliente_id' and nullif(btrim(p_checkin ->> 'numero_cliente_id'), '') is not null then
    begin v_customer := (p_checkin ->> 'numero_cliente_id')::uuid; exception when others then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end;
    if not exists (select 1 from public.numero_cliente c where c.id = v_customer) then
      raise exception using errcode = 'P0001', message = 'INVALID_BILLING_INPUT';
    end if;
    v_invoice.numero_cliente_id := v_customer;
  end if;

  v_height := case when p_checkin ? 'alto' and nullif(btrim(p_checkin ->> 'alto'), '') is not null then (p_checkin ->> 'alto')::numeric else v_checkin.alto end;
  v_width := case when p_checkin ? 'ancho' and nullif(btrim(p_checkin ->> 'ancho'), '') is not null then (p_checkin ->> 'ancho')::numeric else v_checkin.ancho end;
  v_length := case when p_checkin ? 'largo' and nullif(btrim(p_checkin ->> 'largo'), '') is not null then (p_checkin ->> 'largo')::numeric else v_checkin.largo end;
  if v_height is null or v_width is null or v_length is null
     or v_height <= 0 or v_width <= 0 or v_length <= 0
     or v_height::text = 'NaN' or v_width::text = 'NaN' or v_length::text = 'NaN' then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;

  execute 'select handling_fee_percent, business_cubic_foot_rate, prepaid_cubic_foot_rate, fragile_cubic_foot_rate from public.invoice_pricing_settings where id = true'
    into v_settings;
  v_is_v2 := v_invoice.billing_calculation_version = 'base-v2'
    and v_invoice.billing_base_snapshot is not null
    and v_invoice.billing_extras_snapshot is not null
    and v_invoice.handling_enabled is not null
    and v_invoice.handling_rate_snapshot is not null;
  v_handling_rate := case when v_is_v2 then v_invoice.handling_rate_snapshot else coalesce(v_settings.handling_fee_percent / 100, 0.15) end;
  if v_handling_rate < 0 or v_handling_rate > 1 or v_handling_rate::text = 'NaN' then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;
  if v_invoice.billing_total is not null and not v_is_v2 then
    raise exception using errcode = 'P0001', message = 'INVOICE_BILLING_REVIEW_REQUIRED';
  end if;

  v_enabled := case
    when p_checkin ? 'handling_enabled' and jsonb_typeof(p_checkin -> 'handling_enabled') = 'boolean' then (p_checkin ->> 'handling_enabled')::boolean
    when v_is_v2 then v_invoice.handling_enabled
    else true
  end;
  if not v_is_v2 then
    v_handling_rate := coalesce(v_settings.handling_fee_percent / 100, 0.15);
  end if;

  v_account := lower(coalesce((select c.tipo_cuenta from public.numero_cliente c where c.id = v_invoice.numero_cliente_id), ''));
  v_rate := case
    when v_account like '%prepaid%' or v_account like '%prepago%' then coalesce((select c.prepaid_rate_per_cubic_foot from public.numero_cliente c where c.id = v_invoice.numero_cliente_id), v_settings.prepaid_cubic_foot_rate, 18)
    when v_account like '%business%' or v_account like '%negocio%' or v_account like '%empresa%' then coalesce(v_settings.business_cubic_foot_rate, 18)
    else coalesce(v_settings.business_cubic_foot_rate, 18)
  end;
  if lower(coalesce(p_checkin ->> 'cargos_adicionales', '')) like '%fragile shipment%' then
    v_is_fragile := true;
  elsif lower(coalesce(v_checkin.cargos_adicionales, '')) like '%fragile shipment%' and not (p_checkin ? 'cargos_adicionales') then
    v_is_fragile := true;
  end if;
  if v_is_fragile then v_rate := coalesce(v_settings.fragile_cubic_foot_rate, 25); end if;
  if v_rate is null or v_rate <= 0 or v_rate::text = 'NaN' then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;

  v_volume := (v_length * v_width * v_height) / 1728;
  if v_volume <= 0 or v_volume::text = 'NaN' then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;
  -- PACKAGE and BOX both use measured cubic-foot pricing with the established
  -- $15 package minimum. Consolidation is handled by the consolidation RPC.
  v_base := greatest(case when v_type like '%PACKAGE%' or v_type like '%PAQUETE%' then 15 else 0 end, v_volume * v_rate);

  if v_is_v2 then
    v_extras := v_invoice.billing_extras_snapshot;
    v_lines := coalesce(v_invoice.billing_lines, '[]'::jsonb);
  end if;
  if p_checkin ? 'cargos_adicionales' then
    v_has_explicit_charges := true;
    v_extras := 0;
    v_lines := jsonb_build_array(jsonb_build_object('type', 'BASE', 'description', 'Freight base', 'amount', v_base));
    for v_item in select value from jsonb_array_elements(
      case when jsonb_typeof(p_checkin -> 'charges') = 'array' then p_checkin -> 'charges'
           else to_jsonb(regexp_split_to_array(coalesce(p_checkin ->> 'cargos_adicionales', ''), '\s*,\s*')) end
    ) loop
      v_charge := btrim(v_item #>> '{}');
      if v_charge = '' or lower(public.caribex_workflow_charge_description(v_charge)) in ('handling fees', 'handling fee', 'cargo de manejo') then continue; end if;
      v_amount := public.caribex_workflow_charge_amount(v_charge);
      v_description := public.caribex_workflow_charge_description(v_charge);
      if lower(v_description) in ('consolidation', 'consolidation fee') then continue; end if;
      if v_description = '' then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
      v_extras := v_extras + v_amount;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('type', case when v_amount < 0 then 'DISCOUNT' else 'EXTRA' end, 'description', v_description, 'amount', v_amount));
    end loop;
  end if;
  if v_extras < -v_base or v_extras::text = 'NaN' then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;
  v_subtotal := round(v_base + v_extras, 2);
  v_tax := case when v_enabled then round(v_base * v_handling_rate, 2) else 0 end;
  v_total := round(v_subtotal + v_tax, 2);
  if v_total < 0 then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;

  if v_has_explicit_charges or not v_is_v2 then
    if v_enabled then
      v_charge_text := case when nullif(btrim(coalesce(p_checkin ->> 'cargos_adicionales', '')), '') is null then 'Handling fees' else btrim(p_checkin ->> 'cargos_adicionales') || ', Handling fees' end;
    else
      v_charge_text := nullif(btrim(coalesce(p_checkin ->> 'cargos_adicionales', '')), '');
    end if;
  else
    v_charge_text := v_checkin.cargos_adicionales;
  end if;

  perform set_config('caribex.billing_write', 'workflow_rpc', true);
  update public.paquetes_registro
  set numero_cliente_id = v_invoice.numero_cliente_id,
      billing_base_snapshot = v_base,
      billing_extras_snapshot = v_extras,
      handling_enabled = v_enabled,
      handling_rate_snapshot = v_handling_rate,
      billing_calculation_version = 'base-v2',
      billing_calculated_at = now(),
      billing_lines = v_lines,
      billing_subtotal = v_subtotal,
      billing_tax = v_tax,
      billing_total = v_total
  where id = p_invoice_id
  returning * into v_invoice;

  update public.paquetes_checkin
  set alto = v_height,
      ancho = v_width,
      largo = v_length,
      peso = case when p_checkin ? 'peso' and nullif(btrim(p_checkin ->> 'peso'), '') is not null then (p_checkin ->> 'peso')::numeric else v_checkin.peso end,
      cargos_adicionales = v_charge_text,
      problema = case when p_checkin ? 'problema' and jsonb_typeof(p_checkin -> 'problema') = 'boolean' then (p_checkin ->> 'problema')::boolean else v_checkin.problema end,
      problema_notas = case when p_checkin ? 'problema_notas' then nullif(btrim(p_checkin ->> 'problema_notas'), '') else v_checkin.problema_notas end,
      problema_categoria = case when p_checkin ? 'problema_categoria' then nullif(btrim(p_checkin ->> 'problema_categoria'), '') else v_checkin.problema_categoria end,
      numero_cliente_id = coalesce(v_invoice.numero_cliente_id, v_checkin.numero_cliente_id)
  where id = v_checkin.id;

  insert into public.staff_action_logs(actor_id, actor_role, action, entity_type, entity_id, tracking, success, details)
  values (p_actor_id, case when v_is_admin then 'admin' else 'staff' end, 'workflow_invoice_measurement', 'paquetes_registro', v_invoice.id, v_invoice.tracking, true,
          jsonb_build_object('source', 'apply_workflow_invoice_measurements', 'base', v_base, 'extras', v_extras, 'subtotal', v_subtotal, 'tax', v_tax, 'total', v_total, 'handling_enabled', v_enabled, 'recalculated_existing_base_v2', v_is_v2));
  select l.id into v_audit_id from public.staff_action_logs l where l.entity_id = v_invoice.id and l.actor_id = p_actor_id and l.action = 'workflow_invoice_measurement' order by l.created_at desc, l.id desc limit 1;

  return jsonb_build_object('shipment', to_jsonb(v_invoice), 'checkin', (select to_jsonb(c) from public.paquetes_checkin c where c.id = v_checkin.id), 'billing', jsonb_build_object('base', v_base, 'extras', v_extras, 'subtotal', v_subtotal, 'tax', v_tax, 'total', v_total, 'taxEnabled', v_enabled, 'handling_rate', v_handling_rate, 'calculation_version', 'base-v2'), 'audit', jsonb_build_object('id', v_audit_id));
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
end;
$$;

-- Relationship, child charge, snapshot, status, and audit writes are one
-- transaction. Child locks are acquired in UUID order after the BOX lock.
create or replace function public.apply_scanner_consolidation(
  p_actor_id uuid,
  p_box_id uuid,
  p_child_ids uuid[],
  p_customer_id uuid default null,
  p_expected_status text default 'Recibido',
  p_consolidation_fee numeric default null,
  p_children jsonb default '[]'::jsonb,
  p_expected_totals jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_box public.paquetes_registro%rowtype;
  v_child public.paquetes_registro%rowtype;
  v_box_checkin public.paquetes_checkin%rowtype;
  v_checkin public.paquetes_checkin%rowtype;
  v_customer uuid;
  v_settings record;
  v_expected jsonb;
  v_item jsonb;
  v_line jsonb;
  v_ids uuid[];
  v_count integer;
  v_index integer;
  v_type text;
  v_height numeric;
  v_width numeric;
  v_length numeric;
  v_weight numeric;
  v_volume numeric;
  v_rate numeric;
  v_handling_rate numeric;
  v_fee numeric;
  v_base numeric;
  v_extras numeric;
  v_subtotal numeric;
  v_tax numeric;
  v_total numeric;
  v_enabled boolean;
  v_lines jsonb;
  v_charges text;
  v_charge text;
  v_description text;
  v_amount numeric;
  v_is_fragile boolean;
  v_is_v2 boolean;
  v_paid numeric;
  v_expected_total numeric;
  v_audit_id uuid;
  v_children jsonb := '[]'::jsonb;
  v_billing jsonb := '[]'::jsonb;
  v_is_admin boolean;
  v_json jsonb;
begin
  v_is_admin := exists (select 1 from public.administradores a where a.id = p_actor_id);
  if p_actor_id is null
     or (not v_is_admin and not exists (select 1 from public.personal s where s.id = p_actor_id)) then
    raise exception using errcode = '42501', message = 'ADMIN_ACTOR_REQUIRED';
  end if;
  if p_child_ids is null or cardinality(p_child_ids) = 0 or cardinality(p_child_ids) > 100
     or p_children is null or jsonb_typeof(p_children) <> 'array'
     or p_expected_totals is null or jsonb_typeof(p_expected_totals) <> 'array' then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;
  select count(distinct x) into v_count from unnest(p_child_ids) x;
  if v_count <> cardinality(p_child_ids) then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;
  if jsonb_array_length(p_children) not in (0, cardinality(p_child_ids)) then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;
  if jsonb_array_length(p_expected_totals) not in (0, cardinality(p_child_ids)) then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;
  if p_consolidation_fee is not null and (p_consolidation_fee < 0 or p_consolidation_fee::text = 'NaN') then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;

  select * into v_box from public.paquetes_registro p where p.id = p_box_id for update;
  if not found then raise exception using errcode = 'P0001', message = 'INVOICE_NOT_FOUND'; end if;
  if upper(coalesce(v_box.tipo_paquete, '')) not like '%BOX%' and upper(coalesce(v_box.tipo_paquete, '')) not like '%CAJA%' then
    raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
  end if;
  if lower(coalesce(v_box.estado, '')) <> lower(coalesce(p_expected_status, 'Recibido')) then
    raise exception using errcode = 'P0001', message = 'INVOICE_CONCURRENT_CHANGE';
  end if;
  v_customer := coalesce(p_customer_id, v_box.numero_cliente_id);
  if v_customer is null then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
  if v_box.numero_cliente_id is distinct from v_customer then raise exception using errcode = 'P0001', message = 'INVALID_BILLING_INPUT'; end if;
  select * into v_box_checkin from public.paquetes_checkin c where c.paquete_id = p_box_id order by c.creado_en desc nulls last, c.id desc limit 1 for update;
  if not found then
    insert into public.paquetes_checkin(paquete_id, numero_cliente_id, consolidacion)
    values (p_box_id, v_customer, true)
    returning * into v_box_checkin;
  end if;

  execute 'select handling_fee_percent, business_cubic_foot_rate, prepaid_cubic_foot_rate, fragile_cubic_foot_rate, consolidation_fee from public.invoice_pricing_settings where id = true' into v_settings;
  v_fee := coalesce(p_consolidation_fee, v_settings.consolidation_fee, 2.50);
  if v_fee < 0 or v_fee::text = 'NaN' then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;

  select array_agg(p.id order by p.id) into v_ids from public.paquetes_registro p where p.id = any(p_child_ids);
  if v_ids is null or cardinality(v_ids) <> cardinality(p_child_ids) then raise exception using errcode = 'P0001', message = 'INVOICE_NOT_FOUND'; end if;

  if jsonb_array_length(p_children) = 0 then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'height', c.alto,
      'width', c.ancho,
      'length', c.largo,
      'weight', c.peso,
      'charges', case when nullif(btrim(c.cargos_adicionales), '') is null then '[]'::jsonb else to_jsonb(regexp_split_to_array(c.cargos_adicionales, '\s*,\s*')) end,
      'handling_enabled', coalesce(p.handling_enabled, true),
      'lines', coalesce(p.billing_lines, '[]'::jsonb)
    ) order by p.id), '[]'::jsonb)
    into p_children
    from public.paquetes_registro p
    left join lateral (
      select c.* from public.paquetes_checkin c where c.paquete_id = p.id order by c.creado_en desc nulls last, c.id desc limit 1
    ) c on true
    where p.id = any(v_ids);
  end if;

  -- Lock every child in deterministic UUID order and validate before any write.
  for v_child in select p.* from public.paquetes_registro p where p.id = any(v_ids) order by p.id for update loop
    if v_child.numero_cliente_id is distinct from v_customer then raise exception using errcode = 'P0001', message = 'INVALID_BILLING_INPUT'; end if;
    if lower(coalesce(v_child.estado, '')) <> lower(coalesce(p_expected_status, 'Recibido')) then raise exception using errcode = 'P0001', message = 'INVOICE_CONCURRENT_CHANGE'; end if;
    v_paid := public.invoice_ledger_paid(v_child.id);
    if v_paid > 0 or upper(replace(coalesce(v_child.invoice_status, ''), ' ', '_')) in ('PAID', 'PARTIALLY_PAID', 'PARTIAL') then
      raise exception using errcode = 'P0001', message = 'INVOICE_PAYMENT_LOCKED';
    end if;
    v_json := to_jsonb(v_child);
    if upper(coalesce(v_child.invoice_status, '')) in ('SENT', 'ISSUED')
       or coalesce(v_json ->> 'invoice_sent_at', '') <> ''
       or lower(coalesce(v_json ->> 'late_fee_applied', 'false')) in ('true', 't', '1', 'yes') then
      raise exception using errcode = 'P0001', message = 'INVOICE_BILLING_REVIEW_REQUIRED';
    end if;
    select * into v_checkin from public.paquetes_checkin c where c.paquete_id = v_child.id order by c.creado_en desc nulls last, c.id desc limit 1 for update;
    if not found then
      insert into public.paquetes_checkin(paquete_id, numero_cliente_id)
      values (v_child.id, v_customer)
      returning * into v_checkin;
    end if;
    if v_checkin.parent_box_id is not null then raise exception using errcode = 'P0001', message = 'INVALID_BILLING_INPUT'; end if;
    if v_child.id = p_box_id then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
  end loop;

  for v_item in select value from jsonb_array_elements(p_children) order by (value ->> 'id') loop
    if jsonb_typeof(v_item) <> 'object' or nullif(btrim(v_item ->> 'id'), '') is null then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    if not (btrim(v_item ->> 'id')::uuid = any(v_ids)) then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    if (select count(*) from jsonb_array_elements(p_children) x where btrim(x ->> 'id') = btrim(v_item ->> 'id')) <> 1 then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    if v_item ? 'handling_enabled' and jsonb_typeof(v_item -> 'handling_enabled') <> 'boolean' then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    if v_item ? 'handling_enabled' and (v_item ->> 'handling_enabled')::boolean = false and not v_is_admin then
      raise exception using errcode = '42501', message = 'STAFF_CANNOT_WAIVE_HANDLING';
    end if;
    if not (v_item ? 'height' and v_item ? 'width' and v_item ? 'length') then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    begin
      v_height := (v_item ->> 'height')::numeric; v_width := (v_item ->> 'width')::numeric; v_length := (v_item ->> 'length')::numeric;
    exception when others then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end;
    if v_height is null or v_width is null or v_length is null or v_height <= 0 or v_width <= 0 or v_length <= 0
       or v_height::text = 'NaN' or v_width::text = 'NaN' or v_length::text = 'NaN' then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    if v_item ? 'weight' and nullif(btrim(v_item ->> 'weight'), '') is not null then
      begin v_weight := (v_item ->> 'weight')::numeric; exception when others then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end;
      if v_weight < 0 or v_weight::text = 'NaN' then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    end if;
    if v_item ? 'charges' and jsonb_typeof(v_item -> 'charges') <> 'array' then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    if v_item ? 'lines' and jsonb_typeof(v_item -> 'lines') <> 'array' then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    for v_line in select value from jsonb_array_elements(coalesce(v_item -> 'lines', '[]'::jsonb)) loop
      if jsonb_typeof(v_line) <> 'object' or upper(coalesce(v_line ->> 'type', '')) not in ('BASE', 'EXTRA', 'DISCOUNT', 'LATE_FEE')
         or nullif(btrim(v_line ->> 'description'), '') is null or (v_line ->> 'amount') is null then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    end loop;
  end loop;

  -- Optional optimistic totals are checked after all child rows are locked.
  for v_item in select value from jsonb_array_elements(p_expected_totals) loop
    if jsonb_typeof(v_item) <> 'object' or nullif(btrim(v_item ->> 'id'), '') is null or not (btrim(v_item ->> 'id')::uuid = any(v_ids)) then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    v_expected_total := nullif(v_item ->> 'total', '')::numeric;
    select p.billing_total into v_total from public.paquetes_registro p where p.id = (v_item ->> 'id')::uuid;
    if v_expected_total is not null and (v_total is null or round(v_total, 2) <> round(v_expected_total, 2)) then raise exception using errcode = 'P0001', message = 'INVOICE_CONCURRENT_CHANGE'; end if;
  end loop;

  -- Price and relate each child in deterministic UUID order.
  for v_child in select p.* from public.paquetes_registro p where p.id = any(v_ids) order by p.id loop
    select * into v_checkin from public.paquetes_checkin c where c.paquete_id = v_child.id order by c.creado_en desc nulls last, c.id desc limit 1;
    select value into v_item from jsonb_array_elements(p_children) where btrim(value ->> 'id') = v_child.id::text limit 1;
    v_type := upper(coalesce(v_child.tipo_paquete, ''));
    v_height := (v_item ->> 'height')::numeric; v_width := (v_item ->> 'width')::numeric; v_length := (v_item ->> 'length')::numeric;
    v_volume := v_length * v_width * v_height / 1728;
    v_is_v2 := v_child.billing_calculation_version = 'base-v2' and v_child.billing_base_snapshot is not null and v_child.billing_extras_snapshot is not null and v_child.handling_enabled is not null and v_child.handling_rate_snapshot is not null;
    if v_child.billing_total is not null and not v_is_v2 then raise exception using errcode = 'P0001', message = 'INVOICE_BILLING_REVIEW_REQUIRED'; end if;
    v_enabled := case when v_item ? 'handling_enabled' then (v_item ->> 'handling_enabled')::boolean when v_is_v2 then v_child.handling_enabled else true end;
    v_handling_rate := case when v_is_v2 then v_child.handling_rate_snapshot else coalesce(v_settings.handling_fee_percent / 100, 0.15) end;
    v_rate := case
      when lower(coalesce((select c.tipo_cuenta from public.numero_cliente c where c.id = v_child.numero_cliente_id), '')) like '%prepaid%' or lower(coalesce((select c.tipo_cuenta from public.numero_cliente c where c.id = v_child.numero_cliente_id), '')) like '%prepago%' then coalesce((select c.prepaid_rate_per_cubic_foot from public.numero_cliente c where c.id = v_child.numero_cliente_id), v_settings.prepaid_cubic_foot_rate, 18)
      when lower(coalesce((select c.tipo_cuenta from public.numero_cliente c where c.id = v_child.numero_cliente_id), '')) like '%business%' or lower(coalesce((select c.tipo_cuenta from public.numero_cliente c where c.id = v_child.numero_cliente_id), '')) like '%negocio%' or lower(coalesce((select c.tipo_cuenta from public.numero_cliente c where c.id = v_child.numero_cliente_id), '')) like '%empresa%' then coalesce(v_settings.business_cubic_foot_rate, 18)
      else coalesce(v_settings.business_cubic_foot_rate, 18)
    end;
    v_is_fragile := exists (
      select 1 from jsonb_array_elements(coalesce(v_item -> 'charges', '[]'::jsonb)) q
      where lower(q #>> '{}') like '%fragile shipment%'
    );
    if v_is_fragile then v_rate := coalesce(v_settings.fragile_cubic_foot_rate, 25); end if;
    if v_type not like '%PACKAGE%' and v_type not like '%PAQUETE%' then
      raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
    end if;
    -- A consolidated child is billed at the configured fee as its BASE,
    -- rather than a measured freight base plus another consolidation extra.
    v_base := v_fee;
    v_extras := case when v_is_v2 then v_child.billing_extras_snapshot else 0 end;
    v_lines := jsonb_build_array(jsonb_build_object('type', 'BASE', 'description', 'Consolidation fee', 'amount', v_base));
    v_charges := null;
    if jsonb_typeof(v_item -> 'charges') = 'array' then
      for v_line in select value from jsonb_array_elements(v_item -> 'charges') loop
        v_charge := btrim(v_line #>> '{}');
        if v_charge = '' or lower(public.caribex_workflow_charge_description(v_charge)) in ('handling fees', 'handling fee', 'cargo de manejo', 'consolidation', 'consolidation fee') then continue; end if;
        v_amount := public.caribex_workflow_charge_amount(v_charge); v_description := public.caribex_workflow_charge_description(v_charge);
        if v_description = '' then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
        if not v_is_v2 then v_extras := v_extras + v_amount; end if;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('type', case when v_amount < 0 then 'DISCOUNT' else 'EXTRA' end, 'description', v_description, 'amount', v_amount));
        v_charges := case when v_charges is null then v_charge else v_charges || ', ' || v_charge end;
      end loop;
    elsif not v_is_v2 then
      v_charges := null;
    end if;
    v_subtotal := round(v_base + v_extras, 2);
    v_tax := case when v_enabled then round(v_base * v_handling_rate, 2) else 0 end;
    v_total := round(v_subtotal + v_tax, 2);
    if v_extras < -v_base or v_total < 0 or v_handling_rate < 0 or v_handling_rate > 1 then raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT'; end if;
    v_charges := case when v_enabled then case when nullif(btrim(v_charges), '') is null then 'Handling fees' else v_charges || ', Handling fees' end else nullif(btrim(v_charges), '') end;

    perform set_config('caribex.billing_write', 'workflow_rpc', true);
    update public.paquetes_registro
    set billing_base_snapshot = v_base,
        billing_extras_snapshot = v_extras,
        handling_enabled = v_enabled,
        handling_rate_snapshot = v_handling_rate,
        billing_calculation_version = 'base-v2',
        billing_calculated_at = now(),
        billing_lines = v_lines,
        billing_subtotal = v_subtotal,
        billing_tax = v_tax,
        billing_total = v_total,
        estado = 'Registrado'
    where id = v_child.id;
    update public.paquetes_checkin
    set numero_cliente_id = v_customer,
        parent_box_id = p_box_id,
        alto = v_height,
        ancho = v_width,
        largo = v_length,
        peso = case when v_item ? 'weight' and nullif(btrim(v_item ->> 'weight'), '') is not null then (v_item ->> 'weight')::numeric else v_checkin.peso end,
        cargos_adicionales = v_charges,
        problema = case when v_item ? 'problema' and jsonb_typeof(v_item -> 'problema') = 'boolean' then (v_item ->> 'problema')::boolean else v_checkin.problema end,
        problema_notas = case when v_item ? 'problema_notas' then nullif(btrim(v_item ->> 'problema_notas'), '') else v_checkin.problema_notas end,
        problema_categoria = case when v_item ? 'problema_categoria' then nullif(btrim(v_item ->> 'problema_categoria'), '') else v_checkin.problema_categoria end
    where id = v_checkin.id;
    v_children := v_children || jsonb_build_array(jsonb_build_object('id', v_child.id, 'tracking', v_child.tracking, 'billing_subtotal', v_subtotal, 'billing_tax', v_tax, 'billing_total', v_total, 'handling_enabled', v_enabled, 'billing_base_snapshot', v_base, 'billing_extras_snapshot', v_extras));
    v_billing := v_billing || jsonb_build_array(jsonb_build_object('invoice_id', v_child.id, 'base', v_base, 'extras', v_extras, 'subtotal', v_subtotal, 'tax', v_tax, 'total', v_total, 'taxEnabled', v_enabled));
  end loop;

  update public.paquetes_registro set estado = 'Registrado' where id = p_box_id;
  update public.paquetes_checkin set numero_cliente_id = v_customer, consolidacion = true where id = v_box_checkin.id;
  insert into public.staff_action_logs(actor_id, actor_role, action, entity_type, entity_id, tracking, success, details)
  values (p_actor_id, case when v_is_admin then 'admin' else 'staff' end, 'scanner_consolidation', 'paquetes_registro', p_box_id, v_box.tracking, true,
          jsonb_build_object('source', 'apply_scanner_consolidation', 'child_ids', to_jsonb(v_ids), 'customer_id', v_customer, 'consolidation_fee', v_fee, 'children', v_children));
  select l.id into v_audit_id from public.staff_action_logs l where l.entity_id = p_box_id and l.actor_id = p_actor_id and l.action = 'scanner_consolidation' order by l.created_at desc, l.id desc limit 1;
  return jsonb_build_object('box', (select to_jsonb(p) from public.paquetes_registro p where p.id = p_box_id), 'children', v_children, 'billing', v_billing, 'audit', jsonb_build_object('id', v_audit_id, 'action', 'scanner_consolidation'));
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception using errcode = '22023', message = 'INVALID_BILLING_INPUT';
end;
$$;

revoke all on function public.apply_workflow_invoice_measurements(uuid, uuid, jsonb, numeric) from public, anon, authenticated, service_role;
revoke all on function public.apply_scanner_consolidation(uuid, uuid, uuid[], uuid, text, numeric, jsonb, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.caribex_workflow_charge_amount(text) from public, anon, authenticated, service_role;
revoke all on function public.caribex_workflow_charge_description(text) from public, anon, authenticated, service_role;
grant execute on function public.apply_workflow_invoice_measurements(uuid, uuid, jsonb, numeric) to service_role;
grant execute on function public.apply_scanner_consolidation(uuid, uuid, uuid[], uuid, text, numeric, jsonb, jsonb) to service_role;

commit;
