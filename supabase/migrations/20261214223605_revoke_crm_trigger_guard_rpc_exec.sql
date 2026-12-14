begin;

-- These SECURITY DEFINER functions are trigger-only guards, not API RPCs.
-- Triggers can continue to invoke them, while direct calls through PostgREST
-- are denied to public client roles.
revoke all on function public.guard_crm_append_only() from public, anon, authenticated;
revoke all on function public.guard_crm_followup_mutation() from public, anon, authenticated;
revoke all on function public.guard_crm_customer_message_mutation() from public, anon, authenticated;

commit;
