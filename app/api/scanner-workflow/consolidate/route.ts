import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { DATABASE_STATUS } from "@/lib/shipping-rules";
import { requireScannerPermission, scannerPermissionErrorStatus } from "@/lib/scanner-permissions";
import { getInvoicePricingSettings } from "@/lib/invoice-settings-server";
import { calculateWorkflowBilling, formatConsolidationFeeCharge, isConsolidationFeeCharge } from "@/lib/workflow-billing";

export const dynamic = "force-dynamic";

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }),
    },
  });
}

function normalizeCustomerId(value: unknown) {
  const normalized = String(value ?? "").trim();
  return normalized || null;
}

async function requireStaff(request: Request, supabase: SupabaseClient) {
  const actor = await requireScannerPermission(request, supabase, "workflow_check_in");
  return { user: actor.user, role: actor.role };
}

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "Unexpected error";
  return NextResponse.json({ error: message }, { status: scannerPermissionErrorStatus(message) });
}

async function saveCheckinRelationship(
  supabase: SupabaseClient,
  paqueteId: string,
  values: {
    parent_box_id?: string | null;
    numero_cliente_id?: string | null;
    consolidacion: boolean;
    cargos_adicionales?: string | null;
  },
) {
  const { data: existing, error: lookupError } = await supabase
    .from("paquetes_checkin")
    .select("id")
    .eq("paquete_id", paqueteId)
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (existing?.id) {
    const { error } = await supabase.from("paquetes_checkin").update(values).eq("id", existing.id);
    if (error) throw error;
    return;
  }
  const { error } = await supabase.from("paquetes_checkin").insert({ paquete_id: paqueteId, ...values });
  if (error) throw error;
}

export async function POST(request: Request) {
  try {
    const supabase = adminClient();
    const actor = await requireStaff(request, supabase);
    const body = await request.json();
    const boxId = String(body?.box_id || "").trim();
    const rawChildIds = (Array.isArray(body?.child_ids) ? body.child_ids : [])
      .map((id: unknown) => String(id ?? "").trim())
      .filter(Boolean);
    const childIds = Array.from(new Set(rawChildIds));
    const customerId = normalizeCustomerId(body?.customer_id);
    if (!boxId || !rawChildIds.length) return NextResponse.json({ error: "Select one BOX and at least one PACKAGE" }, { status: 400 });
    if (childIds.length !== rawChildIds.length) return NextResponse.json({ error: "Duplicate child PACKAGE IDs are not allowed." }, { status: 400 });
    if (childIds.includes(boxId)) return NextResponse.json({ error: "The BOX cannot be one of its own children" }, { status: 400 });

    const { data: rows, error: rowsError } = await supabase
      .from("paquetes_registro")
      .select("id, tracking, tipo_paquete, estado, numero_cliente_id")
      .in("id", [boxId, ...childIds])
      .limit(childIds.length + 1);
    if (rowsError) throw rowsError;
    const box = (rows || []).find((row) => row.id === boxId);
    const children = (rows || []).filter((row) => childIds.includes(row.id));
    if (!box || box.tipo_paquete !== "BOX") return NextResponse.json({ error: "Select a valid BOX shipment" }, { status: 400 });
    if (children.length !== childIds.length || children.some((row) => row.tipo_paquete !== "PACKAGE")) return NextResponse.json({ error: "Every selected child must be a PACKAGE shipment" }, { status: 400 });
    if (box.estado !== DATABASE_STATUS.RECEIVED || children.some((child) => child.estado !== DATABASE_STATUS.RECEIVED)) {
      return NextResponse.json({ error: "The BOX and every PACKAGE must be in Received status before consolidation." }, { status: 409 });
    }
    const boxCustomerId = normalizeCustomerId(box.numero_cliente_id);
    const childCustomerIds = children.map((child) => normalizeCustomerId(child.numero_cliente_id));
    if (!boxCustomerId || childCustomerIds.some((id) => !id)) {
      return NextResponse.json({ error: "The BOX and every PACKAGE must have an assigned customer before consolidation." }, { status: 400 });
    }
    const customerIds = Array.from(new Set([boxCustomerId, ...childCustomerIds, customerId].filter(Boolean).map(String)));
    if (customerIds.length > 1) return NextResponse.json({ error: "Packages can only be consolidated when the BOX and every PACKAGE belong to the same customer." }, { status: 409 });

    const { data: existingParents, error: existingParentsError } = await supabase
      .from("paquetes_checkin")
      .select("paquete_id, parent_box_id")
      .in("paquete_id", [boxId, ...childIds])
      .not("parent_box_id", "is", null)
      .limit(5000);
    if (existingParentsError) throw existingParentsError;
    if ((existingParents || []).some((checkin) => checkin.paquete_id === boxId)) {
      return NextResponse.json({ error: "The selected BOX is already assigned as a child of another BOX." }, { status: 409 });
    }
    if ((existingParents || []).some((checkin) => childIds.includes(checkin.paquete_id))) {
      return NextResponse.json({ error: "A selected PACKAGE is already inside a BOX and cannot be reassigned." }, { status: 409 });
    }

    const pricing = await getInvoicePricingSettings(supabase);
    const consolidationCharge = formatConsolidationFeeCharge(pricing.consolidationFee);
    const inheritedCustomerId = boxCustomerId;
    await saveCheckinRelationship(supabase, boxId, { parent_box_id: null, numero_cliente_id: inheritedCustomerId, consolidacion: true });
    const { data: childCheckins, error: childCheckinsError } = await supabase
      .from("paquetes_checkin")
      .select("paquete_id, cargos_adicionales")
      .in("paquete_id", childIds)
      .order("creado_en", { ascending: false })
      .limit(5000);
    if (childCheckinsError) throw childCheckinsError;
    const latestChildCheckin = new Map<string, string | null>();
    for (const checkin of childCheckins || []) {
      if (!latestChildCheckin.has(checkin.paquete_id)) {
        latestChildCheckin.set(checkin.paquete_id, checkin.cargos_adicionales);
      }
    }
    const childBilling = new Map<string, { subtotal: number; tax: number; total: number }>();
    for (const child of children) {
      const existingCharges = String(latestChildCheckin.get(child.id) || "")
        .split(",")
        .map((charge) => charge.trim())
        .filter(Boolean)
        .filter((charge) => !isConsolidationFeeCharge(charge));
      // Scanner consolidation previously always included handling. Record that
      // selection explicitly so later recalculations preserve the same policy.
      const hasHandling = existingCharges.some((charge) => /^handling fees(?:\s*\(|$)/i.test(charge));
      const charges = [...existingCharges, consolidationCharge, ...(!hasHandling ? ["Handling fees"] : [])].join(", ");
      const billing = calculateWorkflowBilling({
        tipo_paquete: child.tipo_paquete,
        parent_box_id: boxId,
        cargos_adicionales: charges,
        pricing,
      });
      if (!billing) throw new Error(`Unable to calculate billing for PACKAGE ${child.tracking}`);
      childBilling.set(child.id, billing);
      await saveCheckinRelationship(supabase, child.id, {
        parent_box_id: boxId,
        numero_cliente_id: inheritedCustomerId,
        consolidacion: true,
        cargos_adicionales: charges,
      });
    }
    const { error: updateError } = await supabase.from("paquetes_registro").update({ estado: DATABASE_STATUS.CHECK_IN, numero_cliente_id: inheritedCustomerId }).eq("id", boxId);
    if (updateError) throw updateError;
    for (const child of children) {
      const billing = childBilling.get(child.id);
      if (!billing) throw new Error(`Unable to calculate billing for PACKAGE ${child.tracking}`);
      const { error: childBillingError } = await supabase
        .from("paquetes_registro")
        .update({
          estado: DATABASE_STATUS.CHECK_IN,
          numero_cliente_id: inheritedCustomerId,
          billing_subtotal: billing.subtotal,
          billing_tax: billing.tax,
          billing_total: billing.total,
        })
        .eq("id", child.id);
      if (childBillingError) throw childBillingError;
    }
    await supabase.from("staff_action_logs").insert({ staff_user_id: actor.user.id, action: "CONSOLIDATE_SHIPMENTS", entity_type: "paquetes_registro", entity_id: boxId, details: { box_tracking: box.tracking, child_trackings: children.map((child) => child.tracking), customer_id: inheritedCustomerId } });
    return NextResponse.json({ box_tracking: box.tracking, child_trackings: children.map((child) => child.tracking), count: children.length });
  } catch (error) {
    return errorResponse(error);
  }
}
