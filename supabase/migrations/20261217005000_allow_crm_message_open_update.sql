begin;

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
     and current_setting('caribex.crm_write', true) = 'open'
     and old.opened_at is null
     and new.opened_at is not null
     and (to_jsonb(new) - 'opened_at' - 'updated_at')
       = (to_jsonb(old) - 'opened_at' - 'updated_at') then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and current_setting('caribex.crm_write', true) = 'rpc'
     and old.status = 'PENDING'
     and new.status in ('SENT', 'FAILED')
     and (to_jsonb(new) - 'status' - 'provider_message_id' - 'provider_error' - 'sent_at' - 'updated_at')
       = (to_jsonb(old) - 'status' - 'provider_message_id' - 'provider_error' - 'sent_at' - 'updated_at') then
    return new;
  end if;
  raise exception using errcode = '42501', message = 'CRM message history is append-only';
end;
$$;

create or replace function public.crm_record_customer_message_open(
  p_open_token_hash text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;
  if p_open_token_hash is null or p_open_token_hash !~ '^[a-f0-9]{64}$' then
    return;
  end if;

  perform set_config('caribex.crm_write', 'open', true);
  update public.crm_customer_messages
  set opened_at = coalesce(opened_at, now()),
      updated_at = now()
  where open_token_hash = p_open_token_hash
    and opened_at is null;
end;
$$;

revoke all on function public.crm_record_customer_message_open(text) from public, anon, authenticated, service_role;
grant execute on function public.crm_record_customer_message_open(text) to service_role;

commit;
