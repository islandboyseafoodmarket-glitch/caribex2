import {
  createAdminClient,
  jsonResponse,
  normalizeEmail,
  resolveScannerActor,
} from "../../../lib/scanner-api";
import {
  enforceWorkplaceRateLimit,
  readWorkplaceJson,
  trustedWorkplaceIp,
} from "../../../lib/workplace-rate-limit";
import { secureLog } from "../../../lib/secure-logger";

export const dynamic = "force-dynamic";

const MAX_MESSAGE_LENGTH = 4000;
const MAX_APP_VERSION_LENGTH = 80;
const MAX_USER_AGENT_LENGTH = 500;

function invalidJsonResponse(): Response {
  return jsonResponse({ error: "A JSON object is required" }, { status: 400 });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    // The shared helper enforces the 8 KiB JSON body bound before validation,
    // actor lookup, rate limiting, or database work.
    body = await readWorkplaceJson(request);
  } catch {
    return invalidJsonResponse();
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) return invalidJsonResponse();

  const payload = body as Record<string, unknown>;
  const message = typeof payload.message === "string" ? payload.message.trim() : "";
  const appVersion = typeof payload.app_version === "string" ? payload.app_version.trim() : "";
  const emailValue = payload.email === undefined || payload.email === null ? null : normalizeEmail(payload.email);

  // Validate before resolving an actor or consuming an anonymous IP budget.
  if (!message || message.length > MAX_MESSAGE_LENGTH) {
    return jsonResponse({ error: `message is required and must be at most ${MAX_MESSAGE_LENGTH} characters` }, { status: 400 });
  }
  if (!appVersion || appVersion.length > MAX_APP_VERSION_LENGTH) {
    return jsonResponse({ error: `app_version is required and must be at most ${MAX_APP_VERSION_LENGTH} characters` }, { status: 400 });
  }
  if (payload.email !== undefined && payload.email !== null && !emailValue) {
    return jsonResponse({ error: "email must be a valid email address" }, { status: 400 });
  }

  try {
    const supabase = createAdminClient();
    const actor = await resolveScannerActor(request, supabase);
    const limited = actor.authenticated && actor.actorId
      ? await enforceWorkplaceRateLimit("support", { userId: actor.actorId, request })
      : await enforceWorkplaceRateLimit("support", { request });
    if (limited) return limited;

    const { data, error } = await supabase
      .from("staff_action_logs")
      .insert({
        actor_id: actor.actorId,
        actor_name: actor.actorName,
        actor_email: actor.actorEmail,
        actor_role: actor.actorRole,
        action: "mobile_support_report",
        entity_type: "mobile_support_report",
        entity_id: null,
        success: true,
        details: {
          source: "mobile_welcome_screen",
          report_message: message,
          app_version: appVersion,
          submitted_email: emailValue,
          authenticated_actor: actor.authenticated,
        },
        ip_address: trustedWorkplaceIp(request),
        user_agent: request.headers.get("user-agent")?.slice(0, MAX_USER_AGENT_LENGTH) || null,
      })
      .select("id")
      .single();

    if (error || !data?.id) {
      secureLog("auth_request_completed", { status: 500, reason: "database_failure" });
      throw error || new Error("Support report could not be saved");
    }
    return jsonResponse({ success: true, id: data.id });
  } catch {
    secureLog("auth_request_completed", { status: 500, reason: "unexpected_failure" });
    return jsonResponse({ error: "Support report could not be saved" }, { status: 500 });
  }
}
