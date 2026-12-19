begin;

-- Parent validation harness: run only after the migration is applied, then
-- inspect the assertions and always roll back this entire synthetic exercise.
select set_config('request.jwt.claims', '{"role":"service_role"}', true) limit 1;
select set_config('request.jwt.claim.role', 'service_role', true) limit 1;
set local role service_role;

-- Deterministic HMAC-shaped opaque keys; none contain a customer identifier.
do $$
declare
  v_allowed boolean;
  v_retry integer;
  v_count integer;
  v_email_key text := 'workplace:v1:password_reset:email:' || repeat('a', 64);
  v_ip_key text := 'workplace:v1:password_reset:ip:' || repeat('b', 64);
  v_change_key text := 'workplace:v1:password_change:user:' || repeat('c', 64);
  v_support_user_key text := 'workplace:v1:support:user:' || repeat('d', 64);
  v_support_ip_key text := 'workplace:v1:support:ip:' || repeat('e', 64);
  v_result record;
begin
  -- First reset request consumes one email and one IP budget.
  select allowed, retry_after_seconds into v_result
  from public.consume_workplace_rate_limits(jsonb_build_array(
    jsonb_build_object('key', v_email_key, 'limit', 3, 'windowMs', 900000),
    jsonb_build_object('key', v_ip_key, 'limit', 50, 'windowMs', 900000)
  )) limit 1;
  assert v_result.allowed and v_result.retry_after_seconds = 0, 'reset pair should be allowed';

  -- Two more reset requests fill email to three. The fourth is denied and
  -- must not increment either counter; retry-after is bounded and integral.
  for i in 1..2 loop
    select allowed, retry_after_seconds into v_result
    from public.consume_workplace_rate_limits(jsonb_build_array(
      jsonb_build_object('key', v_email_key, 'limit', 3, 'windowMs', 900000),
      jsonb_build_object('key', v_ip_key, 'limit', 50, 'windowMs', 900000)
    )) limit 1;
    assert v_result.allowed, 'reset email budget should allow first three';
  end loop;
  select allowed, retry_after_seconds into v_result
  from public.consume_workplace_rate_limits(jsonb_build_array(
    jsonb_build_object('key', v_email_key, 'limit', 3, 'windowMs', 900000),
    jsonb_build_object('key', v_ip_key, 'limit', 50, 'windowMs', 900000)
  )) limit 1;
  assert not v_result.allowed and v_result.retry_after_seconds between 1 and 900, 'reset email budget should deny with bounded retry';

  select request_count into v_count from public.workplace_rate_limit_buckets where bucket_key = v_email_key limit 1;
  assert v_count = 3, 'email counter must not increment on denial';
  select request_count into v_count from public.workplace_rate_limit_buckets where bucket_key = v_ip_key limit 1;
  assert v_count = 3, 'IP counter must not increment after email denial';

  -- Exercise exact one-gate policy budgets and denial behavior.
  for i in 1..5 loop
    select allowed, retry_after_seconds into v_result
    from public.consume_workplace_rate_limits(jsonb_build_array(
      jsonb_build_object('key', v_change_key, 'limit', 5, 'windowMs', 900000)
    )) limit 1;
    assert v_result.allowed, 'password-change user budget should allow first five';
  end loop;
  select allowed, retry_after_seconds into v_result
  from public.consume_workplace_rate_limits(jsonb_build_array(
    jsonb_build_object('key', v_change_key, 'limit', 5, 'windowMs', 900000)
  )) limit 1;
  assert not v_result.allowed and v_result.retry_after_seconds between 1 and 900, 'password-change budget should deny sixth request';

  for i in 1..5 loop
    select allowed, retry_after_seconds into v_result
    from public.consume_workplace_rate_limits(jsonb_build_array(
      jsonb_build_object('key', v_support_user_key, 'limit', 5, 'windowMs', 900000)
    )) limit 1;
    assert v_result.allowed, 'support user budget should allow first five';
  end loop;
  select allowed, retry_after_seconds into v_result
  from public.consume_workplace_rate_limits(jsonb_build_array(
    jsonb_build_object('key', v_support_user_key, 'limit', 5, 'windowMs', 900000)
  )) limit 1;
  assert not v_result.allowed, 'support user budget should deny sixth request';

  for i in 1..10 loop
    select allowed, retry_after_seconds into v_result
    from public.consume_workplace_rate_limits(jsonb_build_array(
      jsonb_build_object('key', v_support_ip_key, 'limit', 10, 'windowMs', 900000)
    )) limit 1;
    assert v_result.allowed, 'support IP budget should allow first ten';
  end loop;
  select allowed, retry_after_seconds into v_result
  from public.consume_workplace_rate_limits(jsonb_build_array(
    jsonb_build_object('key', v_support_ip_key, 'limit', 10, 'windowMs', 900000)
  )) limit 1;
  assert not v_result.allowed and v_result.retry_after_seconds between 1 and 900, 'support IP budget should deny eleventh request';

  -- Exact shape, policy, and cardinality rejection should be transactional.
  begin
    perform public.consume_workplace_rate_limits(jsonb_build_array(
      jsonb_build_object('key', v_change_key, 'limit', 5, 'windowMs', 900000, 'extra', 'reject')
    )) limit 1;
    raise exception 'extra JSON property was accepted';
  exception when sqlstate '22023' then null;
  end;

  begin
    perform public.consume_workplace_rate_limits(jsonb_build_array(
      jsonb_build_object('key', v_email_key, 'limit', 3, 'windowMs', 900000)
    )) limit 1;
    raise exception 'partial password-reset pair was accepted';
  exception when sqlstate '22023' then null;
  end;

  begin
    perform public.consume_workplace_rate_limits(jsonb_build_array(
      jsonb_build_object('key', v_support_user_key, 'limit', 5, 'windowMs', 900000),
      jsonb_build_object('key', v_support_ip_key, 'limit', 10, 'windowMs', 900000)
    )) limit 1;
    raise exception 'support user-plus-IP pair was accepted';
  exception when sqlstate '22023' then null;
  end;
end;
$$;

rollback;
