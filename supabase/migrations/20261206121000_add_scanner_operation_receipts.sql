create table if not exists public.scanner_operation_receipts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  operation_id uuid not null,
  action text not null,
  request_hash text not null,
  response jsonb not null,
  created_at timestamptz not null default now(),
  unique (user_id, operation_id)
);

alter table public.scanner_operation_receipts enable row level security;
revoke all on public.scanner_operation_receipts from anon, authenticated;
create index if not exists scanner_operation_receipts_created_at_idx
  on public.scanner_operation_receipts (created_at desc);
comment on table public.scanner_operation_receipts is 'Server-side idempotency receipts for scanner mutations; never expose raw request secrets.';
