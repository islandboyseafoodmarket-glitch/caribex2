begin;

create table public.workplace_rate_limit_buckets (
  bucket_key text primary key,
  request_count integer not null default 0 check (request_count >= 0),
  reset_at timestamptz not null
);

create index workplace_rate_limit_buckets_reset_at_idx
  on public.workplace_rate_limit_buckets (reset_at);

alter table public.workplace_rate_limit_buckets enable row level security;
revoke all on table public.workplace_rate_limit_buckets from public, anon, authenticated;
grant all on table public.workplace_rate_limit_buckets to service_role;

create or replace function public.consume_workplace_rate_limits(p_limits jsonb)
returns table (allowed boolean, retry_after_seconds integer)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := statement_timestamp();
  v_item jsonb;
  v_gate record;
  v_key text;
  v_policy text;
  v_dimension text;
  v_gate_limit integer;
  v_window_ms integer;
  v_count integer;
  v_reset_at timestamptz;
  v_retry integer;
  v_limit_count integer;
  v_index integer;
  v_keys text[] := array[]::text[];
  v_dimensions text[] := array[]::text[];
  v_limits integer[] := array[]::integer[];
  v_password_reset_count integer := 0;
  v_password_reset_email_count integer := 0;
  v_password_reset_ip_count integer := 0;
  v_password_change_count integer := 0;
  v_support_count integer := 0;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED';
  end if;

  -- The RPC accepts only one gate or a two-gate request, with each object
  -- containing exactly key, limit, and windowMs.
  if p_limits is null or jsonb_typeof(p_limits) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'INVALID_WORKPLACE_RATE_LIMIT_REQUEST';
  end if;
  v_limit_count := jsonb_array_length(p_limits);
  if v_limit_count not in (1, 2) then
    raise exception using errcode = '22023', message = 'INVALID_WORKPLACE_RATE_LIMIT_REQUEST';
  end if;

  for v_item in select value from jsonb_array_elements(p_limits) loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or (select count(*) from jsonb_object_keys(v_item)) <> 3
       or not (v_item ? 'key')
       or not (v_item ? 'limit')
       or not (v_item ? 'windowMs')
       or jsonb_typeof(v_item->'key') is distinct from 'string'
       or jsonb_typeof(v_item->'limit') is distinct from 'number'
       or jsonb_typeof(v_item->'windowMs') is distinct from 'number'
       or (v_item->>'limit') !~ '^[0-9]{1,9}$'
       or (v_item->>'windowMs') <> '900000' then
      raise exception using errcode = '22023', message = 'INVALID_WORKPLACE_RATE_LIMIT_REQUEST';
    end if;

    v_key := v_item->>'key';
    v_gate_limit := (v_item->>'limit')::integer;
    v_window_ms := (v_item->>'windowMs')::integer;
    if v_key !~ '^workplace:v1:(password_reset|password_change|support):(user|email|ip):[a-f0-9]{64}$'
       or v_window_ms <> 900000 then
      raise exception using errcode = '22023', message = 'INVALID_WORKPLACE_RATE_LIMIT_REQUEST';
    end if;
    if array_position(v_keys, v_key) is not null then
      raise exception using errcode = '22023', message = 'INVALID_WORKPLACE_RATE_LIMIT_REQUEST';
    end if;

    v_policy := split_part(v_key, ':', 3);
    v_dimension := split_part(v_key, ':', 4);
    if (v_policy = 'password_change' and v_dimension = 'user' and v_gate_limit = 5)
       or (v_policy = 'support' and v_dimension = 'user' and v_gate_limit = 5)
       or (v_policy = 'support' and v_dimension = 'ip' and v_gate_limit = 10)
       or (v_policy = 'password_reset' and v_dimension = 'email' and v_gate_limit = 3)
       or (v_policy = 'password_reset' and v_dimension = 'ip' and v_gate_limit = 50) then
      null;
    else
      raise exception using errcode = '22023', message = 'INVALID_WORKPLACE_RATE_LIMIT_REQUEST';
    end if;

    v_keys := array_append(v_keys, v_key);
    v_dimensions := array_append(v_dimensions, v_dimension);
    v_limits := array_append(v_limits, v_gate_limit);

    if v_policy = 'password_reset' then
      v_password_reset_count := v_password_reset_count + 1;
      if v_dimension = 'email' then
        v_password_reset_email_count := v_password_reset_email_count + 1;
      elsif v_dimension = 'ip' then
        v_password_reset_ip_count := v_password_reset_ip_count + 1;
      end if;
    elsif v_policy = 'password_change' then
      v_password_change_count := v_password_change_count + 1;
    elsif v_policy = 'support' then
      v_support_count := v_support_count + 1;
    end if;
  end loop;

  -- Password reset is always the exact email-plus-IP pair. Support may use
  -- exactly one user gate or exactly one IP gate; password change is one user
  -- gate. No policy may be mixed with another policy in one call.
  if v_password_reset_count > 0 then
    if v_limit_count <> 2
       or v_password_reset_count <> 2
       or v_password_reset_email_count <> 1
       or v_password_reset_ip_count <> 1 then
      raise exception using errcode = '22023', message = 'INVALID_WORKPLACE_RATE_LIMIT_REQUEST';
    end if;
  elsif v_password_change_count > 0 then
    if v_limit_count <> 1 or v_password_change_count <> 1 then
      raise exception using errcode = '22023', message = 'INVALID_WORKPLACE_RATE_LIMIT_REQUEST';
    end if;
  elsif v_support_count > 0 then
    if v_limit_count <> 1 or v_support_count <> 1 then
      raise exception using errcode = '22023', message = 'INVALID_WORKPLACE_RATE_LIMIT_REQUEST';
    end if;
  else
    raise exception using errcode = '22023', message = 'INVALID_WORKPLACE_RATE_LIMIT_REQUEST';
  end if;

  -- First acquire every IP lock in key order. A blocked IP returns before an
  -- email (or user) bucket can be created, preventing row minting on denial.
  for v_gate in
    select v_keys[subscripts.i] as gate_key,
           v_dimensions[subscripts.i] as gate_dimension,
           v_limits[subscripts.i] as gate_limit
    from generate_subscripts(v_keys, 1) as subscripts(i)
    where v_dimensions[subscripts.i] = 'ip'
    order by v_keys[subscripts.i]
  loop
    insert into public.workplace_rate_limit_buckets (bucket_key, request_count, reset_at)
    values (v_gate.gate_key, 0, v_now + (v_window_ms * interval '1 millisecond'))
    on conflict (bucket_key) do nothing;

    select request_count, reset_at
      into v_count, v_reset_at
    from public.workplace_rate_limit_buckets
    where bucket_key = v_gate.gate_key
    for update;

    if v_reset_at <= v_now then
      update public.workplace_rate_limit_buckets
      set request_count = 0,
          reset_at = v_now + (v_window_ms * interval '1 millisecond')
      where bucket_key = v_gate.gate_key;
      v_count := 0;
      v_reset_at := v_now + (v_window_ms * interval '1 millisecond');
    end if;

    if v_count >= v_gate.gate_limit then
      v_retry := greatest(1, least(900, ceil(extract(epoch from (v_reset_at - v_now)))::integer));
      return query select false, v_retry;
      return;
    end if;
  end loop;

  -- Acquire all remaining locks in the same total order (email before user,
  -- then bucket key). IP locks from the first pass remain held to transaction
  -- end. Different IPs sharing one email therefore serialize without cycles.
  for v_gate in
    select v_keys[subscripts.i] as gate_key,
           v_dimensions[subscripts.i] as gate_dimension,
           v_limits[subscripts.i] as gate_limit
    from generate_subscripts(v_keys, 1) as subscripts(i)
    where v_dimensions[subscripts.i] <> 'ip'
    order by case v_dimensions[subscripts.i]
               when 'email' then 0
               else 1
             end,
             v_keys[subscripts.i]
  loop
    insert into public.workplace_rate_limit_buckets (bucket_key, request_count, reset_at)
    values (v_gate.gate_key, 0, v_now + (v_window_ms * interval '1 millisecond'))
    on conflict (bucket_key) do nothing;

    select request_count, reset_at
      into v_count, v_reset_at
    from public.workplace_rate_limit_buckets
    where bucket_key = v_gate.gate_key
    for update;

    if v_reset_at <= v_now then
      update public.workplace_rate_limit_buckets
      set request_count = 0,
          reset_at = v_now + (v_window_ms * interval '1 millisecond')
      where bucket_key = v_gate.gate_key;
      v_count := 0;
      v_reset_at := v_now + (v_window_ms * interval '1 millisecond');
    end if;

    if v_count >= v_gate.gate_limit then
      v_retry := greatest(1, least(900, ceil(extract(epoch from (v_reset_at - v_now)))::integer));
      return query select false, v_retry;
      return;
    end if;
  end loop;

  -- No budget is incremented until every gate has been checked and locked.
  for v_index in 1..array_length(v_keys, 1) loop
    update public.workplace_rate_limit_buckets
    set request_count = request_count + 1
    where bucket_key = v_keys[v_index];
  end loop;

  -- Cleanup happens only after all current locks and increments are complete;
  -- SKIP LOCKED then guarantees cleanup cannot wait on another current gate.
  with expired as (
    select bucket_key
    from public.workplace_rate_limit_buckets
    where reset_at < v_now - interval '24 hours'
    order by bucket_key
    limit 100
    for update skip locked
  )
  delete from public.workplace_rate_limit_buckets as buckets
  using expired
  where buckets.bucket_key = expired.bucket_key;

  return query select true, 0;
end;
$$;

revoke execute on function public.consume_workplace_rate_limits(jsonb) from public, anon, authenticated;
grant execute on function public.consume_workplace_rate_limits(jsonb) to service_role;

commit;
