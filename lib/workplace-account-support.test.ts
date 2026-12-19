import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

const ACCOUNT_SOURCE_PATH = new URL("../app/api/scanner-account/route.ts", import.meta.url);
const SUPPORT_SOURCE_PATH = new URL("../app/api/scanner-support/route.ts", import.meta.url);

type Staff = { user: { id: string; email?: string | null }; role: "admin" | "staff" };
type Actor = {
  actorId: string | null;
  actorName: string;
  actorEmail: string | null;
  actorRole: string;
  authenticated: boolean;
};
type Subject = { userId?: string; email?: string; request: Request };
type EnforceCall = { action: string; subject: Subject };

type RouteState = {
  staff: Staff | null;
  actor: Actor;
  enforceCalls: EnforceCall[];
  events: string[];
  logs: Array<{ event: unknown; metadata: unknown }>;
  writes: unknown[];
  signOutCalls: Array<{ token: string; scope: string }>;
  verifyCalls: Array<{ email: string; password: string }>;
  updateCalls: Array<{ userId: string; password: string }>;
  requireCalls: number;
  resolveCalls: number;
  enforceResponse: Response | null;
  enforceError: Error | null;
  requireError: Error | null;
  resetError: Error | null;
  verifyError: Error | null;
  updateError: Error | null;
  insertError: Error | null;
  trustedIp: string | null;
};

function makeState(overrides: Partial<RouteState> = {}): RouteState {
  return {
    staff: { user: { id: "verified-user-1", email: "staff@example.invalid" }, role: "staff" },
    actor: {
      actorId: "verified-user-1",
      actorName: "Scanner Staff",
      actorEmail: "staff@example.invalid",
      actorRole: "staff",
      authenticated: true,
    },
    enforceCalls: [],
    events: [],
    logs: [],
    writes: [],
    signOutCalls: [],
    verifyCalls: [],
    updateCalls: [],
    requireCalls: 0,
    resolveCalls: 0,
    enforceResponse: null,
    enforceError: null,
    requireError: null,
    resetError: null,
    verifyError: null,
    updateError: null,
    insertError: null,
    trustedIp: "203.0.113.10",
    ...overrides,
  };
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeDatabase(state: RouteState) {
  return {
    auth: {
      admin: {
        signOut: async (token: string, scope: string) => {
          state.signOutCalls.push({ token, scope });
          state.events.push("sign_out");
          return { error: null };
        },
        updateUserById: async (userId: string, values: { password: string }) => {
          state.updateCalls.push({ userId, password: values.password });
          state.events.push("update");
          return { error: state.updateError };
        },
      },
    },
    from(table: string) {
      const query: Record<string, unknown> = {
        insert: (value: unknown) => {
          assert.equal(table, "staff_action_logs");
          state.writes.push(value);
          state.events.push("insert");
          return query;
        },
        select: () => query,
        single: async () => ({
          data: state.insertError ? null : { id: "support-log-1" },
          error: state.insertError,
        }),
      };
      return query;
    },
  };
}

function compile(sourcePath: URL): string {
  return ts.transpileModule(readFileSync(sourcePath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

function loadPost(sourcePath: URL, state: RouteState): (request: Request) => Promise<Response> {
  const compiled = compile(sourcePath);
  const module = { exports: {} as { POST: (request: Request) => Promise<Response> } };
  const db = makeDatabase(state);
  const authClient = {
    auth: {
      resetPasswordForEmail: async () => ({ error: state.resetError }),
      signInWithPassword: async (input: { email: string; password: string }) => {
        state.verifyCalls.push(input);
        state.events.push("verify");
        return { error: state.verifyError };
      },
    },
  };
  const dependencies: Record<string, unknown> = {
    "../../../lib/scanner-api": {
      authErrorResponse: (error: unknown) => response({ error: error instanceof Error ? error.message : "auth" }, 401),
      createAdminClient: () => db,
      createPublicAuthClient: () => authClient,
      jsonResponse: (body: unknown, init?: ResponseInit) => response(body, init?.status ?? 200),
      normalizeEmail: (value: unknown) => {
        if (typeof value !== "string") return null;
        const normalized = value.trim().toLowerCase();
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ? normalized : null;
      },
      publicOrigin: () => "https://fixture.example.invalid",
      requireStaffOrAdmin: async () => {
        state.requireCalls += 1;
        state.events.push("require");
        if (state.requireError) throw state.requireError;
        if (!state.staff) throw new Error("Authentication is required");
        return state.staff;
      },
      resolveScannerActor: async () => {
        state.resolveCalls += 1;
        state.events.push("resolve");
        return state.actor;
      },
    },
    "../../../lib/workplace-rate-limit": {
      readWorkplaceJson: async (request: Request) => {
        const text = await request.text();
        if (new TextEncoder().encode(text).byteLength > 8192) throw new Error("bounded body");
        return JSON.parse(text) as unknown;
      },
      trustedWorkplaceIp: () => state.trustedIp,
      enforceWorkplaceRateLimit: async (action: string, subject: Subject) => {
        state.enforceCalls.push({ action, subject });
        state.events.push(`enforce:${action}`);
        if (state.enforceError) throw state.enforceError;
        return state.enforceResponse;
      },
    },
    "../../../lib/secure-logger": {
      secureLog: (event: unknown, metadata: unknown) => state.logs.push({ event, metadata }),
    },
  };

  new Function("module", "exports", "require", compiled)(module, module.exports, (name: string) => {
    if (!(name in dependencies)) throw new Error(`Unexpected dependency in route fixture: ${name}`);
    return dependencies[name];
  });
  return module.exports.POST;
}

async function run(
  sourcePath: URL,
  state: RouteState,
  body: unknown,
  headers: Record<string, string> = {},
  rawBody?: string,
): Promise<{ response: Response; body: unknown; request: Request }> {
  const request = new Request("https://fixture.example.invalid/api", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: rawBody ?? JSON.stringify(body),
  });
  const routeResponse = await loadPost(sourcePath, state)(request);
  let parsed: unknown = null;
  try {
    parsed = await routeResponse.clone().json();
  } catch {
    // Keep diagnostics useful if a route accidentally returns non-JSON.
  }
  return { response: routeResponse, body: parsed, request };
}

const accountBody = {
  action: "password_change",
  current_password: "old-password",
  new_password: "new-password-123",
};
const supportBody = {
  message: "The scanner cannot open the receiving screen.",
  app_version: "1.2.99",
  email: "caller@example.invalid",
};

test("logout bypasses the limiter and succeeds when the limiter store is unavailable", async () => {
  const state = makeState({ enforceError: new Error("RATE_STORE_UNAVAILABLE") });
  const result = await run(
    ACCOUNT_SOURCE_PATH,
    state,
    { action: "sign_out" },
    { Authorization: "Bearer raw-token", "x-scanner-session": "scanner-session" },
  );

  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body, { success: true, message: "Signed out." });
  assert.deepEqual(state.enforceCalls, []);
  assert.deepEqual(state.signOutCalls, [{ token: "raw-token", scope: "local" }]);
});

test("password reset validates first, uses the reset action, and keeps the generic response", async () => {
  const state = makeState({ resetError: new Error("PROVIDER_SECRET") });
  const result = await run(ACCOUNT_SOURCE_PATH, state, {
    action: "password_reset",
    email: " Caller@Example.Invalid ",
  });

  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body, {
    success: true,
    message: "If an account matches that email, a password reset link has been sent.",
  });
  assert.equal(state.enforceCalls.length, 1);
  assert.equal(state.enforceCalls[0].action, "password_reset");
  assert.equal(state.enforceCalls[0].subject.email, "caller@example.invalid");
  assert.equal(state.enforceCalls[0].subject.userId, undefined);
  assert.ok(!JSON.stringify(result.body).includes("PROVIDER_SECRET"));
  assert.deepEqual(state.logs, [{ event: "auth_request_completed", metadata: { status: 502, reason: "provider_failure" } }]);
});

test("password change authenticates staff plus scanner session before using stable userId limiter key", async () => {
  const state = makeState();
  const result = await run(
    ACCOUNT_SOURCE_PATH,
    state,
    accountBody,
    { Authorization: "Bearer raw-token", "x-scanner-session": "scanner-session" },
  );

  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body, { success: true, message: "Password changed successfully." });
  assert.deepEqual(state.events, ["require", "enforce:password_change", "verify", "update"]);
  assert.equal(state.enforceCalls[0].action, "password_change");
  assert.equal(state.enforceCalls[0].subject.userId, "verified-user-1");
  assert.equal(state.enforceCalls[0].subject.email, undefined);
  assert.equal(state.verifyCalls[0].email, "staff@example.invalid");
  assert.deepEqual(state.updateCalls, [{ userId: "verified-user-1", password: "new-password-123" }]);
  assert.ok(!JSON.stringify(state.enforceCalls).includes("raw-token"));
});

test("password-change auth rejection happens before limiter and preserves a proper auth status", async () => {
  const state = makeState({ requireError: new Error("Authentication is required") });
  const result = await run(ACCOUNT_SOURCE_PATH, state, accountBody, { Authorization: "Bearer forged-token" });

  assert.equal(result.response.status, 401);
  assert.equal(state.requireCalls, 1);
  assert.deepEqual(state.enforceCalls, []);
  assert.deepEqual(state.verifyCalls, []);
  assert.ok(!JSON.stringify(result.body).includes("forged-token"));
});

test("authenticated password actions fail generically when the limiter store fails", async () => {
  const state = makeState({ enforceError: new Error("RATE_STORE_UNAVAILABLE") });
  const result = await run(ACCOUNT_SOURCE_PATH, state, accountBody, { Authorization: "Bearer verified-token" });

  assert.equal(result.response.status, 500);
  assert.deepEqual(result.body, { error: "Account action could not be completed" });
  assert.deepEqual(state.verifyCalls, []);
  assert.deepEqual(state.updateCalls, []);
  assert.ok(!JSON.stringify(result.body).includes("RATE_STORE_UNAVAILABLE"));
  assert.deepEqual(state.logs, [{ event: "auth_request_completed", metadata: { status: 500, reason: "unexpected_failure" } }]);
});

test("malformed and invalid account input consumes no limiter budget", async () => {
  const malformedState = makeState();
  const malformed = await run(ACCOUNT_SOURCE_PATH, malformedState, undefined, {}, "{not-json");
  assert.equal(malformed.response.status, 400);
  assert.deepEqual(malformedState.enforceCalls, []);

  const invalidEmailState = makeState();
  const invalidEmail = await run(ACCOUNT_SOURCE_PATH, invalidEmailState, { action: "password_reset", email: "not-an-email" });
  assert.equal(invalidEmail.response.status, 400);
  assert.deepEqual(invalidEmailState.enforceCalls, []);
});

test("support validation occurs before actor resolution and anonymous requests use only trusted-IP subject", async () => {
  const invalidState = makeState();
  const invalid = await run(SUPPORT_SOURCE_PATH, invalidState, { message: "", app_version: "1.2.99" });
  assert.equal(invalid.response.status, 400);
  assert.equal(invalidState.resolveCalls, 0);
  assert.deepEqual(invalidState.enforceCalls, []);

  const anonymousState = makeState({
    actor: {
      actorId: null,
      actorName: "Anonymous mobile user",
      actorEmail: null,
      actorRole: "anonymous",
      authenticated: false,
    },
  });
  const anonymous = await run(SUPPORT_SOURCE_PATH, anonymousState, supportBody, {
    "x-forwarded-for": "198.51.100.20, 10.0.0.1",
  });
  assert.equal(anonymous.response.status, 200);
  assert.equal(anonymousState.enforceCalls.length, 1);
  assert.equal(anonymousState.enforceCalls[0].action, "support");
  assert.equal(anonymousState.enforceCalls[0].subject.userId, undefined);
  assert.equal(anonymousState.enforceCalls[0].subject.email, undefined);
  assert.equal(anonymousState.enforceCalls[0].subject.request.headers.get("x-forwarded-for"), "198.51.100.20, 10.0.0.1");
});

test("authenticated support uses an independent user budget rather than the shared IP budget", async () => {
  const state = makeState();
  const result = await run(SUPPORT_SOURCE_PATH, state, supportBody, {
    Authorization: "Bearer verified-token",
    "x-forwarded-for": "198.51.100.20",
  });

  assert.equal(result.response.status, 200);
  assert.equal(state.resolveCalls, 1);
  assert.equal(state.enforceCalls.length, 1);
  assert.equal(state.enforceCalls[0].action, "support");
  assert.equal(state.enforceCalls[0].subject.userId, "verified-user-1");
  assert.equal(state.enforceCalls[0].subject.email, undefined);
  assert.ok(state.enforceCalls[0].subject.request instanceof Request);
});

test("support preserves the audit payload field types and uses trusted/null IP plus bounded existing user-agent", async () => {
  const state = makeState({ trustedIp: "203.0.113.77" });
  const longUserAgent = "agent-" + "x".repeat(700);
  const result = await run(SUPPORT_SOURCE_PATH, state, supportBody, {
    Authorization: "Bearer verified-token",
    "x-forwarded-for": "198.51.100.20",
    "user-agent": longUserAgent,
  });

  assert.equal(result.response.status, 200);
  assert.equal(state.writes.length, 1);
  assert.deepEqual(state.writes[0], {
    actor_id: "verified-user-1",
    actor_name: "Scanner Staff",
    actor_email: "staff@example.invalid",
    actor_role: "staff",
    action: "mobile_support_report",
    entity_type: "mobile_support_report",
    entity_id: null,
    success: true,
    details: {
      source: "mobile_welcome_screen",
      report_message: "The scanner cannot open the receiving screen.",
      app_version: "1.2.99",
      submitted_email: "caller@example.invalid",
      authenticated_actor: true,
    },
    ip_address: "203.0.113.77",
    user_agent: longUserAgent.slice(0, 500),
  });

  const unknownIpState = makeState({ trustedIp: null });
  await run(SUPPORT_SOURCE_PATH, unknownIpState, supportBody);
  assert.equal((unknownIpState.writes[0] as { ip_address: unknown }).ip_address, null);
});

test("malformed and oversized support bodies do not resolve actors or consume another user/IP budget", async () => {
  const malformedState = makeState();
  const malformed = await run(SUPPORT_SOURCE_PATH, malformedState, undefined, {}, "{not-json");
  assert.equal(malformed.response.status, 400);
  assert.equal(malformedState.resolveCalls, 0);
  assert.deepEqual(malformedState.enforceCalls, []);

  const oversizedState = makeState();
  const oversized = await run(
    SUPPORT_SOURCE_PATH,
    oversizedState,
    undefined,
    {},
    JSON.stringify({ message: "x".repeat(8_000), app_version: "1.2.99", padding: "x" }),
  );
  assert.equal(oversized.response.status, 400);
  assert.equal(oversizedState.resolveCalls, 0);
  assert.deepEqual(oversizedState.enforceCalls, []);
});

test("support rate denial prevents the audit write and store failure stays generic without raw DB text", async () => {
  const deniedState = makeState({ enforceResponse: response({ error: "Too many requests" }, 429) });
  const denied = await run(SUPPORT_SOURCE_PATH, deniedState, supportBody);
  assert.equal(denied.response.status, 429);
  assert.deepEqual(deniedState.writes, []);

  const failedState = makeState({ insertError: new Error("DATABASE_SECRET") });
  const failed = await run(SUPPORT_SOURCE_PATH, failedState, supportBody);
  assert.equal(failed.response.status, 500);
  assert.deepEqual(failed.body, { error: "Support report could not be saved" });
  assert.ok(!JSON.stringify(failed.body).includes("DATABASE_SECRET"));
  assert.ok(failedState.logs.every(({ event }) => event === "auth_request_completed"));
});
