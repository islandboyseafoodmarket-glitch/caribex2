begin;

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

  return to_jsonb(v_message);
end;
$$;

revoke all on function public.crm_finish_customer_message(uuid, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.crm_finish_customer_message(uuid, text, text, text) to service_role;

commit;
