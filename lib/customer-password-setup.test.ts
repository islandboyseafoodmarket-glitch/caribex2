import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createUnsharedBootstrapPassword, CUSTOMER_SETUP_REDIRECT, CUSTOMER_PORTAL_URL,
  escapeSetupHtml, renderCustomerSetupEmail, sendCustomerPasswordSetup,
  validateCustomerSetupLink, type SetupCustomer,
} from "./customer-password-setup.ts";

const customer: SetupCustomer = {
  authUserId: "fixture-new-user", email: "fixture@example.invalid", name: "Fixture Customer",
  accountNumber: 300, phone: "fixture-phone", port: "Roatán", accountType: "Personal",
};
const origin = "https://fixture-project.supabase.co";
const token = "synthetic_fixture_recovery_token_1234567890";
function generated(overrides: { userId?: string; email?: string; link?: string; error?: unknown } = {}) {
  return {
    data: {
      user: { id: overrides.userId || customer.authUserId, email: overrides.email || customer.email },
      properties: { action_link: overrides.link || `${origin}/auth/v1/verify?token=${token}&type=recovery&redirect_to=https://attacker.invalid` },
    },
    error: overrides.error || null,
  };
}

function fixture(options: { link?: ReturnType<typeof generated>; status?: number; throws?: boolean } = {}) {
  const issued: unknown[] = [];
  const sent: Array<{ url: string; init: RequestInit }> = [];
  const issuer = { generateLink: async (input: unknown) => { issued.push(input); return options.link || generated(); } };
  const fetcher: typeof fetch = async (url, init) => {
    sent.push({ url: String(url), init: init || {} });
    if (options.throws) throw new Error("SYNTHETIC_SECRET_IN_PROVIDER_EXCEPTION");
    return new Response(options.status && options.status >= 400 ? "SYNTHETIC_SECRET_IN_PROVIDER_BODY" : "{}", { status: options.status || 200 });
  };
  return { input: { customer, issuer, supabaseUrl: origin, resendApiKey: "synthetic-resend-fixture", fetcher }, issued, sent };
}

test("bootstrap passwords are random, strong, and unrelated to sequential account numbers", () => {
  const passwords = Array.from({ length: 100 }, createUnsharedBootstrapPassword);
  assert.equal(new Set(passwords).size, passwords.length);
  for (const password of passwords) {
    assert.ok(password.length >= 40);
    assert.match(password, /[a-z]/); assert.match(password, /[A-Z]/); assert.match(password, /[0-9]/); assert.match(password, /!/);
    assert.notEqual(password, `Caribex${customer.accountNumber}`);
  }
});

test("provider link is bound to the new user and canonical HTTPS issuer and redirect", () => {
  const result = new URL(validateCustomerSetupLink(generated(), customer, origin)!);
  assert.equal(result.origin, origin);
  assert.equal(result.pathname, "/auth/v1/verify");
  assert.equal(result.searchParams.get("token"), token);
  assert.equal(result.searchParams.get("type"), "recovery");
  assert.equal(result.searchParams.get("redirect_to"), CUSTOMER_SETUP_REDIRECT);
  assert.equal(Array.from(result.searchParams).length, 3);
});

test("rejects links for a different auth user or recipient", () => {
  assert.equal(validateCustomerSetupLink(generated({ userId: "another-user" }), customer, origin), null);
  assert.equal(validateCustomerSetupLink(generated({ email: "other@example.invalid" }), customer, origin), null);
  assert.ok(validateCustomerSetupLink(generated({ email: "FIXTURE@EXAMPLE.INVALID" }), customer, origin));
});

test("rejects foreign hosts, insecure issuers, credentials, and incorrect endpoint paths", () => {
  for (const link of [
    `https://attacker.invalid/auth/v1/verify?token=${token}&type=recovery`,
    `http://fixture-project.supabase.co/auth/v1/verify?token=${token}&type=recovery`,
    `https://user:password@fixture-project.supabase.co/auth/v1/verify?token=${token}&type=recovery`,
    `${origin}/different?token=${token}&type=recovery`,
    `javascript:alert(1)`,
  ]) assert.equal(validateCustomerSetupLink(generated({ link }), customer, origin), null);
  assert.equal(validateCustomerSetupLink(generated(), customer, "http://fixture-project.supabase.co"), null);
});

test("rejects wrong/missing/duplicate types and short or duplicate tokens", () => {
  for (const query of [
    `token=${token}&type=magiclink`, `token=${token}`, "token=short&type=recovery",
    `token=${token}&type=recovery&type=magiclink`,
    `token=${token}&token=another_value&type=recovery`,
  ]) assert.equal(validateCustomerSetupLink(generated({ link: `${origin}/auth/v1/verify?${query}` }), customer, origin), null);
});

test("rejects malformed provider responses without leaking error content", () => {
  assert.equal(validateCustomerSetupLink({ data: null, error: null }, customer, origin), null);
  assert.equal(validateCustomerSetupLink(generated({ error: new Error("SYNTHETIC_SECRET") }), customer, origin), null);
});

test("strips provider-supplied redirects and unexpected query parameters", () => {
  const link = `${origin}/auth/v1/verify?token=${token}&type=recovery&redirect_to=https://attacker.invalid&next=https://attacker.invalid&email=other`;
  const validated = validateCustomerSetupLink(generated({ link }), customer, origin)!;
  assert.ok(!validated.includes("attacker.invalid"));
  assert.ok(!validated.includes("next="));
  assert.ok(!validated.includes("email="));
});

test("escapes every HTML special character in customer data", () => {
  assert.equal(escapeSetupHtml(`<>&\"'`), "&lt;&gt;&amp;&quot;&#39;");
  const html = renderCustomerSetupEmail({ ...customer, name: `<script>fixture</script>`, phone: `<img onerror='fixture'>`, port: `<b>port</b>` }, `${origin}/?token=fixture&x=1`);
  assert.ok(!html.includes("<script>")); assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&lt;script&gt;")); assert.ok(html.includes("&amp;x=1"));
});

test("email preserves onboarding address, order safeguards, account details and prepaid guidance", () => {
  const html = renderCustomerSetupEmail({ ...customer, accountType: "Prepaid" }, `${origin}/fixture`);
  for (const value of ["1092 NE Industrial Blvd", "Jensen Beach", "Important order requirements", "cubic-foot allowance", "Do not place the account number", CUSTOMER_PORTAL_URL, "single-use", "de un solo uso"]) assert.ok(html.includes(value));
  assert.ok(!html.includes(`Caribex${customer.accountNumber}`));
});

test("sends only to the created account recipient with a fixed sender and setup redirect", async () => {
  const f = fixture();
  assert.deepEqual(await sendCustomerPasswordSetup(f.input), { status: "sent" });
  assert.deepEqual(f.issued, [{ type: "recovery", email: customer.email, options: { redirectTo: CUSTOMER_SETUP_REDIRECT } }]);
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].url, "https://api.resend.com/emails");
  const body = JSON.parse(String(f.sent[0].init.body));
  assert.equal(body.to, customer.email); assert.equal(body.from, "info@caribexlogisticsgroup.com");
  assert.ok(body.html.includes(token));
  assert.ok(!body.html.includes("synthetic-resend-fixture"));
  assert.equal(f.sent[0].init.cache, "no-store");
  assert.ok(f.sent[0].init.signal instanceof AbortSignal);
});

test("missing email configuration causes no provider calls", async () => {
  const f = fixture();
  assert.deepEqual(await sendCustomerPasswordSetup({ ...f.input, resendApiKey: "" }), { status: "failed", reason: "configuration_missing" });
  assert.equal(f.issued.length, 0); assert.equal(f.sent.length, 0);
});

test("identity mismatch does not send an email", async () => {
  const f = fixture({ link: generated({ userId: "another-user" }) });
  assert.deepEqual(await sendCustomerPasswordSetup(f.input), { status: "failed", reason: "invalid_provider_link" });
  assert.equal(f.sent.length, 0);
});

test("link generation errors cause no email and expose only a fixed failure reason", async () => {
  const f = fixture({ link: generated({ error: { message: "SYNTHETIC_SECRET", token } }) });
  const result = await sendCustomerPasswordSetup(f.input);
  assert.deepEqual(result, { status: "failed", reason: "provider_failure" });
  assert.ok(!JSON.stringify(result).includes(token)); assert.equal(f.sent.length, 0);
});

test("email transport rejection and thrown exceptions return safe retry guidance status", async () => {
  for (const options of [{ status: 429 }, { status: 500 }, { throws: true }]) {
    const f = fixture(options);
    assert.deepEqual(await sendCustomerPasswordSetup(f.input), { status: "failed", reason: "provider_failure" });
    assert.equal(f.sent.length, 1);
  }
});

test("logs never contain recipient, provider key, setup link, or exception body", async () => {
  const original = console.info;
  const logs: unknown[] = [];
  console.info = (...args: unknown[]) => { logs.push(args); };
  try {
    await sendCustomerPasswordSetup(fixture().input);
    await sendCustomerPasswordSetup(fixture({ throws: true }).input);
  } finally { console.info = original; }
  const output = JSON.stringify(logs);
  for (const secret of [token, customer.email, "synthetic-resend-fixture", "SYNTHETIC_SECRET"]) assert.ok(!output.includes(secret));
  assert.ok(output.includes("customer_setup_email_sent")); assert.ok(output.includes("customer_setup_email_failed"));
});

test("signup caller has no password response handling, duplicate email call, or password display", () => {
  const source = readFileSync(new URL("../app/login/numeroCliente.tsx", import.meta.url), "utf8");
  assert.ok(!source.includes("initialPassword")); assert.ok(!source.includes("/api/send-client-number"));
  assert.ok(!source.includes("Your initial password")); assert.ok(source.includes("setupEmailStatus"));
});

test("signup route leaves expiry and consumption to Supabase rather than inventing reusable links", () => {
  const source = readFileSync(new URL("./customer-password-setup.ts", import.meta.url), "utf8");
  assert.match(source, /type: "recovery"/);
  assert.ok(!source.includes("email_otp")); assert.ok(!source.includes("jwt.sign"));
  const route = readFileSync(new URL("../app/api/customer-accounts/route.ts", import.meta.url), "utf8");
  assert.ok(!route.includes("initialPassword")); assert.match(route, /createUnsharedBootstrapPassword\(\)/);
  assert.match(route, /auth\.admin\.deleteUser\(authData\.user\.id\)/);
});
