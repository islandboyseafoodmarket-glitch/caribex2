import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { isVisibleShipment } from "@/lib/shipment-visibility";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

const ENTRY_MANIFEST_BATCH_SIZE = 20;
const RESULT_PAGE_SIZE = 20;
const NO_STORE_HEADERS = { "Cache-Control": "private, no-store, max-age=0, must-revalidate" };

function chunkValues<T>(values: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
}

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
  });
}

async function requireAccess(request: Request) {
  const supabase = adminClient();
  const auth = request.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) throw new Error("Authentication is required");
  const { data, error } = await supabase.auth.getUser(auth.slice(7));
  if (error || !data.user) throw new Error("Invalid authentication token");
  const { data: admin } = await supabase.from("administradores").select("id").eq("id", data.user.id).maybeSingle();
  if (admin) return supabase;
  const { data: staff, error: staffError } = await supabase.from("personal").select("permissions").eq("id", data.user.id).maybeSingle();
  if (staffError) throw staffError;
  const permissions = staff?.permissions && typeof staff.permissions === "object" ? staff.permissions as { ferry_manifests?: unknown } : {};
  if (permissions.ferry_manifests !== true) throw new Error("Ferry manifest access is not enabled for this staff account");
  return supabase;
}

export async function GET(request: Request) {
  try {
    const supabase = await requireAccess(request);
    const url = new URL(request.url);
    const location = url.searchParams.get("location") || "ALL";
    const manifests: Array<{
      id: string;
      contenedor_id: string | null;
      ubicacion: string | null;
      estado: string | null;
      semana_inicio: string | null;
      semana_fin: string | null;
    }> = [];
    for (let offset = 0; ; offset += RESULT_PAGE_SIZE) {
      const manifestQuery = supabase
        .from("ferry_manifests")
        .select("id, contenedor_id, ubicacion, estado, semana_inicio, semana_fin")
        .order("semana_inicio", { ascending: false, nullsFirst: false })
        .order("id", { ascending: true });
      const scopedManifestQuery = location === "ALL"
        ? manifestQuery
        : manifestQuery.eq("ubicacion", location);
      const { data: manifestPage, error: manifestError } = await scopedManifestQuery.range(
        offset,
        offset + RESULT_PAGE_SIZE - 1,
      );
      if (manifestError) throw manifestError;
      manifests.push(...(manifestPage || []));
      if (!manifestPage || manifestPage.length < RESULT_PAGE_SIZE) break;
    }
    const ids = manifests.map((row) => row.id);
    if (!ids.length) return NextResponse.json({ dispatches: [] }, { headers: NO_STORE_HEADERS });

    const entryBatches = await Promise.all(chunkValues(ids, ENTRY_MANIFEST_BATCH_SIZE).map(async (manifestIds) => {
      const batchEntries = [];
      for (let offset = 0; ; offset += RESULT_PAGE_SIZE) {
        const { data: entryPage, error: entryError } = await supabase
          .from("ferry_manifest_entries")
          .select("id, manifiesto_id, paquete_id, numero_cliente_id, puerto, numero_cuenta, nombre_cliente, numero_reserva, enviado_en, email_status, email_sent_at, email_error, despachado_en")
          .in("manifiesto_id", manifestIds)
          .order("despachado_en", { ascending: false, nullsFirst: false })
          .order("id", { ascending: true })
          .range(offset, offset + RESULT_PAGE_SIZE - 1);
        if (entryError) throw entryError;
        batchEntries.push(...(entryPage || []));
        if (!entryPage || entryPage.length < RESULT_PAGE_SIZE) break;
      }
      return batchEntries;
    }));
    const entries = entryBatches.flat();
    entries.sort((left, right) => {
      const leftTime = left.despachado_en ? Date.parse(left.despachado_en) : Number.NEGATIVE_INFINITY;
      const rightTime = right.despachado_en ? Date.parse(right.despachado_en) : Number.NEGATIVE_INFINITY;
      return rightTime - leftTime;
    });

    const containerIds = Array.from(new Set((manifests || []).map((row) => row.contenedor_id).filter(Boolean)));
    const packageIds = Array.from(new Set((entries || []).map((row) => row.paquete_id).filter(Boolean)));
    const [{ data: containers, error: containerError }, { data: packages, error: packageError }] = await Promise.all([
      supabase.from("contenedores").select("id, codigo").in("id", containerIds),
      packageIds.length
        ? supabase.from("paquetes_registro").select("id, tracking, estado, tipo_paquete").in("id", packageIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (containerError) throw containerError;
    if (packageError) throw packageError;

    const manifestById = new Map(manifests.map((row) => [row.id, row]));
    const priority = (entry: (typeof entries)[number]) => {
      const manifest = manifestById.get(entry.manifiesto_id);
      return [
        manifest?.estado === "active" ? 1 : 0,
        manifest?.ubicacion === "legacy" ? 0 : 1,
        manifest?.semana_inicio ? Date.parse(manifest.semana_inicio) : 0,
        entry.despachado_en ? Date.parse(entry.despachado_en) : 0,
        String(entry.numero_reserva || "").trim() ? 1 : 0,
      ];
    };
    const operationalEntries = Array.from(new Map(
      [...entries].sort((left, right) => {
        const leftPriority = priority(left);
        const rightPriority = priority(right);
        for (let index = 0; index < leftPriority.length; index += 1) {
          if (rightPriority[index] !== leftPriority[index]) return rightPriority[index] - leftPriority[index];
        }
        return String(right.id).localeCompare(String(left.id));
      }).map((entry) => [entry.paquete_id || entry.id, entry]),
    ).values());
    const containerById = new Map((containers || []).map((row) => [row.id, row]));
    const packageById = new Map((packages || []).map((row) => [row.id, row]));
    return NextResponse.json({
      dispatches: operationalEntries.filter((entry) => {
        const shipment = packageById.get(entry.paquete_id);
        return !shipment || isVisibleShipment(shipment);
      }).map((entry) => {
        const manifest = manifestById.get(entry.manifiesto_id);
        const pkg = packageById.get(entry.paquete_id);
        return {
          ...entry,
          tracking: pkg?.tracking || "—",
          shipment_status: pkg?.estado || "Unknown",
          package_type: pkg?.tipo_paquete || null,
          container_code: manifest ? containerById.get(manifest.contenedor_id)?.codigo || manifest.contenedor_id : "—",
          ferry_location: manifest?.ubicacion || "—",
          booking_status: String(entry.numero_reserva || "").trim()
            ? "Booking number submitted"
            : entry.despachado_en
              ? "Dispatched without booking number"
              : "Awaiting booking number",
        };
      }),
    }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not load dispatches";
    return NextResponse.json({ error: message }, { status: /authentication|token|access|required/i.test(message) ? 401 : 500, headers: NO_STORE_HEADERS });
  }
}
