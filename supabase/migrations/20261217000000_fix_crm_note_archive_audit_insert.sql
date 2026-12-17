begin;

create or replace function public.crm_archive_customer_note(
  p_actor_id uuid,
  p_actor_name text,
  p_actor_email text,
  p_note_id uuid,
  p_archive_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_note public.crm_customer_notes%rowtype;
  v_reason text := nullif(btrim(coalesce(p_archive_reason, '')), '');
  v_actor_name text := coalesce(nullif(btrim(p_actor_name), ''), 'Admin');
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;
  if p_actor_id is null or not exists (
    select 1 from public.administradores where id = p_actor_id
  ) then
    raise exception using errcode = '42501', message = 'ADMIN_ACTOR_REQUIRED';
  end if;
  if p_note_id is null then
    raise exception using errcode = '22023', message = 'INVALID_CRM_NOTE_ID';
  end if;
  if v_reason is not null and char_length(v_reason) > 500 then
    raise exception using errcode = '22023', message = 'INVALID_CRM_NOTE_ARCHIVE_REASON';
  end if;

  select * into v_note
  from public.crm_customer_notes
  where id = p_note_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'CRM_NOTE_NOT_FOUND';
  end if;
  if v_note.archived_at is not null then
    return to_jsonb(v_note);
  end if;

  perform set_config('caribex.crm_write', 'archive', true);
  update public.crm_customer_notes
  set archived_at = now(),
      archived_by = p_actor_id,
      archived_by_name = v_actor_name,
      archived_by_email = p_actor_email,
      archive_reason = v_reason
  where id = p_note_id
  returning * into v_note;

  insert into public.staff_action_logs (
    actor_id, actor_name, actor_email, actor_role, action, entity_type,
    entity_id, customer_name, customer_account_number, success, details
  ) values (
    p_actor_id, v_actor_name, p_actor_email, 'admin', 'crm_customer_note_archived',
    'numero_cliente', v_note.customer_id, v_note.customer_name_snapshot,
    v_note.customer_account_number, true,
    jsonb_build_object(
      'source', 'admin_crm',
      'note_id', v_note.id,
      'archive_reason', v_note.archive_reason
    )
  );

  return to_jsonb(v_note);
end;
$$;

commit;
