begin;

-- crm_customer_messages predates this sender integration and includes legacy
-- idempotency/sender fields. Preserve those fields and add the current schema.
drop trigger if exists crm_customer_messages_guard on public.crm_customer_messages;

alter table public.crm_customer_messages
  add column if not exists template_key text not null default 'CUSTOM',
  add column if not exists template_options jsonb not null default '{}'::jsonb,
  add column if not exists language_code text not null default 'EN',
  add column if not exists created_by uuid,
  add column if not exists created_by_name text not null default 'Staff',
  add column if not exists created_by_email text,
  add column if not exists sent_at timestamptz,
  add column if not exists idempotency_key uuid default gen_random_uuid(),
  add column if not exists sent_by uuid,
  add column if not exists sent_by_name text not null default 'Staff',
  add column if not exists sent_by_email text;

alter table public.crm_customer_messages
  alter column idempotency_key set default gen_random_uuid(),
  alter column sent_by_name set default 'Staff';

update public.crm_customer_messages
set idempotency_key = coalesce(idempotency_key, id),
    created_by = coalesce(created_by, sent_by),
    created_by_name = coalesce(nullif(btrim(created_by_name), ''), nullif(btrim(sent_by_name), ''), 'Staff'),
    created_by_email = coalesce(created_by_email, sent_by_email),
    sent_at = case when status in ('ACCEPTED', 'SENT') then coalesce(sent_at, updated_at, created_at) else sent_at end
where idempotency_key is null
   or created_by is null
   or created_by_name is null
   or created_by_name = 'Staff'
   or (created_by_email is null and sent_by_email is not null)
   or (status in ('ACCEPTED', 'SENT') and sent_at is null);

alter table public.crm_customer_messages
  alter column idempotency_key set not null,
  alter column created_by_name set not null,
  alter column sent_by_name set not null;

create unique index if not exists crm_customer_messages_idempotency_key_key
  on public.crm_customer_messages (idempotency_key);

alter table public.crm_customer_messages
  drop constraint if exists crm_customer_messages_subject_check,
  add constraint crm_customer_messages_subject_check
    check (char_length(btrim(subject)) between 1 and 200),
  drop constraint if exists crm_customer_messages_status_check,
  add constraint crm_customer_messages_status_check
    check (status in ('PENDING', 'SENT', 'FAILED', 'ACCEPTED', 'UNKNOWN')),
  drop constraint if exists crm_customer_messages_template_key_check,
  add constraint crm_customer_messages_template_key_check
    check (template_key in ('CUSTOM', 'THANK_YOU_PAYMENT', 'UNPAID_INVOICE', 'BOXES_READY')),
  drop constraint if exists crm_customer_messages_template_options_check,
  add constraint crm_customer_messages_template_options_check
    check (jsonb_typeof(template_options) = 'object'),
  drop constraint if exists crm_customer_messages_language_code_check,
  add constraint crm_customer_messages_language_code_check
    check (language_code in ('EN', 'ES')),
  drop constraint if exists crm_customer_messages_recipient_email_check,
  add constraint crm_customer_messages_recipient_email_check
    check (char_length(btrim(recipient_email)) between 3 and 254) not valid;

create or replace function public.guard_crm_customer_message_mutation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'UPDATE'
     and old.customer_id is not null
     and new.customer_id is null
     and (to_jsonb(new) - 'customer_id') = (to_jsonb(old) - 'customer_id') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if current_setting('caribex.crm_write', true) is distinct from 'rpc' then
      raise exception using errcode = '42501', message = 'CRM messages may only be written by an approved CRM RPC';
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE'
     and current_setting('caribex.crm_write', true) = 'rpc'
     and old.status = 'PENDING'
     and new.status in ('SENT', 'FAILED', 'ACCEPTED', 'UNKNOWN')
     and (to_jsonb(new) - 'status' - 'provider_message_id' - 'provider_error' - 'sent_at' - 'updated_at')
       = (to_jsonb(old) - 'status' - 'provider_message_id' - 'provider_error' - 'sent_at' - 'updated_at') then
    return new;
  end if;
  raise exception using errcode = '42501', message = 'CRM message history is append-only';
end;
$$;

create trigger crm_customer_messages_guard
before insert or update or delete on public.crm_customer_messages
for each row execute function public.guard_crm_customer_message_mutation();

create or replace function public.crm_start_customer_message(
  p_message_id uuid,
  p_actor_id uuid,
  p_actor_name text,
  p_actor_email text,
  p_customer_id uuid,
  p_subject text,
  p_body text,
  p_template_key text,
  p_template_options jsonb,
  p_language_code text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_customer public.numero_cliente%rowtype;
  v_message public.crm_customer_messages%rowtype;
  v_actor_name text;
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
  if p_message_id is null or p_customer_id is null then
    raise exception using errcode = '22023', message = 'INVALID_CRM_MESSAGE';
  end if;
  if p_subject is null or char_length(btrim(p_subject)) not between 1 and 200 or p_subject ~ E'[\\r\\n]' then
    raise exception using errcode = '22023', message = 'INVALID_CRM_MESSAGE_SUBJECT';
  end if;
  if p_body is null or char_length(btrim(p_body)) not between 1 and 10000 then
    raise exception using errcode = '22023', message = 'INVALID_CRM_MESSAGE_BODY';
  end if;
  if p_template_key is null or p_template_key not in ('CUSTOM', 'THANK_YOU_PAYMENT', 'UNPAID_INVOICE', 'BOXES_READY') then
    raise exception using errcode = '22023', message = 'INVALID_CRM_MESSAGE_TEMPLATE';
  end if;
  if p_language_code is null or p_language_code not in ('EN', 'ES') then
    raise exception using errcode = '22023', message = 'INVALID_CRM_MESSAGE_LANGUAGE';
  end if;
  if p_template_options is null or jsonb_typeof(p_template_options) is distinct from 'object'
     or (p_template_options - array['include_unpaid_invoices', 'include_pickup_boxes']) <> '{}'::jsonb
     or (p_template_options ? 'include_unpaid_invoices' and jsonb_typeof(p_template_options->'include_unpaid_invoices') is distinct from 'boolean')
     or (p_template_options ? 'include_pickup_boxes' and jsonb_typeof(p_template_options->'include_pickup_boxes') is distinct from 'boolean') then
    raise exception using errcode = '22023', message = 'INVALID_CRM_MESSAGE_TEMPLATE_OPTIONS';
  end if;

  select * into v_customer
  from public.numero_cliente
  where id = p_customer_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'CUSTOMER_NOT_FOUND';
  end if;
  if v_customer.email is null or char_length(btrim(v_customer.email)) not between 3 and 254
     or v_customer.email !~* '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$' then
    raise exception using errcode = '22023', message = 'CUSTOMER_EMAIL_REQUIRED';
  end if;

  v_actor_name := coalesce(nullif(btrim(p_actor_name), ''), 'Staff');
  perform set_config('caribex.crm_write', 'rpc', true);
  insert into public.crm_customer_messages (
    id, customer_id, customer_name_snapshot, customer_account_number,
    recipient_email, subject, body, template_key, template_options, language_code, status,
    idempotency_key, sent_by, sent_by_name, sent_by_email,
    created_by, created_by_name, created_by_email
  ) values (
    p_message_id, v_customer.id, v_customer.nombre, v_customer.numero_cliente,
    btrim(v_customer.email), btrim(p_subject), btrim(p_body), p_template_key, p_template_options, p_language_code, 'PENDING',
    p_message_id, p_actor_id, v_actor_name, p_actor_email,
    p_actor_id, v_actor_name, p_actor_email
  ) on conflict (id) do nothing;

  select * into v_message
  from public.crm_customer_messages
  where id = p_message_id
  for update;

  if v_message.id is null
     or v_message.idempotency_key is distinct from p_message_id
     or v_message.customer_id is distinct from p_customer_id
     or coalesce(v_message.created_by, v_message.sent_by) is distinct from p_actor_id
     or v_message.subject is distinct from btrim(p_subject)
     or v_message.body is distinct from btrim(p_body)
     or v_message.template_key is distinct from p_template_key
     or v_message.template_options is distinct from p_template_options
     or v_message.language_code is distinct from p_language_code then
    raise exception using errcode = '22023', message = 'CRM_MESSAGE_ID_REUSED';
  end if;

  return to_jsonb(v_message);
end;
$$;

create or replace function public.crm_finish_customer_message(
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
  v_note_body text;
  v_was_updated boolean := false;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;
  if p_status not in ('SENT', 'FAILED') then
    raise exception using errcode = '22023', message = 'INVALID_CRM_MESSAGE_STATUS';
  end if;
  if p_provider_message_id is not null and char_length(p_provider_message_id) > 300 then
    raise exception using errcode = '22023', message = 'INVALID_CRM_PROVIDER_MESSAGE_ID';
  end if;
  if p_provider_error is not null and char_length(p_provider_error) > 1000 then
    raise exception using errcode = '22023', message = 'INVALID_CRM_PROVIDER_ERROR';
  end if;

  perform set_config('caribex.crm_write', 'rpc', true);
  update public.crm_customer_messages
  set status = p_status,
      provider_message_id = p_provider_message_id,
      provider_error = p_provider_error,
      sent_at = case when p_status = 'SENT' then now() else null end,
      updated_at = now()
  where id = p_message_id and status = 'PENDING'
  returning * into v_message;

  v_was_updated := found;
  if not found then
    select * into v_message
    from public.crm_customer_messages
    where id = p_message_id;
    if not found then
      raise exception using errcode = 'P0002', message = 'CRM_MESSAGE_NOT_FOUND';
    end if;
    if v_message.status is distinct from p_status
       or v_message.provider_message_id is distinct from p_provider_message_id then
      raise exception using errcode = '22023', message = 'CRM_MESSAGE_ALREADY_FINALIZED';
    end if;
  end if;

  if v_was_updated and p_status = 'SENT' and v_message.customer_id is not null then
    v_note_body := format(
      'Email accepted by Resend to %s. Subject: %s. Full message and provider status are in CRM Email history.',
      v_message.recipient_email,
      v_message.subject
    );
    insert into public.crm_customer_notes (
      customer_id, customer_name_snapshot, customer_account_number, body,
      created_by, created_by_name, created_by_email
    ) values (
      v_message.customer_id, v_message.customer_name_snapshot, v_message.customer_account_number, v_note_body,
      coalesce(v_message.created_by, v_message.sent_by), v_message.created_by_name, v_message.created_by_email
    );
  end if;

  return to_jsonb(v_message);
end;
$$;

revoke all on function public.guard_crm_customer_message_mutation() from public, anon, authenticated, service_role;
revoke all on function public.guard_crm_customer_messages_no_truncate() from public, anon, authenticated, service_role;
revoke all on function public.crm_start_customer_message(uuid, uuid, text, text, uuid, text, text, text, jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.crm_finish_customer_message(uuid, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.crm_start_customer_message(uuid, uuid, text, text, uuid, text, text, text, jsonb, text) to service_role;
grant execute on function public.crm_finish_customer_message(uuid, text, text, text) to service_role;

commit;
