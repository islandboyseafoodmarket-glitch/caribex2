begin;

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

  perform set_config('caribex.crm_write', 'rpc', true);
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
