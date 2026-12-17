create table if not exists public.payment_ledger_deletion_audit (
  id uuid primary key default gen_random_uuid(),
  purge_request_id uuid not null references public.payment_ledger_purge_requests(id) on delete restrict,
  payment_entry_id uuid not null,
  invoice_id uuid not null,
  entry_type text not null check (entry_type in ('PAYMENT', 'REVERSAL')),
  amount numeric(14,2) not null,
  original_payment_id uuid,
  record_fingerprint text not null,
  reason text not null,
  deleted_by uuid not null,
  deleted_at timestamptz not null default now()
);

create unique index if not exists payment_ledger_deletion_audit_entry_idx
  on public.payment_ledger_deletion_audit (purge_request_id, payment_entry_id);

alter table public.payment_ledger_deletion_audit enable row level security;

drop policy if exists payment_ledger_deletion_audit_admin_select on public.payment_ledger_deletion_audit;
create policy payment_ledger_deletion_audit_admin_select
on public.payment_ledger_deletion_audit
for select to authenticated
using (exists (select 1 from public.administradores a where a.id = (select auth.uid())));

create or replace function public.prevent_payment_ledger_audit_mutation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  raise exception using errcode = '42501', message = 'Payment ledger deletion audit is append-only';
end;
$$;

drop trigger if exists payment_ledger_deletion_audit_immutable on public.payment_ledger_deletion_audit;
create trigger payment_ledger_deletion_audit_immutable
before update or delete or truncate on public.payment_ledger_deletion_audit
for each statement execute function public.prevent_payment_ledger_audit_mutation();

create or replace function public.prevent_direct_invoice_payment_entry_mutation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op in ('UPDATE', 'TRUNCATE') then
    raise exception using errcode = '42501', message = 'Payment ledger entries are immutable and cannot be updated or truncated';
  end if;

  if tg_op = 'DELETE' then
    if current_setting('caribex.payment_ledger_write', true) is distinct from 'admin_purge' then
      raise exception using errcode = '42501', message = 'Payment ledger entries may only be deleted by the approved admin purge RPC';
    end if;
    return old;
  end if;

  if current_setting('caribex.payment_ledger_write', true) is distinct from 'rpc' then
    raise exception using errcode = '42501', message = 'Payment ledger entries are immutable and may only be written by approved payment RPCs';
  end if;

  return new;
end;
$$;

drop trigger if exists invoice_payment_entries_immutable_trigger on public.invoice_payment_entries;
create trigger invoice_payment_entries_immutable_trigger
before insert or update or delete on public.invoice_payment_entries
for each row execute function public.prevent_direct_invoice_payment_entry_mutation();

drop trigger if exists invoice_payment_entries_immutable_truncate_trigger on public.invoice_payment_entries;
create trigger invoice_payment_entries_immutable_truncate_trigger
before truncate on public.invoice_payment_entries
for each statement execute function public.prevent_direct_invoice_payment_entry_mutation();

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
  v_request_scope jsonb;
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
  if (select count(*) from public.payment_ledger_purge_approvals a where a.request_id = p_request_id and a.decision = 'approved') <> 3 then
    raise exception using errcode = 'P0001', message = 'THREE_APPROVALS_REQUIRED';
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
  set status = 'executed', executed_at = now(), approved_at = coalesce(approved_at, now())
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
