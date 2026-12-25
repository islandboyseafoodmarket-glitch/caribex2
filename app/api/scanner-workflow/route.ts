import { createHash, randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { centralAmericaDateParts } from "../../../lib/staff-date-format";
import { invoiceApprovalStatus } from "@/lib/invoice-approval";
import { calculateWorkflowBilling, isBox } from "@/lib/workflow-billing";
import { getInvoicePricingSettings } from "@/lib/invoice-settings-server";
import { invoiceShipmentTypeLabel } from "@/lib/invoice-consolidation";
import { DATABASE_STATUS, normalizeFerryPort, statusMatches } from "@/lib/shipping-rules";
import { isInvoiceOnlyShipment } from "@/lib/shipment-eligibility";
import { resolveScannerPermissions, scannerPermissionErrorStatus, type ScannerPermissionKey } from "@/lib/scanner-permissions";
import { normalizeWorkflowKey } from "@/lib/scanner-workflow-stage";
import { applyShipmentVisibility } from "@/lib/shipment-visibility";
import { isScannerSessionExpired, SCANNER_SESSION_EXPIRED_MESSAGE } from "@/lib/scanner-session";

export const dynamic = "force-dynamic";

type WorkflowStep = { key: string; status: string; label: string; description: string };

const WORKFLOW: WorkflowStep[] = [
  { key: "RECEIVED", status: DATABASE_STATUS.RECEIVED, label: "Received", description: "Shipment received" },
  { key: "CHECK_IN", status: DATABASE_STATUS.CHECK_IN, label: "Check In", description: "Shipment checked in" },
  { key: "IN_TRANSIT", status: DATABASE_STATUS.IN_TRANSIT, label: "In Transit", description: "Shipment moved in transit" },
  { key: "UNLOADED", status: DATABASE_STATUS.UNLOADED, label: "Ready for Pickup", description: "Shipment unloaded and ready for pickup" },
  { key: "PICKED_UP", status: DATABASE_STATUS.PICKED_UP, label: "Picked Up", description: "Shipment picked up" },
];

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false }, global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) } });
}

async function requireStaff(request: Request, supabase: SupabaseClient) {
  const authorization = request.headers.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) throw new Error("Authentication is required");
  const { data, error } = await supabase.auth.getUser(authorization.slice(7));
  if (error || !data.user) throw new Error("Invalid authentication token");
  const [{ data: admin }, { data: staff }] = await Promise.all([
    supabase.from("administradores").select("id, rol").eq("id", data.user.id).maybeSingle(),
    supabase.from("personal").select("id, rol, nombre, nombre_personal, permissions").eq("id", data.user.id).maybeSingle(),
  ]);
  if (!admin && !staff) throw new Error("Staff access is required");
  const scannerSessionToken = request.headers.get("x-scanner-session")?.trim();
  if (!scannerSessionToken) throw new Error("Scanner session is missing. Sign in again.");
  const { data: activeSession, error: sessionError } = await supabase
    .from("scanner_active_sessions")
    .select("session_hash, last_seen_at, revoked_at")
    .eq("user_id", data.user.id)
    .maybeSingle();
  if (sessionError || activeSession?.revoked_at || activeSession?.session_hash !== createHash("sha256").update(scannerSessionToken).digest("hex")) {
    throw new Error("This scanner session was replaced by a newer sign-in. Please sign in again.");
  }
  if (isScannerSessionExpired(activeSession?.last_seen_at)) {
    await supabase
      .from("scanner_active_sessions")
      .update({ revoked_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("user_id", data.user.id)
      .is("revoked_at", null);
    throw new Error(SCANNER_SESSION_EXPIRED_MESSAGE);
  }
  await supabase
    .from("scanner_active_sessions")
    .update({ last_seen_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("user_id", data.user.id)
    .is("revoked_at", null);
  const profile = admin
    ? { nombre: "Admin", nombre_personal: null, rol: admin.rol || "administrador" }
    : staff
    ? {
        nombre: staff.nombre ||
          staff.nombre_personal ||
          (data.user.user_metadata?.full_name as string | undefined) ||
          data.user.email ||
          "Staff",
        nombre_personal: staff.nombre_personal,
        rol: staff.rol,
      }
    : { nombre: "Staff", nombre_personal: null, rol: "staff" };
  return { user: data.user, role: admin ? "admin" : "staff", profile, permissions: resolveScannerPermissions(staff?.permissions, Boolean(admin)) };
}

function normalize(value: unknown) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function currentIndex(status: unknown, deliveredAt?: unknown, unloadedAt?: unknown) {
  const value = normalize(status);
  if (deliveredAt) return 4;
  if (unloadedAt && !value.includes("entregado") && !value.includes("recogido") && !value.includes("picked")) return 3;
  if (value.includes("entregado") || value.includes("recogido") || value.includes("picked")) return 4;
  if (value.includes("descargado") || value.includes("unloaded") || value.includes("ready")) return 3;
  if (value.includes("transito") || value.includes("transit")) return 2;
  if (value.includes("registrado") || value.includes("check") || value.includes("registro")) return 1;
  return 0;
}

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "Unexpected error";
  const status = scannerPermissionErrorStatus(message);
  return NextResponse.json({ error: message }, { status });
}

function getWeekBounds(date = new Date()) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const day = start.getDay();
  start.setDate(start.getDate() - (day === 0 ? 6 : day - 1));
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

function ferryPortForCustomer(customer: any) {
  return normalizeFerryPort(customer?.puerto);
}

async function registerFerryShipment(supabase: SupabaseClient, shipment: any, customer: any, createdBy: string) {
  const puerto = ferryPortForCustomer(customer);
  if (!puerto) return { isFerry: false as const };

  const { data: link, error: linkError } = await supabase
    .from("contenedor_paquetes")
    .select("contenedor_id")
    .eq("paquete_id", shipment.id)
    .limit(1)
    .maybeSingle();
  if (linkError) throw linkError;
  if (!link?.contenedor_id) return { isFerry: true as const, puerto, registered: false as const };

  let { data: manifest, error: manifestError } = await supabase
    .from("ferry_manifests")
    .select("id, token")
    .eq("contenedor_id", link.contenedor_id)
    .maybeSingle();
  if (manifestError) throw manifestError;

  if (!manifest) {
    const { start, end } = getWeekBounds();
    const created = await supabase
      .from("ferry_manifests")
      .insert({
        contenedor_id: link.contenedor_id,
        token: randomBytes(24).toString("hex"),
        semana_inicio: start.toISOString(),
        semana_fin: end.toISOString(),
        estado: "active",
        creado_por: createdBy,
      })
      .select("id, token")
      .maybeSingle();
    if (created.error) {
      const retry = await supabase
        .from("ferry_manifests")
        .select("id, token")
        .eq("contenedor_id", link.contenedor_id)
        .maybeSingle();
      if (retry.error || !retry.data) throw created.error;
      manifest = retry.data;
    } else {
      manifest = created.data;
    }
  }
  if (!manifest) return { isFerry: true as const, puerto, registered: false as const };

  const { error: entryError } = await supabase
    .from("ferry_manifest_entries")
    .upsert({
      manifiesto_id: manifest.id,
      paquete_id: shipment.id,
      numero_cliente_id: customer.id || shipment.numero_cliente_id,
      puerto,
      numero_cuenta: String(customer.numero_cliente || ""),
      nombre_cliente: customer.nombre || "Unknown customer",
      etiqueta_cantidad: "BOX= 1",
    }, { onConflict: "manifiesto_id,paquete_id" });
  if (entryError) throw entryError;
  return { isFerry: true as const, puerto, registered: true as const, manifestToken: manifest.token };
}

async function getLatestCheckin(supabase: SupabaseClient, packageId: string) {
  const { data, error } = await supabase
    .from("paquetes_checkin")
    .select("id, alto, ancho, largo, peso, cargos_adicionales, problema, problema_categoria, parent_box_id, consolidacion")
    .eq("paquete_id", packageId)
    .order("creado_en", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function ensureCheckinRecord(supabase: SupabaseClient, shipment: { id: string; numero_cliente_id?: string | null }) {
  const { data: existing, error: lookupError } = await supabase
    .from("paquetes_checkin")
    .select("id")
    .eq("paquete_id", shipment.id)
    .order("creado_en", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (existing) return existing;
  const { data: created, error: insertError } = await supabase
    .from("paquetes_checkin")
    .insert({ paquete_id: shipment.id, numero_cliente_id: shipment.numero_cliente_id || null })
    .select("id")
    .single();
  if (insertError) throw insertError;
  return created;
}

async function getContainerInvoiceReadiness(supabase: SupabaseClient, shipment: any) {
  const [{ data: directLink, error: directLinkError }, { data: checkin, error: checkinError }] = await Promise.all([
    supabase.from("contenedor_paquetes").select("contenedor_id").eq("paquete_id", shipment.id).limit(1).maybeSingle(),
    supabase.from("paquetes_checkin").select("parent_box_id").eq("paquete_id", shipment.id).order("creado_en", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (directLinkError) throw directLinkError;
  if (checkinError) throw checkinError;

  let containerId = directLink?.contenedor_id || null;
  if (!containerId && checkin?.parent_box_id) {
    const { data: parentLink, error: parentLinkError } = await supabase
      .from("contenedor_paquetes")
      .select("contenedor_id")
      .eq("paquete_id", checkin.parent_box_id)
      .limit(1)
      .maybeSingle();
    if (parentLinkError) throw parentLinkError;
    containerId = parentLink?.contenedor_id || null;
  }
  if (!containerId) return { inContainer: false, ready: true, pending: [] as string[] };

  const { data: links, error: linksError } = await supabase
    .from("contenedor_paquetes")
    .select("paquete_id")
    .eq("contenedor_id", containerId)
    .limit(5000);
  if (linksError) throw linksError;
  const directIds = Array.from(new Set((links || []).map((link) => link.paquete_id).filter(Boolean)));
  if (!directIds.length) return { inContainer: true, ready: true, pending: [] as string[] };

  const { data: directRows, error: directRowsError } = await applyShipmentVisibility(supabase
    .from("paquetes_registro")
    .select("id, tracking, estado, numero_cliente_id"))
    .in("id", directIds)
    .neq("estado", "Archivado")
    .limit(5000);
  if (directRowsError) throw directRowsError;

  const customerRows = (directRows || []).filter((row) => row.numero_cliente_id === shipment.numero_cliente_id);
  const parentIds = (directRows || []).map((row) => row.id);
  const { data: childLinks, error: childLinksError } = parentIds.length
    ? await supabase.from("paquetes_checkin").select("paquete_id, parent_box_id").in("parent_box_id", parentIds).limit(5000)
    : { data: [], error: null };
  if (childLinksError) throw childLinksError;
  const childIds = Array.from(new Set((childLinks || []).map((link) => link.paquete_id).filter(Boolean)));
  const { data: childRows, error: childRowsError } = childIds.length
    ? await applyShipmentVisibility(supabase.from("paquetes_registro").select("id, tracking, estado, numero_cliente_id")).in("id", childIds).neq("estado", "Archivado").limit(5000)
    : { data: [], error: null };
  if (childRowsError) throw childRowsError;

  const relevant = [...customerRows, ...(childRows || []).filter((row) => row.numero_cliente_id === shipment.numero_cliente_id)]
    .filter((row, index, rows) => rows.findIndex((candidate) => candidate.id === row.id) === index);
  const pending = relevant
    .filter((row) => !statusMatches(row.estado, DATABASE_STATUS.UNLOADED) && !statusMatches(row.estado, DATABASE_STATUS.PICKED_UP))
    .map((row) => row.tracking)
    .filter(Boolean);
  return { inContainer: true, ready: pending.length === 0, pending };
}

async function validateAndRecalculateBox(supabase: SupabaseClient, shipment: any) {
  if (!isBox(shipment)) return;
  const checkin = await getLatestCheckin(supabase, shipment.id);
  const dimensionsPresent = [checkin?.alto, checkin?.ancho, checkin?.largo]
    .every((value) => Number.isFinite(Number(value)) && Number(value) > 0);
  if (!dimensionsPresent) {
    throw new Error(`BOX ${shipment.tracking} cannot move to In-Transit until Length, Width, and Height are entered.`);
  }

  let billingTotal = Number(shipment.billing_total);
  if (!Number.isFinite(billingTotal) || billingTotal <= 0) {
    const pricing = await getInvoicePricingSettings(supabase);
    const billing = calculateWorkflowBilling({
      ...shipment,
      ...checkin,
      parent_box_id: checkin?.parent_box_id || null,
      pricing,
    });
    if (!billing) throw new Error(`BOX ${shipment.tracking} cannot move to In-Transit until its billing total is calculated.`);
    const { error } = await supabase.from("paquetes_registro").update({
      billing_subtotal: billing.subtotal,
      billing_tax: billing.tax,
      billing_total: billing.total,
      invoice_status: shipment.invoice_status || "PENDING",
    }).eq("id", shipment.id);
    if (error) throw error;
    billingTotal = billing.total;
  }
  if (!Number.isFinite(billingTotal) || billingTotal <= 0) {
    throw new Error(`BOX ${shipment.tracking} cannot move to In-Transit without a valid billing total.`);
  }
}

export async function GET(request: Request) {
  try {
    const supabase = adminClient();
    const actor = await requireStaff(request, supabase);
    const url = new URL(request.url);
    const rawCode = url.searchParams.get("code")?.trim() || "";
    if (!rawCode) return NextResponse.json({ error: "Scan or enter a tracking number" }, { status: 400 });

    let query = applyShipmentVisibility(supabase.from("paquetes_registro").select("id, tracking, nombre_paqueteria, tipo_paquete, estado, issue_status, numero_cliente_id, billing_subtotal, billing_tax, billing_total, invoice_status, approval_status, registro, hora_fecha, creado_en, fecha_descargado, hora_descargado, fecha_entregado, hora_entregado, numero_cliente:numero_cliente_id (id, numero_cliente, nombre, email, telefono, puerto)"));
    const idMatch = rawCode.match(/(?:pedidos\/)?([0-9a-f]{8}-[0-9a-f-]{27})/i);
    if (idMatch) query = query.eq("id", idMatch[1]);
    else {
      const trackingCandidates = [rawCode];
      // Backward compatibility for USPS records created before the prefix
      // truncation bug was removed from Receiving. New records use the full
      // 20/22-digit number printed under USPS TRACKING #.
      if (/^9[2345]\d{18}(?:\d{2})?$/.test(rawCode)) trackingCandidates.push(rawCode.slice(3));
      query = query.in("tracking", Array.from(new Set(trackingCandidates))).neq("estado", "Archivado").order("creado_en", { ascending: false });
    }
    const { data, error } = await query.maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: "Shipment not found", code: "NOT_FOUND" }, { status: 404 });
    const index = currentIndex(data.estado, data.fecha_entregado || data.hora_entregado, data.fecha_descargado || data.hora_descargado);
    const next = index < WORKFLOW.length - 1 ? WORKFLOW[index + 1] : null;
    const customer = Array.isArray(data.numero_cliente) ? data.numero_cliente[0] : data.numero_cliente;
    const { error: scanLogError } = await supabase.from("staff_action_logs").insert({
      actor_id: actor.user.id,
      actor_name: actor.profile?.nombre || actor.profile?.nombre_personal || actor.user.email || null,
      actor_email: actor.user.email || null,
      actor_role: actor.role,
      action: "package_scanned",
      entity_type: "paquetes_registro",
      entity_id: data.id,
      tracking: data.tracking,
      customer_name: customer?.nombre || null,
      customer_account_number: customer?.numero_cliente || null,
      success: true,
      details: { source: "scanner_workflow_app" },
      user_agent: request.headers.get("user-agent") || null,
    });
    if (scanLogError) console.error("Error recording package scan", scanLogError);
    const puerto = ferryPortForCustomer(customer);
    const { data: dispatchedEntry, error: dispatchedEntryError } = await supabase
      .from("ferry_manifest_entries")
      .select("numero_reserva, despachado_en, puerto")
      .eq("paquete_id", data.id)
      .not("despachado_en", "is", null)
      .order("despachado_en", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (dispatchedEntryError) throw dispatchedEntryError;
    const [{ data: childLinks, error: childLinksError }, { data: parentLink, error: parentLinkError }] = await Promise.all([
      supabase.from("paquetes_checkin").select("paquete_id").eq("parent_box_id", data.id).limit(500),
      supabase.from("paquetes_checkin").select("parent_box_id").eq("paquete_id", data.id).order("creado_en", { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (childLinksError || parentLinkError) throw childLinksError || parentLinkError;
    const childIds = Array.from(new Set((childLinks || []).map((link) => link.paquete_id).filter(Boolean)));
    const parentId = parentLink?.parent_box_id ? String(parentLink.parent_box_id) : null;
    const relatedIds = Array.from(new Set([...childIds, ...(parentId ? [parentId] : [])])).filter((id) => id !== data.id);
    const { data: relatedRows, error: relatedRowsError } = relatedIds.length
      ? await applyShipmentVisibility(supabase.from("paquetes_registro").select("id, tracking, nombre_paqueteria, tipo_paquete, estado, creado_en, fecha_descargado, hora_descargado, fecha_entregado, hora_entregado").in("id", relatedIds)).limit(500)
      : { data: [], error: null };
    if (relatedRowsError) throw relatedRowsError;
    const relatedById = new Map((relatedRows || []).map((row) => [String(row.id), row]));
    const checkin = await getLatestCheckin(supabase, data.id);
    return NextResponse.json({
      shipment: data,
      checkin: checkin ? { alto: checkin.alto, ancho: checkin.ancho, largo: checkin.largo, peso: checkin.peso } : null,
      current: WORKFLOW[index],
      next,
      workflow: WORKFLOW,
      consolidation: {
        parent: parentId ? relatedById.get(parentId) || null : null,
        children: childIds.map((id) => relatedById.get(String(id))).filter(Boolean),
      },
      ferry: puerto
        ? {
            isFerry: true,
            puerto,
            dispatched: Boolean(dispatchedEntry?.despachado_en),
            bookingNumber: dispatchedEntry?.numero_reserva || null,
            dispatchedAt: dispatchedEntry?.despachado_en || null,
          }
        : { isFerry: false },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const supabase = adminClient();
    const actor = await requireStaff(request, supabase);
    const body = await request.json();
    if (body?.action === "reverse_pickup") {
      if (!actor.permissions.admin_reverse_pickup) throw new Error("Access denied: admin reverse pickup permission is required");
      const shipmentId = String(body?.shipment_id || "").trim();
      const reason = String(body?.reason || "").trim();
      if (!shipmentId || reason.length < 3) return NextResponse.json({ error: "Shipment and a reversal reason of at least 3 characters are required" }, { status: 400 });
      if (reason.length > 1000) return NextResponse.json({ error: "The pickup reversal reason is too long" }, { status: 400 });

      const { data: shipment, error: shipmentError } = await supabase
        .from("paquetes_registro")
        .select("id, tracking, estado, fecha_descargado, hora_descargado, fecha_entregado, hora_entregado, entregado_por, numero_cliente_id")
        .eq("id", shipmentId)
        .maybeSingle();
      if (shipmentError) throw shipmentError;
      if (!shipment) return NextResponse.json({ error: "Shipment not found" }, { status: 404 });
      if (!shipment.fecha_entregado && !shipment.hora_entregado && !statusMatches(shipment.estado, DATABASE_STATUS.PICKED_UP)) {
        return NextResponse.json({ error: "This shipment is not currently marked as picked up" }, { status: 409 });
      }
      if (!shipment.fecha_descargado || !shipment.hora_descargado) {
        return NextResponse.json({ error: "Pickup cannot be reversed because the prior unloaded state is not recorded" }, { status: 409 });
      }

      const [{ data: signatures, error: signatureError }, { data: ferryEntries, error: ferryError }] = await Promise.all([
        supabase.from("pickup_signatures").select("id").contains("shipment_ids", [shipment.id]).limit(1),
        supabase.from("ferry_manifest_entries").select("id").eq("paquete_id", shipment.id).not("despachado_en", "is", null).limit(1),
      ]);
      if (signatureError) throw signatureError;
      if (ferryError) throw ferryError;
      if (signatures?.length) return NextResponse.json({ error: "Pickup reversal is blocked because a pickup signature record exists; preserve the signature and use an administrative correction process" }, { status: 409 });
      if (ferryEntries?.length) return NextResponse.json({ error: "Pickup reversal is blocked while the shipment has an active ferry dispatch" }, { status: 409 });

      const authorization = request.headers.get("authorization") || "";
      const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      if (!anonKey || !authorization.startsWith("Bearer ")) throw new Error("Authenticated Supabase access is required");
      const authenticatedSupabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, anonKey, {
        auth: { autoRefreshToken: false, persistSession: false },
        global: { headers: { Authorization: authorization } },
      });
      const { data: reversal, error: reversalError } = await authenticatedSupabase.rpc("perform_pickup_reversal", { p_shipment_id: shipment.id, p_reason: reason });
      if (reversalError) throw reversalError;
      return NextResponse.json({ ...reversal, current: WORKFLOW.find((step) => step.key === "UNLOADED") });
    }
    const shipmentId = String(body?.shipment_id || "").trim();
    const requestedKey = normalizeWorkflowKey(body?.next_key);
    const operationId = String(body?.operation_id || "").trim();
    const requestHash = createHash("sha256").update(JSON.stringify({ shipment_id: shipmentId, next_key: requestedKey, expected_customer_id: body?.expected_customer_id ?? null })).digest("hex");
    if (operationId) {
      if (!/^[0-9a-f-]{36}$/i.test(operationId)) return NextResponse.json({ error: "operation_id must be a UUID" }, { status: 400 });
      const { data: receipt, error: receiptLookupError } = await supabase
        .from("scanner_operation_receipts")
        .select("request_hash, response")
        .eq("user_id", actor.user.id)
        .eq("operation_id", operationId)
        .maybeSingle();
      if (receiptLookupError) throw receiptLookupError;
      if (receipt) {
        if (receipt.request_hash !== requestHash) return NextResponse.json({ error: "operation_id was already used for a different scanner action" }, { status: 409 });
        return NextResponse.json({ ...receipt.response, replayed: true });
      }
    }
    const permissionByTransition: Record<string, ScannerPermissionKey> = {
      CHECK_IN: "workflow_check_in",
      IN_TRANSIT: "workflow_check_in",
      UNLOADED: "workflow_container_unloading",
      PICKED_UP: "workflow_client_pickup",
    };
    const requiredPermission = permissionByTransition[requestedKey];
    if (requiredPermission && !actor.permissions[requiredPermission]) {
      throw new Error(`Access denied: ${requiredPermission.replaceAll("_", " ")} permission is required`);
    }
    if (!shipmentId || !requestedKey) return NextResponse.json({ error: "Shipment and next status are required" }, { status: 400 });

    const { data: shipment, error: lookupError } = await supabase.from("paquetes_registro").select("id, tracking, nombre_paqueteria, contenido, notas, notas_imagenes, estado, issue_status, tipo_paquete, billing_subtotal, billing_tax, billing_total, invoice_status, approval_status, fecha_descargado, hora_descargado, fecha_entregado, hora_entregado, numero_cliente_id, numero_cliente:numero_cliente_id (id, numero_cliente, nombre, email, telefono, puerto, tipo_cuenta, prepaid_rate_per_cubic_foot)").eq("id", shipmentId).maybeSingle();
    if (lookupError) throw lookupError;
    if (!shipment) return NextResponse.json({ error: "Shipment not found" }, { status: 404 });
    const { data: latestCheckin, error: latestCheckinError } = await supabase.from("paquetes_checkin").select("problema, problema_categoria, parent_box_id").eq("paquete_id", shipment.id).order("creado_en", { ascending: false }).limit(1).maybeSingle();
    if (latestCheckinError) throw latestCheckinError;

    const beforeIndex = currentIndex(shipment.estado, shipment.fecha_entregado || shipment.hora_entregado, shipment.fecha_descargado || shipment.hora_descargado);
    const expectedNext = WORKFLOW[beforeIndex + 1];
    if (!expectedNext || expectedNext.key !== requestedKey) {
      return NextResponse.json({ error: "Only the next workflow status can be applied", current: WORKFLOW[beforeIndex], next: expectedNext || null }, { status: 409 });
    }

    if (expectedNext.key === "PICKED_UP") {
      const { data: ferryEntries, error: ferryEntryError } = await supabase
        .from("ferry_manifest_entries")
        .select("numero_reserva, despachado_en")
        .eq("paquete_id", shipment.id)
        .limit(50);
      if (ferryEntryError) throw ferryEntryError;
      // A shipment can have more than one dispatch/manifest row after a
      // resend or duplicate manifest. Treat it as booking-confirmed when any
      // matching dispatched row has a real booking number; selecting an
      // arbitrary blank row caused a stale false "awaiting booking" warning.
      const hasDispatchedFerryEntry = (ferryEntries || []).some((entry) => Boolean(entry.despachado_en));
      const hasBookingNumber = (ferryEntries || []).some((entry) => String(entry.numero_reserva || "").trim());
      if (hasDispatchedFerryEntry && !hasBookingNumber) {
        return NextResponse.json({ error: "This shipment was sent to the ferry and is awaiting its booking number. It cannot be picked up from Client Pickup yet.", code: "FERRY_BOOKING_REQUIRED", tracking: shipment.tracking }, { status: 409 });
      }
    }

    // Unknown Owner shipments may be received, but must remain in Received
    // until staff assigns a real customer account.
    const unknownCarrierProblem = Boolean(latestCheckin?.problema) && latestCheckin?.problema_categoria === "unknown_carrier";
    if (!String(shipment.numero_cliente_id || "").trim() && !(expectedNext.key === "CHECK_IN" && unknownCarrierProblem)) {
      return NextResponse.json({
        error: "Assign a customer account before moving this shipment beyond Received",
        code: "CUSTOMER_REQUIRED",
        current_status: shipment.estado,
        tracking: shipment.tracking,
      }, { status: 409 });
    }

    if (expectedNext.key === "PICKED_UP" && isInvoiceOnlyShipment(shipment)) {
      return NextResponse.json({ error: "This is an invoice-only billing record, not a physical package available for pickup", code: "INVOICE_ONLY_RECORD" }, { status: 409 });
    }
    const hasExpectedCustomerId = body?.expected_customer_id !== undefined && body?.expected_customer_id !== null;
    const expectedCustomerId = hasExpectedCustomerId ? String(body.expected_customer_id).trim() : "";
    if (expectedNext.key === "PICKED_UP" && hasExpectedCustomerId && expectedCustomerId !== String(shipment.numero_cliente_id || "").trim()) {
      return NextResponse.json({ error: "Selected customer does not match the shipment customer", code: "CUSTOMER_MISMATCH" }, { status: 409 });
    }

    if (expectedNext.key === "IN_TRANSIT") {
      return NextResponse.json({
        error: "Individual In-Transit is disabled. Use Check In all to create one container for the eligible shipment group.",
        code: "BULK_IN_TRANSIT_REQUIRED",
        tracking: shipment.tracking,
      }, { status: 409 });
    }

    if (expectedNext.key === "CHECK_IN") await ensureCheckinRecord(supabase, shipment);

    const now = centralAmericaDateParts();
    const payload: Record<string, unknown> = { estado: expectedNext.status };
    if (expectedNext.key === "UNLOADED") {
      payload.fecha_descargado = now.date;
      payload.hora_descargado = now.time;
      payload.descargado = actor.profile?.nombre || actor.profile?.nombre_personal || actor.user.email || "Staff";
    }
    if (expectedNext.key === "PICKED_UP") {
      payload.fecha_entregado = now.date;
      payload.hora_entregado = now.time;
      payload.entregado_por = actor.profile?.nombre || actor.profile?.nombre_personal || actor.user.email || "Staff";
      payload.issue_status = "RESOLVED";
    }
    let ferry: { isFerry: boolean; puerto?: string; registered?: boolean; manifestToken?: string } = { isFerry: false };
    let invoice: { sent: boolean; reason?: string } = {
      sent: false,
      reason: "Invoice delivery is evaluated after the shipment is unloaded.",
    };
    let guardedUpdate = supabase.from("paquetes_registro").update(payload).eq("id", shipmentId);
    guardedUpdate = shipment.estado === null ? guardedUpdate.is("estado", null) : guardedUpdate.eq("estado", shipment.estado);
    const { data: updatedShipment, error: updateError } = await guardedUpdate
      .select("id, estado, fecha_descargado, hora_descargado, fecha_entregado, hora_entregado")
      .maybeSingle();
    if (updateError) throw updateError;
    if (!updatedShipment) {
      return NextResponse.json({
        error: "This shipment was updated by another scanner. Refresh the shipment and try again.",
        code: "CONCURRENT_WORKFLOW_UPDATE",
        tracking: shipment.tracking,
      }, { status: 409 });
    }

    const customer = Array.isArray(shipment.numero_cliente) ? shipment.numero_cliente[0] : shipment.numero_cliente;
    let unloadedChildren: Array<{ id: string; tracking: string }> = [];
    let pickedUpChildren: Array<{ id: string; tracking: string }> = [];
    if (expectedNext.key === "UNLOADED" && isBox(shipment)) {
      const { data: childLinks, error: childLinkError } = await supabase
        .from("paquetes_checkin")
        .select("paquete_id")
        .eq("parent_box_id", shipment.id)
        .limit(5000);
      if (childLinkError) throw childLinkError;
      const childIds = Array.from(new Set((childLinks || []).map((row) => row.paquete_id).filter(Boolean)));
      if (childIds.length) {
        const { data: children, error: childError } = await supabase
          .from("paquetes_registro")
          .select("id, tracking, estado")
          .in("id", childIds)
          .neq("estado", DATABASE_STATUS.PICKED_UP)
          .neq("estado", "Archivado")
          .limit(5000);
        if (childError) throw childError;
        const { error: childUpdateError } = await supabase
          .from("paquetes_registro")
          .update(payload)
          .in("id", (children || []).map((child) => child.id));
        if (childUpdateError) throw childUpdateError;
        unloadedChildren = (children || []).map((child) => ({ id: child.id, tracking: child.tracking }));
      }
    }
    if (expectedNext.key === "PICKED_UP" && isBox(shipment)) {
      const { data: childLinks, error: childLinkError } = await supabase
        .from("paquetes_checkin")
        .select("paquete_id")
        .eq("parent_box_id", shipment.id)
        .limit(5000);
      if (childLinkError) throw childLinkError;
      const childIds = Array.from(new Set((childLinks || []).map((row) => row.paquete_id).filter(Boolean)));
      if (childIds.length) {
        const { data: children, error: childError } = await supabase
          .from("paquetes_registro")
          .select("id, tracking, estado")
          .in("id", childIds)
          .neq("estado", DATABASE_STATUS.PICKED_UP)
          .neq("estado", "Archivado")
          .limit(5000);
        if (childError) throw childError;
        const { error: childUpdateError } = await supabase
          .from("paquetes_registro")
          .update(payload)
          .in("id", (children || []).map((child) => child.id));
        if (childUpdateError) throw childUpdateError;
        pickedUpChildren = (children || []).map((child) => ({ id: child.id, tracking: child.tracking }));
      }
    }
    if (expectedNext.key === "UNLOADED") {
      try {
        ferry = await registerFerryShipment(supabase, shipment, customer, actor.user.id);
      } catch (ferryError) {
        console.error("Ferry report registration failed after unload", ferryError);
        ferry = { isFerry: Boolean(ferryPortForCustomer(customer)), puerto: ferryPortForCustomer(customer) || undefined, registered: false };
      }
      const approvalStatus = invoiceApprovalStatus(shipment);
      const checkin = await getLatestCheckin(supabase, shipment.id);
      let subtotal = Number(shipment.billing_subtotal);
      let tax = Number(shipment.billing_tax);
      let total = Number(shipment.billing_total);
      if (!Number.isFinite(total) || total <= 0) {
        const pricing = await getInvoicePricingSettings(supabase);
        const billing = calculateWorkflowBilling({
          ...shipment,
          ...checkin,
          tipo_cuenta: customer?.tipo_cuenta,
          prepaid_rate_per_cubic_foot: customer?.prepaid_rate_per_cubic_foot,
          parent_box_id: checkin?.parent_box_id || null,
          pricing,
        });
        if (billing) {
          subtotal = billing.subtotal;
          tax = billing.tax;
          total = billing.total;
          const { error: billingError } = await supabase.from("paquetes_registro").update({ billing_subtotal: subtotal, billing_tax: tax, billing_total: total }).eq("id", shipment.id);
          if (billingError) throw billingError;
        }
      }
      await supabase.from("paquetes_registro").update({ approval_status: approvalStatus }).eq("id", shipment.id);
      if (checkin?.parent_box_id) invoice = { sent: false, reason: "Consolidated child packages are included on the parent box invoice." };
      const invoiceReadiness = await getContainerInvoiceReadiness(supabase, shipment);
      if (!checkin?.parent_box_id && !invoiceReadiness.ready) invoice = { sent: false, reason: `Invoice held until all items for this customer in the container are unloaded. Pending: ${invoiceReadiness.pending.join(", ")}` };
      else if (!checkin?.parent_box_id && shipment.invoice_status === "SENT") invoice = { sent: false, reason: "Invoice was already sent." };
      else if (!checkin?.parent_box_id && approvalStatus !== "APPROVED") invoice = { sent: false, reason: "Invoice requires review because the shipment has an internal note or photo." };
      else if (!checkin?.parent_box_id && !customer?.email) invoice = { sent: false, reason: "Customer has no email address." };
      else if (!checkin?.parent_box_id && (!Number.isFinite(total) || total <= 0)) invoice = { sent: false, reason: "Shipment has no valid billing total." };
      else if (!checkin?.parent_box_id) {
        const invoiceResponse = await fetch(new URL("/api/send-invoice", request.url), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: request.headers.get("authorization") || "",
          },
          body: JSON.stringify({
            to: customer.email,
            subject: `Invoice for ${customer.nombre || shipment.tracking}`,
            clientName: customer.nombre || "",
            clientNumber: customer.numero_cliente || null,
            tracking: shipment.tracking,
            typeLabel: invoiceShipmentTypeLabel(shipment.tipo_paquete, checkin?.parent_box_id),
            contents: shipment.contenido || null,
            subtotal: Number.isFinite(subtotal) ? subtotal : 0,
            tax: Number.isFinite(tax) ? tax : 0,
            total,
            extraCharges: [],
            isConsolidationBox: Boolean(checkin?.consolidacion) && !checkin?.parent_box_id,
            consolidatedPackagesCount: unloadedChildren.length || null,
          }),
        });
        if (invoiceResponse.ok) {
          const { error: invoiceStatusError } = await supabase.from("paquetes_registro").update({ invoice_status: "SENT" }).eq("id", shipment.id);
          if (invoiceStatusError) throw invoiceStatusError;
          invoice = { sent: true };
        } else {
          const invoicePayload = await invoiceResponse.json().catch(() => ({}));
          invoice = { sent: false, reason: invoicePayload.error || "Invoice email could not be sent." };
        }
      }
    }
    await supabase.from("staff_action_logs").insert({
      actor_id: actor.user.id,
      actor_name: actor.profile?.nombre || actor.profile?.nombre_personal || actor.user.email || null,
      actor_email: actor.user.email || null,
      actor_role: actor.role,
      action: "workflow_status_change",
      entity_type: "paquetes_registro",
      entity_id: shipment.id,
      tracking: shipment.tracking,
      customer_name: customer?.nombre || null,
      customer_account_number: customer?.numero_cliente || null,
      success: true,
      details: { from_status: shipment.estado, to_status: expectedNext.status, invoice_sent: invoice.sent, invoice_reason: invoice.reason || null, source: "scanner_workflow_app" },
      user_agent: request.headers.get("user-agent") || null,
    });
    const response = { ok: true, previous: WORKFLOW[beforeIndex], current: expectedNext, next: WORKFLOW[beforeIndex + 2] || null, tracking: shipment.tracking, unloaded_children: unloadedChildren, picked_up_children: pickedUpChildren, invoice, ferry };
    if (operationId) {
      const { error: receiptError } = await supabase.from("scanner_operation_receipts").insert({ user_id: actor.user.id, operation_id: operationId, action: "workflow_status_change", request_hash: requestHash, response });
      if (receiptError && !String(receiptError.code || "").includes("23505")) throw receiptError;
    }
    return NextResponse.json(response);
  } catch (error) {
    return errorResponse(error);
  }
}
