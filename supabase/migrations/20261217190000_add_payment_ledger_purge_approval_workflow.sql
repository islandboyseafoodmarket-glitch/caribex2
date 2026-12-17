create table if not exists public.payment_ledger_purge_requests (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null,
  reason text not null check (length(btrim(reason)) >= 10),
  requested_scope jsonb not null default '{"mode":"payment_delete_review_only"}'::jsonb,
  backup_reference text,
  status text not null default 'requested' check (status in ('requested', 'approved', 'rejected', 'cancelled', 'executed')),
  created_at timestamptz not null default now(),
  approved_at timestamptz,
  rejected_at timestamptz,
  executed_at timestamptz,
  rejection_reason text
);

create table if not exists public.payment_ledger_purge_approvals (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.payment_ledger_purge_requests(id) on delete restrict,
  approval_type text not null check (approval_type in ('business_owner', 'finance_owner', 'technical_owner')),
  approver_id uuid not null,
  decision text not null check (decision in ('approved', 'rejected')),
  comment text,
  created_at timestamptz not null default now(),
  unique (request_id, approval_type)
);

create index if not exists payment_ledger_purge_approvals_request_idx
  on public.payment_ledger_purge_approvals (request_id);

create index if not exists payment_ledger_purge_requests_status_idx
  on public.payment_ledger_purge_requests (status, created_at desc);

alter table public.payment_ledger_purge_requests enable row level security;
alter table public.payment_ledger_purge_approvals enable row level security;

drop policy if exists payment_ledger_purge_requests_admin_select on public.payment_ledger_purge_requests;
create policy payment_ledger_purge_requests_admin_select
on public.payment_ledger_purge_requests
for select to authenticated
using (exists (select 1 from public.administradores a where a.id = (select auth.uid())));

drop policy if exists payment_ledger_purge_requests_admin_insert on public.payment_ledger_purge_requests;
create policy payment_ledger_purge_requests_admin_insert
on public.payment_ledger_purge_requests
for insert to authenticated
with check (
  requested_by = (select auth.uid())
  and exists (select 1 from public.administradores a where a.id = (select auth.uid()))
);

drop policy if exists payment_ledger_purge_requests_admin_update on public.payment_ledger_purge_requests;
create policy payment_ledger_purge_requests_admin_update
on public.payment_ledger_purge_requests
for update to authenticated
using (exists (select 1 from public.administradores a where a.id = (select auth.uid())))
with check (exists (select 1 from public.administradores a where a.id = (select auth.uid())));

drop policy if exists payment_ledger_purge_approvals_admin_select on public.payment_ledger_purge_approvals;
create policy payment_ledger_purge_approvals_admin_select
on public.payment_ledger_purge_approvals
for select to authenticated
using (exists (select 1 from public.administradores a where a.id = (select auth.uid())));

drop policy if exists payment_ledger_purge_approvals_admin_insert on public.payment_ledger_purge_approvals;
create policy payment_ledger_purge_approvals_admin_insert
on public.payment_ledger_purge_approvals
for insert to authenticated
with check (exists (select 1 from public.administradores a where a.id = (select auth.uid())));

comment on table public.payment_ledger_purge_requests is
  'Review-only requests for exceptional payment-ledger deletion; no automatic deletion executor is provided.';
comment on table public.payment_ledger_purge_approvals is
  'Separate business, finance, and technical approvals for payment-ledger purge requests.';
