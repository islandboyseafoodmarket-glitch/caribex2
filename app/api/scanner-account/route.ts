import {
  createAdminClient,
  createPublicAuthClient,
  jsonResponse,
  normalizeEmail,
  publicOrigin,
  requireStaffOrAdmin,
} from "../../../lib/scanner-api";
import { enforceWorkplaceRateLimit, readWorkplaceJson } from "../../../lib/workplace-rate-limit";
import { secureLog } from "../../../lib/secure-logger";

export const dynamic = "force-dynamic";

const GENERIC_RESET_MESSAGE = "If an account matches that email, a password reset link has been sent.";
const RESET_REDIRECT = "/?recovery=1";

const AUTH_ERROR_STATUSES = new Map<string, number>([
  ["Authentication is required", 401],
  ["Invalid authentication token", 401],
  ["Staff access is required", 403],
  ["Scanner session is missing. Sign in again.", 401],
  ["This scanner session was replaced by a newer sign-in. Please sign in again.", 401],
]);

function invalidJsonResponse(): Response {
  return jsonResponse({ error: "A JSON object is required" }, { status: 400 });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    // The helper rejects malformed and over-8 KiB bodies before any action
    // classification or limiter/store work. Do not fall back to request.json().
    body = await readWorkplaceJson(request);
  } catch {
    return invalidJsonResponse();
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) return invalidJsonResponse();

  const payload = body as Record<string, unknown>;
  const action = payload.action;
  if (action !== "password_reset" && action !== "password_change" && action !== "sign_out") {
    return jsonResponse({ error: "action must be password_reset, password_change, or sign_out" }, { status: 400 });
  }

  try {
    // Logout is deliberately independent of the workplace rate-limit store.
    // It must remain available even when the limiter backend is unavailable.
    if (action === "sign_out") {
      const supabase = createAdminClient();
      await requireStaffOrAdmin(request, supabase);
      const token = (request.headers.get("authorization") || "").slice("Bearer ".length).trim();
      const { error } = await supabase.auth.admin.signOut(token, "local");
      if (error) throw error;
      return jsonResponse({ success: true, message: "Signed out." });
    }

    if (action === "password_reset") {
      const email = normalizeEmail(payload.email);
      if (!email || email.length > 254) return jsonResponse({ error: "email must be a valid email address" }, { status: 400 });

      const limited = await enforceWorkplaceRateLimit("password_reset", { email, request });
      if (limited) return limited;

      const authClient = createPublicAuthClient();
      const { error } = await authClient.auth.resetPasswordForEmail(email, {
        redirectTo: `${publicOrigin()}${RESET_REDIRECT}`,
      });
      if (error) {
        // Preserve the generic reset response and never expose provider text.
        secureLog("auth_request_completed", { status: 502, reason: "provider_failure" });
      }
      return jsonResponse({ success: true, message: GENERIC_RESET_MESSAGE });
    }

    if (typeof payload.current_password !== "string" || !payload.current_password) {
      return jsonResponse({ error: "current_password is required" }, { status: 400 });
    }
    if (typeof payload.new_password !== "string" || payload.new_password.length < 8) {
      return jsonResponse({ error: "new_password must be at least 8 characters" }, { status: 400 });
    }
    if (payload.new_password.length > 256) {
      return jsonResponse({ error: "new_password is too long" }, { status: 400 });
    }

    const supabase = createAdminClient();
    // This verifies both the staff/admin role and the active scanner session
    // before deriving the limiter key from a stable authenticated user id.
    const actor = await requireStaffOrAdmin(request, supabase);
    if (!actor.user.email) return jsonResponse({ error: "Authenticated account has no email address" }, { status: 400 });

    const limited = await enforceWorkplaceRateLimit("password_change", {
      userId: actor.user.id,
      request,
    });
    if (limited) return limited;

    const verificationClient = createPublicAuthClient();
    const { error: verificationError } = await verificationClient.auth.signInWithPassword({
      email: actor.user.email,
      password: payload.current_password,
    });
    if (verificationError) return jsonResponse({ error: "Current password is incorrect" }, { status: 401 });

    const { error: updateError } = await supabase.auth.admin.updateUserById(actor.user.id, {
      password: payload.new_password,
    });
    if (updateError) throw updateError;

    return jsonResponse({ success: true, message: "Password changed successfully." });
  } catch (error) {
    const authStatus = error instanceof Error ? AUTH_ERROR_STATUSES.get(error.message) : undefined;
    if (authStatus && error instanceof Error) {
      const response = jsonResponse({ error: error.message }, { status: authStatus });
      secureLog("auth_request_completed", { status: response.status, reason: "validation_failure" });
      return response;
    }
    secureLog("auth_request_completed", { status: 500, reason: "unexpected_failure" });
    return jsonResponse({ error: "Account action could not be completed" }, { status: 500 });
  }
}
