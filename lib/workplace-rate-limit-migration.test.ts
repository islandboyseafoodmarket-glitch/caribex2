import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const migrationPath = new URL("../supabase/migrations/20261218183500_add_workplace_rate_limits.sql", import.meta.url);
const sql = readFileSync(migrationPath, "utf8");
const validationPath = new URL("../supabase/tests/workplace-rate-limit.sql", import.meta.url);

function publicReferences(source: string): string[] {
  const references: string[] = [];
  const pattern = /\bpublic\.([a-z_][a-z0-9_]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) references.push(match[1].toLowerCase());
  return references;
}

test("creates only the new bucket table with private storage privileges", () => {
  assert.match(sql, /begin;[\s\S]*create table public\.workplace_rate_limit_buckets/);
  assert.match(sql, /bucket_key text primary key/);
  assert.match(sql, /request_count integer not null default 0 check \(request_count >= 0\)/);
  assert.match(sql, /reset_at timestamptz not null/);
  assert.match(sql, /create index workplace_rate_limit_buckets_reset_at_idx[\s\S]*on public\.workplace_rate_limit_buckets \(reset_at\)/);
  assert.match(sql, /alter table public\.workplace_rate_limit_buckets enable row level security/);
  assert.match(sql, /revoke all on table public\.workplace_rate_limit_buckets from public, anon, authenticated/);
  assert.match(sql, /grant all on table public\.workplace_rate_limit_buckets to service_role/);
  assert.doesNotMatch(sql, /create policy/i);

  const allowed = new Set(["workplace_rate_limit_buckets", "consume_workplace_rate_limits"]);
  for (const reference of publicReferences(sql)) {
    assert.ok(allowed.has(reference), `unexpected public object reference: ${reference}`);
  }
});

test("requires service_role for the fixed-search-path SECURITY DEFINER RPC", () => {
  assert.match(sql, /create or replace function public\.consume_workplace_rate_limits\(p_limits jsonb\)/);
  assert.match(sql, /returns table \(allowed boolean, retry_after_seconds integer\)/);
  assert.match(sql, /language plpgsql\s+security definer\s+set search_path = pg_catalog, public/);
  assert.match(sql, /if auth\.role\(\) is distinct from 'service_role' then/);
  assert.match(sql, /raise exception using errcode = '42501', message = 'SERVICE_ROLE_REQUIRED'/);
  assert.match(sql, /revoke execute on function public\.consume_workplace_rate_limits\(jsonb\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.consume_workplace_rate_limits\(jsonb\) to service_role/);
});

test("validates exactly one or two exact-shape JSON objects and opaque HMAC keys", () => {
  assert.match(sql, /jsonb_typeof\(p_limits\) is distinct from 'array'/);
  assert.match(sql, /v_limit_count := jsonb_array_length\(p_limits\)/);
  assert.match(sql, /if v_limit_count not in \(1, 2\) then/);
  assert.match(sql, /jsonb_typeof\(v_item\) is distinct from 'object'/);
  assert.match(sql, /jsonb_object_keys\(v_item\)/);
  assert.match(sql, /not \(v_item \? 'key'\)/);
  assert.match(sql, /not \(v_item \? 'limit'\)/);
  assert.match(sql, /not \(v_item \? 'windowMs'\)/);
  assert.match(sql, /jsonb_typeof\(v_item->'key'\) is distinct from 'string'/);
  assert.match(sql, /jsonb_typeof\(v_item->'limit'\) is distinct from 'number'/);
  assert.match(sql, /jsonb_typeof\(v_item->'windowMs'\) is distinct from 'number'/);
  assert.match(sql, /\^\[0-9\]\{1,9\}\$/);
  assert.match(sql, /\(v_item->>'windowMs'\) <> '900000'/);
  assert.match(sql, /workplace:v1:\(password_reset\|password_change\|support\):\(user\|email\|ip\):\[a-f0-9\]\{64\}/);
  assert.match(sql, /array_position\(v_keys, v_key\) is not null/);
});

test("enforces the complete fixed policy matrix and reset pairing", () => {
  assert.match(sql, /v_policy = 'password_change' and v_dimension = 'user' and v_gate_limit = 5/);
  assert.match(sql, /v_policy = 'support' and v_dimension = 'user' and v_gate_limit = 5/);
  assert.match(sql, /v_policy = 'support' and v_dimension = 'ip' and v_gate_limit = 10/);
  assert.match(sql, /v_policy = 'password_reset' and v_dimension = 'email' and v_gate_limit = 3/);
  assert.match(sql, /v_policy = 'password_reset' and v_dimension = 'ip' and v_gate_limit = 50/);
  assert.match(sql, /v_window_ms <> 900000/);
  assert.match(sql, /v_password_reset_count <> 2/);
  assert.match(sql, /v_password_reset_email_count <> 1/);
  assert.match(sql, /v_password_reset_ip_count <> 1/);
  assert.match(sql, /v_limit_count <> 1 or v_support_count <> 1/);
  assert.doesNotMatch(sql, /v_support_user_count|v_support_ip_count/);
});

test("bounds cleanup, freezes one server timestamp, and changes only new-table counters", () => {
  assert.match(sql, /v_now timestamptz := statement_timestamp\(\)/);
  assert.match(sql, /reset_at < v_now - interval '24 hours'/);
  assert.match(sql, /limit 100\s+for update skip locked/);
  assert.match(sql, /delete from public\.workplace_rate_limit_buckets/);
  assert.match(sql, /on conflict \(bucket_key\) do nothing/);
  assert.match(sql, /set request_count = 0/);
  assert.match(sql, /set request_count = request_count \+ 1/);
  assert.match(sql, /greatest\(1, least\(900, ceil\(extract\(epoch from/);
  assert.match(sql, /return query select true, 0/);

  const dml = /\b(?:insert\s+into|update|delete\s+from|select[\s\S]{0,120}?from)\s+public\.([a-z_][a-z0-9_]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = dml.exec(sql)) !== null) {
    assert.equal(match[1].toLowerCase(), "workplace_rate_limit_buckets", `DML touched ${match[1]}`);
  }
});

test("locks IP gates before later gates in a full deterministic order", () => {
  const ipPass = sql.indexOf("where v_dimensions[subscripts.i] = 'ip'");
  const laterPass = sql.indexOf("where v_dimensions[subscripts.i] <> 'ip'");
  assert.ok(ipPass >= 0 && laterPass > ipPass, "IP pass must precede the non-IP pass");
  assert.match(sql, /where v_dimensions\[subscripts\.i\] = 'ip'[\s\S]*order by v_keys\[subscripts\.i\]/);
  assert.match(sql, /order by case v_dimensions\[subscripts\.i\][\s\S]*when 'email' then 0[\s\S]*else 1[\s\S]*v_keys\[subscripts\.i\]/);
  assert.match(sql, /if v_count >= v_gate\.gate_limit then[\s\S]*return query select false, v_retry;[\s\S]*return;/);
  assert.match(sql, /No budget is incremented until every gate has been checked and locked/);
  assert.match(sql, /set request_count = request_count \+ 1[\s\S]*Cleanup happens only after all current locks and increments are complete/);
  assert.match(sql, /array_position\(v_keys, v_key\) is not null/);
});

test("ships the requested rollback-only synthetic SQL validation script", () => {
  assert.equal(existsSync(validationPath), true);
  const validation = readFileSync(validationPath, "utf8");
  assert.match(validation, /^begin;/);
  assert.match(validation, /rollback;\s*$/);
  assert.doesNotMatch(validation, /^commit;/m);
  assert.match(validation, /workplace:v1:password_reset:email:/);
  assert.match(validation, /repeat\('[a-f-e]'\, 64\)/);
  assert.match(validation, /request_count/);
});
