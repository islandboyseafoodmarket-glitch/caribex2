begin;

-- The archive exception applies only to CRM notes. The shared append-only guard
-- is also attached to follow-up events, which do not have archived_at columns.
create or replace function public.guard_crm_append_only()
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

  if tg_op = 'UPDATE' and tg_table_name = 'crm_customer_notes' then
    if current_setting('caribex.crm_write', true) = 'archive'
       and (to_jsonb(new) - 'archived_at' - 'archived_by' - 'archived_by_name' - 'archived_by_email' - 'archive_reason')
         = (to_jsonb(old) - 'archived_at' - 'archived_by' - 'archived_by_name' - 'archived_by_email' - 'archive_reason')
       and (to_jsonb(old)->'archived_at') = 'null'::jsonb
       and (to_jsonb(new)->'archived_at') <> 'null'::jsonb
    then
      return new;
    end if;
  end if;

  if tg_op <> 'INSERT' then
    raise exception using errcode = '42501', message = 'CRM history is append-only';
  end if;
  if current_setting('caribex.crm_write', true) is distinct from 'rpc' then
    raise exception using errcode = '42501', message = 'CRM history may only be written by an approved CRM RPC';
  end if;
  return new;
end;
$$;

commit;
