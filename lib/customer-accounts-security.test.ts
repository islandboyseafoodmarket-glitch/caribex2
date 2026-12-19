import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { createUnsharedBootstrapPassword, sendCustomerPasswordSetup } from "./customer-password-setup.ts";
import { secureLog } from "./secure-logger.ts";

const source = readFileSync(new URL("../app/api/customer-accounts/route.ts", import.meta.url), "utf8");
const customer = { nombre: "Fixture Customer", email: "fixture@example.invalid", telefono: "5550000000", puerto: "roatan", tipoCuenta: "Personal", heardAboutUs: "friend_family", aceptaTerminos: true };
const fixtureToken = "synthetic_recovery_token_for_offline_route_fixture";
const fixtureUser = { id: "fixture-auth-user", email: customer.email };

type Options = { duplicate?: boolean; authConflict?: boolean; insertError?: { code?: string; message: string }; emailStatus?: number; throwDb?: boolean; missingEmailConfig?: boolean; missingDbConfig?: boolean; cleanupFails?: boolean; cleanupThrows?: boolean; auditFails?: boolean; auditThrows?: boolean };
async function runRoute(options: Options = {}, body: unknown = customer) {
  const writes: Array<{ table: string; value: unknown }> = [];
  const created: Array<{ password: string; email: string }> = [];
  const deleted: string[] = [];
  const emails: Array<{ to: string; html: string }> = [];
  const links: unknown[] = [];
  let clientCalls = 0;
  const db = {
    from(table: string) {
      if (options.throwDb) throw new Error("SYNTHETIC_SECRET_DATABASE_ERROR");
      let selected = ""; let ordered = false;
      const query = {
        select(value: string) { selected = value; return query; },
        eq() { return query; }, ilike() { return query; },
        order() { ordered = true; return query; }, limit() { return query; },
        maybeSingle: async () => ({ data: ordered ? { numero_cliente: 299 } : options.duplicate && selected === "id" ? { id: "existing-customer" } : null, error: null }),
        then(resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) { return Promise.resolve({ data: [], error: null }).then(resolve, reject); },
        insert: async (value: unknown) => {
          writes.push({ table, value });
          if (table === "customer_portal_login_events" && options.auditThrows) throw new Error("SYNTHETIC_AUDIT_SECRET");
          return { error: table === "numero_cliente" ? options.insertError || null : options.auditFails ? { message: "SYNTHETIC_AUDIT_SECRET" } : null };
        },
      };
      return query;
    },
    auth: { admin: {
      createUser: async (value: { password: string; email: string }) => { created.push(value); return options.authConflict ? { data: { user: null }, error: { message: "User already registered" } } : { data: { user: fixtureUser }, error: null }; },
      deleteUser: async (id: string) => {
        deleted.push(id);
        if (options.cleanupThrows) throw new Error("SYNTHETIC_CLEANUP_SECRET");
        return { error: options.cleanupFails ? { message: "SYNTHETIC_CLEANUP_SECRET" } : null };
      },
      generateLink: async (input: unknown) => { links.push(input); return { data: { user: fixtureUser, properties: { action_link: `https://fixture-project.supabase.co/auth/v1/verify?token=${fixtureToken}&type=recovery` } }, error: null }; },
    } },
  };
  const module = { exports: {} as { POST: (request: Request) => Promise<Response>; GET: () => Promise<Response> } };
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const dependencies: Record<string, unknown> = {
    "next/server": { NextResponse: { json: (value: unknown, init?: ResponseInit) => Response.json(value, init) } },
    "@supabase/supabase-js": { createClient: () => { clientCalls += 1; return db; } },
    "../../../lib/customer-password-setup": { createUnsharedBootstrapPassword, sendCustomerPasswordSetup },
    "../../../lib/customer-format": { formatCustomerName: (value: string) => value, formatPortName: (value: string) => value },
    "../../../lib/secure-logger": { secureLog },
    "../../../lib/referral-source": { isReferralSource: (value: string) => value === "friend_family", referralSourceNeedsDetails: (value: string) => value === "friend_family" },
    "../../../lib/customer-account-type": { isAllowedCustomerAccountType: (value: string) => ["Personal", "Business", "Prepaid"].includes(value) },
  };
  new Function("module", "exports", "require", compiled)(module, module.exports, (name: string) => {
    if (!(name in dependencies)) throw new Error("Unexpected dependency in offline fixture");
    return dependencies[name];
  });
  const oldFetch = globalThis.fetch;
  const keys = ["RESEND_API_KEY", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const;
  const oldEnv = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const oldInfo = console.info;
  const logs: unknown[] = [];
  console.info = (...args: unknown[]) => { logs.push(args); };
  process.env.RESEND_API_KEY = options.missingEmailConfig ? "" : "synthetic-resend-fixture";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = options.missingDbConfig ? "" : "synthetic-service-fixture";
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "https://api.resend.com/emails", "All non-fixture network destinations are blocked");
    emails.push(JSON.parse(String(init?.body)));
    return new Response("SYNTHETIC_PROVIDER_RESPONSE_SECRET", { status: options.emailStatus || 200 });
  };
  try {
    const response = await module.exports.POST(new Request("https://attacker.invalid/api/customer-accounts", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }));
    return { response, body: await response.json(), writes, created, deleted, emails, links, logs, clientCalls };
  } finally {
    globalThis.fetch = oldFetch; console.info = oldInfo;
    for (const key of keys) { const previous = oldEnv[key]; if (previous === undefined) delete process.env[key]; else process.env[key] = previous; }
  }
}

test("signup generates a private random credential and sends one server-bound setup email", async () => {
  const result = await runRoute();
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body, { accountNumber: 300, setupEmailStatus: "sent" });
  assert.equal(result.created.length, 1); assert.ok(result.created[0].password.length >= 40);
  assert.notEqual(result.created[0].password, "Caribex300");
  assert.equal(result.emails.length, 1); assert.equal(result.emails[0].to, customer.email);
  assert.equal(result.writes.filter((write) => write.table === "numero_cliente").length, 1);
  assert.equal(result.writes.filter((write) => write.table === "customer_portal_login_events").length, 1);
  assert.equal(result.response.headers.get("cache-control"), "private, no-store");
  const exposed = JSON.stringify({ body: result.body, logs: result.logs });
  for (const value of [result.created[0].password, fixtureToken, "synthetic-service-fixture", "synthetic-resend-fixture"]) assert.ok(!exposed.includes(value));
});

test("client-supplied recipient, password, and redirect cannot affect setup delivery", async () => {
  const result = await runRoute({}, { ...customer, initialPassword: "SYNTHETIC_CLIENT_PASSWORD", to: "attacker@example.invalid", portalUrl: "https://attacker.invalid", redirectTo: "https://attacker.invalid" });
  assert.equal(result.emails[0].to, customer.email);
  assert.ok(!result.emails[0].html.includes("attacker.invalid"));
  assert.ok(!result.emails[0].html.includes("SYNTHETIC_CLIENT_PASSWORD"));
});

test("email configuration fails closed before account creation or database access", async () => {
  const result = await runRoute({ missingEmailConfig: true });
  assert.equal(result.response.status, 503); assert.equal(result.clientCalls, 0);
  assert.equal(result.created.length, 0); assert.equal(result.writes.length, 0); assert.equal(result.emails.length, 0);
});

test("missing database credentials return a generic error without leaking configuration values", async () => {
  const result = await runRoute({ missingDbConfig: true });
  assert.equal(result.response.status, 500); assert.equal(result.created.length, 0);
  assert.deepEqual(result.body, { error: "Could not create customer account" });
});

test("invalid customer email is rejected before account mutation", async () => {
  const result = await runRoute({}, { ...customer, email: "not-an-email" });
  assert.equal(result.response.status, 400); assert.equal(result.created.length, 0);
  assert.equal(result.writes.length, 0); assert.equal(result.emails.length, 0);
});

test("existing customer cannot trigger account creation, reset, or setup-email resend", async () => {
  const result = await runRoute({ duplicate: true });
  assert.equal(result.response.status, 409); assert.equal(result.created.length, 0);
  assert.equal(result.links.length, 0); assert.equal(result.emails.length, 0); assert.equal(result.deleted.length, 0);
});

test("existing unlinked Auth identity is never reset or taken over by public signup", async () => {
  const result = await runRoute({ authConflict: true });
  assert.equal(result.response.status, 409); assert.equal(result.body.code, "AUTH_EMAIL_ALREADY_EXISTS");
  assert.equal(result.writes.length, 0); assert.equal(result.links.length, 0); assert.equal(result.deleted.length, 0);
});

test("failed customer insertion preserves the existing rollback of only the newly created Auth user", async () => {
  const result = await runRoute({ insertError: { message: "SYNTHETIC_SECRET_INSERT_ERROR" } });
  assert.equal(result.response.status, 500); assert.deepEqual(result.deleted, [fixtureUser.id]);
  assert.equal(result.emails.length, 0); assert.equal(result.links.length, 0);
  assert.ok(!JSON.stringify(result.body).includes("SYNTHETIC_SECRET"));
});

test("missing referral schema retains controlled 503 behavior and new-user rollback", async () => {
  const result = await runRoute({ insertError: { code: "42703", message: "heard_about_us column does not exist" } });
  assert.equal(result.response.status, 503); assert.deepEqual(result.deleted, [fixtureUser.id]);
  assert.equal(result.emails.length, 0);
});

test("email failure reports account-created state without deletion or false success", async () => {
  const result = await runRoute({ emailStatus: 500 });
  assert.equal(result.response.status, 200); assert.equal(result.body.setupEmailStatus, "failed");
  assert.match(result.body.warning, /do not register again/);
  assert.equal(result.deleted.length, 0); assert.equal(result.writes.filter((write) => write.table === "numero_cliente").length, 1);
  assert.ok(!JSON.stringify({ body: result.body, logs: result.logs }).includes("SYNTHETIC_PROVIDER_RESPONSE_SECRET"));
});

test("unexpected database errors are not exposed in response or secure logs", async () => {
  const result = await runRoute({ throwDb: true });
  assert.equal(result.response.status, 500); assert.deepEqual(result.body, { error: "Could not create customer account" });
  assert.ok(!JSON.stringify({ body: result.body, logs: result.logs }).includes("SYNTHETIC_SECRET_DATABASE_ERROR"));
});

test("returned or thrown Auth cleanup failures require operator reconciliation, not silent retry", async () => {
  for (const option of [{ cleanupFails: true }, { cleanupThrows: true }]) {
    const result = await runRoute({ ...option, insertError: { message: "SYNTHETIC_INSERT_SECRET" } });
    assert.equal(result.response.status, 503); assert.equal(result.body.code, "ACCOUNT_CLEANUP_REQUIRED");
    assert.match(result.body.error, /Contact an administrator before trying again/);
    assert.deepEqual(result.deleted, [fixtureUser.id]); assert.equal(result.links.length, 0);
    assert.ok(!JSON.stringify({ body: result.body, logs: result.logs }).includes("SYNTHETIC_CLEANUP_SECRET"));
  }
});

test("audit rejection or transport failure does not undo a linked account or suppress setup email", async () => {
  for (const option of [{ auditFails: true }, { auditThrows: true }]) {
    const result = await runRoute(option);
    assert.equal(result.response.status, 200); assert.equal(result.body.setupEmailStatus, "sent");
    assert.equal(result.emails.length, 1); assert.equal(result.deleted.length, 0);
    assert.ok(!JSON.stringify({ body: result.body, logs: result.logs }).includes("SYNTHETIC_AUDIT_SECRET"));
    assert.ok(JSON.stringify(result.logs).includes("database_failure"));
  }
});

test("signup UI does not display a raw database lookup error", () => {
  const ui = readFileSync(new URL("../app/login/numeroCliente.tsx", import.meta.url), "utf8");
  assert.ok(!ui.includes("existingError.message"));
});
