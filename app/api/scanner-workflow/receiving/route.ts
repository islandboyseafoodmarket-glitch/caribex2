import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { CHECK_IN_STAGE_QUERY, RECEIVING_STAGE_QUERY } from "@/lib/shipping-rules";
import { calculateWorkflowBilling } from "@/lib/workflow-billing";
import { getInvoicePricingSettings } from "@/lib/invoice-settings-server";
import { formatCustomerName } from "@/lib/customer-format";
import { caribexManualLabelOwnerMatches, caribexManualLabelOwnerMismatchMessage } from "@/lib/caribex-manual-label-owner";
import { requireScannerPermission, requireScannerActor, scannerPermissionErrorStatus } from "@/lib/scanner-permissions";

function escapeHtml(value: unknown) {
  return String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character] || character);
}

export const dynamic = "force-dynamic";

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

async function requireStaff(request: Request, supabase: SupabaseClient) {
  const authorization = request.headers.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) throw new Error("Authentication is required");
  const { data, error } = await supabase.auth.getUser(authorization.slice(7));
  if (error || !data.user) throw new Error("Invalid authentication token");
  const [{ data: admin }, { data: staff }] = await Promise.all([
    supabase.from("administradores").select("id").eq("id", data.user.id).maybeSingle(),
    supabase.from("personal").select("id, nombre, nombre_personal").eq("id", data.user.id).maybeSingle(),
  ]);
  if (!admin && !staff) throw new Error("Staff access is required");
  return {
    user: data.user,
    name: admin
      ? "Admin"
      : staff?.nombre || staff?.nombre_personal ||
        (data.user.user_metadata?.full_name as string | undefined) ||
        data.user.email ||
        "Staff",
    role: admin ? "admin" : "staff",
  };
}

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "Unexpected error";
  const databaseError = error as { code?: string };
  if (databaseError.code === "23505" || /paquetes_registro_tracking_unique_idx/i.test(message)) {
    return NextResponse.json({
      error: "This tracking number is already registered and cannot be received a second time.",
      code: "DUPLICATE_TRACKING",
    }, { status: 409 });
  }
  if (databaseError.code === "23514" && /This Caribex label is assigned to/i.test(message)) {
    return NextResponse.json({ error: message, code: "MANUAL_LABEL_CUSTOMER_MISMATCH" }, { status: 409 });
  }
  return NextResponse.json({ error: message }, { status: scannerPermissionErrorStatus(message) });
}

function safeDiagnosticError(error: unknown) {
  const errorName = error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(error.name)
    ? error.name
    : "UnknownError";
  const record = error && typeof error === "object" ? error as { code?: unknown } : null;
  const errorCode = typeof record?.code === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(record.code)
    ? record.code
    : undefined;
  return { errorName, ...(errorCode ? { errorCode } : {}) };
}

function beginReceivingRequest(request: Request) {
  const requestId = crypto.randomUUID();
  const method = request.method.toUpperCase();
  const hasAuthorization = /^Bearer\s+\S+/i.test(request.headers.get("authorization") || "");
  const hasScannerSessionHeader = Boolean(request.headers.get("x-scanner-session")?.trim());
  console.info("[scanner-receiving] API request received", {
    requestId,
    method,
    hasAuthorization,
    hasScannerSessionHeader,
  });
  return { requestId, method };
}

function receivingErrorResponse(error: unknown, requestId: string, method: string, stage: string) {
  const response = errorResponse(error);
  response.headers.set("x-caribex-request-id", requestId);
  console.error("[scanner-receiving] API request failed", {
    requestId,
    method,
    stage,
    status: response.status,
    ...safeDiagnosticError(error),
  });
  return response;
}

function normalizeUspsTracking(tracking: string) {
  const value = tracking.trim().toUpperCase();
  // The number printed under USPS TRACKING # is the customer-facing number.
  // Preserve it exactly; routing prefixes are removed by carrier detection
  // before this API is called, not by shortening a valid 20/22-digit number.
  return value;
}

function isCaribexManualTracking(tracking: string) {
  return /^\d{5}-2026-CARIBEX$/i.test(tracking.trim());
}

async function getManualLabelCustomerMismatch(supabase: SupabaseClient, tracking: string, customerId: string | null) {
  if (!isCaribexManualTracking(tracking)) return null;

  const { data: label, error: labelError } = await supabase
    .from("caribex_manual_labels")
    .select("account_number, destination_port")
    .ilike("tracking", tracking)
    .maybeSingle();
  if (labelError) throw labelError;
  if (!label || (label.account_number == null && label.destination_port == null)) return null;

  const { data: customer, error: customerError } = customerId
    ? await supabase.from("numero_cliente").select("numero_cliente, puerto").eq("id", customerId).maybeSingle()
    : { data: null, error: null };
  if (customerError) throw customerError;
  return caribexManualLabelOwnerMatches(label, customer)
    ? null
    : caribexManualLabelOwnerMismatchMessage(label);
}

function trackingCandidates(tracking: string, carrier = "") {
  const value = normalizeUspsTracking(tracking);
  const candidates = [value];
  // Records created by the old bug may have the first three USPS digits
  // removed. Keep them findable and prevent a duplicate while they are being
  // corrected, but always save new records with the complete value.
  if (carrier.trim().toUpperCase() === "USPS" && /^\d{20}$|^\d{22}$/.test(value)) {
    candidates.push(value.slice(3));
  }
  return Array.from(new Set(candidates));
}

function removeUnknownOwnerMarker(notes: string | null, customerId: string | null) {
  if (!customerId || !notes) return notes;
  const cleaned = notes
    .split(/\r?\n/)
    .filter((line) => !/^unknown owner\s*-\s*pending customer identification$/i.test(line.trim()))
    .join("\n")
    .trim();
  return cleaned || null;
}

function isPhotoFile(value: FormDataEntryValue): value is File {
  return (
    typeof value !== "string" &&
    typeof (value as File).arrayBuffer === "function" &&
    typeof (value as File).size === "number" &&
    Number((value as File).size) > 0
  );
}

function parsePhotoUrls(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((url): url is string => typeof url === "string" && url.trim().length > 0);
  }
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed.filter((url): url is string => typeof url === "string" && url.trim().length > 0);
    }
  } catch {
    // Older rows may contain a comma-separated list instead of a JSON array.
  }
  return value.split(",").map((url) => url.trim()).filter(Boolean);
}

async function uploadPhotoFiles(supabase: SupabaseClient, shipmentId: string, photos: File[], requestId: string) {
  const storage = supabase.storage.from("notas-imagenes");
  const storagePaths: string[] = [];
  const imageUrls: string[] = [];
  const extensionsByMime: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/heic": "heic",
    "image/heif": "heif",
    "image/gif": "gif",
  };
  const supportedExtensions = new Set(Object.values(extensionsByMime));

  try {
    for (let index = 0; index < photos.length; index += 1) {
      const photo = photos[index];
      const name = typeof photo.name === "string" ? photo.name : "";
      const candidateExtension = name.split(".").pop()?.toLowerCase() || "";
      const reportedType = typeof photo.type === "string" ? photo.type.trim().toLowerCase() : "";
      const extension = supportedExtensions.has(candidateExtension)
        ? candidateExtension
        : extensionsByMime[reportedType] || "jpg";
      const contentType = reportedType.startsWith("image/")
        ? reportedType === "image/jpg" ? "image/jpeg" : reportedType
        : Object.entries(extensionsByMime).find(([, mapped]) => mapped === extension)?.[0] || "image/jpeg";
      const path = `scanner/${shipmentId}/${Date.now()}-${index}-${crypto.randomUUID()}.${extension}`;
      const photoBytes = new Uint8Array(await photo.arrayBuffer());
      const { error: uploadError } = await storage.upload(path, photoBytes, {
        contentType,
        upsert: false,
      });
      if (uploadError) throw uploadError;
      storagePaths.push(path);
      const publicUrl = storage.getPublicUrl(path).data.publicUrl;
      if (!publicUrl) throw new Error("Supabase Storage did not return a public photo URL");
      imageUrls.push(publicUrl);
    }
    return { imageUrls, storagePaths };
  } catch (error) {
    if (storagePaths.length) {
      const { error: cleanupError } = await storage.remove(storagePaths);
      if (cleanupError) console.error("[scanner-receiving] Partial photo cleanup failed", { requestId, ...safeDiagnosticError(cleanupError) });
    }
    console.error("[scanner-receiving] Photo upload failed", {
      requestId,
      photoCount: photos.length,
      ...safeDiagnosticError(error),
    });
    throw new Error(`Photo upload failed: ${error instanceof Error ? error.message : "Unexpected storage error"}`);
  }
}

async function findTrackingMatches(supabase: SupabaseClient, tracking: string, carrier = "", excludeId?: string) {
  let query = supabase
    .from("paquetes_registro")
    .select("id, tracking, estado")
    .in("tracking", trackingCandidates(tracking, carrier))
    .neq("estado", "Archivado")
    .limit(10);
  if (excludeId) query = query.neq("id", excludeId);
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function GET(request: Request) {
  const trace = beginReceivingRequest(request);
  let diagnosticStage = "initialize_supabase";
  try {
    const supabase = adminClient();
    const params = new URL(request.url).searchParams;
    const search = params.get("search")?.trim() || "";
    const stage = params.get("stage") === "check_in" ? "check_in" : "received";
    diagnosticStage = "authorize";
    await requireScannerPermission(request, supabase, stage === "check_in" ? "workflow_check_in" : "workflow_receiving");
    const statuses = stage === "check_in" ? CHECK_IN_STAGE_QUERY : RECEIVING_STAGE_QUERY;
    diagnosticStage = "query_packages";
    let query = supabase.from("paquetes_registro").select("id, tracking, nombre_paqueteria, tipo_paquete, contenido, notas, notas_imagenes, registro, estado, hora_fecha, creado_en, numero_cliente_id, billing_subtotal, billing_tax, billing_total, invoice_status, approval_status, numero_cliente:numero_cliente_id (id, numero_cliente, nombre)").in("estado", statuses).order("creado_en", { ascending: false }).limit(1000);
    if (search) query = query.or(`tracking.ilike.%${search}%,nombre_paqueteria.ilike.%${search}%,contenido.ilike.%${search}%`);
    const { data, error } = await query;
    if (error) throw error;
    const ids = (data || []).map((row) => row.id);
    diagnosticStage = "query_checkin_details";
    const { data: checkins, error: checkinError } = ids.length
      ? await supabase.from("paquetes_checkin").select("paquete_id, alto, ancho, largo, peso, cargos_adicionales, creado_en").in("paquete_id", ids).order("creado_en", { ascending: false })
      : { data: [], error: null };
    if (checkinError) throw checkinError;
    const checkinByPackage = new Map<string, any>();
    for (const row of checkins || []) checkinByPackage.set(String(row.paquete_id), row);
    let packages = data || [];
    if (search) {
      const normalized = search.toLowerCase();
      const customerIds = new Set<string>();
      const accountFilter = /^\d+$/.test(search) ? `,numero_cliente.eq.${search}` : "";
      const { data: matchingCustomers } = await supabase
        .from("numero_cliente")
        .select("id, numero_cliente, nombre")
        .or(`nombre.ilike.%${search}%${accountFilter}`)
        .limit(100);
      for (const customer of matchingCustomers || []) customerIds.add(String(customer.id));
      packages = packages.filter((row) => `${row.tracking || ""} ${row.nombre_paqueteria || ""} ${row.contenido || ""}`.toLowerCase().includes(normalized) || (row.numero_cliente_id && customerIds.has(String(row.numero_cliente_id))));
    }
    return NextResponse.json({ stage, status_values: statuses, packages: packages.map((row) => ({ ...row, notas: removeUnknownOwnerMarker(row.notas || null, row.numero_cliente_id || null), checkin: checkinByPackage.get(String(row.id)) || null })) });
  } catch (error) { return receivingErrorResponse(error, trace.requestId, trace.method, diagnosticStage); }
}

export async function POST(request: Request) {
  const trace = beginReceivingRequest(request);
  let diagnosticStage = "initialize_supabase";
  try {
    const supabase = adminClient();
    diagnosticStage = "parse_request_body";
    const isMultipart = request.headers.get("content-type")?.toLowerCase().includes("multipart/form-data") || false;
    const body = isMultipart ? await request.formData() : await request.json();
    const value = (key: string) => isMultipart ? String(body.get(key) || "") : String(body?.[key] || "");
    diagnosticStage = "authorize_request";
    const actor = await requireScannerPermission(request, supabase, value("stage") === "check_in" ? "workflow_check_in" : "workflow_receiving");
    const ownerUnknown = value("owner_unknown").toLowerCase() === "true";
    const noteText = value("note").trim();
    const jsonPhotoBase64 = !isMultipart && typeof body?.photo_base64 === "string" ? body.photo_base64.trim() : "";
    const photos = isMultipart
      ? body.getAll("photo").filter(isPhotoFile)
      : jsonPhotoBase64
        ? [new File([Buffer.from(jsonPhotoBase64, "base64")], String(body.photo_name || "package-photo.jpg"), { type: String(body.photo_type || "image/jpeg") })]
        : [];
    const requestedCarrier = value("carrier").trim();
    const requestedCharges = value("cargos_adicionales").trim();
    if (requestedCharges && actor.role !== "admin") await requireScannerPermission(request, supabase, "shipment_add_operational_fee");
    const tracking = normalizeUspsTracking(value("tracking"));
    // Generated staff/admin labels are Caribex shipments, even when an older
    // mobile client submits an empty or unknown carrier value.
    const carrier = isCaribexManualTracking(tracking) ? "Caribex" : requestedCarrier;
    const requestedType = value("type").trim().toUpperCase();
    const type = requestedType === "BOX" ? "BOX" : requestedType === "PACKAGE" ? "PACKAGE" : "";
    const dimensions = {
      alto: value("alto") === "" ? null : Number(value("alto")),
      ancho: value("ancho") === "" ? null : Number(value("ancho")),
      largo: value("largo") === "" ? null : Number(value("largo")),
      peso: value("peso") === "" ? null : Number(value("peso")),
    };
    const cubicFeet = dimensions.alto && dimensions.ancho && dimensions.largo
      ? Number(((dimensions.alto * dimensions.ancho * dimensions.largo) / 1728).toFixed(2))
      : type === "PACKAGE" ? 1 : null;
    if (!tracking) return NextResponse.json({ error: "Tracking number or barcode is required" }, { status: 400 });
    if (!type) return NextResponse.json({ error: "Select Box or Package" }, { status: 400 });
    if (ownerUnknown && !noteText && photos.length === 0) return NextResponse.json({ error: "Unknown Owner requires an internal note or a photo" }, { status: 400 });
    if (photos.some((photo: File) => photo.size > 8 * 1024 * 1024)) return NextResponse.json({ error: "Each photo must be 8 MB or smaller", code: "PHOTO_TOO_LARGE" }, { status: 400 });
    diagnosticStage = "check_existing_tracking";
    const existingMatches = await findTrackingMatches(supabase, tracking, carrier);
    if (existingMatches.length) {
      const canAttachPhoto = photos.length > 0 && existingMatches.length === 1 &&
        normalizeUspsTracking(String(existingMatches[0].tracking || "")) === tracking &&
        (CHECK_IN_STAGE_QUERY as readonly string[]).includes(String(existingMatches[0].estado || "").trim());
      if (canAttachPhoto) {
        const match = existingMatches[0];
        const { data: existingPackage, error: readError } = await supabase
          .from("paquetes_registro")
          .select("id, tracking, nombre_paqueteria, tipo_paquete, contenido, notas, notas_imagenes, registro, estado, hora_fecha, cubic_feet, prepaid_review_required, prepaid_review_status, billing_subtotal, billing_tax, billing_total")
          .eq("id", match.id)
          .maybeSingle();
        if (readError) throw readError;
        if (existingPackage) {
          diagnosticStage = "upload_photo_to_existing_shipment";
          const uploaded = await uploadPhotoFiles(supabase, String(existingPackage.id), photos, trace.requestId);
          const priorUrls = parsePhotoUrls(existingPackage.notas_imagenes);
          const mergedUrls = [...priorUrls, ...uploaded.imageUrls.filter((url) => !priorUrls.includes(url))];
          diagnosticStage = "save_existing_photo_metadata";
          const { data: updated, error: updateError } = await supabase
            .from("paquetes_registro")
            .update({ notas_imagenes: mergedUrls })
            .eq("id", existingPackage.id)
            .select("id, tracking, nombre_paqueteria, tipo_paquete, contenido, notas, notas_imagenes, registro, estado, hora_fecha, cubic_feet, prepaid_review_required, prepaid_review_status, billing_subtotal, billing_tax, billing_total")
            .single();
          if (updateError) {
            const { error: cleanupError } = await supabase.storage.from("notas-imagenes").remove(uploaded.storagePaths);
            if (cleanupError) console.error("[scanner-receiving] Photo cleanup after shipment update failed", { requestId: trace.requestId, ...safeDiagnosticError(cleanupError) });
            throw updateError;
          }
          const { error: logError } = await supabase.from("staff_action_logs").insert({
            actor_id: actor.user.id,
            actor_name: actor.name,
            actor_email: actor.user.email || null,
            actor_role: actor.role,
            action: "receiving_package_photo_attached",
            entity_type: "paquetes_registro",
            entity_id: existingPackage.id,
            tracking: existingPackage.tracking,
            success: true,
            details: { photo_count: uploaded.imageUrls.length, source: "scanner_workflow_app" },
          });
          if (logError) console.error("[scanner-receiving] Photo attachment audit log failed", { requestId: trace.requestId, ...safeDiagnosticError(logError) });
          return NextResponse.json({ package: updated, photo_uploaded: true });
        }
      }
      const existing = existingMatches[0];
      return NextResponse.json({
        error: "This tracking number is already registered and cannot be received a second time.",
        code: "DUPLICATE_TRACKING",
        tracking: existing.tracking,
        current_status: existing.estado,
        matches: existingMatches.map((match) => ({ id: match.id, tracking: match.tracking, current_status: match.estado })),
      }, { status: 409 });
    }
    diagnosticStage = "prepare_shipment_billing";
    const customerId = value("customer_id").trim() || null;
    const ownerMismatch = await getManualLabelCustomerMismatch(supabase, tracking, customerId);
    if (ownerMismatch) {
      return NextResponse.json({ error: ownerMismatch, code: "MANUAL_LABEL_CUSTOMER_MISMATCH" }, { status: 409 });
    }
    const { data: allowanceCustomer } = customerId
      ? await supabase.from("numero_cliente").select("id, nombre, email, tipo_cuenta, prepaid_rate_per_cubic_foot, prepaid_allowance_cubic_feet, prepaid_used_cubic_feet, prepaid_notice_level").eq("id", customerId).maybeSingle()
      : { data: null };
    const pricing = await getInvoicePricingSettings(supabase);
    const billing = calculateWorkflowBilling({
      tipo_paquete: type,
      tipo_cuenta: allowanceCustomer?.tipo_cuenta,
      prepaid_rate_per_cubic_foot: allowanceCustomer?.prepaid_rate_per_cubic_foot,
      pricing,
      ...dimensions,
      cargos_adicionales: value("cargos_adicionales"),
    });
    const allowance = Number(allowanceCustomer?.prepaid_allowance_cubic_feet || 0);
    const used = Number(allowanceCustomer?.prepaid_used_cubic_feet || 0);
    const projected = cubicFeet == null ? used : used + cubicFeet;
    const isPrepaidDeveloper = allowanceCustomer?.tipo_cuenta === "Developer / Builder — Prepaid";
    const reviewRequired = isPrepaidDeveloper ? allowance <= 0 || projected > allowance : allowance > 0 && projected > allowance;
    const note = [ownerUnknown ? "UNKNOWN OWNER - pending customer identification" : "", noteText].filter(Boolean).join("\n") || null;
    diagnosticStage = "create_shipment_record";
    const { data, error } = await supabase.from("paquetes_registro").insert({ tracking, nombre_paqueteria: carrier, tipo_paquete: type, contenido: value("contents").trim() || null, notas: note, numero_cliente_id: customerId, registro: actor.name, estado: "Recibido", cubic_feet: cubicFeet, prepaid_review_required: reviewRequired, prepaid_review_status: reviewRequired ? "PENDING_ADMIN" : "NOT_REQUIRED", ...(billing ? { billing_subtotal: billing.subtotal, billing_tax: billing.tax, billing_total: billing.total } : {}) }).select("id, tracking, nombre_paqueteria, tipo_paquete, contenido, notas, notas_imagenes, registro, estado, hora_fecha, cubic_feet, prepaid_review_required, prepaid_review_status, billing_subtotal, billing_tax, billing_total").single();
    if (error) throw error;
    let savedPackage = data;
    if (Object.values(dimensions).some((dimension) => dimension !== null)) {
      diagnosticStage = "save_shipment_dimensions";
      const { error: checkinError } = await supabase.from("paquetes_checkin").insert({ paquete_id: data.id, numero_cliente_id: customerId, ...dimensions });
      if (checkinError) throw checkinError;
    }
    if (customerId && cubicFeet != null && allowance > 0) {
      const level = projected > allowance ? 100 : projected >= allowance * 0.9 ? 90 : projected >= allowance * 0.75 ? 75 : 0;
      await supabase.from("numero_cliente").update({ prepaid_used_cubic_feet: projected, prepaid_notice_level: Math.max(Number(allowanceCustomer?.prepaid_notice_level || 0), level) }).eq("id", customerId);
      if (level >= 75 && level > Number(allowanceCustomer?.prepaid_notice_level || 0)) {
        await supabase.from("prepaid_notification_log").upsert({ numero_cliente_id: customerId, level, used_cubic_feet: projected, allowance_cubic_feet: allowance, sent_to: allowanceCustomer?.email || null }, { onConflict: "numero_cliente_id,level" });
        if (allowanceCustomer?.email && process.env.RESEND_API_KEY) {
          const gradient = level === 75 ? "#2563eb,#60a5fa" : level === 90 ? "#d97706,#fbbf24" : "#b91c1c,#fb7185";
          const subject = level === 100 ? "Caribex: prepaid cubic-foot allowance exceeded" : `Caribex: ${level}% of your prepaid cubic-foot allowance used`;
          const greeting = allowanceCustomer.nombre ? `Hello ${escapeHtml(formatCustomerName(allowanceCustomer.nombre))},` : "Hello,";
          const html = `<div style="font-family:Arial,sans-serif;color:#17324d"><div style="padding:24px;border-radius:14px;background:linear-gradient(135deg,${gradient});color:#fff"><h2 style="margin:0">Caribex space update</h2><p style="margin-bottom:0">${level === 100 ? "Your prepaid allowance has been exceeded. Please contact Caribex before sending additional shipments." : `You have used approximately ${level}% of your prepaid cubic-foot allowance.`}</p></div><p>${greeting}</p><p>You have used <strong>${projected.toFixed(2)} cubic feet</strong> of your <strong>${allowance.toFixed(2)} cubic-foot</strong> allowance.</p><p>Please contact Caribex if you want to request additional space.</p></div>`;
          try {
            await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ from: "info@caribexlogisticsgroup.com", to: allowanceCustomer.email, subject, html }) });
          } catch { /* email is best effort; the notification log remains authoritative */ }
        }
      }
    }
    if (photos.length > 0) {
      diagnosticStage = "upload_photo_to_new_shipment";
      const uploaded = await uploadPhotoFiles(supabase, String(data.id), photos, trace.requestId);
      const { data: updated, error: imageError } = await supabase.from("paquetes_registro").update({ notas_imagenes: uploaded.imageUrls }).eq("id", data.id).select("id, tracking, nombre_paqueteria, tipo_paquete, contenido, notas, notas_imagenes, registro, estado, hora_fecha, cubic_feet, prepaid_review_required, prepaid_review_status, billing_subtotal, billing_tax, billing_total").single();
      if (imageError) throw imageError;
      savedPackage = updated;
    }
    diagnosticStage = "write_receiving_audit_log";
    await supabase.from("staff_action_logs").insert({ actor_id: actor.user.id, actor_name: actor.name, actor_email: actor.user.email || null, actor_role: actor.role, action: "receiving_package_created", entity_type: "paquetes_registro", entity_id: data.id, tracking, success: true, details: { type, owner_unknown: ownerUnknown, customer_id: customerId, photo_uploaded: photos.length > 0, photo_count: photos.length, source: "scanner_workflow_app" } });
    return NextResponse.json({ package: savedPackage });
  } catch (error) { return receivingErrorResponse(error, trace.requestId, trace.method, diagnosticStage); }
}

export async function PATCH(request: Request) {
  const trace = beginReceivingRequest(request);
  let diagnosticStage = "initialize_supabase";
  try {
    const supabase = adminClient();
    diagnosticStage = "parse_request_body";
    const body = await request.json();
    diagnosticStage = "authorize_request";
    const actor = await requireScannerPermission(request, supabase, body?.stage === "check_in" ? "workflow_check_in" : "workflow_receiving");
    const id = String(body?.id || "").trim();
    if (!id) return NextResponse.json({ error: "Package id is required" }, { status: 400 });
    const customerId = String(body?.customer_id || "").trim() || null;
    const carrier = String(body?.carrier || "").trim();
    const updateTracking = normalizeUspsTracking(String(body?.tracking || ""));
    const updateCarrier = isCaribexManualTracking(updateTracking) ? "Caribex" : carrier;
    const update = { tracking: updateTracking, nombre_paqueteria: updateCarrier, tipo_paquete: body?.type === "BOX" ? "BOX" : "PACKAGE", contenido: String(body?.contents || "").trim() || null, notas: removeUnknownOwnerMarker(String(body?.note || "").trim() || null, customerId), numero_cliente_id: customerId };
    if (!update.tracking) return NextResponse.json({ error: "Tracking number is required" }, { status: 400 });
    diagnosticStage = "read_existing_shipment";
    const { data: existingPackage, error: existingPackageError } = await supabase
      .from("paquetes_registro")
      .select("id, tracking, nombre_paqueteria, tipo_paquete, contenido, notas, numero_cliente_id")
      .eq("id", id)
      .maybeSingle();
    if (existingPackageError) throw existingPackageError;
    if (!existingPackage) return NextResponse.json({ error: "Package not found" }, { status: 404 });
    if (actor.role !== "admin" && String(existingPackage.numero_cliente_id || "") !== String(customerId || "")) {
      return NextResponse.json({ error: "Staff cannot reassign a shipment to a different customer." }, { status: 403 });
    }
    const ownerMismatch = await getManualLabelCustomerMismatch(supabase, updateTracking, customerId);
    if (ownerMismatch) {
      return NextResponse.json({ error: ownerMismatch, code: "MANUAL_LABEL_CUSTOMER_MISMATCH" }, { status: 409 });
    }
    const existingMatches = await findTrackingMatches(supabase, update.tracking, carrier, id);
    if (existingMatches.length) {
      return NextResponse.json({
        error: "That tracking number belongs to another shipment and cannot be reused.",
        code: "DUPLICATE_TRACKING",
        tracking: update.tracking,
        matches: existingMatches.map((match) => ({ id: match.id, tracking: match.tracking, current_status: match.estado })),
      }, { status: 409 });
    }
    const changedFields: string[] = (Object.keys(update) as Array<keyof typeof update>).filter((field) => String(existingPackage[field] ?? "") !== String(update[field] ?? ""));
    const hasCheckinFields = [body?.alto, body?.ancho, body?.largo, body?.peso, body?.cargos_adicionales].some((value) => value !== undefined);
    const { data: existingCheckin } = hasCheckinFields
      ? await supabase.from("paquetes_checkin").select("id, alto, ancho, largo, peso, cargos_adicionales").eq("paquete_id", id).order("creado_en", { ascending: false }).limit(1).maybeSingle()
      : { data: null };
    if (actor.role !== "admin" && body?.cargos_adicionales !== undefined) {
      const priorCharges = String(existingCheckin?.cargos_adicionales || "").trim();
      const nextCharges = String(body?.cargos_adicionales || "").trim();
      if (nextCharges !== priorCharges) await requireScannerPermission(request, supabase, "shipment_add_operational_fee");
    }
    const checkinUpdate = hasCheckinFields ? {
      alto: body?.alto === "" || body?.alto == null ? null : Number(body.alto),
      ancho: body?.ancho === "" || body?.ancho == null ? null : Number(body.ancho),
      largo: body?.largo === "" || body?.largo == null ? null : Number(body.largo),
      peso: body?.peso === "" || body?.peso == null ? null : Number(body.peso),
      cargos_adicionales: String(body?.cargos_adicionales || "").trim() || null,
    } : null;
    const { data: billingCustomer } = checkinUpdate && customerId
      ? await supabase.from("numero_cliente").select("tipo_cuenta, prepaid_rate_per_cubic_foot").eq("id", customerId).maybeSingle()
      : { data: null };
    const pricing = checkinUpdate ? await getInvoicePricingSettings(supabase) : null;
    const billing = checkinUpdate ? calculateWorkflowBilling({
      tipo_paquete: update.tipo_paquete,
      tipo_cuenta: billingCustomer?.tipo_cuenta,
      prepaid_rate_per_cubic_foot: billingCustomer?.prepaid_rate_per_cubic_foot,
      pricing: pricing || undefined,
      ...checkinUpdate,
    }) : null;
    const billingFields = billing ? { billing_subtotal: billing.subtotal, billing_tax: billing.tax, billing_total: billing.total } : {};
    if (checkinUpdate) {
      (Object.keys(checkinUpdate) as Array<keyof typeof checkinUpdate>).forEach((field) => {
        if (String(existingCheckin?.[field] ?? "") !== String(checkinUpdate[field] ?? "")) changedFields.push(`checkin.${field}`);
      });
    }
    diagnosticStage = "update_shipment_record";
    const { data, error } = await supabase.from("paquetes_registro").update({ ...update, ...billingFields }).eq("id", id).select("id, tracking, nombre_paqueteria, tipo_paquete, contenido, notas, registro, estado, hora_fecha, numero_cliente_id, billing_subtotal, billing_tax, billing_total").single();
    if (error) throw error;
    if (hasCheckinFields) {
      diagnosticStage = "save_shipment_dimensions";
      const checkinPayload = {
        paquete_id: id,
        numero_cliente_id: customerId,
        ...checkinUpdate,
      };
      const checkinResult = existingCheckin?.id
        ? await supabase.from("paquetes_checkin").update(checkinPayload).eq("id", existingCheckin.id)
        : await supabase.from("paquetes_checkin").insert(checkinPayload);
      if (checkinResult.error) throw checkinResult.error;
    }
    if (changedFields.length) {
      diagnosticStage = "write_receiving_audit_log";
      await supabase.from("staff_action_logs").insert({ actor_id: actor.user.id, actor_name: actor.name, actor_email: actor.user.email || null, actor_role: actor.role, action: "receiving_package_updated", entity_type: "paquetes_registro", entity_id: id, tracking: data.tracking, success: true, details: { changed_fields: changedFields, customer_id: customerId, source: "scanner_workflow_app" } });
    }
    return NextResponse.json({ package: data, changed: changedFields.length > 0, changed_fields: changedFields });
  } catch (error) { return receivingErrorResponse(error, trace.requestId, trace.method, diagnosticStage); }
}

export async function DELETE(request: Request) {
  const trace = beginReceivingRequest(request);
  let diagnosticStage = "initialize_supabase";
  try {
    const supabase = adminClient();
    diagnosticStage = "authorize_request";
    const actor = await requireScannerPermission(request, supabase, "shipment_delete_or_archive");
    diagnosticStage = "validate_shipment_id";
    const id = new URL(request.url).searchParams.get("id")?.trim();
    if (!id) return NextResponse.json({ error: "Package id is required" }, { status: 400 });
    diagnosticStage = "read_shipment_record";
    const { data: existing } = await supabase.from("paquetes_registro").select("tracking").eq("id", id).maybeSingle();
    diagnosticStage = "delete_shipment_record";
    const { error } = await supabase.from("paquetes_registro").delete().eq("id", id);
    if (error) throw error;
    diagnosticStage = "write_receiving_audit_log";
    await supabase.from("staff_action_logs").insert({ actor_id: actor.user.id, actor_name: actor.name, actor_email: actor.user.email || null, actor_role: actor.role, action: "receiving_package_deleted", entity_type: "paquetes_registro", entity_id: id, tracking: existing?.tracking || null, success: true, details: { source: "scanner_workflow_app" } });
    return NextResponse.json({ ok: true });
  } catch (error) { return receivingErrorResponse(error, trace.requestId, trace.method, diagnosticStage); }
}
