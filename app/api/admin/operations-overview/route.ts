import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { jsonResponse, authErrorResponse, requireAdmin } from "../../../../lib/scanner-api";
import { DATABASE_STATUS } from "../../../../lib/shipping-rules";
import { applyPhysicalShipmentVisibility, PHYSICAL_SHIPMENT_FILTER } from "../../../../lib/physical-shipment-visibility";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

function createFreshAdminClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
  });
}

async function countRows(supabase: SupabaseClient, table: string, filter?: (query: any) => any) {
  // Keep the response bounded while still requesting the exact server count.
  // Head-only count requests can fail for some production PostgREST table
  // combinations and surface as a generic Admin "Unexpected error".
  const shipmentRelation = table === "paquetes_checkin"
    ? "paquetes_registro!paquetes_checkin_paquete_id_fkey!inner(id)"
    : table === "ferry_manifest_entries" ? "paquetes_registro!inner(id)" : null;
  let query = supabase.from(table).select(shipmentRelation ? `id, shipment:${shipmentRelation}` : "id", { count: "exact" }).limit(1);
  if (table === "paquetes_registro") query = applyPhysicalShipmentVisibility(query);
  if (shipmentRelation) query = query.or(PHYSICAL_SHIPMENT_FILTER, { referencedTable: "shipment" });
  if (filter) query = filter(query);
  const { count, error } = await query;
  if (error) throw error;
  return count || 0;
}

async function getCurrentCheckInShipmentIds(supabase: SupabaseClient) {
  // Check In creates a record in paquetes_checkin, while older and newer
  // workflow paths can leave the shipment status as Recibido or Registrado.
  // Count the intersection so the metric reflects the current stage without
  // changing shipment data or counting shipments that already advanced.
  const [currentStageResult, checkInResult] = await Promise.all([
    applyPhysicalShipmentVisibility(supabase
      .from("paquetes_registro")
      .select("id")
      .in("estado", [DATABASE_STATUS.RECEIVED, DATABASE_STATUS.CHECK_IN, "Check In", "Check-in"]))
      .limit(10000),
    supabase
      .from("paquetes_checkin")
      .select("paquete_id, shipment:paquetes_registro!paquetes_checkin_paquete_id_fkey!inner(id)")
      .or(PHYSICAL_SHIPMENT_FILTER, { referencedTable: "shipment" })
      .limit(10000),
  ]);
  if (currentStageResult.error) throw currentStageResult.error;
  if (checkInResult.error) throw checkInResult.error;
  const checkedInIds = new Set((checkInResult.data || []).map((row: { paquete_id: string | null }) => row.paquete_id).filter(Boolean));
  return new Set((currentStageResult.data || []).map((row: { id: string }) => row.id).filter((id) => checkedInIds.has(id)));
}

export async function GET(request: Request) {
  try {
    const supabase = createFreshAdminClient();
    await requireAdmin(request, supabase);
    const currentCheckInShipmentIds = await getCurrentCheckInShipmentIds(supabase);
    const receivedExclusion = currentCheckInShipmentIds.size
      ? `(${Array.from(currentCheckInShipmentIds).join(",")})`
      : null;
    const [received, checkIn, inTransit, unloaded, pickedUp, exceptions, containers, manifests, dispatchEntries] = await Promise.all([
      countRows(supabase, "paquetes_registro", (query) => {
        query = query.eq("estado", DATABASE_STATUS.RECEIVED);
        return receivedExclusion ? query.not("id", "in", receivedExclusion) : query;
      }),
      currentCheckInShipmentIds.size,
      countRows(supabase, "paquetes_registro", (query) => query.eq("estado", DATABASE_STATUS.IN_TRANSIT)),
      countRows(supabase, "paquetes_registro", (query) => query.eq("estado", DATABASE_STATUS.UNLOADED)),
      countRows(supabase, "paquetes_registro", (query) => query.eq("estado", DATABASE_STATUS.PICKED_UP)),
      countRows(supabase, "paquetes_checkin", (query) => query.eq("problema", true)),
      countRows(supabase, "contenedores"),
      countRows(supabase, "ferry_manifests"),
      countRows(supabase, "ferry_manifest_entries"),
    ]);
    return jsonResponse({
      generated_at: new Date().toISOString(),
      workflow: { received, check_in: checkIn, in_transit: inTransit, unloaded, picked_up: pickedUp },
      exceptions,
      containers,
      ferry_manifests: manifests,
      ferry_dispatch_entries: dispatchEntries,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
