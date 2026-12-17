begin;

alter table public.ferry_manifest_entries
  add column if not exists returned_from_ferry_at timestamptz,
  add column if not exists returned_from_ferry_by uuid references auth.users(id) on delete set null,
  add column if not exists returned_from_ferry_reason text;

alter table public.ferry_manifest_entries
  drop constraint if exists ferry_manifest_entries_return_reason_check;

alter table public.ferry_manifest_entries
  add constraint ferry_manifest_entries_return_reason_check
  check (returned_from_ferry_at is null or length(trim(coalesce(returned_from_ferry_reason, ''))) >= 3);

create index if not exists ferry_manifest_entries_returned_idx
  on public.ferry_manifest_entries (returned_from_ferry_at);

comment on column public.ferry_manifest_entries.returned_from_ferry_at is
  'When an authorized operator reversed the active ferry dispatch marker.';
comment on column public.ferry_manifest_entries.returned_from_ferry_by is
  'Authenticated operator who returned the shipment from ferry dispatch.';
comment on column public.ferry_manifest_entries.returned_from_ferry_reason is
  'Required human-readable reason for returning a shipment from ferry dispatch.';

commit;
