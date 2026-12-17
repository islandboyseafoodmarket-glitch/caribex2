begin;

alter table public.crm_customer_messages
  add column if not exists opened_at timestamptz,
  add column if not exists open_token_hash text;

create unique index if not exists crm_customer_messages_open_token_hash_key
  on public.crm_customer_messages (open_token_hash)
  where open_token_hash is not null;

comment on column public.crm_customer_messages.opened_at is
  'First estimated time the CRM email tracking image was requested; email clients may block or prefetch images.';

comment on column public.crm_customer_messages.open_token_hash is
  'SHA-256 hash of the opaque CRM email open token; the raw token is sent only in the email pixel URL.';

create or replace function public.crm_start_customer_message(
  p_message_id uuid,
  p_actor_id uuid,
  p_actor_name text,
  p_actor_email text,
  p_customer_id uuid,
  p_open_token_hash text,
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
  if p_message_id is null or p_customer_id is null or p_open_token_hash is null or char_length(p_open_token_hash) <> 64 then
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
     or v_customer.email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception using errcode = '22023', message = 'CUSTOMER_EMAIL_REQUIRED';
  end if;

  v_actor_name := coalesce(nullif(btrim(p_actor_name), ''), 'Staff');
  perform set_config('caribex.crm_write', 'rpc', true);
  insert into public.crm_customer_messages (
    id, customer_id, customer_name_snapshot, customer_account_number,
    recipient_email, subject, body, template_key, template_options, language_code, status, opened_at, open_token_hash,
    idempotency_key, sent_by, sent_by_name, sent_by_email,
    created_by, created_by_name, created_by_email
  ) values (
    p_message_id, v_customer.id, v_customer.nombre, v_customer.numero_cliente,
    btrim(v_customer.email), btrim(p_subject), btrim(p_body), p_template_key, p_template_options, p_language_code, 'PENDING', null, p_open_token_hash,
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

drop function if exists public.crm_start_customer_message(uuid, uuid, text, text, uuid, text, text, text, jsonb, text);
revoke all on function public.crm_start_customer_message(uuid, uuid, text, text, uuid, text, text, text, text, jsonb, text) from public, anon, authenticated, service_role;
grant execute on function public.crm_start_customer_message(uuid, uuid, text, text, uuid, text, text, text, text, jsonb, text) to service_role;

commit;
