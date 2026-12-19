import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { secureLog } from "./secure-logger.ts";

const invoiceSource = readFileSync(new URL("../app/api/customer-portal/invoice-view/route.ts", import.meta.url), "utf8");
const invoiceCompiled = ts.transpileModule(invoiceSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const welcomeSource = readFileSync(new URL("../app/api/send-client-number/route.ts", import.meta.url), "utf8");
const welcomeCompiled = ts.transpileModule(welcomeSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const invoiceId = "11111111-1111-4111-8111-111111111111";
const fixtureUser = { id: "auth-user-1", email: "customer@example.invalid" };
const fixtureCustomer = { id: "customer-1" };
const fixtureInvoice = { id: invoiceId, numero_cliente_id: fixtureCustomer.id, billing_total: 125 };

type InvoiceOptions = {
  customer?: { id: string } | null;
  invoice?: typeof fixtureInvoice | null;
  currentView?: { invoice_viewed_at: string | null } | null;
  viewError?: unknown;
  savedView?: { invoice_viewed_at: string | null } | null;
  customerError?: unknown;
  throwFrom?: boolean;
};

type InvoiceRun = {
  response: Response;
  body: unknown;
  writes: Array<{ table: string; value: unknown }>;
  calls: Array<{ table: string; operation: string; field?: string; value?: unknown; fields?: string }>;
  logs: unknown[];
  hostileReads: number;
};

async function runInvoice(options: InvoiceOptions = {}, headers: Record<string, string> = {}) {
  const writes: Array<{ table: string; value: unknown }> = [];
  const calls: InvoiceRun["calls"] = [];
  const logs: unknown[] = [];
  let hostileReads = 0;
  const customer = options.customer === undefined ? fixtureCustomer : options.customer;
  const invoice = options.invoice === undefined ? fixtureInvoice : options.invoice;
  const currentView = options.currentView === undefined ? { invoice_viewed_at: null } : options.currentView;
  const savedView = options.savedView === undefined ? currentView : options.savedView;
  let viewSelectCount = 0;
  const db = {
    from(table: string) {
      calls.push({ table, operation: "from" });
      if (options.throwFrom) throw new Error("SYNTHETIC_DATABASE_SECRET");
      let selected = "";
      let viewRead = 0;
      const query = {
        select(fields: string) {
          selected = fields;
          calls.push({ table, operation: "select", fields });
          return query;
        },
        eq(field: string, value: unknown) {
          calls.push({ table, operation: "eq", field, value });
          return query;
        },
        is(field: string, value: unknown) {
          calls.push({ table, operation: "is", field, value });
          return Promise.resolve({ error: null });
        },
        update(value: unknown) {
          writes.push({ table, value });
          calls.push({ table, operation: "update", value });
          return query;
        },
        maybeSingle: async () => {
          if (table === "numero_cliente") return { data: customer, error: options.customerError ?? null };
          if (selected === "id, numero_cliente_id, billing_total") return { data: invoice, error: null };
          viewRead += 1;
          viewSelectCount += 1;
          if (viewSelectCount === 1) return { data: currentView, error: options.viewError ?? null };
          return { data: savedView, error: null };
        },
      };
      return query;
    },
    auth: {
      getUser: async () => ({ data: { user: fixtureUser }, error: null }),
    },
  };
  const module = { exports: {} as { POST: (request: Request) => Promise<Response> } };
  const dependencies: Record<string, unknown> = {
    "next/server": { NextResponse: { json: (value: unknown, init?: ResponseInit) => Response.json(value, init) } },
    "@supabase/supabase-js": { createClient: () => db },
    "../../../../lib/secure-logger": { secureLog },
  };
  new Function("module", "exports", "require", invoiceCompiled)(module, module.exports, (name: string) => {
    if (!(name in dependencies)) throw new Error(`Unexpected dependency in invoice fixture: ${name}`);
    return dependencies[name];
  });

  const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const oldInfo = console.info;
  console.info = (...args: unknown[]) => logs.push(...args);
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic-service-key";
  try {
    const response = await module.exports.POST(new Request("https://fixture.invalid/api/customer-portal/invoice-view", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ invoice_id: invoiceId }),
    }));
    return { response, body: await response.json(), writes, calls, logs, hostileReads } satisfies InvoiceRun;
  } finally {
    console.info = oldInfo;
    if (oldUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey;
  }
}

function hasLog(logs: unknown[], expected: Record<string, unknown>) {
  return logs.some((log) => {
    if (!log || typeof log !== "object") return false;
    const record = log as Record<string, unknown>;
    return Object.keys(record).length === Object.keys(expected).length
      && Object.entries(expected).every(([key, value]) => record[key] === value);
  });
}

test("invoice view requires a bearer token before creating a client", async () => {
  const result = await runInvoice();
  assert.equal(result.response.status, 401);
  assert.deepEqual(result.body, { error: "Authentication required" });
  assert.deepEqual(result.writes, []);
  assert.deepEqual(result.logs, []);
});

test("invoice view rejects a mismatched owner without any write", async () => {
  const result = await runInvoice({ invoice: { ...fixtureInvoice, numero_cliente_id: "other-customer" } }, { authorization: "Bearer fixture-token" });
  assert.equal(result.response.status, 404);
  assert.deepEqual(result.body, { error: "Invoice not found for this customer" });
  assert.deepEqual(result.writes, []);
});

test("invoice view falls back cleanly when the tracking column is unavailable", async () => {
  const result = await runInvoice({ viewError: { message: 'column "invoice_viewed_at" does not exist' } }, { authorization: "Bearer fixture-token" });
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body, { ok: true, tracking_enabled: false, viewed_at: null });
  assert.deepEqual(result.writes, []);
});

test("invoice view is idempotent when a timestamp already exists", async () => {
  const viewedAt = "2026-12-18T23:00:00.000Z";
  const result = await runInvoice({ currentView: { invoice_viewed_at: viewedAt } }, { authorization: "Bearer fixture-token" });
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body, { ok: true, tracking_enabled: true, viewed_at: viewedAt });
  assert.deepEqual(result.writes, []);
});

test("invoice view keeps the guarded update query and saved timestamp response", async () => {
  const savedAt = "2026-12-18T23:01:00.000Z";
  const result = await runInvoice({ currentView: { invoice_viewed_at: null }, savedView: { invoice_viewed_at: savedAt } }, { authorization: "Bearer fixture-token" });
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body, { ok: true, tracking_enabled: true, viewed_at: savedAt });
  assert.equal(result.writes.length, 1);
  assert.deepEqual(result.writes[0], { table: "paquetes_registro", value: { invoice_viewed_at: result.writes[0].value && (result.writes[0].value as { invoice_viewed_at: string }).invoice_viewed_at } });
  assert.match((result.writes[0].value as { invoice_viewed_at: string }).invoice_viewed_at, /^2026-/);
  const updateIndex = result.calls.findIndex((call) => call.operation === "update");
  assert.notEqual(updateIndex, -1);
  assert.deepEqual(result.calls.slice(updateIndex, updateIndex + 3), [
    { table: "paquetes_registro", operation: "update", value: result.writes[0].value },
    { table: "paquetes_registro", operation: "eq", field: "id", value: invoiceId },
    { table: "paquetes_registro", operation: "is", field: "invoice_viewed_at", value: null },
  ]);
});

test("invoice catch does not inspect hostile nested error getters or serialize exception content", async () => {
  const hostile = new Error("NESTED_ERROR_SECRET");
  let reads = 0;
  for (const key of ["message", "cause", "toJSON"]) {
    Object.defineProperty(hostile, key, {
      configurable: true,
      get() {
        reads += 1;
        throw new Error(`HOSTILE_${key}_GETTER`);
      },
    });
  }
  const result = await runInvoice({ customerError: hostile }, { authorization: "Bearer fixture-token" });
  assert.equal(result.response.status, 500);
  assert.deepEqual(result.body, { error: "Invoice view tracking is temporarily unavailable" });
  assert.equal(reads, 0);
  assert.ok(hasLog(result.logs, { event: "auth_request_completed", status: 500, reason: "unexpected_failure" }));
  assert.ok(!JSON.stringify(result.logs).includes("NESTED_ERROR_SECRET"));
});

type WelcomeRun = {
  response: Response;
  body: unknown;
  payloads: Array<Record<string, unknown>>;
  logs: unknown[];
  textCalls: number;
};

const welcomeInput = {
  to: "customer@example.invalid",
  name: "<script>alert('&\")</script>",
  phone: "<img src=x onerror=alert(1)>",
  port: "<b>Port</b>",
  accountType: "Business",
  clientNumberDisplay: "<acct&>",
  initialPassword: "<temporary&password>",
};

function fixtureFormatCustomerName(value: unknown) {
  return String(value ?? "").trim() || "Customer";
}

function fixtureFormatPortName(value: unknown, fallback = "Not provided") {
  return String(value ?? "").trim() || fallback;
}

async function runWelcome(options: {
  apiKey?: string;
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  request?: Request;
} = {}): Promise<WelcomeRun> {
  const payloads: Array<Record<string, unknown>> = [];
  const logs: unknown[] = [];
  let textCalls = 0;
  const module = { exports: {} as { POST: (request: Request) => Promise<Response> } };
  const dependencies: Record<string, unknown> = {
    "next/server": { NextResponse: { json: (value: unknown, init?: ResponseInit) => Response.json(value, init) } },
    "@/lib/customer-format": { formatCustomerName: fixtureFormatCustomerName, formatPortName: fixtureFormatPortName },
    "../../../lib/secure-logger": { secureLog },
  };
  const oldKey = process.env.RESEND_API_KEY;
  const oldFetch = globalThis.fetch;
  const oldInfo = console.info;
  process.env.RESEND_API_KEY = options.apiKey === undefined ? "synthetic-resend-key" : options.apiKey;
  console.info = (...args: unknown[]) => logs.push(...args);
  globalThis.fetch = async (input, init) => {
    if (options.fetchImpl) return options.fetchImpl(input, init);
    payloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response("{}", { status: 200 });
  };
  try {
    new Function("module", "exports", "require", welcomeCompiled)(module, module.exports, (name: string) => {
      if (!(name in dependencies)) throw new Error(`Unexpected dependency in welcome fixture: ${name}`);
      return dependencies[name];
    });
    const request = options.request || new Request("https://fixture.invalid/api/send-client-number", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(welcomeInput),
    });
    const response = await module.exports.POST(request);
    return { response, body: await response.json(), payloads, logs, textCalls };
  } finally {
    globalThis.fetch = oldFetch;
    console.info = oldInfo;
    if (oldKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = oldKey;
  }
}

test("welcome success preserves the email payload and escapes all interpolated HTML data", async () => {
  const result = await runWelcome();
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body, { ok: true });
  assert.equal(result.payloads.length, 1);
  assert.deepEqual(Object.keys(result.payloads[0]).sort(), ["from", "html", "subject", "to"]);
  assert.equal(result.payloads[0].from, "info@caribexlogisticsgroup.com");
  assert.equal(result.payloads[0].to, welcomeInput.to);
  assert.equal(result.payloads[0].subject, "Caribex Logistics — Your business account <acct&>");
  const html = String(result.payloads[0].html);
  assert.ok(html.includes("&lt;script&gt;alert(&#39;&amp;&quot;)&lt;/script&gt;"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(html.includes("&lt;b&gt;Port&lt;/b&gt;"));
  assert.ok(html.includes("&lt;acct&amp;&gt;"));
  assert.ok(html.includes("&lt;temporary&amp;password&gt;"));
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img"));
});

test("missing welcome-email configuration returns the same generic response and fixed log", async () => {
  const result = await runWelcome({ apiKey: "" });
  assert.equal(result.response.status, 500);
  assert.deepEqual(result.body, { error: "Email service not configured" });
  assert.deepEqual(result.payloads, []);
  assert.ok(hasLog(result.logs, { event: "customer_setup_email_failed", reason: "configuration_missing" }));
  assert.ok(!JSON.stringify(result.logs).includes("synthetic-resend-key"));
});

test("non-ok provider responses are not read and use a fixed provider-failure log", async () => {
  let textCalls = 0;
  const result = await runWelcome({
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      text: async () => {
        textCalls += 1;
        throw new Error("PROVIDER_BODY_SECRET");
      },
    } as unknown as Response),
  });
  assert.equal(result.response.status, 502);
  assert.deepEqual(result.body, { error: "Failed to send email" });
  assert.equal(textCalls, 0);
  assert.ok(hasLog(result.logs, { event: "customer_setup_email_failed", reason: "provider_failure", status: 502 }));
  assert.ok(!JSON.stringify(result.logs).includes("PROVIDER_BODY_SECRET"));
});

test("provider rejection and invalid JSON return generic responses without exception content", async () => {
  const rejected = await runWelcome({ fetchImpl: async () => { throw new Error("REJECTED_FETCH_SECRET"); } });
  assert.equal(rejected.response.status, 500);
  assert.deepEqual(rejected.body, { error: "Unexpected error" });
  assert.ok(hasLog(rejected.logs, { event: "customer_setup_email_failed", reason: "unexpected_failure" }));
  assert.ok(!JSON.stringify(rejected.logs).includes("REJECTED_FETCH_SECRET"));

  const invalidJson = await runWelcome({
    request: { json: async () => { throw new Error("INVALID_JSON_SECRET"); } } as unknown as Request,
  });
  assert.equal(invalidJson.response.status, 500);
  assert.deepEqual(invalidJson.body, { error: "Unexpected error" });
  assert.ok(hasLog(invalidJson.logs, { event: "customer_setup_email_failed", reason: "unexpected_failure" }));
  assert.ok(!JSON.stringify(invalidJson.logs).includes("INVALID_JSON_SECRET"));
});
