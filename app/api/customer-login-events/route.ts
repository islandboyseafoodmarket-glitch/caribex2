import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { checkRateLimit } from "../../../lib/scanner-api";
import { secureLog } from "../../../lib/secure-logger";
import {
  normalizeCustomerLoginEmail,
  parseCustomerLoginTelemetryBody,
  readBoundedCustomerLoginJson,
  MAX_CUSTOMER_LOGIN_BEARER_TOKEN_LENGTH,
  type CustomerLoginTelemetryInput,
} from "../../../lib/customer-login-telemetry";

export const dynamic = "force-dynamic";

const CUSTOMER_LOGIN_GLOBAL_RATE_LIMIT_KEY = "customer-login-telemetry:global";
const CUSTOMER_LOGIN_GLOBAL_RATE_LIMIT = 120;
const CUSTOMER_LOGIN_RATE_LIMIT_WINDOW_MS = 60_000;

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

function okResponse() {
  return NextResponse.json({ ok: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
}

function bearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+(\S+)$/i);
  const token = match?.[1] || "";
  return token.length > 0 && token.length <= MAX_CUSTOMER_LOGIN_BEARER_TOKEN_LENGTH ? token : null;
}

type LoginEventRow = {
  email: string;
  customer_name: string | null;
  account_number: number | null;
  event_type: "login_attempt" | "login_failure" | "login_success";
  success: boolean;
  reason: string | null;
  // No trusted proxy configuration exists in this application. These stay
  // null rather than treating caller-controlled headers as identity metadata.
  ip_address: null;
  user_agent: null;
};

async function insertLoginEvent(supabase: ReturnType<typeof adminClient>, row: LoginEventRow): Promise<void> {
  try {
    const { error } = await supabase.from("customer_portal_login_events").insert(row);
    if (error) {
      secureLog("auth_request_completed", { status: 500, hasUser: row.success, reason: "database_failure" });
    }
  } catch {
    secureLog("auth_request_completed", { status: 500, hasUser: row.success, reason: "database_failure" });
  }
}

function unauthenticatedRow(input: CustomerLoginTelemetryInput): LoginEventRow {
  return {
    email: input.email,
    customer_name: null,
    account_number: null,
    event_type: input.eventType === "login_failure" ? "login_failure" : "login_attempt",
    success: false,
    reason: "unverified_attempt",
    ip_address: null,
    user_agent: null,
  };
}

export async function POST(request: Request) {
  try {
    let input: CustomerLoginTelemetryInput | null;
    try {
      const body = await readBoundedCustomerLoginJson(request);
      input = parseCustomerLoginTelemetryBody(body);
    } catch {
      secureLog("auth_request_completed", { status: 400, hasUser: false, reason: "validation_failure" });
      return okResponse();
    }

    if (!input) {
      secureLog("auth_request_completed", { status: 400, hasUser: false, reason: "validation_failure" });
      return okResponse();
    }

    // Best-effort per-instance admission runs before the per-email key and
    // before any Supabase client/Auth/DB work. This keeps unique-email bucket
    // creation bounded within the window; durable/global throttling belongs at
    // the gateway, not in this process-local guard.
    const globalRateLimit = checkRateLimit(
      CUSTOMER_LOGIN_GLOBAL_RATE_LIMIT_KEY,
      CUSTOMER_LOGIN_GLOBAL_RATE_LIMIT,
      CUSTOMER_LOGIN_RATE_LIMIT_WINDOW_MS,
    );
    if (!globalRateLimit.allowed) {
      secureLog("auth_request_completed", { status: 429, hasUser: false, reason: "validation_failure" });
      return okResponse();
    }

    // Deliberately use only the normalized, bounded body email; never use an
    // untrusted header as identity metadata or as a rate-limit key.
    const emailRateLimit = checkRateLimit(
      `customer-login-telemetry:${input.email}`,
      30,
      CUSTOMER_LOGIN_RATE_LIMIT_WINDOW_MS,
    );
    if (!emailRateLimit.allowed) {
      secureLog("auth_request_completed", { status: 429, hasUser: false, reason: "validation_failure" });
      return okResponse();
    }

    const supabase = adminClient();
    const token = bearerToken(request);
    if (!token) {
      await insertLoginEvent(supabase, unauthenticatedRow(input));
      secureLog("auth_request_completed", { status: 200, hasUser: false, reason: "validation_failure" });
      return okResponse();
    }

    let authData: { id: string; email?: string | null } | null = null;
    try {
      const { data, error } = await supabase.auth.getUser(token);
      if (!error && data.user?.id) authData = { id: data.user.id, email: data.user.email };
    } catch {
      authData = null;
    }

    if (!authData) {
      await insertLoginEvent(supabase, unauthenticatedRow(input));
      secureLog("auth_request_completed", { status: 401, hasUser: false, reason: "provider_failure" });
      return okResponse();
    }

    const trustedEmail = normalizeCustomerLoginEmail(authData.email);
    // Supabase Auth normally provides an email. If it does not, do not fall
    // back to the caller's email: the request body cannot establish identity.
    if (!trustedEmail) {
      await insertLoginEvent(supabase, {
        email: input.email,
        customer_name: null,
        account_number: null,
        event_type: "login_failure",
        success: false,
        reason: "validation_failure",
        ip_address: null,
        user_agent: null,
      });
      secureLog("auth_request_completed", { status: 422, hasUser: true, reason: "validation_failure" });
      return okResponse();
    }

    let customer: { nombre?: string | null; numero_cliente?: number | null } | null = null;
    try {
      const result = await supabase
        .from("numero_cliente")
        .select("nombre, numero_cliente")
        .eq("auth_user_id", authData.id)
        .maybeSingle();
      if (result.error) {
        await insertLoginEvent(supabase, {
          email: trustedEmail,
          customer_name: null,
          account_number: null,
          event_type: "login_failure",
          success: false,
          reason: "database_failure",
          ip_address: null,
          user_agent: null,
        });
        secureLog("auth_request_completed", { status: 500, hasUser: true, reason: "database_failure" });
        return okResponse();
      }
      customer = result.data;
    } catch {
      await insertLoginEvent(supabase, {
        email: trustedEmail,
        customer_name: null,
        account_number: null,
        event_type: "login_failure",
        success: false,
        reason: "database_failure",
        ip_address: null,
        user_agent: null,
      });
      secureLog("auth_request_completed", { status: 500, hasUser: true, reason: "database_failure" });
      return okResponse();
    }

    if (!customer) {
      await insertLoginEvent(supabase, {
        email: trustedEmail,
        customer_name: null,
        account_number: null,
        event_type: "login_failure",
        success: false,
        reason: "invalid_provider_link",
        ip_address: null,
        user_agent: null,
      });
      secureLog("auth_request_completed", { status: 403, hasUser: true, reason: "invalid_provider_link" });
      return okResponse();
    }

    const isSuccessClaim = input.eventType === "login_success";
    await insertLoginEvent(supabase, {
      email: trustedEmail,
      customer_name: typeof customer.nombre === "string" ? customer.nombre : null,
      account_number: typeof customer.numero_cliente === "number" ? customer.numero_cliente : null,
      event_type: isSuccessClaim ? "login_success" : input.eventType,
      success: isSuccessClaim,
      // A client-provided failure/attempt reason is never proof. Keep the
      // verified identity enrichment but record those events as non-success.
      reason: isSuccessClaim ? null : "unverified_attempt",
      ip_address: null,
      user_agent: null,
    });
    secureLog("auth_request_completed", { status: 200, hasUser: true });
    return okResponse();
  } catch {
    // Public telemetry is non-blocking and must not expose configuration,
    // provider, database, token, or caller-supplied error text.
    secureLog("auth_request_completed", { status: 500, hasUser: false, reason: "unexpected_failure" });
    return okResponse();
  }
}
