import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { requireScannerPermission, scannerPermissionErrorStatus } from "@/lib/scanner-permissions";

export const dynamic = "force-dynamic";

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
  });
}

function errorResponse(error: unknown) {
  const databaseError = error as { code?: string; message?: string };
  const message = error instanceof Error ? error.message : databaseError?.message || "Unexpected error";
  if (["42P01", "42703", "42883", "PGRST202", "PGRST205"].includes(String(databaseError?.code || ""))) return NextResponse.json({ error: "The atomic workflow billing migration is required", code: "INVOICE_BILLING_MIGRATION_REQUIRED" }, { status: 503 });
  if (/INVOICE_PAYMENT_LOCKED|INVOICE_CONCURRENT_CHANGE|INVOICE_BILLING_REVIEW_REQUIRED|INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED|INVOICE_ISSUED/i.test(message) || databaseError?.code === "23505") {
    return NextResponse.json({ error: message }, { status: 409 });
  }
  if (/INVALID_BILLING_INPUT/.test(message) || databaseError?.code === "22023") return NextResponse.json({ error: message, code: "INVALID_BILLING_INPUT" }, { status: 400 });
  return NextResponse.json({ error: message }, { status: scannerPermissionErrorStatus(message) });
}

function normalizeIds(value: unknown) {
  return Array.from(new Set((Array.isArray(value) ? value : []).map((id) => String(id ?? "").trim()).filter(Boolean)));
}

export async function POST(request: Request) {
  try {
    const supabase = adminClient();
    const actor = await requireScannerPermission(request, supabase, "workflow_check_in");
    const body = await request.json();
    const boxId = String(body?.box_id || "").trim();
    const childIds = normalizeIds(body?.child_ids);
    const customerId = String(body?.customer_id || "").trim() || null;
    const children = Array.isArray(body?.children) ? body.children : [];
    const expectedTotals = Array.isArray(body?.expected_totals) ? body.expected_totals : [];
    if (!boxId || !childIds.length) return NextResponse.json({ error: "Select one BOX and at least one PACKAGE" }, { status: 400 });
    // Older APKs submit IDs only. The RPC derives missing details from locked
    // saved check-ins; a mobile update is not required to duplicate fee math.
    if (children.length > 0 && children.length !== childIds.length) {
      return NextResponse.json({ error: "Complete child billing details are required; consolidation was not applied", code: "CONSOLIDATION_BILLING_PAYLOAD_REQUIRED" }, { status: 400 });
    }
    const childIdSet = new Set(childIds);
    const normalizedChildren = children.map((child: any) => ({
      id: String(child?.id || "").trim(),
      height: child?.height ?? child?.alto ?? null,
      width: child?.width ?? child?.ancho ?? null,
      length: child?.length ?? child?.largo ?? null,
      weight: child?.weight ?? child?.peso ?? null,
      charges: Array.isArray(child?.charges) ? child.charges : String(child?.charges || child?.cargos_adicionales || "").split(",").map((value: string) => value.trim()).filter(Boolean),
      handling_enabled: child?.handling_enabled === false ? false : true,
      handling_rate_snapshot: child?.handling_rate_snapshot == null ? null : Number(child.handling_rate_snapshot),
      billing_calculation_version: child?.billing_calculation_version || null,
      lines: Array.isArray(child?.lines) ? child.lines : [],
    }));
    if (normalizedChildren.some((child: any) => !child.id || !childIdSet.has(child.id) || typeof child.handling_enabled !== "boolean")) {
      return NextResponse.json({ error: "Child billing details do not match the selected packages", code: "INVALID_BILLING_INPUT" }, { status: 400 });
    }

    const { data, error } = await supabase.rpc("apply_scanner_consolidation", {
      p_actor_id: actor.user.id,
      p_box_id: boxId,
      p_child_ids: childIds,
      p_customer_id: customerId,
      p_expected_status: "Recibido",
      p_consolidation_fee: null,
      p_children: normalizedChildren,
      p_expected_totals: expectedTotals,
    });
    if (error) throw error;
    return NextResponse.json({ ok: true, box_id: boxId, child_ids: childIds, ...(data && typeof data === "object" ? data : {}) });
  } catch (error) {
    return errorResponse(error);
  }
}
