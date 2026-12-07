alter table public.scanner_active_sessions
  add column if not exists device_label text,
  add column if not exists device_platform text,
  add column if not exists app_version text,
  add column if not exists user_agent text,
  add column if not exists last_seen_at timestamptz,
  add column if not exists revoked_at timestamptz;

update public.scanner_active_sessions
set last_seen_at = coalesce(last_seen_at, updated_at)
where last_seen_at is null;

create index if not exists scanner_active_sessions_last_seen_idx
  on public.scanner_active_sessions (last_seen_at desc);

create index if not exists scanner_active_sessions_revoked_idx
  on public.scanner_active_sessions (revoked_at)
  where revoked_at is null;

comment on table public.scanner_active_sessions is 'Server-only active scanner sessions with redacted device metadata for Admin monitoring and revocation.';
comment on column public.scanner_active_sessions.device_label is 'Operator-provided or generated device label; never a secret.';
comment on column public.scanner_active_sessions.last_seen_at is 'Last authenticated scanner request observed by the server.';
comment on column public.scanner_active_sessions.revoked_at is 'When an administrator revoked this session; raw session tokens are never stored.';
