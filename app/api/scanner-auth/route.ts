import { createHash, randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { approvedWorkflowRoles, resolveScannerPermissions, WORKFLOW_ROLES, type WorkflowRole } from "../../../lib/scanner-permissions";
import { isScannerSessionExpired, SCANNER_SESSION_EXPIRED_MESSAGE } from "../../../lib/scanner-session";

export const dynamic = "force-dynamic";

function legacyApprovedRoles(value: unknown): WorkflowRole[] {
  if (Array.isArray(value)) return value.filter((role): role is WorkflowRole => typeof role === "string" && (WORKFLOW_ROLES as readonly string[]).includes(role));
  if (typeof value === "string") {
    const roles = value.split(/[,|;]/).map((role) => role.trim()).filter(Boolean);
    return roles.flatMap((role) => WORKFLOW_ROLES.filter((candidate) => candidate.toLowerCase() === role.toLowerCase()));
  }
    return [];
}

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

function hashScannerSession(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function POST(request: Request) {
  try {
    const supabase = adminClient();
    const body = await request.json();
    const email = String(body?.email || "").trim().toLowerCase();
    const password = String(body?.password || "");
    const refreshToken = String(body?.refresh_token || "");
    const deviceLabel = String(body?.device_label || "Caribex scanner").trim().slice(0, 120);
    const devicePlatform = String(body?.device_platform || "web").trim().slice(0, 60);
    const appVersion = String(body?.app_version || "web").trim().slice(0, 60);
    const authClient = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });

    const result = refreshToken
      ? await authClient.auth.refreshSession({ refresh_token: refreshToken })
      : await authClient.auth.signInWithPassword({ email, password });
    if (result.error || !result.data.session || !result.data.user) return NextResponse.json({ error: result.error?.message || "Invalid login" }, { status: 401 });

    const userId = result.data.user.id;
    const [{ data: admin }, { data: staff }] = await Promise.all([
      supabase.from("administradores").select("id, rol").eq("id", userId).maybeSingle(),
      supabase.from("personal").select("id, nombre, nombre_personal, rol, permissions").eq("id", userId).maybeSingle(),
    ]);
    if (!admin && !staff) return NextResponse.json({ error: "This account is not authorized for warehouse workflow access" }, { status: 403 });

    if (refreshToken) {
      const { data: priorSession, error: priorSessionError } = await supabase
        .from("scanner_active_sessions")
        .select("last_seen_at, revoked_at")
        .eq("user_id", userId)
        .maybeSingle();
      if (priorSessionError) throw priorSessionError;
      if (priorSession?.revoked_at || isScannerSessionExpired(priorSession?.last_seen_at)) {
        await supabase
          .from("scanner_active_sessions")
          .update({ revoked_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq("user_id", userId)
          .is("revoked_at", null);
        return NextResponse.json({ error: SCANNER_SESSION_EXPIRED_MESSAGE }, { status: 401 });
      }
    }

    // One active scanner per account: upserting replaces the previous phone's
    // session hash, so its next authenticated request is rejected.
    const scannerSessionToken = randomBytes(32).toString("hex");
    const { error: sessionError } = await supabase.from("scanner_active_sessions").upsert({
      user_id: userId,
      session_hash: hashScannerSession(scannerSessionToken),
      device_label: deviceLabel || "Caribex scanner",
      device_platform: devicePlatform || "web",
      app_version: appVersion || "web",
      user_agent: request.headers.get("user-agent")?.slice(0, 500) || null,
      last_seen_at: new Date().toISOString(),
      revoked_at: null,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" });
    if (sessionError) throw sessionError;

    const operatorName = admin
      ? "Admin"
      : staff?.nombre || staff?.nombre_personal ||
        (result.data.user.user_metadata?.full_name as string | undefined) ||
        result.data.user.email ||
        "Staff";
    const permissions = resolveScannerPermissions(staff?.permissions, Boolean(admin));
    const hasGranularWorkflow = Boolean(staff?.permissions && typeof staff.permissions === "object" && Object.keys(staff.permissions).some((key) => key.startsWith("workflow_")));
    const approved_roles = hasGranularWorkflow || Boolean(admin)
      ? approvedWorkflowRoles(staff?.permissions, Boolean(admin))
      : staff?.permissions && typeof staff.permissions === "object" && (staff.permissions as { shipment_workflow?: unknown }).shipment_workflow === true
        ? WORKFLOW_ROLES
        : legacyApprovedRoles(staff?.rol);

    return NextResponse.json({
      session: { access_token: result.data.session.access_token, refresh_token: result.data.session.refresh_token, scanner_session_token: scannerSessionToken },
      operator: operatorName,
      role: admin ? "admin" : "staff",
      approved_roles,
      permissions,
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Authentication failed" }, { status: 500 });
  }
}
