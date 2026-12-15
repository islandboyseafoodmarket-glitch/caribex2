begin;

-- Preserve the service-role-only write boundary while allowing each authenticated
-- CRM request to be attributed to an administrator or CRM-enabled staff member.
comment on table public.crm_customer_notes is
  'Append-only CRM notes; never stores notes in shipment, invoice, or billing records.';

create or replace function public.crm_update_customer_contact(
  p_actor_id uuid,
  p_actor_name text,
  p_actor_email text,
  p_customer_id uuid,
  p_name text,
  p_email text,
  p_phone text,
  p_port text,
  p_ip_address text default null,
  p_user_agent text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_customer public.numero_cliente%rowtype;
  v_updated public.numero_cliente%rowtype;
  v_changed_fields text[] := array[]::text[];
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;
  if p_actor_id is null or not (
    exists (select 1 from public.administradores where id = p_actor_id)
    or exists (
      select 1 from public.personal p
      where p.id = p_actor_id
        and lower(coalesce(p.permissions->>'crm', 'true')) <> 'false'
    )
  ) then
    raise exception using errcode = '42501', message = 'CRM_ACTOR_REQUIRED';
  end if;
  if p_customer_id is null or p_name is null or char_length(btrim(p_name)) not between 1 and 160 then
    raise exception using errcode = '22023', message = 'INVALID_CUSTOMER_CONTACT';
  end if;
  if p_email is not null and char_length(p_email) > 254 then
    raise exception using errcode = '22023', message = 'INVALID_CUSTOMER_EMAIL';
  end if;
  if p_phone is not null and char_length(p_phone) > 60 then
    raise exception using errcode = '22023', message = 'INVALID_CUSTOMER_PHONE';
  end if;
  if p_port is not null and char_length(p_port) > 120 then
    raise exception using errcode = '22023', message = 'INVALID_CUSTOMER_PORT';
  end if;

  select * into v_customer from public.numero_cliente where id = p_customer_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'CUSTOMER_NOT_FOUND';
  end if;
  if p_email is not null and exists (
    select 1 from public.numero_cliente c
    where c.id <> p_customer_id and lower(btrim(c.email)) = lower(btrim(p_email))
  ) then
    raise exception using errcode = '23505', message = 'CUSTOMER_EMAIL_ALREADY_IN_USE';
  end if;

  if v_customer.nombre is distinct from btrim(p_name) then v_changed_fields := array_append(v_changed_fields, 'nombre'); end if;
  if v_customer.email is distinct from nullif(btrim(p_email), '') then v_changed_fields := array_append(v_changed_fields, 'email'); end if;
  if v_customer.telefono is distinct from nullif(btrim(p_phone), '') then v_changed_fields := array_append(v_changed_fields, 'telefono'); end if;
  if v_customer.puerto is distinct from nullif(btrim(p_port), '') then v_changed_fields := array_append(v_changed_fields, 'puerto'); end if;

  update public.numero_cliente
  set nombre = btrim(p_name),
      email = nullif(btrim(p_email), ''),
      telefono = nullif(btrim(p_phone), ''),
      puerto = nullif(btrim(p_port), '')
  where id = p_customer_id
  returning * into v_updated;

  if cardinality(v_changed_fields) > 0 then
    insert into public.staff_action_logs (
      actor_id, actor_name, actor_email, actor_role, action, entity_type,
      entity_id, customer_name, customer_account_number, success, details,
      ip_address, user_agent
    ) values (
      p_actor_id, coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email,
      case when exists (select 1 from public.administradores where id = p_actor_id) then 'admin' else 'staff' end,
      'crm_customer_contact_updated', 'numero_cliente', v_updated.id,
      v_updated.nombre, v_updated.numero_cliente, true,
      jsonb_build_object(
        'source', 'admin_crm',
        'changed_fields', to_jsonb(v_changed_fields),
        'before', jsonb_build_object('nombre', v_customer.nombre, 'email', v_customer.email, 'telefono', v_customer.telefono, 'puerto', v_customer.puerto),
        'after', jsonb_build_object('nombre', v_updated.nombre, 'email', v_updated.email, 'telefono', v_updated.telefono, 'puerto', v_updated.puerto)
      ),
      p_ip_address, p_user_agent
    );
  end if;

  return jsonb_build_object(
    'id', v_updated.id,
    'nombre', v_updated.nombre,
    'email', v_updated.email,
    'telefono', v_updated.telefono,
    'puerto', v_updated.puerto,
    'tipo_cuenta', v_updated.tipo_cuenta,
    'numero_cliente', v_updated.numero_cliente,
    'creado_en', v_updated.creado_en,
    'auth_user_id', v_updated.auth_user_id
  );
end;
$$;

create or replace function public.crm_add_customer_note(
  p_actor_id uuid,
  p_actor_name text,
  p_actor_email text,
  p_customer_id uuid,
  p_body text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_customer public.numero_cliente%rowtype;
  v_note public.crm_customer_notes%rowtype;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;
  if p_actor_id is null or not (
    exists (select 1 from public.administradores where id = p_actor_id)
    or exists (
      select 1 from public.personal p
      where p.id = p_actor_id
        and lower(coalesce(p.permissions->>'crm', 'true')) <> 'false'
    )
  ) then
    raise exception using errcode = '42501', message = 'CRM_ACTOR_REQUIRED';
  end if;
  if p_body is null or char_length(btrim(p_body)) not between 1 and 5000 then
    raise exception using errcode = '22023', message = 'INVALID_CRM_NOTE';
  end if;
  select * into v_customer from public.numero_cliente where id = p_customer_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'CUSTOMER_NOT_FOUND';
  end if;

  perform set_config('caribex.crm_write', 'rpc', true);
  insert into public.crm_customer_notes (
    customer_id, customer_name_snapshot, customer_account_number, body,
    created_by, created_by_name, created_by_email
  ) values (
    v_customer.id, v_customer.nombre, v_customer.numero_cliente, btrim(p_body),
    p_actor_id, coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email
  ) returning * into v_note;

  return to_jsonb(v_note);
end;
$$;

create or replace function public.crm_create_followup(
  p_actor_id uuid,
  p_actor_name text,
  p_actor_email text,
  p_customer_id uuid,
  p_title text,
  p_details text,
  p_due_date date,
  p_priority text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_customer public.numero_cliente%rowtype;
  v_task public.crm_customer_followups%rowtype;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;
  if p_actor_id is null or not (
    exists (select 1 from public.administradores where id = p_actor_id)
    or exists (
      select 1 from public.personal p
      where p.id = p_actor_id
        and lower(coalesce(p.permissions->>'crm', 'true')) <> 'false'
    )
  ) then
    raise exception using errcode = '42501', message = 'CRM_ACTOR_REQUIRED';
  end if;
  if p_title is null or char_length(btrim(p_title)) not between 2 and 160 then
    raise exception using errcode = '22023', message = 'INVALID_CRM_FOLLOWUP_TITLE';
  end if;
  if char_length(coalesce(p_details, '')) > 5000 then
    raise exception using errcode = '22023', message = 'INVALID_CRM_FOLLOWUP_DETAILS';
  end if;
  if p_priority not in ('LOW', 'NORMAL', 'HIGH') then
    raise exception using errcode = '22023', message = 'INVALID_CRM_FOLLOWUP_PRIORITY';
  end if;
  select * into v_customer from public.numero_cliente where id = p_customer_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'CUSTOMER_NOT_FOUND';
  end if;

  perform set_config('caribex.crm_write', 'rpc', true);
  insert into public.crm_customer_followups (
    customer_id, customer_name_snapshot, customer_account_number, title, details,
    due_date, priority, created_by, created_by_name, created_by_email
  ) values (
    v_customer.id, v_customer.nombre, v_customer.numero_cliente, btrim(p_title),
    coalesce(btrim(p_details), ''), p_due_date, p_priority, p_actor_id,
    coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email
  ) returning * into v_task;

  insert into public.crm_customer_followup_events (
    follow_up_id, customer_id, event_type, from_status, to_status,
    actor_id, actor_name, actor_email, details
  ) values (
    v_task.id, v_customer.id, 'CREATED', null, v_task.status,
    p_actor_id, coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email,
    jsonb_build_object('title', v_task.title, 'details', v_task.details, 'due_date', v_task.due_date, 'priority', v_task.priority)
  );

  return to_jsonb(v_task);
end;
$$;

create or replace function public.crm_change_followup_status(
  p_actor_id uuid,
  p_actor_name text,
  p_actor_email text,
  p_follow_up_id uuid,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_task public.crm_customer_followups%rowtype;
  v_old_status text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;
  if p_actor_id is null or not (
    exists (select 1 from public.administradores where id = p_actor_id)
    or exists (
      select 1 from public.personal p
      where p.id = p_actor_id
        and lower(coalesce(p.permissions->>'crm', 'true')) <> 'false'
    )
  ) then
    raise exception using errcode = '42501', message = 'CRM_ACTOR_REQUIRED';
  end if;
  if p_status not in ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED') then
    raise exception using errcode = '22023', message = 'INVALID_CRM_FOLLOWUP_STATUS';
  end if;

  select * into v_task from public.crm_customer_followups where id = p_follow_up_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'CRM_FOLLOWUP_NOT_FOUND';
  end if;
  v_old_status := v_task.status;
  if v_old_status = p_status then return to_jsonb(v_task); end if;

  perform set_config('caribex.crm_write', 'rpc', true);
  update public.crm_customer_followups
  set status = p_status,
      updated_at = now(),
      completed_at = case when p_status = 'COMPLETED' then now() else null end
  where id = p_follow_up_id
  returning * into v_task;

  insert into public.crm_customer_followup_events (
    follow_up_id, customer_id, event_type, from_status, to_status,
    actor_id, actor_name, actor_email, details
  ) values (
    v_task.id, v_task.customer_id, 'STATUS_CHANGED', v_old_status, v_task.status,
    p_actor_id, coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email,
    jsonb_build_object('title', v_task.title)
  );

  return to_jsonb(v_task);
end;
$$;

revoke all on function public.crm_update_customer_contact(uuid, text, text, uuid, text, text, text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.crm_add_customer_note(uuid, text, text, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.crm_create_followup(uuid, text, text, uuid, text, text, date, text) from public, anon, authenticated, service_role;
revoke all on function public.crm_change_followup_status(uuid, text, text, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.crm_update_customer_contact(uuid, text, text, uuid, text, text, text, text, text, text) to service_role;
grant execute on function public.crm_add_customer_note(uuid, text, text, uuid, text) to service_role;
grant execute on function public.crm_create_followup(uuid, text, text, uuid, text, text, date, text) to service_role;
grant execute on function public.crm_change_followup_status(uuid, text, text, uuid, text) to service_role;

commit;
