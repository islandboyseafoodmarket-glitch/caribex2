import { createAdminClient, jsonResponse, authErrorResponse, requireAdmin } from "../../../../lib/scanner-api";

export const dynamic = "force-dynamic";

function sessionState(lastSeenAt: string | null, revokedAt: string | null) {
  if (revokedAt) return "revoked" as const;
  if (!lastSeenAt) return "unknown" as const;
  const ageMs = Date.now() - new Date(lastSeenAt).getTime();
  if (ageMs <= 2 * 60 * 1000) return "active" as const;
  if (ageMs <= 15 * 60 * 1000) return "idle" as const;
  return "stale" as const;
}

export async function GET(request: Request) {
  try {
    const supabase = createAdminClient();
    await requireAdmin(request, supabase);
    const { data, error } = await supabase
      .from("scanner_active_sessions")
      .select("user_id, device_label, device_platform, app_version, user_agent, created_at, updated_at, last_seen_at, revoked_at")
      .order("last_seen_at", { ascending: false, nullsFirst: false })
      .limit(200);
    if (error) throw error;
    const userIds = (data || []).map((row) => row.user_id).filter(Boolean);
    const [{ data: staff }, { data: admins }] = await Promise.all([
      userIds.length ? supabase.from("personal").select("id, nombre, nombre_personal, rol").in("id", userIds) : Promise.resolve({ data: [] as any[] }),
      userIds.length ? supabase.from("administradores").select("id, rol").in("id", userIds) : Promise.resolve({ data: [] as any[] }),
    ]);
    const people = new Map<string, any>();
    for (const person of [...(staff || []), ...(admins || [])]) people.set(String(person.id), person);
    return jsonResponse({ sessions: (data || []).map((row) => {
      const person = people.get(String(row.user_id));
      const isAdmin = admins?.some((admin) => String(admin.id) === String(row.user_id)) || false;
      return {
        user_id: row.user_id,
        operator: person?.nombre || person?.nombre_personal || (isAdmin ? "Admin" : "Unknown operator"),
        role: isAdmin ? "admin" : "staff",
        device_label: row.device_label || "Caribex scanner",
        device_platform: row.device_platform || "web",
        app_version: row.app_version || "unknown",
        created_at: row.created_at,
        last_seen_at: row.last_seen_at || row.updated_at,
        state: sessionState(row.last_seen_at || row.updated_at, row.revoked_at),
        revoked_at: row.revoked_at,
      };
    }) });
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const supabase = createAdminClient();
    const actor = await requireAdmin(request, supabase);
    const body = await request.json();
    const userId = String(body?.user_id || "").trim();
    const action = String(body?.action || "revoke").trim();
    if (!userId || action !== "revoke") return jsonResponse({ error: "user_id and action=revoke are required" }, { status: 400 });
    const { error } = await supabase
      .from("scanner_active_sessions")
      .update({ revoked_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("user_id", userId)
      .is("revoked_at", null);
    if (error) throw error;
    await supabase.from("staff_action_logs").insert({
      actor_id: actor.user.id,
      actor_name: "Admin",
      actor_email: actor.user.email || null,
      actor_role: "admin",
      action: "scanner_session_revoked",
      entity_type: "scanner_active_sessions",
      entity_id: userId,
      success: true,
      details: { target_user_id: userId },
      user_agent: request.headers.get("user-agent") || null,
    });
    return jsonResponse({ ok: true });
  } catch (error) {
    return authErrorResponse(error);
  }
}
