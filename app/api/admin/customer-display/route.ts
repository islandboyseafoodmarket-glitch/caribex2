import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { isArchivedShipment, isInvoiceOnlyShipment } from "@/lib/shipment-eligibility";

export const dynamic = "force-dynamic";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 500;
const MAX_ROWS = 5000;
const MAX_ACTIVE_CUSTOMERS = 12;

type Actor = { user: { id: string }; role: "admin" | "staff" };
type DbShipment = {
  id: string;
  creado_en: string | null;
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
type QueueRow = { queue_id: number; customer_id: string; added_at: string };
type QueueSummary = { active_customer_ids: string[]; waiting_customer_ids: string[]; waiting_count: number };
type DisplayPackage = {
  id: string;
  tracking: string;
  kind: string;
  dimensions: string | null;
  status: string;
  stage: "FLORIDA" | "WAITING_CONTAINER" | "ON_CONTAINER" | "ROATAN_PICKUP" | "PICKED_UP" | "OTHER";
  container_labels: string[];
  last_scan_at: string | null;
};
type CustomerDisplay = {
  queue_id: number;
  customer_id: string;
  added_at: string;
  customer: { id: string; name: string; account_number: number | null; port: string | null };
  packages: DisplayPackage[];
  counts: { total: number; unloaded: number; pickedUp: number; earlierContainers: number };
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
    timestamp(row.creado_en),
  ].filter((value): value is string => Boolean(value));
  return candidates.sort((left, right) => new Date(right).getTime() - new Date(left).getTime())[0] || null;
}

function stageFor(row: DbShipment, hasContainer: boolean): DisplayPackage["stage"] {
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
  return Boolean(error?.message && /crm_customer_display_(state|queue)|does not exist|schema cache/i.test(error.message));
}

function noStoreJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, max-age=0" } });
}

function queueSetupError() {
  return new DisplayRouteError("The customer TV screen is not configured yet. Apply the local customer-display queue migration first.", 503);
}

async function getQueueRows(db: ReturnType<typeof adminClient>): Promise<QueueRow[]> {
  const { count, error: countError } = await db.from("crm_customer_display_queue")
    .select("queue_id", { count: "exact", head: true });
  if (countError) {
    if (missingDisplayTable(countError)) throw queueSetupError();
    throw countError;
  }
  const rows: QueueRow[] = [];
  for (let offset = 0; offset < (count || 0); offset += PAGE_SIZE) {
    const { data, error } = await db.from("crm_customer_display_queue")
      .select("queue_id, customer_id, added_at")
      .order("queue_id", { ascending: true })
      .range(offset, Math.min(offset + PAGE_SIZE, count || 0) - 1);
    if (error) {
      if (missingDisplayTable(error)) throw queueSetupError();
      throw error;
    }
    rows.push(...((data || []) as QueueRow[]));
  }
  return rows;
}

function summarizeQueue(rows: QueueRow[]): QueueSummary {
  return {
    active_customer_ids: rows.slice(0, MAX_ACTIVE_CUSTOMERS).map((row) => String(row.customer_id)),
    waiting_customer_ids: rows.slice(MAX_ACTIVE_CUSTOMERS).map((row) => String(row.customer_id)),
    waiting_count: Math.max(0, rows.length - MAX_ACTIVE_CUSTOMERS),
  };
}

async function loadCustomerDisplay(db: ReturnType<typeof adminClient>, queueRow: QueueRow): Promise<{ display: CustomerDisplay; allPickedUp: boolean; completeRead: boolean }> {
  const customerId = String(queueRow.customer_id);
  const { data: customer, error: customerError } = await db.from("numero_cliente")
    .select("id, nombre, numero_cliente, puerto")
    .eq("id", customerId)
    .maybeSingle();
  if (customerError) throw customerError;
  if (!customer) throw new Error(`Customer ${customerId} referenced by the display queue was not found`);

  const allRows: DbShipment[] = [];
  let shipmentsTruncated = false;
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE_SIZE) {
    const { data, error } = await db.from("paquetes_registro")
      .select("id, creado_en, tracking, estado, tipo_paquete, nombre_paqueteria, hora_fecha, registro, fecha_transito, fecha_descargado, hora_descargado, fecha_entregado, hora_entregado")
      .eq("numero_cliente_id", customerId)
      .order("creado_en", { ascending: false })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    const rows = (data || []) as DbShipment[];
    allRows.push(...rows);
    if (rows.length < PAGE_SIZE) break;
    if (offset + rows.length >= MAX_ROWS) {
      const { data: extraRows, error: extraError } = await db.from("paquetes_registro")
        .select("id")
        .eq("numero_cliente_id", customerId)
        .order("creado_en", { ascending: false })
        .range(MAX_ROWS, MAX_ROWS);
      if (extraError) throw extraError;
      shipmentsTruncated = Boolean(extraRows?.length);
      break;
    }
  }

  // Invoice-only and archived shipments are intentionally excluded from display and pickup completion.
  const shipments = allRows.filter((row) => !isInvoiceOnlyShipment(row) && !isArchivedShipment(row));
  const packageIds = shipments.map((row) => row.id).filter(Boolean);
  const checkins: Array<Record<string, unknown>> = [];
  for (let index = 0; index < packageIds.length; index += 200) {
    const batch = packageIds.slice(index, index + 200);
    const { data, error } = await db.from("paquetes_checkin")
      .select("paquete_id, largo, ancho, alto, creado_en")
      .in("paquete_id", batch)
      .order("creado_en", { ascending: false })
      .limit(5000);
    if (error) throw error;
    checkins.push(...((data || []) as Array<Record<string, unknown>>));
  }
  const checkinByPackage = new Map<string, Record<string, unknown>>();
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

  const displayedPackages = shipments.map((row): DisplayPackage => {
    const id = String(row.id);
    const checkin = checkinByPackage.get(id);
    const containerLabels = labelsByPackage.get(id) || [];
    return {
      id,
      tracking: String(row.tracking || "—"),
      kind: /\b(box|caja)\b/i.test(String(row.tipo_paquete || "")) ? "Box" : "Package",
      dimensions: dimensionsOf(checkin),
      status: row.estado || "Status not recorded",
      stage: stageFor(row, containerLabels.length > 0),
      container_labels: containerLabels,
      last_scan_at: latestScan(row as unknown as Record<string, unknown>, checkin?.creado_en ? String(checkin.creado_en) : null),
    };
  }).sort((left, right) => new Date(right.last_scan_at || 0).getTime() - new Date(left.last_scan_at || 0).getTime());

  const pickedUpPackages = displayedPackages.filter((item) => item.stage === "PICKED_UP");
  const counts = {
    total: displayedPackages.length,
    unloaded: displayedPackages.filter((item) => item.stage === "ROATAN_PICKUP").length,
    pickedUp: pickedUpPackages.length,
    earlierContainers: new Set(pickedUpPackages.flatMap((item) => item.container_labels.length ? item.container_labels : [`no-container:${item.tracking}`])).size,
  };
  return {
    display: {
      queue_id: Number(queueRow.queue_id),
      customer_id: customerId,
      added_at: String(queueRow.added_at),
      customer: { id: String(customer.id), name: String(customer.nombre || ""), account_number: customer.numero_cliente == null ? null : Number(customer.numero_cliente), port: customer.puerto == null ? null : String(customer.puerto) },
      packages: displayedPackages,
      counts,
    },
    allPickedUp: displayedPackages.length > 0 && displayedPackages.every((item) => item.stage === "PICKED_UP"),
    completeRead: !shipmentsTruncated,
  };
}

async function loadDisplayResponse(db: ReturnType<typeof adminClient>) {
  const firstRows = await getQueueRows(db);
  const initiallyActive = firstRows.slice(0, MAX_ACTIVE_CUSTOMERS);
  const loaded = new Map<number, Awaited<ReturnType<typeof loadCustomerDisplay>>>();
  for (const row of initiallyActive) loaded.set(Number(row.queue_id), await loadCustomerDisplay(db, row));

  // Remove only fully picked-up customers after a complete shipment read; the next FIFO row then fills the slot.
  for (const row of initiallyActive) {
    const result = loaded.get(Number(row.queue_id));
    if (!result?.allPickedUp || !result.completeRead) continue;
    const { error } = await db.from("crm_customer_display_queue").delete()
      .eq("queue_id", row.queue_id)
      .eq("customer_id", row.customer_id);
    if (error) {
      if (missingDisplayTable(error)) throw queueSetupError();
      throw error;
    }
  }

  const currentRows = await getQueueRows(db);
  const currentActive = currentRows.slice(0, MAX_ACTIVE_CUSTOMERS);
  const customers: CustomerDisplay[] = [];
  for (const row of currentActive) {
    let result = loaded.get(Number(row.queue_id));
    if (!result) {
      result = await loadCustomerDisplay(db, row);
      loaded.set(Number(row.queue_id), result);
    }
    customers.push(result.display);
  }
  return { customers, ...summarizeQueue(currentRows) };
}

export async function GET(request: Request) {
  try {
    const db = adminClient();
    await requireCrmActor(request, db);
    if (new URL(request.url).searchParams.get("view") === "queue") return noStoreJson(summarizeQueue(await getQueueRows(db)));
    return noStoreJson(await loadDisplayResponse(db));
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

    const action = body.action;
    if (action !== "add" && action !== "remove") throw new DisplayRouteError("Action must be 'add' or 'remove'", 400);
    const value = body.customer_id;
    const customerId = typeof value === "string" ? value.trim() : "";
    if (!UUID_PATTERN.test(customerId)) throw new DisplayRouteError("A valid customer ID is required", 400);

    if (action === "add") {
      const { data: customer, error: customerError } = await db.from("numero_cliente").select("id").eq("id", customerId).maybeSingle();
      if (customerError) throw customerError;
      if (!customer) throw new DisplayRouteError("Customer not found", 404);
      const { error } = await db.from("crm_customer_display_queue").upsert({
        customer_id: customerId,
        added_by: actor.user.id,
      }, { onConflict: "customer_id", ignoreDuplicates: true });
      if (error) {
        if (missingDisplayTable(error)) throw queueSetupError();
        throw error;
      }
    } else {
      const { data: queueRow, error: lookupError } = await db.from("crm_customer_display_queue")
        .select("queue_id, customer_id")
        .eq("customer_id", customerId)
        .maybeSingle();
      if (lookupError) {
        if (missingDisplayTable(lookupError)) throw queueSetupError();
        throw lookupError;
      }
      if (queueRow) {
        const { error } = await db.from("crm_customer_display_queue").delete()
          .eq("queue_id", queueRow.queue_id)
          .eq("customer_id", customerId);
        if (error) throw error;
      }
    }
    return noStoreJson(summarizeQueue(await getQueueRows(db)));
  } catch (error) {
    const status = error instanceof DisplayRouteError ? error.status : 500;
    const message = error instanceof DisplayRouteError ? error.message : "Customer TV display could not be updated.";
    if (!(error instanceof DisplayRouteError)) console.error("Customer display update failed:", error instanceof Error ? error.message : "unknown error");
    return noStoreJson({ error: message }, status);
  }
}
