import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "crypto";
import { isScannerSessionExpired, SCANNER_SESSION_EXPIRED_MESSAGE } from "./scanner-session";

export const WORKFLOW_ROLES = ["Receiving", "Check In", "Container Unloading", "Client Pickup"] as const;
export type WorkflowRole = (typeof WORKFLOW_ROLES)[number];

export const SCANNER_PERMISSION_KEYS = [
  "workflow_receiving",
  "workflow_check_in",
  "workflow_container_unloading",
  "workflow_client_pickup",
  "admin_customer_lookup",
  "customer_notes_read",
  "admin_send_to_ferry",
  "admin_return_from_ferry",
  "admin_reverse_pickup",
  "admin_update_ferry_booking",
  "shipment_add_operational_fee",
  "shipment_edit_billing",
  "shipment_reassign_customer",
  "shipment_delete_or_archive",
] as const;
export type ScannerPermissionKey = (typeof SCANNER_PERMISSION_KEYS)[number];
export type ScannerPermissions = Record<ScannerPermissionKey, boolean>;

const GRANULAR_KEYS = new Set<string>(SCANNER_PERMISSION_KEYS);

export const DEFAULT_SCANNER_PERMISSIONS: ScannerPermissions = {
  workflow_receiving: false,
  workflow_check_in: false,
  workflow_container_unloading: false,
  workflow_client_pickup: false,
  admin_customer_lookup: false,
  customer_notes_read: false,
  admin_send_to_ferry: false,
  admin_return_from_ferry: false,
  admin_reverse_pickup: false,
  admin_update_ferry_booking: false,
  shipment_add_operational_fee: false,
  shipment_edit_billing: false,
  shipment_reassign_customer: false,
  shipment_delete_or_archive: false,
};

export function resolveScannerPermissions(raw: unknown, isAdmin = false): ScannerPermissions {
  if (isAdmin) return Object.fromEntries(SCANNER_PERMISSION_KEYS.map((key) => [key, true])) as ScannerPermissions;
  const source = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const hasGranular = SCANNER_PERMISSION_KEYS.some((key) => Object.prototype.hasOwnProperty.call(source, key));
  const permissions = { ...DEFAULT_SCANNER_PERMISSIONS };
  if (hasGranular) {
    for (const key of SCANNER_PERMISSION_KEYS) permissions[key] = source[key] === true;
    return permissions;
  }
  // Existing staff records only had shipment_workflow. Preserve their stage
  // access until an administrator saves granular settings for that person.
  if (source.shipment_workflow === true) {
    permissions.workflow_receiving = true;
    permissions.workflow_check_in = true;
    permissions.workflow_container_unloading = true;
    permissions.workflow_client_pickup = true;
    permissions.admin_customer_lookup = true;
    permissions.admin_send_to_ferry = true;
    permissions.shipment_add_operational_fee = true;
  }
  return permissions;
}

export function approvedWorkflowRoles(raw: unknown, isAdmin = false): WorkflowRole[] {
  const permissions = resolveScannerPermissions(raw, isAdmin);
  return WORKFLOW_ROLES.filter((role) => {
    const key: ScannerPermissionKey = role === "Receiving"
      ? "workflow_receiving"
      : role === "Check In"
        ? "workflow_check_in"
        : role === "Container Unloading"
          ? "workflow_container_unloading"
          : "workflow_client_pickup";
    return permissions[key];
  });
}

type AuthenticatedScannerActor = {
  user: { id: string; email?: string | null; user_metadata?: Record<string, unknown> };
  role: "admin" | "staff";
  name: string;
  permissions: ScannerPermissions;
};

function bearerToken(request: Request): string | null {
  const value = request.headers.get("authorization") || "";
  return value.startsWith("Bearer ") ? value.slice(7).trim() || null : null;
}

export async function requireScannerActor(request: Request, supabase: SupabaseClient, options: { requireScannerSession?: boolean } = {}): Promise<AuthenticatedScannerActor> {
  const token = bearerToken(request);
  if (!token) throw new Error("Authentication is required");
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData.user) throw new Error("Invalid authentication token");
  const [{ data: admin }, { data: staff }] = await Promise.all([
    supabase.from("administradores").select("id").eq("id", authData.user.id).maybeSingle(),
    supabase.from("personal").select("id, permissions").eq("id", authData.user.id).maybeSingle(),
  ]);
  if (!admin && !staff) throw new Error("Staff access is required");
  if (options.requireScannerSession !== false) {
    const sessionToken = request.headers.get("x-scanner-session")?.trim();
    if (!sessionToken) throw new Error("Scanner session is missing. Sign in again.");
    const { data: activeSession, error: sessionError } = await supabase
      .from("scanner_active_sessions")
      .select("session_hash, last_seen_at, revoked_at")
      .eq("user_id", authData.user.id)
      .maybeSingle();
    if (sessionError || activeSession?.revoked_at || activeSession?.session_hash !== createHash("sha256").update(sessionToken).digest("hex")) {
      throw new Error("This scanner session was replaced by a newer sign-in. Please sign in again.");
    }
    if (isScannerSessionExpired(activeSession?.last_seen_at)) {
      await supabase
        .from("scanner_active_sessions")
        .update({ revoked_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("user_id", authData.user.id)
        .is("revoked_at", null);
      throw new Error(SCANNER_SESSION_EXPIRED_MESSAGE);
    }
    await supabase
      .from("scanner_active_sessions")
      .update({ last_seen_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("user_id", authData.user.id)
      .is("revoked_at", null);
  }
  return {
    user: authData.user,
    role: admin ? "admin" : "staff",
    name: admin ? "Admin" : (authData.user.email || "Staff"),
    permissions: resolveScannerPermissions(staff?.permissions, Boolean(admin)),
  };
}

export async function requireScannerPermission(request: Request, supabase: SupabaseClient, permission: ScannerPermissionKey, options: { requireScannerSession?: boolean } = {}) {
  const actor = await requireScannerActor(request, supabase, options);
  if (!actor.permissions[permission]) throw new Error(`Access denied: ${permission.replaceAll("_", " ")} permission is required`);
  return actor;
}

export function scannerPermissionErrorStatus(message: string): number {
  return /authentication|token|session/i.test(message) ? 401 : /access denied|permission is required/i.test(message) ? 403 : 500;
}
