begin;

alter table public.crm_customer_followups
  add column if not exists assignee_id uuid,
  add column if not exists assignee_name text,
  add column if not exists assignee_email text,
  add column if not exists assigned_at timestamptz;

create index if not exists crm_customer_followups_assignee_status_due_idx
  on public.crm_customer_followups (assignee_id, status, due_date, created_at desc);

alter table public.crm_customer_followup_events
  drop constraint if exists crm_customer_followup_events_event_type_check;
alter table public.crm_customer_followup_events
  add constraint crm_customer_followup_events_event_type_check
  check (event_type in ('CREATED', 'ASSIGNED', 'STATUS_CHANGED'));

-- Replace the original signature so new tasks can be created with an optional owner.
drop function if exists public.crm_create_followup(uuid, text, text, uuid, text, text, date, text);

create or replace function public.crm_create_followup(
  p_actor_id uuid,
  p_actor_name text,
  p_actor_email text,
  p_customer_id uuid,
  p_title text,
  p_details text,
  p_due_date date,
  p_priority text,
  p_assignee_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_customer public.numero_cliente%rowtype;
  v_task public.crm_customer_followups%rowtype;
  v_assignee_name text;
  v_assignee_email text;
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

  if p_assignee_id is not null then
    select p.nombre into v_assignee_name
      from public.personal p
     where p.id = p_assignee_id
       and lower(coalesce(p.permissions->>'crm', 'true')) <> 'false';
    if v_assignee_name is null and exists (select 1 from public.administradores where id = p_assignee_id) then
      v_assignee_name := 'Administrator';
    end if;
    if v_assignee_name is null then
      raise exception using errcode = '22023', message = 'INVALID_CRM_FOLLOWUP_ASSIGNEE';
    end if;
  end if;

  perform set_config('caribex.crm_write', 'rpc', true);
  insert into public.crm_customer_followups (
    customer_id, customer_name_snapshot, customer_account_number, title, details,
    due_date, priority, created_by, created_by_name, created_by_email,
    assignee_id, assignee_name, assignee_email, assigned_at
  ) values (
    v_customer.id, v_customer.nombre, v_customer.numero_cliente, btrim(p_title),
    coalesce(btrim(p_details), ''), p_due_date, p_priority, p_actor_id,
    coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email,
    p_assignee_id, v_assignee_name, v_assignee_email,
    case when p_assignee_id is not null then now() else null end
  ) returning * into v_task;

  insert into public.crm_customer_followup_events (
    follow_up_id, customer_id, event_type, from_status, to_status,
    actor_id, actor_name, actor_email, details
  ) values (
    v_task.id, v_customer.id, 'CREATED', null, v_task.status,
    p_actor_id, coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email,
    jsonb_build_object('title', v_task.title, 'details', v_task.details, 'due_date', v_task.due_date, 'priority', v_task.priority, 'assignee_id', v_task.assignee_id, 'assignee_name', v_task.assignee_name)
  );

  if p_assignee_id is not null then
    insert into public.crm_customer_followup_events (
      follow_up_id, customer_id, event_type, from_status, to_status,
      actor_id, actor_name, actor_email, details
    ) values (
      v_task.id, v_customer.id, 'ASSIGNED', null, v_task.status,
      p_actor_id, coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email,
      jsonb_build_object('assignee_id', v_task.assignee_id, 'assignee_name', v_task.assignee_name)
    );
  end if;

  return to_jsonb(v_task);
end;
$$;

create or replace function public.crm_assign_followup(
  p_actor_id uuid,
  p_actor_name text,
  p_actor_email text,
  p_follow_up_id uuid,
  p_assignee_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_task public.crm_customer_followups%rowtype;
  v_assignee_name text;
  v_assignee_email text;
  v_old_assignee_id uuid;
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
  if p_assignee_id is not null then
    select p.nombre into v_assignee_name
      from public.personal p
     where p.id = p_assignee_id
       and lower(coalesce(p.permissions->>'crm', 'true')) <> 'false';
    if v_assignee_name is null and exists (select 1 from public.administradores where id = p_assignee_id) then
      v_assignee_name := 'Administrator';
    end if;
    if v_assignee_name is null then
      raise exception using errcode = '22023', message = 'INVALID_CRM_FOLLOWUP_ASSIGNEE';
    end if;
  end if;

  select * into v_task from public.crm_customer_followups where id = p_follow_up_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'CRM_FOLLOWUP_NOT_FOUND';
  end if;
  v_old_assignee_id := v_task.assignee_id;
  if v_old_assignee_id is not distinct from p_assignee_id then
    return to_jsonb(v_task);
  end if;

  perform set_config('caribex.crm_write', 'rpc', true);
  update public.crm_customer_followups
     set assignee_id = p_assignee_id,
         assignee_name = v_assignee_name,
         assignee_email = v_assignee_email,
         assigned_at = case when p_assignee_id is not null then now() else null end,
         updated_at = now()
   where id = p_follow_up_id
   returning * into v_task;

  insert into public.crm_customer_followup_events (
    follow_up_id, customer_id, event_type, from_status, to_status,
    actor_id, actor_name, actor_email, details
  ) values (
    v_task.id, v_task.customer_id, 'ASSIGNED', null, v_task.status,
    p_actor_id, coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email,
    jsonb_build_object('previous_assignee_id', v_old_assignee_id, 'assignee_id', v_task.assignee_id, 'assignee_name', v_task.assignee_name)
  );

  return to_jsonb(v_task);
end;
$$;

revoke all on function public.crm_create_followup(uuid, text, text, uuid, text, text, date, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.crm_assign_followup(uuid, text, text, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.crm_create_followup(uuid, text, text, uuid, text, text, date, text, uuid) to service_role;
grant execute on function public.crm_assign_followup(uuid, text, text, uuid, uuid) to service_role;

commit;
