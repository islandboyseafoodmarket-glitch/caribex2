begin;

alter table public.crm_customer_followups
  add column if not exists assigned_to uuid references auth.users(id) on delete set null,
  add column if not exists assigned_to_name_snapshot text;

alter table public.crm_customer_followup_events
  drop constraint if exists crm_customer_followup_events_event_type_check;
alter table public.crm_customer_followup_events
  add constraint crm_customer_followup_events_event_type_check
  check (event_type in ('CREATED', 'STATUS_CHANGED', 'ASSIGNEE_CHANGED'));

create index if not exists crm_customer_followups_worklist_idx
  on public.crm_customer_followups (status, due_date, priority, assigned_to, created_at desc, id desc);
create index if not exists staff_action_logs_crm_contact_history_idx
  on public.staff_action_logs (entity_id, created_at desc, id desc)
  where entity_type = 'numero_cliente' and action = 'crm_customer_contact_updated';

create or replace function public.guard_crm_followup_mutation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  -- Preserve customer and owner snapshots when their referenced records are detached.
  if tg_op = 'UPDATE'
     and old.customer_id is not null
     and new.customer_id is null
     and (to_jsonb(new) - 'customer_id') = (to_jsonb(old) - 'customer_id') then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and old.assigned_to is not null
     and new.assigned_to is null
     and (to_jsonb(new) - 'assigned_to') = (to_jsonb(old) - 'assigned_to') then
    return new;
  end if;
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception using errcode = '42501', message = 'CRM follow-up tasks cannot be deleted or truncated';
  end if;
  if current_setting('caribex.crm_write', true) is distinct from 'rpc' then
    raise exception using errcode = '42501', message = 'CRM follow-up tasks may only be written by an approved CRM RPC';
  end if;
  return new;
end;
$$;

create table if not exists public.crm_customer_messages (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.numero_cliente(id) on delete set null,
  customer_name_snapshot text not null,
  customer_account_number bigint,
  recipient_email text not null,
  subject text not null check (char_length(btrim(subject)) between 1 and 160),
  body text not null check (char_length(btrim(body)) between 1 and 10000),
  status text not null default 'PENDING' check (status in ('PENDING', 'ACCEPTED', 'FAILED', 'UNKNOWN')),
  provider_message_id text,
  provider_error text,
  idempotency_key uuid not null unique,
  sent_by uuid,
  sent_by_name text not null,
  sent_by_email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists crm_customer_messages_customer_created_idx
  on public.crm_customer_messages (customer_id, created_at desc, id desc);

alter table public.crm_customer_messages enable row level security;
revoke all on table public.crm_customer_messages from public, anon, authenticated, service_role;
grant select on table public.crm_customer_messages to service_role;

create or replace function public.guard_crm_customer_message_mutation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  -- Keep the private history snapshot if its customer is deleted.
  if tg_op = 'UPDATE'
     and old.customer_id is not null
     and new.customer_id is null
     and (to_jsonb(new) - 'customer_id') = (to_jsonb(old) - 'customer_id') then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and current_setting('caribex.crm_write', true) = 'rpc'
     and (to_jsonb(new) - 'status' - 'provider_message_id' - 'provider_error' - 'updated_at')
         = (to_jsonb(old) - 'status' - 'provider_message_id' - 'provider_error' - 'updated_at') then
    return new;
  end if;
  if tg_op = 'INSERT' and current_setting('caribex.crm_write', true) = 'rpc' then
    return new;
  end if;
  raise exception using errcode = '42501', message = 'CRM customer messages may only be written by an approved CRM RPC';
end;
$$;

create trigger crm_customer_messages_guard
before insert or update or delete on public.crm_customer_messages
for each row execute function public.guard_crm_customer_message_mutation();
create trigger crm_customer_messages_no_truncate
before truncate on public.crm_customer_messages
for each statement execute function public.guard_crm_customer_message_mutation();

create or replace function public.crm_create_followup_with_owner(
  p_actor_id uuid,
  p_actor_name text,
  p_actor_email text,
  p_customer_id uuid,
  p_title text,
  p_details text,
  p_due_date date,
  p_priority text,
  p_assigned_to uuid,
  p_assigned_to_name text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_customer public.numero_cliente%rowtype;
  v_task public.crm_customer_followups%rowtype;
  v_owner_name text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;
  if p_actor_id is null or not exists (select 1 from public.administradores where id = p_actor_id) then
    raise exception using errcode = '42501', message = 'ADMIN_ACTOR_REQUIRED';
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
  if p_assigned_to is not null then
    if not exists (select 1 from public.administradores where id = p_assigned_to)
       and not exists (select 1 from public.personal where id = p_assigned_to) then
      raise exception using errcode = '22023', message = 'INVALID_CRM_FOLLOWUP_OWNER';
    end if;
    v_owner_name := nullif(btrim(p_assigned_to_name), '');
    if v_owner_name is null then
      raise exception using errcode = '22023', message = 'INVALID_CRM_FOLLOWUP_OWNER';
    end if;
  end if;

  perform set_config('caribex.crm_write', 'rpc', true);
  insert into public.crm_customer_followups (
    customer_id, customer_name_snapshot, customer_account_number, title, details,
    due_date, priority, assigned_to, assigned_to_name_snapshot,
    created_by, created_by_name, created_by_email
  ) values (
    v_customer.id, v_customer.nombre, v_customer.numero_cliente, btrim(p_title),
    coalesce(btrim(p_details), ''), p_due_date, p_priority, p_assigned_to, v_owner_name,
    p_actor_id, coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email
  ) returning * into v_task;

  insert into public.crm_customer_followup_events (
    follow_up_id, customer_id, event_type, from_status, to_status,
    actor_id, actor_name, actor_email, details
  ) values (
    v_task.id, v_customer.id, 'CREATED', null, v_task.status,
    p_actor_id, coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email,
    jsonb_build_object('title', v_task.title, 'details', v_task.details, 'due_date', v_task.due_date, 'priority', v_task.priority, 'assigned_to', v_task.assigned_to, 'assigned_to_name', v_task.assigned_to_name_snapshot)
  );
  return to_jsonb(v_task);
end;
$$;

create or replace function public.crm_assign_followup(
  p_actor_id uuid,
  p_actor_name text,
  p_actor_email text,
  p_follow_up_id uuid,
  p_assigned_to uuid,
  p_assigned_to_name text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_task public.crm_customer_followups%rowtype;
  v_old_owner uuid;
  v_old_owner_name text;
  v_owner_name text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;
  if p_actor_id is null or not exists (select 1 from public.administradores where id = p_actor_id) then
    raise exception using errcode = '42501', message = 'ADMIN_ACTOR_REQUIRED';
  end if;
  if p_assigned_to is not null then
    if not exists (select 1 from public.administradores where id = p_assigned_to)
       and not exists (select 1 from public.personal where id = p_assigned_to) then
      raise exception using errcode = '22023', message = 'INVALID_CRM_FOLLOWUP_OWNER';
    end if;
    v_owner_name := nullif(btrim(p_assigned_to_name), '');
    if v_owner_name is null then
      raise exception using errcode = '22023', message = 'INVALID_CRM_FOLLOWUP_OWNER';
    end if;
  end if;

  select * into v_task from public.crm_customer_followups where id = p_follow_up_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'CRM_FOLLOWUP_NOT_FOUND';
  end if;
  v_old_owner := v_task.assigned_to;
  v_old_owner_name := v_task.assigned_to_name_snapshot;
  if v_old_owner is not distinct from p_assigned_to and v_old_owner_name is not distinct from v_owner_name then
    return to_jsonb(v_task);
  end if;

  perform set_config('caribex.crm_write', 'rpc', true);
  update public.crm_customer_followups
  set assigned_to = p_assigned_to,
      assigned_to_name_snapshot = v_owner_name,
      updated_at = now()
  where id = p_follow_up_id
  returning * into v_task;

  insert into public.crm_customer_followup_events (
    follow_up_id, customer_id, event_type, from_status, to_status,
    actor_id, actor_name, actor_email, details
  ) values (
    v_task.id, v_task.customer_id, 'ASSIGNEE_CHANGED', v_task.status, v_task.status,
    p_actor_id, coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email,
    jsonb_build_object('title', v_task.title, 'from_assigned_to', v_old_owner, 'from_assigned_to_name', v_old_owner_name, 'assigned_to', v_task.assigned_to, 'assigned_to_name', v_task.assigned_to_name_snapshot)
  );
  return to_jsonb(v_task);
end;
$$;

create or replace function public.crm_customer_history_page(
  p_actor_id uuid,
  p_customer_id uuid,
  p_search text,
  p_type text,
  p_actor_filter uuid,
  p_date_from date,
  p_date_to date,
  p_limit integer,
  p_cursor_created_at timestamptz,
  p_cursor_order integer,
  p_cursor_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 100));
  v_search text := nullif(btrim(p_search), '');
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;
  if p_actor_id is null or not exists (select 1 from public.administradores where id = p_actor_id) then
    raise exception using errcode = '42501', message = 'ADMIN_ACTOR_REQUIRED';
  end if;
  if p_type is not null and p_type not in ('note', 'followup', 'contact') then
    raise exception using errcode = '22023', message = 'INVALID_CRM_HISTORY_TYPE';
  end if;
  if (p_cursor_created_at is null) <> (p_cursor_order is null) or (p_cursor_created_at is null) <> (p_cursor_id is null) then
    raise exception using errcode = '22023', message = 'INVALID_CRM_HISTORY_CURSOR';
  end if;
  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception using errcode = '22023', message = 'INVALID_CRM_HISTORY_DATE_RANGE';
  end if;
  if not exists (select 1 from public.numero_cliente where id = p_customer_id) then
    raise exception using errcode = 'P0002', message = 'CUSTOMER_NOT_FOUND';
  end if;

  return (
    with base_activity as (
      select n.id, n.created_at, 1::integer as sort_order, 'note'::text as kind,
             'Customer note added'::text as title, n.body as body,
             n.created_by as actor_id, n.created_by_name as actor_name, n.created_by_email as actor_email
      from public.crm_customer_notes n
      where n.customer_id = p_customer_id
      union all
      select e.id, e.created_at, 2::integer, 'followup'::text,
             case when e.event_type = 'CREATED' then 'Follow-up task created'
                  when e.event_type = 'ASSIGNEE_CHANGED' then 'Follow-up owner changed'
                  else 'Follow-up marked ' || lower(replace(e.to_status, '_', ' ')) end,
             case when e.event_type = 'ASSIGNEE_CHANGED'
                  then coalesce(nullif(e.details->>'from_assigned_to_name', ''), 'Unassigned') || ' → ' || coalesce(nullif(e.details->>'assigned_to_name', ''), 'Unassigned') || ' · ' || coalesce(f.title, e.details->>'title', 'Follow-up task')
                  else coalesce(f.title, e.details->>'title', 'Follow-up task') end,
             e.actor_id, e.actor_name, e.actor_email
      from public.crm_customer_followup_events e
      left join public.crm_customer_followups f on f.id = e.follow_up_id
      where e.customer_id = p_customer_id
      union all
      select l.id, l.created_at, 3::integer, 'contact'::text,
             'Contact details updated'::text,
             'Changed: ' || coalesce(l.details->>'changed_fields', 'contact details'),
             l.actor_id, l.actor_name, l.actor_email
      from public.staff_action_logs l
      where l.entity_type = 'numero_cliente'
        and l.entity_id = p_customer_id
        and l.action = 'crm_customer_contact_updated'
    ), filtered as (
      select b.*
      from base_activity b
      where (p_type is null or b.kind = p_type)
        and (p_actor_filter is null or b.actor_id = p_actor_filter)
        and (p_date_from is null or (b.created_at at time zone 'America/Tegucigalpa')::date >= p_date_from)
        and (p_date_to is null or (b.created_at at time zone 'America/Tegucigalpa')::date <= p_date_to)
        and (v_search is null or strpos(lower(concat_ws(' ', b.title, b.body, b.actor_name, b.actor_email)), lower(v_search)) > 0)
        and (p_cursor_created_at is null or (b.created_at, b.sort_order, b.id) < (p_cursor_created_at, p_cursor_order, p_cursor_id))
    ), page_plus as (
      select * from filtered
      order by created_at desc, sort_order desc, id desc
      limit v_limit + 1
    ), page_rows as (
      select * from page_plus
      order by created_at desc, sort_order desc, id desc
      limit v_limit
    ), actor_rows as (
      select distinct on (actor_id) actor_id, actor_name, actor_email
      from base_activity
      where actor_id is not null
      order by actor_id, created_at desc, sort_order desc, id desc
    )
    select jsonb_build_object(
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', id, 'created_at', created_at, 'sort_order', sort_order,
          'kind', kind, 'title', title, 'text', body,
          'actor_id', actor_id, 'actor_name', actor_name, 'actor_email', actor_email
        ) order by created_at desc, sort_order desc, id desc)
        from page_rows
      ), '[]'::jsonb),
      'has_more', (select count(*) > v_limit from page_plus),
      'next_cursor', (select jsonb_build_object('created_at', created_at, 'sort_order', sort_order, 'id', id)
                      from page_rows order by created_at asc, sort_order asc, id asc limit 1),
      'actors', coalesce((
        select jsonb_agg(jsonb_build_object('id', actor_id, 'name', actor_name, 'email', actor_email) order by actor_name)
        from actor_rows
      ), '[]'::jsonb)
    )
  );
end;
$$;

create or replace function public.crm_begin_customer_message(
  p_actor_id uuid,
  p_actor_name text,
  p_actor_email text,
  p_customer_id uuid,
  p_subject text,
  p_body text,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_customer public.numero_cliente%rowtype;
  v_message public.crm_customer_messages%rowtype;
  v_inserted boolean := false;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;
  if p_actor_id is null or not exists (select 1 from public.administradores where id = p_actor_id) then
    raise exception using errcode = '42501', message = 'ADMIN_ACTOR_REQUIRED';
  end if;
  if p_subject is null or char_length(btrim(p_subject)) not between 1 and 160 then
    raise exception using errcode = '22023', message = 'INVALID_CRM_MESSAGE_SUBJECT';
  end if;
  if p_body is null or char_length(btrim(p_body)) not between 1 and 10000 then
    raise exception using errcode = '22023', message = 'INVALID_CRM_MESSAGE_BODY';
  end if;
  if p_idempotency_key is null then
    raise exception using errcode = '22023', message = 'INVALID_CRM_MESSAGE_IDEMPOTENCY_KEY';
  end if;
  select * into v_customer from public.numero_cliente where id = p_customer_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'CUSTOMER_NOT_FOUND';
  end if;
  if v_customer.email is null or char_length(btrim(v_customer.email)) > 254
     or btrim(v_customer.email) !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception using errcode = '22023', message = 'CUSTOMER_EMAIL_MISSING_OR_INVALID';
  end if;

  perform set_config('caribex.crm_write', 'rpc', true);
  insert into public.crm_customer_messages (
    customer_id, customer_name_snapshot, customer_account_number, recipient_email,
    subject, body, idempotency_key, sent_by, sent_by_name, sent_by_email
  ) values (
    v_customer.id, v_customer.nombre, v_customer.numero_cliente, lower(btrim(v_customer.email)),
    btrim(p_subject), btrim(p_body), p_idempotency_key, p_actor_id,
    coalesce(nullif(btrim(p_actor_name), ''), 'Admin'), p_actor_email
  ) on conflict (idempotency_key) do nothing returning * into v_message;
  v_inserted := found;

  if not v_inserted then
    select * into v_message from public.crm_customer_messages where idempotency_key = p_idempotency_key;
    if v_message.sent_by is distinct from p_actor_id
       or v_message.customer_id is distinct from p_customer_id
       or v_message.subject is distinct from btrim(p_subject)
       or v_message.body is distinct from btrim(p_body) then
      raise exception using errcode = '23505', message = 'CRM_MESSAGE_IDEMPOTENCY_CONFLICT';
    end if;
  end if;
  return jsonb_build_object('message', to_jsonb(v_message), 'created', v_inserted);
end;
$$;

create or replace function public.crm_finish_customer_message(
  p_actor_id uuid,
  p_message_id uuid,
  p_status text,
  p_provider_message_id text,
  p_provider_error text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_message public.crm_customer_messages%rowtype;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;
  if p_actor_id is null or not exists (select 1 from public.administradores where id = p_actor_id) then
    raise exception using errcode = '42501', message = 'ADMIN_ACTOR_REQUIRED';
  end if;
  if p_status not in ('ACCEPTED', 'FAILED', 'UNKNOWN') then
    raise exception using errcode = '22023', message = 'INVALID_CRM_MESSAGE_STATUS';
  end if;
  select * into v_message from public.crm_customer_messages where id = p_message_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'CRM_MESSAGE_NOT_FOUND';
  end if;
  if v_message.status = 'ACCEPTED' then return to_jsonb(v_message); end if;

  perform set_config('caribex.crm_write', 'rpc', true);
  update public.crm_customer_messages
  set status = p_status,
      provider_message_id = left(p_provider_message_id, 300),
      provider_error = left(p_provider_error, 500),
      updated_at = now()
  where id = p_message_id
  returning * into v_message;
  return to_jsonb(v_message);
end;
$$;

revoke all on function public.crm_create_followup_with_owner(uuid, text, text, uuid, text, text, date, text, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.crm_assign_followup(uuid, text, text, uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.crm_customer_history_page(uuid, uuid, text, text, uuid, date, date, integer, timestamptz, integer, uuid) from public, anon, authenticated, service_role;
revoke all on function public.crm_begin_customer_message(uuid, text, text, uuid, text, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.crm_finish_customer_message(uuid, uuid, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.crm_create_followup_with_owner(uuid, text, text, uuid, text, text, date, text, uuid, text) to service_role;
grant execute on function public.crm_assign_followup(uuid, text, text, uuid, uuid, text) to service_role;
grant execute on function public.crm_customer_history_page(uuid, uuid, text, text, uuid, date, date, integer, timestamptz, integer, uuid) to service_role;
grant execute on function public.crm_begin_customer_message(uuid, text, text, uuid, text, text, uuid) to service_role;
grant execute on function public.crm_finish_customer_message(uuid, uuid, text, text, text) to service_role;

commit;
