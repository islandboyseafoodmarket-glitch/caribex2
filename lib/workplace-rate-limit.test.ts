import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
const ACCOUNT_SOURCE = new URL("../app/api/scanner-account/route.ts", import.meta.url).pathname;
const SUPPORT_SOURCE = new URL("../app/api/scanner-support/route.ts", import.meta.url).pathname;
const HELPER_SOURCE = new URL("./workplace-rate-limit.ts", import.meta.url).pathname;
const SCANNER_API_SOURCE = new URL("./scanner-api.ts", import.meta.url).pathname;
const LOGGER_SOURCE = new URL("./secure-logger.ts", import.meta.url).pathname;
const SECRET = "fixture-service-role-secret-with-more-than-32-bytes";
const FIXTURE_SUPABASE_URL = "https://fixture-project.invalid";
const ORIGINAL_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  VERCEL: process.env.VERCEL,
};
process.env.NEXT_PUBLIC_SUPABASE_URL = FIXTURE_SUPABASE_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY = SECRET;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fixture-anon-key";
process.env.NEXT_PUBLIC_SITE_URL = "https://fixture-site.invalid";
process.env.VERCEL = "1";

test.after(() => {
  for (const [name, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

type Limit = Readonly<{ key: string; limit: number; windowMs: number }>;
type Decision = Readonly<{ allowed: boolean; retryAfterSeconds: number }>;
type User = { id: string; email: string | null; user_metadata?: Record<string, unknown> };
type UserRecord = { user: User; password: string };
type RouteKind = "account" | "support";

type FixtureState = {
  rpc: AtomicRpcStore;
  users: Map<string, UserRecord>;
  admins: Set<string>;
  staff: Set<string>;
  sessions: Map<string, string>;
  writes: unknown[];
  resetCalls: Array<{ email: string; options: unknown }>;
  verifyCalls: Array<{ email: string; password: string }>;
  updateCalls: Array<{ id: string; password: string }>;
  signOutCalls: Array<{ token: string; scope: string }>;
  authCalls: string[];
  createClientCalls: number;
  currentPasswordError: boolean;
  resetError: unknown;
  insertError: unknown;
  insertThrows: unknown;
  authError: unknown;
  adminSignOutError: unknown;
  updateError: unknown;
};

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function makeState(overrides: Partial<FixtureState> = {}): FixtureState {
  const state: FixtureState = {
    rpc: new AtomicRpcStore(),
    users: new Map(),
    admins: new Set(),
    staff: new Set(["staff-1"]),
    sessions: new Map([["staff-1", sha256("session-staff-1")]]),
    writes: [],
    resetCalls: [],
    verifyCalls: [],
    updateCalls: [],
    signOutCalls: [],
    authCalls: [],
    createClientCalls: 0,
    currentPasswordError: false,
    resetError: null,
    insertError: null,
    insertThrows: null,
    authError: null,
    adminSignOutError: null,
    updateError: null,
    ...overrides,
  };
  if (!state.users.has("staff-1")) {
    state.users.set("staff-1", { user: { id: "staff-1", email: "staff@example.invalid" }, password: "old-password" });
  }
  return state;
}

class AtomicRpcStore {
  readonly rows = new Map<string, { count: number; resetAt: number }>();
  readonly calls: Limit[][] = [];
  outage: unknown = null;
  resultOverride: unknown = undefined;
  now = () => Date.now();
  private lock: Promise<void> = Promise.resolve();

  private async withMutex<T>(work: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prior = this.lock;
    this.lock = new Promise<void>((resolve) => { release = resolve; });
    await prior;
    try { return await work(); } finally { release(); }
  }

  async consume(limits: readonly Limit[]): Promise<Decision> {
    return this.withMutex(async () => {
      this.calls.push([...limits]);
      if (this.outage) throw this.outage;
      if (this.resultOverride !== undefined) return this.resultOverride as Decision;
      const now = this.now();
      let retry = 0;
      for (const limit of limits) {
        const row = this.rows.get(limit.key);
        if (!row || row.resetAt <= now) continue;
        if (row.count >= limit.limit) retry = Math.max(retry, Math.max(1, Math.ceil((row.resetAt - now) / 1000)));
      }
      if (retry) return { allowed: false, retryAfterSeconds: retry };
      for (const limit of limits) {
        const prior = this.rows.get(limit.key);
        if (!prior || prior.resetAt <= now) this.rows.set(limit.key, { count: 1, resetAt: now + limit.windowMs });
        else prior.count += 1;
      }
      return { allowed: true, retryAfterSeconds: 0 };
    });
  }

  client() {
    return {
      rpc: (name: string, args: { p_limits: readonly Limit[] }) => {
        assert.equal(name, "consume_workplace_rate_limits");
        return {
          abortSignal: async (_signal: AbortSignal) => {
            const decision = await this.consume(args.p_limits);
            return { data: [{ allowed: decision.allowed, retry_after_seconds: decision.retryAfterSeconds }], error: null };
          },
        };
      },
    };
  }
}

function makeDatabase(state: FixtureState) {
  const rowFor = (table: string, filters: Record<string, unknown>) => {
    const id = String(filters.id ?? filters.user_id ?? "");
    if (table === "administradores" && state.admins.has(id)) return { id, rol: "admin" };
    if (table === "personal" && state.staff.has(id)) return { id, rol: "staff", nombre: "Fixture Staff", nombre_personal: null };
    if (table === "scanner_active_sessions" && state.sessions.get(id)) return { user_id: id, session_hash: state.sessions.get(id) };
    return null;
  };
  return {
    rpc: state.rpc.client().rpc,
    auth: {
      getUser: async (token: string) => {
        state.authCalls.push(token);
        if (state.authError) throw state.authError;
        const record = state.users.get(token);
        return record ? { data: { user: record.user }, error: null } : { data: { user: null }, error: { message: "invalid token" } };
      },
      admin: {
        signOut: async (token: string, scope: string) => {
          state.signOutCalls.push({ token, scope });
          if (state.adminSignOutError) return { error: state.adminSignOutError };
          return { error: null };
        },
        updateUserById: async (id: string, values: { password: string }) => {
          state.updateCalls.push({ id, password: values.password });
          if (state.updateError) return { error: state.updateError };
          return { error: null };
        },
      },
      resetPasswordForEmail: async (email: string, options: unknown) => {
        state.resetCalls.push({ email, options });
        return { error: state.resetError };
      },
      signInWithPassword: async (input: { email: string; password: string }) => {
        state.verifyCalls.push(input);
        if (state.currentPasswordError) return { error: { message: "invalid login" } };
        const record = Array.from(state.users.values()).find((candidate) => candidate.user.email === input.email);
        return record && record.password === input.password ? { error: null } : { error: { message: "invalid login" } };
      },
    },
    from(table: string) {
      const filters: Record<string, unknown> = {};
      let inserted: unknown;
      const query: Record<string, any> = {
        select: (_fields?: string) => query,
        eq: (column: string, value: unknown) => { filters[column] = value; return query; },
        maybeSingle: async () => ({ data: rowFor(table, filters), error: null }),
        insert: (value: unknown) => {
          if (state.insertThrows) throw state.insertThrows;
          inserted = value;
          state.writes.push(value);
          return query;
        },
        single: async () => ({ data: state.insertError ? null : { id: `support-log-${state.writes.length}` }, error: state.insertError }),
      };
      void inserted;
      return query;
    },
  };
}

function compile(sourcePath: string): string {
  return ts.transpileModule(readFileSync(sourcePath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

function loadModule(sourcePath: string, dependencies: Record<string, unknown>): any {
  const module = { exports: {} as Record<string, unknown> };
  const compiled = compile(sourcePath);
  new Function("module", "exports", "require", compiled)(module, module.exports, (name: string) => {
    if (Object.prototype.hasOwnProperty.call(dependencies, name)) return dependencies[name];
    if (name.startsWith("node:") || ["crypto", "net"].includes(name)) return require(name);
    throw new Error(`Unexpected fixture dependency: ${name}`);
  });
  return module.exports;
}

function loadFixture(state: FixtureState) {
  const db = makeDatabase(state);
  const supabasePackage = {
    createClient: () => { state.createClientCalls += 1; return db; },
  };
  const scannerApi = loadModule(SCANNER_API_SOURCE, { "@supabase/supabase-js": supabasePackage });
  const logger = loadModule(LOGGER_SOURCE, {});
  const helper = loadModule(HELPER_SOURCE, {
    "./scanner-api": scannerApi,
    "./secure-logger": logger,
  });
  const account = loadModule(ACCOUNT_SOURCE, {
    "../../../lib/scanner-api": scannerApi,
    "../../../lib/workplace-rate-limit": helper,
    "../../../lib/secure-logger": logger,
  });
  const support = loadModule(SUPPORT_SOURCE, {
    "../../../lib/scanner-api": scannerApi,
    "../../../lib/workplace-rate-limit": helper,
    "../../../lib/secure-logger": logger,
  });
  return { db, scannerApi, helper, account, support };
}

function tokenFor(id: string, email = `${id}@example.invalid`, password = "old-password") {
  return { id, email, password };
}

function addUser(state: FixtureState, record: ReturnType<typeof tokenFor>, role: "staff" | "admin" | "none" = "staff") {
  state.users.set(record.id, { user: { id: record.id, email: record.email }, password: record.password });
  if (role === "staff") state.staff.add(record.id);
  if (role === "admin") state.admins.add(record.id);
  state.sessions.set(record.id, sha256(`session-${record.id}`));
}

function request(body: unknown, headers: Record<string, string> = {}, rawBody?: BodyInit): Request {
  return new Request("https://fixture-site.invalid/api/scanner", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: rawBody ?? JSON.stringify(body),
  });
}

async function responseBody(response: Response): Promise<any> {
  return response.clone().json();
}

function authHeaders(id = "staff-1", token = id, session = `scanner-session-${id}`) {
  return { Authorization: `Bearer ${token}`, "x-scanner-session": session === `scanner-session-${id}` ? `session-${id}` : session };
}

async function runAccount(state: FixtureState, body: unknown, headers: Record<string, string> = {}, rawBody?: BodyInit) {
  return loadFixture(state).account.POST(request(body, headers, rawBody));
}

async function runSupport(state: FixtureState, body: unknown, headers: Record<string, string> = {}, rawBody?: BodyInit) {
  return loadFixture(state).support.POST(request(body, headers, rawBody));
}

function validSupportBody() {
  return { message: "The scanner cannot open the receiving screen.", app_version: "1.2.99", email: "Caller@example.invalid" };
}

function validChangeBody(extra: Record<string, unknown> = {}) {
  return { action: "password_change", current_password: "old-password", new_password: "new-password-123", ...extra };
}

async function captureConsole<T>(work: (records: unknown[]) => Promise<T>): Promise<{ result: T; records: unknown[] }> {
  const records: unknown[] = [];
  const original = console.info;
  console.info = (...args: unknown[]) => { records.push(args); };
  try { return { result: await work(records), records }; }
  finally { console.info = original; }
}

test("exports the reviewed constants and rejects short secrets without creating PII keys", () => {
  const state = makeState();
  const { helper } = loadFixture(state);
  assert.equal(helper.WORKPLACE_RATE_LIMIT_VERSION, "1.0.1");
  assert.equal(helper.WORKPLACE_RATE_WINDOW_MS, 900_000);
  assert.throws(() => helper.workplaceLimits("password_reset", { request: request({}), email: "fixture@example.invalid" }, "short", "203.0.113.10"), /configuration unavailable/);
});

test("trusts only one valid Vercel gateway IP and rejects host/caller forwarding and reject-list forms", () => {
  const state = makeState();
  const { helper } = loadFixture(state);
  const ipRequest = (value: string, extra: Record<string, string> = {}) => request({}, { "x-forwarded-for": value, ...extra });
  assert.equal(helper.trustedWorkplaceIp(ipRequest("203.0.113.10"), { VERCEL: "1" }), "203.0.113.10");
  assert.equal(helper.trustedWorkplaceIp(ipRequest("203.0.113.10, 10.0.0.1"), { VERCEL: "1" }), null);
  assert.equal(helper.trustedWorkplaceIp(ipRequest("attacker.invalid"), { VERCEL: "1" }), null);
  assert.equal(helper.trustedWorkplaceIp(ipRequest("203.0.113.10"), { VERCEL: "0" }), null);
  assert.equal(helper.trustedWorkplaceIp(request({}, { Host: "203.0.113.10" }), { VERCEL: "1" }), null);
  assert.equal(helper.trustedWorkplaceIp(ipRequest("203.0.113.10", { Host: "203.0.113.10" }), { VERCEL: "1" }), "203.0.113.10");
  assert.equal(helper.trustedWorkplaceIp(ipRequest("203.0.113.10", { "x-real-ip": "198.51.100.1" }), { VERCEL: "1" }), "203.0.113.10");
  assert.equal(helper.trustedWorkplaceIp(ipRequest("::ffff:192.0.2.1"), { VERCEL: "1" }), "::ffff:c000:201");
  assert.equal(helper.trustedWorkplaceIp(ipRequest("2001:0DB8:0:0:0:0:0:1"), { VERCEL: "1" }), "2001:db8::1");
  assert.equal(helper.trustedWorkplaceIp(ipRequest("2001:db8::1"), { VERCEL: "1" }), "2001:db8::1");
});

test("canonicalizes email and equivalent IPv6 spellings into HMAC-only action keys", () => {
  const state = makeState();
  const { helper } = loadFixture(state);
  const a = helper.workplaceLimits("password_reset", { request: request({}), email: " Caller@Example.Invalid " }, SECRET, "2001:db8::1");
  const b = helper.workplaceLimits("password_reset", { request: request({}), email: "caller@example.invalid" }, SECRET, "2001:0db8:0:0:0:0:0:1");
  assert.equal(a[0].key, b[0].key);
  assert.equal(a[1].key, b[1].key);
  for (const limit of a) {
    assert.match(limit.key, /^workplace:v1:password_reset:(email|ip):[a-f0-9]{64}$/);
    assert.ok(!limit.key.includes("caller@example.invalid"));
    assert.ok(!limit.key.includes("Example"));
  }
  assert.ok(!JSON.stringify(a).includes("raw-token"));
});

test("separates reset, password-change, and support action budgets", async () => {
  const state = makeState();
  const { helper } = loadFixture(state);
  const requestFor = (ip: string) => request({}, { "x-forwarded-for": ip });
  for (let i = 0; i < 3; i += 1) assert.equal((await helper.enforceWorkplaceRateLimit("password_reset", { request: requestFor("203.0.113.20"), email: "same@example.invalid" }, { store: helper.createSupabaseWorkplaceRateStore(state.rpc.client()), secret: SECRET, environment: { VERCEL: "1" } })), null);
  assert.equal((await helper.enforceWorkplaceRateLimit("password_reset", { request: requestFor("203.0.113.20"), email: "same@example.invalid" }, { store: helper.createSupabaseWorkplaceRateStore(state.rpc.client()), secret: SECRET, environment: { VERCEL: "1" } }))?.status, 429);
  assert.equal(await helper.enforceWorkplaceRateLimit("password_change", { request: requestFor("203.0.113.20"), userId: "same-user" }, { store: helper.createSupabaseWorkplaceRateStore(state.rpc.client()), secret: SECRET, environment: { VERCEL: "1" } }), null);
  assert.equal(await helper.enforceWorkplaceRateLimit("support", { request: requestFor("203.0.113.20"), userId: "same-user" }, { store: helper.createSupabaseWorkplaceRateStore(state.rpc.client()), secret: SECRET, environment: { VERCEL: "1" } }), null);
});

test("different verified accounts each receive five password-change attempts on one IP", async () => {
  const state = makeState();
  addUser(state, tokenFor("staff-2"));
  for (const id of ["staff-1", "staff-2"]) {
    for (let i = 0; i < 5; i += 1) {
      const response = await runAccount(state, validChangeBody(), authHeaders(id, id, `session-${id}`));
      assert.equal(response.status, 200);
    }
    const denied = await runAccount(state, validChangeBody(), authHeaders(id, id, `session-${id}`));
    assert.equal(denied.status, 429);
  }
  assert.equal(state.rpc.rows.size, 2);
});

test("rotating bearer and scanner-session tokens still shares the verified user-id quota", async () => {
  const state = makeState();
  const { helper } = loadFixture(state);
  for (let i = 0; i < 5; i += 1) {
    assert.equal(await helper.enforceWorkplaceRateLimit("password_change", { request: request({}, { Authorization: `Bearer token-${i}` }), userId: "stable-user" }, { secret: SECRET, environment: { VERCEL: "1" }, store: helper.createSupabaseWorkplaceRateStore(state.rpc.client()) }), null);
  }
  const denied = await helper.enforceWorkplaceRateLimit("password_change", { request: request({}, { Authorization: "Bearer token-rotated" }), userId: "stable-user" }, { secret: SECRET, environment: { VERCEL: "1" }, store: helper.createSupabaseWorkplaceRateStore(state.rpc.client()) });
  assert.equal(denied?.status, 429);
});

test("forged body identity is ignored and full staff/session authentication precedes limiter counters", async () => {
  const state = makeState();
  const forged = await runAccount(state, validChangeBody({ userId: "admin", email: "admin@example.invalid" }), authHeaders("staff-1"));
  assert.equal(forged.status, 200);
  assert.equal(state.rpc.calls[0][0].key.includes("admin"), false);
  const before = state.rpc.calls.length;
  state.staff.delete("staff-1");
  const noRole = await runAccount(state, validChangeBody(), authHeaders("staff-1"));
  assert.equal(noRole.status, 403);
  assert.equal(state.rpc.calls.length, before);
  state.staff.add("staff-1");
  state.sessions.delete("staff-1");
  const noSession = await runAccount(state, validChangeBody(), { Authorization: "Bearer staff-1", "x-scanner-session": "old-session" });
  assert.equal(noSession.status, 401);
  assert.equal(state.rpc.calls.length, before);
});

test("wrong current password returns 401 after limiting but never updates the account", async () => {
  const state = makeState({ currentPasswordError: true });
  const response = await runAccount(state, validChangeBody(), authHeaders("staff-1"));
  assert.equal(response.status, 401);
  assert.deepEqual(state.updateCalls, []);
  assert.equal(state.rpc.calls.length, 1);
});

test("reset and change are unavailable on limiter outage, while sign-out bypasses the store and remains auth-gated", async () => {
  const state = makeState();
  state.rpc.outage = new Error("RAW_RATE_STORE_SECRET");
  const reset = await runAccount(state, { action: "password_reset", email: "staff@example.invalid" }, { "x-forwarded-for": "203.0.113.11" });
  assert.equal(reset.status, 503);
  const change = await runAccount(state, validChangeBody(), authHeaders("staff-1"));
  assert.equal(change.status, 503);
  const logout = await runAccount(state, { action: "sign_out" }, authHeaders("staff-1"));
  assert.equal(logout.status, 200);
  assert.equal(state.signOutCalls.length, 1);
  assert.ok(!JSON.stringify(await responseBody(reset)).includes("RAW_RATE_STORE_SECRET"));
});

test("five verified support reports are independent per user even when IP is shared", async () => {
  const state = makeState();
  addUser(state, tokenFor("staff-2"));
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await runSupport(state, validSupportBody(), authHeaders("staff-1"))).status, 200);
  }
  assert.equal((await runSupport(state, validSupportBody(), authHeaders("staff-1"))).status, 429);
  assert.equal((await runSupport(state, validSupportBody(), authHeaders("staff-2"))).status, 200);
  assert.equal(state.writes.length, 6);
});

test("invalid anonymous support bodies never resolve auth or consume a staff/IP counter", async () => {
  const state = makeState();
  const invalids = [
    ["{not-json", {}],
    [JSON.stringify({ message: "", app_version: "1.2.3" }), {}],
    [JSON.stringify({ message: "valid", app_version: "1.2.3", email: "bad" }), {}],
  ] as const;
  for (const [raw, headers] of invalids) assert.equal((await runSupport(state, {}, headers, raw)).status, 400);
  assert.equal(state.authCalls.length, 0);
  assert.equal(state.rpc.calls.length, 0);
  for (let i = 0; i < 5; i += 1) assert.equal((await runSupport(state, validSupportBody(), { "x-forwarded-for": "203.0.113.12" })).status, 200);
  assert.equal((await runSupport(state, validSupportBody(), { "x-forwarded-for": "203.0.113.12" })).status, 200);
});

test("support validation and trusted audit fields preserve types and bound user-agent bytes", async () => {
  const state = makeState();
  const userAgent = "ua-" + "x".repeat(700);
  const response = await runSupport(state, validSupportBody(), { ...authHeaders("staff-1"), "x-vercel-forwarded-for": "198.51.100.44", "user-agent": userAgent });
  assert.equal(response.status, 200);
  const write = state.writes[0] as Record<string, any>;
  assert.equal(write.actor_id, "staff-1");
  assert.equal(write.actor_role, "staff");
  assert.equal(write.ip_address, "198.51.100.44");
  assert.equal(write.user_agent, userAgent.slice(0, 500));
  assert.equal(typeof (write.details as any).authenticated_actor, "boolean");
  assert.equal((write.details as any).submitted_email, "caller@example.invalid");
});

test("atomic reset gates do not consume the other gate on denial in either direction", async () => {
  const state = makeState();
  const { helper } = loadFixture(state);
  const ip = "203.0.113.50";
  const use = async (email: string) => helper.enforceWorkplaceRateLimit("password_reset", { request: request({}, { "x-forwarded-for": ip }), email }, { secret: SECRET, environment: { VERCEL: "1" }, store: helper.createSupabaseWorkplaceRateStore(state.rpc.client()) });
  for (let i = 0; i < 3; i += 1) assert.equal(await use("same@example.invalid"), null);
  assert.equal((await use("same@example.invalid"))?.status, 429);
  for (let i = 0; i < 47; i += 1) assert.equal(await use(`other-${i}@example.invalid`), null);
  assert.equal((await use("fresh@example.invalid"))?.status, 429);

  const second = makeState();
  const h2 = loadFixture(second).helper;
  const ip2 = "203.0.113.51";
  const fillIp = async (email: string) => h2.enforceWorkplaceRateLimit("password_reset", { request: request({}, { "x-forwarded-for": ip2 }), email }, { secret: SECRET, environment: { VERCEL: "1" }, store: h2.createSupabaseWorkplaceRateStore(second.rpc.client()) });
  for (let i = 0; i < 50; i += 1) assert.equal(await fillIp(`fill-${i}@example.invalid`), null);
  assert.equal((await fillIp("never-seen@example.invalid"))?.status, 429);
  const otherIp = await h2.enforceWorkplaceRateLimit("password_reset", { request: request({}, { "x-forwarded-for": "203.0.113.52" }), email: "never-seen@example.invalid" }, { secret: SECRET, environment: { VERCEL: "1" }, store: h2.createSupabaseWorkplaceRateStore(second.rpc.client()) });
  assert.equal(otherIp, null);
});

test("invalid RPC payloads and thrown providers fail closed without raw provider secrets", async () => {
  const state = makeState();
  const { helper } = loadFixture(state);
  for (const result of [
    { data: [], error: null },
    { data: [{ allowed: "yes", retry_after_seconds: 0 }], error: null },
    { data: [{ allowed: false, retry_after_seconds: 0 }], error: null },
    { data: [{ allowed: true, retry_after_seconds: 1 }], error: null },
  ]) {
    const client = { rpc: () => ({ abortSignal: async () => result }) };
    assert.equal((await helper.createSupabaseWorkplaceRateStore(client).consume([]).catch(() => null)) === null, true);
    const limited = await helper.enforceWorkplaceRateLimit("password_reset", {
      request: request({}, { "x-forwarded-for": "203.0.113.14" }),
      email: "invalid-rpc@example.invalid",
    }, {
      store: helper.createSupabaseWorkplaceRateStore(client),
      secret: SECRET,
      environment: { VERCEL: "1" },
    });
    assert.equal(limited?.status, 503);
  }
  state.resetError = new Error("RAW_PROVIDER_PASSWORD_SECRET");
  const captured = await captureConsole(async () => runAccount(state, { action: "password_reset", email: "staff@example.invalid" }, { "x-forwarded-for": "203.0.113.13" }));
  assert.equal(captured.result.status, 200);
  assert.ok(!JSON.stringify(await responseBody(captured.result)).includes("RAW_PROVIDER_PASSWORD_SECRET"));
  assert.ok(!JSON.stringify(captured.records).includes("RAW_PROVIDER_PASSWORD_SECRET"));
});

test("store outage and support database failures never return or log raw provider/database text", async () => {
  const state = makeState();
  state.insertThrows = new Error("RAW_DATABASE_PASSWORD_SECRET");
  const captured = await captureConsole(async () => runSupport(state, validSupportBody(), authHeaders("staff-1")));
  assert.equal(captured.result.status, 500);
  assert.deepEqual(await responseBody(captured.result), { error: "Support report could not be saved" });
  assert.ok(!JSON.stringify(captured.records).includes("RAW_DATABASE_PASSWORD_SECRET"));
});

test("unexpected provider errors containing token/access/required text remain generic 500 responses", async () => {
  const state = makeState({ authError: new Error("token secret=RAW_SECRET") });
  const captured = await captureConsole(async () => runAccount(state, validChangeBody(), authHeaders("staff-1")));
  assert.equal(captured.result.status, 500);
  assert.deepEqual(await responseBody(captured.result), { error: "Account action could not be completed" });
  assert.equal(state.rpc.calls.length, 0);
  const serialized = JSON.stringify(captured.records);
  assert.ok(!serialized.includes("RAW_SECRET"));
  assert.ok(!serialized.includes("token secret"));
});

test("readWorkplaceJson enforces 8192 bytes by content length and streamed chunks", async () => {
  const state = makeState();
  const { helper } = loadFixture(state);
  const exact = JSON.stringify("x".repeat(8190));
  const exactRequest = new Request("https://fixture.invalid", { method: "POST", headers: { "content-length": "8192" }, body: exact });
  assert.equal((await helper.readWorkplaceJson(exactRequest)), "x".repeat(8190));
  const overHeader = new Request("https://fixture.invalid", { method: "POST", headers: { "content-length": "8193" }, body: "x" });
  await assert.rejects(() => helper.readWorkplaceJson(overHeader), /Invalid request body/);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{\"x\":\"" + "a".repeat(8180)));
      controller.enqueue(new TextEncoder().encode("aaaaa\"}"));
      controller.close();
    },
  });
  const streamed = new Request("https://fixture.invalid", { method: "POST", body: stream, duplex: "half" } as RequestInit);
  await assert.rejects(() => helper.readWorkplaceJson(streamed), /Invalid request body/);
});

test("twenty concurrent requests across two independently loaded workers allow exactly five from one shared DB", async () => {
  const state = makeState();
  const first = loadFixture(state).helper;
  const second = loadFixture(state).helper;
  const options = { secret: SECRET, environment: { VERCEL: "1" } };
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => {
    const helper = i % 2 ? second : first;
    return helper.enforceWorkplaceRateLimit("password_change", { request: request({}, { "x-forwarded-for": "203.0.113.99" }), userId: "shared-worker-user" }, { ...options, store: helper.createSupabaseWorkplaceRateStore(state.rpc.client()) });
  }));
  assert.equal(results.filter((result: Response | null) => result === null).length, 5);
  assert.equal(results.filter((result: Response | null) => result?.status === 429).length, 15);
});

test("real scanner-api clients remain fixture-only and route calls use no network", async () => {
  const state = makeState();
  const fixture = loadFixture(state);
  const response = await fixture.account.POST(request({ action: "password_reset", email: " Caller@example.invalid " }, { "x-vercel-forwarded-for": "203.0.113.88" }));
  assert.equal(response.status, 200);
  assert.ok(state.createClientCalls > 0);
  assert.deepEqual(state.resetCalls.map(({ email }) => email), ["caller@example.invalid"]);
  assert.equal(state.rpc.calls.length, 1);
});

// Keep this final assertion intentionally narrow: it catches an accidental local Map fallback
// without coupling the test suite to implementation source text.
test("shared RPC calls carry HMAC keys only, never email, IP, bearer, or raw token material", async () => {
  const state = makeState();
  const { helper } = loadFixture(state);
  await helper.enforceWorkplaceRateLimit("password_reset", { request: request({}, { Authorization: "Bearer raw-bearer-token", "x-forwarded-for": "198.51.100.90" }), email: "PII@example.invalid" }, { secret: SECRET, environment: { VERCEL: "1" }, store: helper.createSupabaseWorkplaceRateStore(state.rpc.client()) });
  const serialized = JSON.stringify(state.rpc.calls);
  for (const secret of ["PII@example.invalid", "198.51.100.90", "raw-bearer-token", SECRET]) assert.ok(!serialized.includes(secret));
  assert.match(serialized, /workplace:v1:password_reset:(email|ip):[a-f0-9]{64}/);
});
test("TTL expiry resets the shared window and Retry-After decreases to one second", async () => {
  const state = makeState();
  const { helper } = loadFixture(state);
  let clock = 100_000;
  state.rpc.now = () => clock;
  const options = { secret: SECRET, environment: { VERCEL: "1" }, store: helper.createSupabaseWorkplaceRateStore(state.rpc.client()) };
  const use = () => helper.enforceWorkplaceRateLimit("support", { request: request({}), userId: "ttl-user" }, options);
  for (let i = 0; i < 5; i++) assert.equal(await use(), null);
  assert.equal((await use()).headers.get("Retry-After"), "900");
  clock += 899_000;
  assert.equal((await use()).headers.get("Retry-After"), "1");
  clock += 1000;
  assert.equal(await use(), null);
  assert.equal(Array.from(state.rpc.rows.values())[0].count, 1);
});

test("exhausted reset traffic never blocks authenticated logout or password change", async () => {
  const state = makeState();
  const resetBody = { action: "password_reset", email: "staff@example.invalid" };
  const gateway = { "x-vercel-forwarded-for": "203.0.113.201" };
  for (let i = 0; i < 3; i++) assert.equal((await runAccount(state, resetBody, gateway)).status, 200);
  assert.equal((await runAccount(state, resetBody, gateway)).status, 429);
  const before = state.rpc.calls.length;
  assert.equal((await runAccount(state, { action: "sign_out" }, { ...gateway, ...authHeaders() })).status, 200);
  assert.equal(state.rpc.calls.length, before);
  assert.equal((await runAccount(state, validChangeBody(), { ...gateway, ...authHeaders() })).status, 200);
});

test("equivalent IPv6 gateway spellings share the anonymous support quota across workers", async () => {
  const state = makeState();
  for (let i = 0; i < 10; i++) {
    const ip = i % 2 ? "2001:0DB8:0:0:0:0:0:1" : "2001:db8::1";
    assert.equal((await runSupport(state, validSupportBody(), { "x-vercel-forwarded-for": ip })).status, 200);
  }
  assert.equal((await runSupport(state, validSupportBody(), { "x-vercel-forwarded-for": "2001:db8::1" })).status, 429);
  assert.equal(state.rpc.rows.size, 1);
});
