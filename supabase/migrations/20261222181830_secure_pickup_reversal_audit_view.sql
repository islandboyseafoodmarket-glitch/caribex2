begin;

-- This view joins auth.users and includes staff email addresses. It must not
-- be readable through anonymous or signed-in client API credentials.
revoke all privileges on table public.pickup_reversal_audit_view
  from public, anon, authenticated;

-- Do not bypass the underlying tables' permissions and row-level security.
alter view public.pickup_reversal_audit_view
  set (security_invoker = true);

-- Preserve access for trusted server-side code only.
grant select on table public.pickup_reversal_audit_view to service_role;

-- Abort atomically if inherited privileges still permit client-side reads.
do $$
begin
  if has_table_privilege('anon', 'public.pickup_reversal_audit_view', 'SELECT')
    or has_any_column_privilege('anon', 'public.pickup_reversal_audit_view', 'SELECT')
    or has_table_privilege('authenticated', 'public.pickup_reversal_audit_view', 'SELECT')
    or has_any_column_privilege('authenticated', 'public.pickup_reversal_audit_view', 'SELECT') then
    raise exception 'Pickup reversal audit view must not be readable by client roles';
  end if;
end;
$$;

commit;
