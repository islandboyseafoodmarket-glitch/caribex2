import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import {
  MAX_CUSTOMER_LOGIN_BEARER_TOKEN_LENGTH,
  parseCustomerLoginTelemetryBody,
  sendCustomerLoginTelemetry,
} from "./customer-login-telemetry.ts";
import { createSecureLogger } from "./secure-logger.ts";

const source = readFileSync(new URL("../app/api/customer-login-events/route.ts", import.meta.url), "utf8");
const portalSource = readFileSync(new URL("../app/portal/login/page.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const fixtureUser = { id: "auth-user-1", email: "real@example.invalid" };
const fixtureCustomer = { nombre: "Verified Customer", numero_cliente: 712 };

type RouteOptions = {
  auth?: { id: string; email?: string | null } | null;
  authError?: boolean;
  authThrows?: boolean;
  authGetterThrows?: boolean;
  customer?: { nombre?: string | null; numero_cliente?: number | null } | null;
  customerError?: boolean;
  insertError?: boolean;
  insertThrows?: boolean;
  throwClient?: boolean;
  globalRateLimitDenied?: boolean;
  emailRateLimitDenied?: boolean;
  configurationMissing?: boolean;
  rawBody?: string;
};

type RouteResult = {
  response: Response;
  body: unknown;
  writes: Array<{ table: string; value: unknown }>;
  authCalls: string[];
  customerLookupCalls: Array<{ field: string; value: unknown }>;
  rateLimitCalls: Array<{ key: string; limit: number; windowMs: number }>;
  createClientCalls: number;
  logs: unknown[];
};

async function runRoute(
  options: RouteOptions = {},
  body: unknown = { email: "caller@example.invalid", eventType: "login_failure", reason: "provider_failure" },
  headers: Record<string, string> = {},
): Promise<RouteResult> {
  const writes: Array<{ table: string; value: unknown }> = [];
  const authCalls: string[] = [];
  const customerLookupCalls: Array<{ field: string; value: unknown }> = [];
  const rateLimitCalls: Array<{ key: string; limit: number; windowMs: number }> = [];
  const logs: unknown[] = [];
  let createClientCalls = 0;
  const db = {
    from(table: string) {
      if (options.throwClient) throw new Error("SYNTHETIC_DATABASE_SECRET");
      let selected = false;
      const query = {
        select(_fields: string) {
          selected = true;
          return query;
        },
        eq(field: string, value: unknown) {
          if (table === "numero_cliente" && selected) customerLookupCalls.push({ field, value });
          return query;
        },
        maybeSingle: async () => ({
          data: options.customerError ? null : (options.customer === undefined ? fixtureCustomer : options.customer),
          error: options.customerError ? { message: "SYNTHETIC_DATABASE_SECRET" } : null,
        }),
        insert: async (value: unknown) => {
          writes.push({ table, value });
          if (options.insertThrows) throw new Error("SYNTHETIC_SINK_SECRET");
          return { error: options.insertError ? { message: "SYNTHETIC_DATABASE_SECRET" } : null };
        },
      };
      return query;
    },
    auth: {
      getUser: async (token: string) => {
        authCalls.push(token);
        if (options.authThrows) throw new Error("SYNTHETIC_PROVIDER_SECRET");
        if (options.authGetterThrows) {
          const data: Record<string, unknown> = {};
          Object.defineProperty(data, "user", {
            get() {
              throw new Error("SYNTHETIC_NESTED_PROVIDER_SECRET");
            },
          });
          return { data, error: null };
        }
        return options.authError
          ? { data: { user: null }, error: { message: "SYNTHETIC_PROVIDER_SECRET" } }
          : { data: { user: options.auth === undefined ? fixtureUser : options.auth }, error: null };
      },
    },
  };

  const module = { exports: {} as { POST: (request: Request) => Promise<Response> } };
  const dependencies: Record<string, unknown> = {
    "next/server": { NextResponse: { json: (value: unknown, init?: ResponseInit) => Response.json(value, init) } },
    "@supabase/supabase-js": {
      createClient: () => {
        createClientCalls += 1;
        return db;
      },
    },
    "../../../lib/scanner-api": {
      checkRateLimit: (key: string, limit: number, windowMs: number) => {
        rateLimitCalls.push({ key, limit, windowMs });
        const denied = rateLimitCalls.length === 1
          ? options.globalRateLimitDenied
          : options.emailRateLimitDenied;
        return { allowed: !denied, retryAfterSeconds: denied ? 60 : 0 };
      },
    },
    "../../../lib/secure-logger": { secureLog: (event: unknown, metadata: unknown) => logs.push({ event, metadata }) },
    "../../../lib/customer-login-telemetry": await import("./customer-login-telemetry.ts"),
  };
  new Function("module", "exports", "require", compiled)(module, module.exports, (name: string) => {
    if (!(name in dependencies)) throw new Error(`Unexpected dependency in offline fixture: ${name}`);
    return dependencies[name];
  });

  const oldInfo = console.info;
  const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  console.info = (...args: unknown[]) => logs.push(args);
  if (options.configurationMissing) {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  } else {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture-project.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic-service-key";
  }
  try {
    const response = await module.exports.POST(new Request("https://attacker.invalid/api/customer-login-events", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: options.rawBody ?? JSON.stringify(body),
    }));
    return {
      response,
      body: await response.json(),
      writes,
      authCalls,
      customerLookupCalls,
      rateLimitCalls,
      createClientCalls,
      logs,
    };
  } finally {
    console.info = oldInfo;
    if (oldUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey;
  }
}

function eventWrite(result: RouteResult): Record<string, unknown> {
  assert.equal(result.writes.length, 1);
  return result.writes[0].value as Record<string, unknown>;
}

test("strict parser rejects arbitrary event/reason, success claims, extra secrets, and malformed email", () => {
  assert.equal(parseCustomerLoginTelemetryBody({ email: "a@example.invalid", eventType: "login_success", reason: "provider_failure", success: true }), null);
  assert.equal(parseCustomerLoginTelemetryBody({ email: "a@example.invalid", eventType: "admin_password_export", reason: "provider_failure" }), null);
  assert.equal(parseCustomerLoginTelemetryBody({ email: "a@example.invalid", eventType: "login_failure", reason: "password=secret" }), null);
  assert.equal(parseCustomerLoginTelemetryBody({ email: "a@example.invalid", eventType: "login_failure", reason: "provider_failure", token: "secret" }), null);
  assert.equal(parseCustomerLoginTelemetryBody({ email: "not-an-email", eventType: "login_failure", reason: "provider_failure" }), null);
  assert.deepEqual(parseCustomerLoginTelemetryBody({ email: " A@Example.Invalid ", eventType: "login_failure", reason: "provider_failure" }), {
    email: "a@example.invalid",
    eventType: "login_failure",
    reason: "provider_failure",
  });
});

test("unauthenticated attempts are explicitly unverified, never enriched, and never customer-looked-up", async () => {
  const result = await runRoute({}, { email: "caller@example.invalid", eventType: "login_success", reason: "provider_failure" });
  assert.equal(result.response.status, 200);
  assert.deepEqual(eventWrite(result), {
    email: "caller@example.invalid",
    customer_name: null,
    account_number: null,
    event_type: "login_attempt",
    success: false,
    reason: "unverified_attempt",
    ip_address: null,
    user_agent: null,
  });
  assert.deepEqual(result.authCalls, []);
  assert.deepEqual(result.customerLookupCalls, []);
});

test("provider bearer errors stay unverified and do not expose provider text", async () => {
  const result = await runRoute({ authError: true }, { email: "caller@example.invalid", eventType: "login_failure", reason: "provider_failure" }, { Authorization: "Bearer forged-token" });
  assert.equal(result.response.status, 200);
  assert.deepEqual(eventWrite(result).success, false);
  assert.equal(eventWrite(result).reason, "unverified_attempt");
  assert.equal(eventWrite(result).customer_name, null);
  assert.deepEqual(result.authCalls, ["forged-token"]);
  assert.deepEqual(result.customerLookupCalls, []);
  assert.ok(!JSON.stringify(result).includes("SYNTHETIC_PROVIDER_SECRET"));
});

test("verified login success is matched by exact auth_user_id, not caller email", async () => {
  const result = await runRoute(
    { auth: fixtureUser, customer: fixtureCustomer },
    { email: "attacker@example.invalid", eventType: "login_success", reason: "provider_failure" },
    { Authorization: "Bearer verified-token", "x-forwarded-for": "203.0.113.10", "user-agent": "attacker-agent" },
  );
  assert.equal(result.response.status, 200);
  assert.deepEqual(eventWrite(result), {
    email: "real@example.invalid",
    customer_name: "Verified Customer",
    account_number: 712,
    event_type: "login_success",
    success: true,
    reason: null,
    ip_address: null,
    user_agent: null,
  });
  assert.deepEqual(result.customerLookupCalls, [{ field: "auth_user_id", value: "auth-user-1" }]);
});

test("verified failure and attempt remain non-success with a fixed reason", async () => {
  for (const eventType of ["login_failure", "login_attempt"] as const) {
    const result = await runRoute(
      { auth: fixtureUser, customer: fixtureCustomer },
      { email: "attacker@example.invalid", eventType, reason: "database_failure" },
      { Authorization: "Bearer verified-token" },
    );
    assert.deepEqual(eventWrite(result), {
      email: "real@example.invalid",
      customer_name: "Verified Customer",
      account_number: 712,
      event_type: eventType,
      success: false,
      reason: "unverified_attempt",
      ip_address: null,
      user_agent: null,
    });
    assert.deepEqual(result.customerLookupCalls, [{ field: "auth_user_id", value: "auth-user-1" }]);
  }
});

test("mismatched or unlinked verified users cannot get caller-email enrichment", async () => {
  const result = await runRoute(
    { auth: { id: "different-auth-user", email: "real@example.invalid" }, customer: null },
    { email: "victim@example.invalid", eventType: "login_success" },
    { Authorization: "Bearer verified-token" },
  );
  const event = eventWrite(result);
  assert.equal(event.success, false);
  assert.equal(event.reason, "invalid_provider_link");
  assert.equal(event.email, "real@example.invalid");
  assert.equal(event.customer_name, null);
  assert.equal(event.account_number, null);
  assert.deepEqual(result.customerLookupCalls, [{ field: "auth_user_id", value: "different-auth-user" }]);
});

test("global limiter denial performs no auth, customer lookup, or DB client work", async () => {
  const result = await runRoute({ globalRateLimitDenied: true }, { email: "caller@example.invalid", eventType: "login_failure" });
  assert.deepEqual(result.body, { ok: true });
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.writes, []);
  assert.deepEqual(result.authCalls, []);
  assert.deepEqual(result.customerLookupCalls, []);
  assert.equal(result.createClientCalls, 0);
  assert.deepEqual(result.rateLimitCalls, [{ key: "customer-login-telemetry:global", limit: 120, windowMs: 60_000 }]);
});

test("per-email limiter denial happens after global admission but before auth or DB work", async () => {
  const result = await runRoute({ emailRateLimitDenied: true }, { email: "caller@example.invalid", eventType: "login_failure" });
  assert.deepEqual(result.writes, []);
  assert.deepEqual(result.authCalls, []);
  assert.deepEqual(result.customerLookupCalls, []);
  assert.equal(result.createClientCalls, 0);
  assert.deepEqual(result.rateLimitCalls.map(({ key }) => key), [
    "customer-login-telemetry:global",
    "customer-login-telemetry:caller@example.invalid",
  ]);
});

test("malformed JSON and forged content-length are rejected before auth or sink", async () => {
  const malformed = await runRoute({ rawBody: "{not-json" });
  assert.deepEqual(malformed.writes, []);
  assert.deepEqual(malformed.authCalls, []);

  const forgedLength = await runRoute(
    {},
    { email: "caller@example.invalid", eventType: "login_failure", padding: "x".repeat(5_000) },
    { "content-length": "1" },
  );
  assert.deepEqual(forgedLength.writes, []);
  assert.deepEqual(forgedLength.authCalls, []);
});

test("oversized streamed bodies and oversized bearer tokens are admitted neither to auth nor enrichment", async () => {
  const oversizedBody = await runRoute({}, { email: `${"a".repeat(4_500)}@example.invalid`, eventType: "login_failure", reason: "provider_failure" });
  assert.deepEqual(oversizedBody.writes, []);
  assert.deepEqual(oversizedBody.authCalls, []);

  const oversizedToken = await runRoute(
    {},
    { email: "caller@example.invalid", eventType: "login_failure" },
    { Authorization: `Bearer ${"t".repeat(MAX_CUSTOMER_LOGIN_BEARER_TOKEN_LENGTH + 1)}` },
  );
  assert.deepEqual(eventWrite(oversizedToken).success, false);
  assert.deepEqual(oversizedToken.authCalls, []);
  assert.deepEqual(oversizedToken.customerLookupCalls, []);
});

test("missing configuration returns a generic nonblocking response without provider or config text", async () => {
  const result = await runRoute({ configurationMissing: true }, { email: "caller@example.invalid", eventType: "login_failure" });
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body, { ok: true });
  assert.deepEqual(result.writes, []);
  assert.ok(!JSON.stringify(result).includes("Supabase server environment variables are missing"));
});

test("auth getter/throwing failures and database/sink failures stay generic and sanitized", async () => {
  const providerThrow = await runRoute({ authThrows: true }, undefined, { Authorization: "Bearer provider-token" });
  const providerGetter = await runRoute({ authGetterThrows: true }, undefined, { Authorization: "Bearer nested-token" });
  const database = await runRoute({ customerError: true }, undefined, { Authorization: "Bearer database-token" });
  const insertError = await runRoute({ insertError: true });
  const insertThrow = await runRoute({ insertThrows: true });
  for (const result of [providerThrow, providerGetter, database, insertError, insertThrow]) {
    assert.equal(result.response.status, 200);
    assert.deepEqual(result.body, { ok: true });
    assert.ok(!JSON.stringify(result).includes("SYNTHETIC_"));
  }
  assert.equal(eventWrite(database).reason, "database_failure");
});

test("real secure logger swallows a throwing sink", () => {
  assert.doesNotThrow(() => {
    createSecureLogger(() => {
      throw new Error("SYNTHETIC_LOG_SINK_SECRET");
    })("auth_request_completed", { status: 500, reason: "unexpected_failure" });
  });
});

test("portal caller keeps auth lookup/logout/router flow and sends no provider error text", () => {
  assert.match(portalSource, /supabase\.auth\.signInWithPassword/);
  assert.match(portalSource, /supabase\.from\("numero_cliente"\)\.select\("id"\)\.eq\("email", normalizedEmail\)\.maybeSingle\(\)/);
  assert.match(portalSource, /await supabase\.auth\.signOut\(\)/);
  assert.match(portalSource, /router\.push\("\/portal"\)/);
  assert.doesNotMatch(portalSource, /signInError\.message/);
  assert.doesNotMatch(portalSource, /customerError\.message/);
});

test("telemetry transport failures cannot throw and keep the access token out of the body", async () => {
  const oldFetch = globalThis.fetch;
  const requests: Array<{ headers: Headers; body: string }> = [];
  globalThis.fetch = async (_input, init) => {
    requests.push({ headers: new Headers(init?.headers), body: String(init?.body) });
    throw new Error("SYNTHETIC_TRANSPORT_SECRET");
  };
  try {
    await assert.doesNotReject(() => sendCustomerLoginTelemetry({ email: "real@example.invalid", eventType: "login_success" }, { accessToken: "access-token-secret" }));
  } finally {
    globalThis.fetch = oldFetch;
  }
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.get("authorization"), "Bearer access-token-secret");
  assert.ok(!requests[0].body.includes("access-token-secret"));
  assert.ok(!requests[0].body.includes("SYNTHETIC_TRANSPORT_SECRET"));
});
