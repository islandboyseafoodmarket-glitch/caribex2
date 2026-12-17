alter table public.payment_ledger_purge_approvals
drop constraint if exists payment_ledger_purge_approvals_approval_type_check;

alter table public.payment_ledger_purge_approvals
add constraint payment_ledger_purge_approvals_approval_type_check
check (approval_type = 'admin');

drop policy if exists payment_ledger_purge_approvals_admin_insert on public.payment_ledger_purge_approvals;
revoke insert, update, delete on public.payment_ledger_purge_approvals from authenticated, anon;

create or replace function public.approve_payment_ledger_purge_admin(
  p_request_id uuid,
  p_approver uuid,
  p_comment text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_request public.payment_ledger_purge_requests%rowtype;
  v_approval_id uuid;
begin
  if p_approver is null or not exists (select 1 from public.administradores where id = p_approver) then
    raise exception using errcode = '42501', message = 'ADMIN_APPROVER_REQUIRED';
  end if;
  if p_request_id is null then
    raise exception using errcode = '22023', message = 'PURGE_REQUEST_REQUIRED';
  end if;
  if p_comment is null or length(btrim(p_comment)) < 10 then
    raise exception using errcode = '22023', message = 'APPROVAL_COMMENT_REQUIRED';
  end if;

  select * into v_request
  from public.payment_ledger_purge_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'PURGE_REQUEST_NOT_FOUND';
  end if;
  if v_request.status <> 'requested' then
    raise exception using errcode = 'P0001', message = 'PURGE_REQUEST_NOT_REQUESTED';
  end if;
  if v_request.requested_scope->>'target' <> 'all_ledger_rows' then
    raise exception using errcode = 'P0001', message = 'PURGE_SCOPE_NOT_APPROVED';
  end if;
  if v_request.backup_reference is null or length(btrim(v_request.backup_reference)) = 0 then
    raise exception using errcode = 'P0001', message = 'BACKUP_REFERENCE_REQUIRED';
  end if;

  insert into public.payment_ledger_purge_approvals (
    request_id, approval_type, approver_id, decision, comment
  ) values (
    p_request_id, 'admin', p_approver, 'approved', btrim(p_comment)
  ) returning id into v_approval_id;

  update public.payment_ledger_purge_requests
  set status = 'approved', approved_at = now()
  where id = p_request_id;

  return jsonb_build_object(
    'request_id', p_request_id,
    'approval_id', v_approval_id,
    'approved_by', p_approver,
    'approved_at', now()
  );
end;
$$;

revoke all on function public.approve_payment_ledger_purge_admin(uuid, uuid, text) from public, anon;
grant execute on function public.approve_payment_ledger_purge_admin(uuid, uuid, text) to authenticated, service_role;

create or replace function public.purge_invoice_payment_ledger_admin(
  p_request_id uuid,
  p_reason text,
  p_actor uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_request public.payment_ledger_purge_requests%rowtype;
  v_count integer;
begin
  if p_actor is null or not exists (select 1 from public.administradores where id = p_actor) then
    raise exception using errcode = '42501', message = 'ADMIN_ACTOR_REQUIRED';
  end if;
  if p_request_id is null then
    raise exception using errcode = '22023', message = 'PURGE_REQUEST_REQUIRED';
  end if;
  if p_reason is null or length(btrim(p_reason)) < 10 then
    raise exception using errcode = '22023', message = 'PURGE_REASON_REQUIRED';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));

  select * into v_request
  from public.payment_ledger_purge_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'PURGE_REQUEST_NOT_FOUND';
  end if;
  if v_request.status <> 'approved' then
    raise exception using errcode = 'P0001', message = 'PURGE_REQUEST_NOT_APPROVED';
  end if;
  if v_request.requested_scope->>'target' <> 'all_ledger_rows' then
    raise exception using errcode = 'P0001', message = 'PURGE_SCOPE_NOT_APPROVED';
  end if;
  if v_request.backup_reference is null or length(btrim(v_request.backup_reference)) = 0 then
    raise exception using errcode = 'P0001', message = 'BACKUP_REFERENCE_REQUIRED';
  end if;
  if (select count(*) from public.payment_ledger_purge_approvals a where a.request_id = p_request_id and a.approval_type = 'admin' and a.decision = 'approved') <> 1 then
    raise exception using errcode = 'P0001', message = 'ADMIN_APPROVAL_REQUIRED';
  end if;

  select count(*) into v_count from public.invoice_payment_entries;

  insert into public.payment_ledger_deletion_audit (
    purge_request_id, payment_entry_id, invoice_id, entry_type, amount,
    original_payment_id, record_fingerprint, reason, deleted_by
  )
  select
    p_request_id, e.id, e.invoice_id, e.entry_type, e.amount,
    e.original_payment_id,
    md5(concat_ws(chr(31), e.id::text, e.invoice_id::text, e.entry_type, e.amount::text, coalesce(e.original_payment_id::text, ''))),
    btrim(p_reason), p_actor
  from public.invoice_payment_entries e;

  perform set_config('caribex.payment_ledger_write', 'admin_purge', true);
  delete from public.invoice_payment_entries where entry_type = 'REVERSAL';
  delete from public.invoice_payment_entries where entry_type = 'PAYMENT';

  update public.payment_ledger_purge_requests
  set status = 'executed', executed_at = now()
  where id = p_request_id;

  return jsonb_build_object(
    'purge_request_id', p_request_id,
    'deleted_entry_count', v_count,
    'executed_by', p_actor,
    'executed_at', now()
  );
end;
$$;

revoke all on function public.purge_invoice_payment_ledger_admin(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.purge_invoice_payment_ledger_admin(uuid, text, uuid) to service_role;
