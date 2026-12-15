-- Draft only: review and apply through the normal Supabase migration workflow.
-- This migration does not grant staff direct database access to CRM notes.
-- The API layer checks customer_notes_read before querying with service_role.

begin;

-- Permissions are stored as JSONB on public.personal. Preserve every existing
-- permission and add the new key as false for existing staff accounts.
alter table public.personal
  add column if not exists permissions jsonb not null default '{}'::jsonb;

update public.personal
set permissions = jsonb_set(
  coalesce(permissions, '{}'::jsonb),
  '{customer_notes_read}',
  'false'::jsonb,
  true
)
where not (coalesce(permissions, '{}'::jsonb) ? 'customer_notes_read');

comment on column public.personal.permissions is
  'Task-level permissions granted by an administrator to staff accounts; customer_notes_read controls scanner visibility of private CRM customer notes.';

-- crm_customer_notes is created by the existing CRM history migration. Keep
-- this guard so the draft is safe if environments are initialized in a
-- different migration order.
create table if not exists public.crm_customer_notes (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.numero_cliente(id) on delete set null,
  customer_name_snapshot text not null,
  customer_account_number bigint,
  body text not null check (char_length(btrim(body)) between 1 and 5000),
  created_by uuid,
  created_by_name text not null,
  created_by_email text,
  created_at timestamptz not null default now()
);

create index if not exists crm_customer_notes_customer_created_idx
  on public.crm_customer_notes (customer_id, created_at desc, id desc);

comment on table public.crm_customer_notes is
  'Append-only private CRM customer notes. Never expose through customer-facing or shipment-note fields.';

alter table public.crm_customer_notes enable row level security;

-- Do not allow browser clients or ordinary authenticated users to read or
-- write CRM notes directly. The server route uses service_role only after its
-- own scanner permission check.
revoke all on table public.crm_customer_notes from public, anon, authenticated, service_role;
grant select on table public.crm_customer_notes to service_role;

drop policy if exists crm_customer_notes_service_read on public.crm_customer_notes;
create policy crm_customer_notes_service_read
  on public.crm_customer_notes
  for select
  to service_role
  using (true);

-- No INSERT, UPDATE, or DELETE policies are created here. CRM note writes
-- remain restricted to the existing approved CRM RPC and append-only trigger.

commit;

-- Verification queries to run after applying:
-- select id, permissions->'customer_notes_read' as customer_notes_read
-- from public.personal
-- order by id
-- limit 100;
--
-- select relrowsecurity
-- from pg_class
-- where oid = 'public.crm_customer_notes'::regclass;
--
-- select grantee, privilege_type
-- from information_schema.role_table_grants
-- where table_schema = 'public'
--   and table_name = 'crm_customer_notes'
-- order by grantee, privilege_type;
