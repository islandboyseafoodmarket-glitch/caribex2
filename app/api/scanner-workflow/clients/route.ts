import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { isArchivedShipment, isInvoiceOnlyShipment, isInTransitShipment, isPickedUpShipment, isReadyForPickupShipment } from "@/lib/shipment-eligibility";
import { requireScannerPermission, scannerPermissionErrorStatus } from "@/lib/scanner-permissions";
import { applyShipmentVisibility } from "@/lib/shipment-visibility";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function liveJson(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: {
    "Cache-Control": "private, no-store, no-cache, max-age=0, must-revalidate",
    "CDN-Cache-Control": "no-store", "Vercel-CDN-Cache-Control": "no-store",
    "Pragma": "no-cache", "Expires": "0", "Vary": "Authorization",
  } });
}

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false }, global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) } });
}

async function requireStaff(request: Request, supabase: SupabaseClient) {
  return requireScannerPermission(request, supabase, "workflow_client_pickup");
}

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "Unexpected error";
  return liveJson({ error: message }, scannerPermissionErrorStatus(message));
}

export async function GET(request: Request) {
  const requestStartedAt = Date.now();
  const requestUrl = new URL(request.url);
  const requestId = requestUrl.searchParams.get("_request_id") || `server-${requestStartedAt}`;
  const diagnosticRequestId = randomUUID();
  const debug = (event: string, details: Record<string, unknown> = {}) => {
    // Shipment IDs and tracking are logged for incident correlation; never log customer/staff
    // names, contact details, account numbers, raw search input, or authentication data.
    console.info("[client-pickup-debug]", JSON.stringify({ event, request_id: diagnosticRequestId, ...details }));
  };
  try {
    const supabase = adminClient();
    const actor = await requireStaff(request, supabase);
    const url = requestUrl;
    const query = url.searchParams.get("query")?.trim() || "";
    const clientId = url.searchParams.get("client_id")?.trim() || "";
    const view = url.searchParams.get("view") || "ready";
    const diagnosticView = ["ready", "picked", "way"].includes(view) ? view : "other";
    debug("request", { method: "GET", view: diagnosticView });
    if (url.searchParams.get("list") === "1") {
      const { data: clients, error: clientListError } = await supabase
        .from("numero_cliente")
        .select("id, numero_cliente, nombre, email, telefono, puerto")
        .order("nombre", { ascending: true })
        .limit(1000);
      if (clientListError) throw clientListError;
      debug("response", { status: 200, list: true, client_count: clients?.length || 0, duration_ms: Date.now() - requestStartedAt });
      return liveJson({ clients: clients || [], checked_at: new Date().toISOString(), request_id: requestId });
    }
    if (query.length < 1 && !clientId) {
      debug("response", { status: 200, package_count: 0, duration_ms: Date.now() - requestStartedAt });
      return liveJson({ client: null, packages: [], staff_notes: { items: [], count: 0, has_more: false }, checked_at: new Date().toISOString(), request_id: requestId });
    }

    const numeric = query.replace(/[^0-9]/g, "");
    let clientQuery = supabase.from("numero_cliente").select("id, numero_cliente, nombre, email, telefono, puerto").limit(5);
    if (clientId) clientQuery = clientQuery.eq("id", clientId);
    else if (numeric && numeric === query.replace(/^L/i, "").replace(/^0+/, "") && numeric.length > 0) clientQuery = clientQuery.eq("numero_cliente", Number(numeric));
    else clientQuery = clientQuery.ilike("nombre", `%${query}%`);
    const { data: clients, error: clientError } = await clientQuery;
    if (clientError) throw clientError;
    const client = clients?.[0] || null;
    if (!client) {
      debug("response", { status: 200, matched_client_count: clients?.length || 0, package_count: 0, duration_ms: Date.now() - requestStartedAt });
      return liveJson({ client: null, packages: [], staff_notes: { items: [], count: 0, has_more: false }, checked_at: new Date().toISOString(), request_id: requestId });
    }

    const canReadCustomerNotes = actor.permissions.customer_notes_read === true;
    const { data: staffNotes, error: staffNotesError } = canReadCustomerNotes
      ? await supabase
        .from("crm_customer_notes")
        .select("id, body, created_at, created_by_name")
        .eq("customer_id", client.id)
        .is("archived_at", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(3)
      : { data: [], error: null };
    if (staffNotesError) throw staffNotesError;
    const staffNoteItems = (staffNotes || []).map((note) => ({
      id: note.id,
      body: note.body,
      created_at: note.created_at,
      created_by_name: note.created_by_name,
    }));

    const { data: allPackages, error: packageError } = await applyShipmentVisibility(supabase
      .from("paquetes_registro")
      .select("id, tracking, nombre_paqueteria, tipo_paquete, estado, invoice_status, approval_status, billing_total, fecha_descargado, hora_descargado, fecha_entregado, hora_entregado")
      .eq("numero_cliente_id", client.id)
      .neq("estado", "Archivado")
      .order("registro", { ascending: false }))
      // Client Pickup must count every shipment for the customer, not only the
      // first 100 rows returned by Supabase.
      .limit(5000);
    if (packageError) throw packageError;
    const packageIds = (allPackages || []).map((item) => item.id);
    const { data: childLinks, error: childLinkError } = packageIds.length
      ? await supabase.from("paquetes_checkin").select("paquete_id, parent_box_id").in("paquete_id", packageIds).limit(5000)
      : { data: [], error: null };
    if (childLinkError) throw childLinkError;
    const { data: ferryEntries, error: ferryEntryError } = packageIds.length
      ? await supabase.from("ferry_manifest_entries").select("paquete_id, numero_reserva, despachado_en").in("paquete_id", packageIds).limit(5000)
      : { data: [], error: null };
    if (ferryEntryError) throw ferryEntryError;
    const ferryDispatchedIds = new Set((ferryEntries || []).filter((entry) => entry.despachado_en).map((entry) => entry.paquete_id));
    const ferryBookingByPackageId = new Map<string, string>();
    for (const entry of ferryEntries || []) {
      const booking = String(entry.numero_reserva || "").trim();
      if (entry.paquete_id && booking && !ferryBookingByPackageId.has(entry.paquete_id)) {
        ferryBookingByPackageId.set(entry.paquete_id, booking);
      }
    }
    const consolidatedChildIds = new Set(
      (childLinks || [])
        .filter((link) => Boolean(link.parent_box_id))
        .map((link) => link.paquete_id),
    );
    // A consolidated child travels inside its main BOX and must not appear as
    // a second pickup item. It remains in the database for history and is
    // marked Entregado automatically when the main BOX is collected.
    const pickupPackages = (allPackages || []).filter((item) => !consolidatedChildIds.has(item.id) && !isInvoiceOnlyShipment(item) && !isArchivedShipment(item));
    const { data: containerLinks, error: linkError } = packageIds.length
      ? await supabase.from("contenedor_paquetes").select("paquete_id, contenedor_id").in("paquete_id", packageIds).limit(5000)
      : { data: [], error: null };
    if (linkError) throw linkError;
    const containerIds = Array.from(new Set((containerLinks || []).map((link) => link.contenedor_id).filter(Boolean)));
    const { data: containers, error: containerError } = containerIds.length
      ? await supabase.from("contenedores").select("id, codigo, creado_en").in("id", containerIds).limit(5000)
      : { data: [], error: null };
    if (containerError) throw containerError;
    const containerById = new Map((containers || []).map((container) => [container.id, { code: container.codigo, createdAt: container.creado_en }]));
    const containerByPackageId = new Map<string, { code: string; createdAt: string | null }>();
    for (const link of containerLinks || []) {
      const container = containerById.get(link.contenedor_id);
      if (container?.code) containerByPackageId.set(link.paquete_id, { code: container.code, createdAt: container.createdAt || null });
    }
    const isPickedUp = isPickedUpShipment;
    // A ferry-dispatched shipment is no longer available for ordinary Client
    // Pickup, even when the ferry contact has not entered the booking number
    // yet.  This prevents older manifest rows from continuing to appear as
    // pickup-ready/"awaiting booking" shipments.  The manifest still retains
    // the blank booking field so an operator can enter the real number later.
    const isReadyForPickup = (item: any) => isReadyForPickupShipment(item) && !ferryDispatchedIds.has(item.id);
    const withContainers = pickupPackages.map((item) => ({
      ...item,
      // Keep the legacy mobile app compatible while exposing both states. A
      // dispatched row without a booking remains identifiable for history and
      // the manifest, but is never returned as pickup-ready below.
      sent_to_ferry: ferryDispatchedIds.has(item.id) || ferryBookingByPackageId.has(item.id),
      ferry_booking_number: ferryBookingByPackageId.get(item.id) || null,
      ferry_booking_confirmed: ferryBookingByPackageId.has(item.id),
      container_code: containerByPackageId.get(item.id)?.code || null,
      container_created_at: containerByPackageId.get(item.id)?.createdAt || null,
    }));
    const packages = withContainers.filter((item) => {
      if (view === "ready") return isReadyForPickup(item) && !item.ferry_booking_confirmed;
      if (view === "picked") return isPickedUp(item);
      return view === "way" ? isInTransitShipment(item) : isReadyForPickup(item);
    });
    const pickupSet = withContainers.filter((item) => (isReadyForPickup(item) && !item.ferry_booking_confirmed) || isPickedUp(item));
    const collected = pickupSet.filter((item) => isPickedUp(item)).length;
    const total = pickupSet.length;
    const returnedPackageIds = new Set(packages.map((item) => item.id));
    const pickupItemById = new Map(withContainers.map((item) => [item.id, item]));
    const diagnosticShipments = (allPackages || []).slice(0, 200).map((item) => {
      const pickupItem = pickupItemById.get(item.id);
      return {
        shipment_id: item.id,
        tracking: item.tracking,
        status: item.estado,
        excluded_as_consolidated_child: consolidatedChildIds.has(item.id),
        excluded_as_invoice_only: isInvoiceOnlyShipment(item),
        excluded_as_archived: isArchivedShipment(item),
        in_pickup_candidates: Boolean(pickupItem),
        ready_for_pickup: pickupItem ? isReadyForPickup(pickupItem) : false,
        picked_up: pickupItem ? isPickedUp(pickupItem) : false,
        in_transit: pickupItem ? isInTransitShipment(pickupItem) : false,
        sent_to_ferry: pickupItem?.sent_to_ferry || false,
        ferry_booking_confirmed: pickupItem?.ferry_booking_confirmed || false,
        returned_in_requested_view: returnedPackageIds.has(item.id),
      };
    });
    debug("response", {
      status: 200,
      all_package_count: allPackages?.length || 0,
      ferry_row_count: ferryEntries?.length || 0,
      ferry_dispatched_count: ferryDispatchedIds.size,
      ferry_booking_count: ferryBookingByPackageId.size,
      returned_package_count: packages.length,
      returned_pickup_package_count: pickupSet.length,
      diagnostic_shipment_count: diagnosticShipments.length,
      diagnostic_shipments_truncated: (allPackages?.length || 0) > diagnosticShipments.length,
      shipment_diagnostics: diagnosticShipments,
      duration_ms: Date.now() - requestStartedAt,
    });
    return liveJson({ client, packages, pickup_packages: pickupSet, view, staff_notes: { items: staffNoteItems, count: staffNoteItems.length, has_more: staffNoteItems.length === 3 }, checked_at: new Date().toISOString(), request_id: requestId, summary: { collected, total, pending: Math.max(total - collected, 0) } });
  } catch (error) {
    debug("error", { error_type: error instanceof Error ? error.name : "unknown", duration_ms: Date.now() - requestStartedAt });
    return errorResponse(error);
  }
}
