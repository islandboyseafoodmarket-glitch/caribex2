import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { isArchivedShipment, isInvoiceOnlyShipment } from "@/lib/shipment-eligibility";

export const dynamic = "force-dynamic";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 500;
const MAX_ROWS = 5000;

type Actor = { user: { id: string }; role: "admin" | "staff" };
type DbShipment = {
  id: string;
  tracking: string | null;
  estado: string | null;
  tipo_paquete: string | null;
  nombre_paqueteria: string | null;
  hora_fecha: string | null;
  registro: string | null;
  fecha_transito: string | null;
  fecha_descargado: string | null;
  hora_descargado: string | null;
  fecha_entregado: string | null;
  hora_entregado: string | null;
};

class DisplayRouteError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

async function requireCrmActor(request: Request, db: ReturnType<typeof adminClient>): Promise<Actor> {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) throw new DisplayRouteError("Authentication is required", 401);
  const { data: authData, error: authError } = await db.auth.getUser(token);
  if (authError || !authData.user) throw new DisplayRouteError("Authentication is required", 401);

  const { data: admin, error: adminError } = await db.from("administradores").select("id").eq("id", authData.user.id).maybeSingle();
  if (adminError) throw adminError;
  if (admin) return { user: authData.user, role: "admin" };

  const { data: staff, error: staffError } = await db.from("personal").select("id, permissions").eq("id", authData.user.id).maybeSingle();
  if (staffError) throw staffError;
  if (!staff) throw new DisplayRouteError("CRM access is required", 403);
  const permissions = staff.permissions as { crm?: boolean; client360?: boolean } | null;
  if (permissions?.crm === false && permissions?.client360 === false) throw new DisplayRouteError("CRM and Client 360 access are disabled for this staff account", 403);
  return { user: authData.user, role: "staff" };
}

function normalizedStatus(value: unknown) {
  return String(value || "").trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function timestamp(value: unknown, dateValue?: unknown): string | null {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const timeOnly = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  const date = String(dateValue || "").match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
  let candidate = raw;
  if (timeOnly && date) {
    let hours = Number(timeOnly[1]);
    const meridiem = timeOnly[4]?.toUpperCase();
    if (meridiem === "PM" && hours < 12) hours += 12;
    if (meridiem === "AM" && hours === 12) hours = 0;
    candidate = `${date}T${String(hours).padStart(2, "0")}:${timeOnly[2]}:${timeOnly[3] || "00"}-06:00`;
  }
  const parsed = new Date(candidate);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

function latestScan(row: Record<string, unknown>, checkinCreatedAt: string | null) {
  const candidates = [
    timestamp(row.hora_entregado, row.fecha_entregado),
    timestamp(row.fecha_entregado),
    timestamp(row.hora_descargado, row.fecha_descargado),
    timestamp(row.fecha_descargado),
    timestamp(row.fecha_transito),
    timestamp(checkinCreatedAt),
    timestamp(row.hora_fecha),
    timestamp(row.registro),
  ].filter((value): value is string => Boolean(value));
  return candidates.sort((left, right) => new Date(right).getTime() - new Date(left).getTime())[0] || null;
}

function stageFor(row: DbShipment, hasContainer: boolean): "FLORIDA" | "WAITING_CONTAINER" | "ON_CONTAINER" | "ROATAN_PICKUP" | "PICKED_UP" | "OTHER" {
  const status = normalizedStatus(row.estado);
  if (row.fecha_entregado || row.hora_entregado || ["entregado", "recogido", "delivered", "picked up", "collected"].some((value) => status.includes(value))) return "PICKED_UP";
  if (status.includes("descargado") || status.includes("unloaded") || status === "ready for pickup") return "ROATAN_PICKUP";
  if (status.includes("transito") || status.includes("transit") || status.includes("on container") || hasContainer) return "ON_CONTAINER";
  if (status.includes("registrado") || status.includes("registro") || status.includes("check in") || status.includes("check-in") || status.includes("checked in")) return "WAITING_CONTAINER";
  if (!status || status.includes("recibido") || status.includes("received")) return "FLORIDA";
  return "OTHER";
}

function dimensionsOf(row: Record<string, unknown> | undefined) {
  const values = [row?.largo, row?.ancho, row?.alto].map(Number);
  return values.every((value) => Number.isFinite(value) && value > 0) ? values.join(" × ") : null;
}

function missingDisplayTable(error: { message?: string } | null) {
  return Boolean(error?.message && /crm_customer_display_state|does not exist|schema cache/i.test(error.message));
}

function noStoreJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, max-age=0" } });
}

async function loadDisplayPayload(db: ReturnType<typeof adminClient>) {
  const emptyCounts = { total: 0, florida: 0, waitingContainer: 0, onContainer: 0, roatanPickup: 0, pickedUp: 0, earlierContainers: 0 };
  const { data: state, error: stateError } = await db.from("crm_customer_display_state").select("customer_id, updated_at").eq("id", "active").maybeSingle();
  if (stateError) {
    if (missingDisplayTable(stateError)) throw new DisplayRouteError("The customer TV screen is not configured yet. Apply the local customer-display migration first.", 503);
    throw stateError;
  }
  const customerId = state?.customer_id ? String(state.customer_id) : null;
  if (!customerId) return { customer_id: null, updated_at: state?.updated_at || null, customer: null, packages: [], earlier_packages: [], counts: emptyCounts };

  const { data: customer, error: customerError } = await db.from("numero_cliente").select("id, nombre, numero_cliente, puerto").eq("id", customerId).maybeSingle();
  if (customerError) throw customerError;
  if (!customer) return { customer_id: null, updated_at: state?.updated_at || null, customer: null, packages: [], earlier_packages: [], counts: emptyCounts };

  const allRows: DbShipment[] = [];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE_SIZE) {
    const { data, error } = await db.from("paquetes_registro")
      .select("id, tracking, estado, tipo_paquete, nombre_paqueteria, hora_fecha, registro, fecha_transito, fecha_descargado, hora_descargado, fecha_entregado, hora_entregado")
      .eq("numero_cliente_id", customerId)
      .order("creado_en", { ascending: false })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    const rows = (data || []) as DbShipment[];
    allRows.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  const shipments = allRows.filter((row) => !isInvoiceOnlyShipment(row) && !isArchivedShipment(row));
  const packageIds = shipments.map((row) => row.id).filter(Boolean);

  const checkins: Array<Record<string, any>> = [];
  for (let index = 0; index < packageIds.length; index += 200) {
    const batch = packageIds.slice(index, index + 200);
    const { data, error } = await db.from("paquetes_checkin")
      .select("paquete_id, largo, ancho, alto, creado_en")
      .in("paquete_id", batch)
      .order("creado_en", { ascending: false })
      .limit(5000);
    if (error) throw error;
    checkins.push(...(data || []));
  }
  const checkinByPackage = new Map<string, Record<string, any>>();
  checkins.forEach((row) => { if (!checkinByPackage.has(String(row.paquete_id))) checkinByPackage.set(String(row.paquete_id), row); });

  const links: Array<{ paquete_id: string; contenedor_id: string }> = [];
  for (let index = 0; index < packageIds.length; index += 200) {
    const batch = packageIds.slice(index, index + 200);
    const { data, error } = await db.from("contenedor_paquetes").select("paquete_id, contenedor_id").in("paquete_id", batch).limit(5000);
    if (error) throw error;
    links.push(...((data || []) as Array<{ paquete_id: string; contenedor_id: string }>));
  }
  const containerIds = Array.from(new Set(links.map((link) => String(link.contenedor_id)).filter(Boolean)));
  const containerRows: Array<{ id: string; codigo: string | null }> = [];
  for (let index = 0; index < containerIds.length; index += 200) {
    const batch = containerIds.slice(index, index + 200);
    const { data, error } = await db.from("contenedores").select("id, codigo").in("id", batch).limit(5000);
    if (error) throw error;
    containerRows.push(...((data || []) as Array<{ id: string; codigo: string | null }>));
  }
  const containerById = new Map(containerRows.map((container) => [String(container.id), String(container.codigo || container.id)]));
  const labelsByPackage = new Map<string, string[]>();
  links.forEach((link) => {
    const label = containerById.get(String(link.contenedor_id));
    if (!label) return;
    const id = String(link.paquete_id);
    const current = labelsByPackage.get(id) || [];
    if (!current.includes(label)) labelsByPackage.set(id, [...current, label]);
  });

  const displayedPackages = shipments.map((row) => {
    const id = String(row.id);
    const checkin = checkinByPackage.get(id);
    const containerLabels = labelsByPackage.get(id) || [];
    const stage = stageFor(row, containerLabels.length > 0);
    const lastScanAt = latestScan(row as unknown as Record<string, unknown>, checkin?.creado_en || null);
    return {
      id,
      tracking: String(row.tracking || "—"),
      kind: /\b(box|caja)\b/i.test(String(row.tipo_paquete || "")) ? "Box" : "Package",
      dimensions: dimensionsOf(checkin),
      status: row.estado || "Status not recorded",
      stage,
      container_labels: containerLabels,
      last_scan_at: lastScanAt,
      earlier: stage === "PICKED_UP",
    };
  }).sort((left, right) => new Date(right.last_scan_at || 0).getTime() - new Date(left.last_scan_at || 0).getTime());

  const counts = {
    total: displayedPackages.length,
    florida: displayedPackages.filter((item) => item.stage === "FLORIDA").length,
    waitingContainer: displayedPackages.filter((item) => item.stage === "WAITING_CONTAINER").length,
    onContainer: displayedPackages.filter((item) => item.stage === "ON_CONTAINER").length,
    roatanPickup: displayedPackages.filter((item) => item.stage === "ROATAN_PICKUP").length,
    pickedUp: displayedPackages.filter((item) => item.stage === "PICKED_UP").length,
    earlierContainers: new Set(displayedPackages.filter((item) => item.earlier).flatMap((item) => item.container_labels.length ? item.container_labels : [`no-container:${item.id}`])).size,
  };
  return {
    customer_id: customerId,
    updated_at: state?.updated_at || null,
    customer: { id: customer.id, name: customer.nombre, account_number: customer.numero_cliente, port: customer.puerto },
    packages: displayedPackages.filter((item) => !item.earlier),
    earlier_packages: displayedPackages.filter((item) => item.earlier),
    counts,
  };
}

export async function GET(request: Request) {
  try {
    const db = adminClient();
    await requireCrmActor(request, db);
    return noStoreJson(await loadDisplayPayload(db));
  } catch (error) {
    const status = error instanceof DisplayRouteError ? error.status : 500;
    const message = error instanceof DisplayRouteError ? error.message : "Customer TV display could not be loaded.";
    if (!(error instanceof DisplayRouteError)) console.error("Customer display read failed:", error instanceof Error ? error.message : "unknown error");
    return noStoreJson({ error: message }, status);
  }
}

export async function POST(request: Request) {
  try {
    const db = adminClient();
    const actor = await requireCrmActor(request, db);
    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid body");
      body = parsed as Record<string, unknown>;
    } catch {
      throw new DisplayRouteError("A valid JSON body is required", 400);
    }
    const value = body.customer_id;
    const customerId = value == null || value === "" ? null : typeof value === "string" ? value.trim() : "";
    if (customerId !== null && !UUID_PATTERN.test(customerId)) throw new DisplayRouteError("A valid customer ID is required", 400);
    if (customerId) {
      const { data: customer, error } = await db.from("numero_cliente").select("id").eq("id", customerId).maybeSingle();
      if (error) throw error;
      if (!customer) throw new DisplayRouteError("Customer not found", 404);
    }
    const { data, error } = await db.from("crm_customer_display_state").upsert({
      id: "active",
      customer_id: customerId,
      updated_at: new Date().toISOString(),
      updated_by: actor.user.id,
    }, { onConflict: "id" }).select("customer_id, updated_at").single();
    if (error) {
      if (missingDisplayTable(error)) throw new DisplayRouteError("The customer TV screen is not configured yet. Apply the local customer-display migration first.", 503);
      throw error;
    }
    return noStoreJson({ customer_id: data.customer_id || null, updated_at: data.updated_at });
  } catch (error) {
    const status = error instanceof DisplayRouteError ? error.status : 500;
    const message = error instanceof DisplayRouteError ? error.message : "Customer TV display could not be updated.";
    if (!(error instanceof DisplayRouteError)) console.error("Customer display update failed:", error instanceof Error ? error.message : "unknown error");
    return noStoreJson({ error: message }, status);
  }
}
