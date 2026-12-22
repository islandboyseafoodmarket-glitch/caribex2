import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { formatCustomerName, formatPortName } from "@/lib/customer-format";
import { SHIPMENT_VISIBILITY_FILTER } from "@/lib/shipment-visibility";

export const dynamic = "force-dynamic";
const RESEND_API_KEY = process.env.RESEND_API_KEY;

function escapeHtml(value: string) {
  return value.replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character] || character);
}
function publicOrigin(_request: Request) {
  return "https://www.caribexlogisticsgroup.com";
}

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

function hasRecentPasswordAuthentication(token: string) {
  try {
    const encodedPayload = token.split(".")[1];
    if (!encodedPayload) return false;
    const claims = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    // Supabase records authentication time on each AMR factor, not auth_time.
    // A newly issued/refreshed JWT alone must not extend an old password check.
    return Array.isArray(claims.amr) && claims.amr.some((factor: { method?: unknown; timestamp?: unknown } | null) => {
      if (factor?.method !== "password" || typeof factor.timestamp !== "number"
        || !Number.isFinite(factor.timestamp) || factor.timestamp <= 0) return false;
      const ageSeconds = Date.now() / 1000 - factor.timestamp;
      return ageSeconds >= -60 && ageSeconds <= 600;
    });
  } catch {
    return false;
  }
}

async function requireManifestEditor(request: Request, supabaseAdmin: ReturnType<typeof getAdminClient>) {
  const bearer = request.headers.get("authorization") || "";
  const token = bearer.replace(/^Bearer\s+/i, "");
  const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(token);
  if (authError || !authData.user) throw new Error("Authentication required");
  if (!hasRecentPasswordAuthentication(token)) throw new Error("A recent password confirmation is required to edit manifest bookings");

  const { data: admin, error: adminError } = await supabaseAdmin
    .from("administradores")
    .select("id")
    .eq("id", authData.user.id)
    .maybeSingle();
  if (adminError) throw adminError;
  if (admin) return;

  const { data: staff, error: staffError } = await supabaseAdmin
    .from("personal")
    .select("permissions")
    .eq("id", authData.user.id)
    .maybeSingle();
  if (staffError) throw staffError;
  const permissions = staff?.permissions && typeof staff.permissions === "object"
    ? staff.permissions as { ferry_manifests?: unknown }
    : {};
  if (permissions.ferry_manifests !== true) throw new Error("Ferry manifest access is not enabled for this staff account");
}

async function getManifest(token: string) {
  const supabaseAdmin = getAdminClient();
  const { data: manifest, error: manifestError } = await supabaseAdmin
    .from("ferry_manifests")
    .select("id, token, semana_inicio, semana_fin, estado, ubicacion, contenedor_id")
    .eq("token", token)
    .maybeSingle();
  if (manifestError) throw manifestError;
  if (!manifest) return null;

  const [{ data: entries, error: entriesError }, { data: container, error: containerError }] = await Promise.all([
    supabaseAdmin
      .from("ferry_manifest_entries")
      .select("id, manifiesto_id, paquete_id, numero_cliente_id, puerto, numero_cuenta, nombre_cliente, etiqueta_cantidad, numero_reserva, nombre_receptor, enviado_en, email_status, email_sent_at, email_error, shipment:paquetes_registro!inner(id)")
      .eq("manifiesto_id", manifest.id)
      .or(SHIPMENT_VISIBILITY_FILTER, { referencedTable: "shipment" })
      .order("puerto", { ascending: true })
      .order("nombre_cliente", { ascending: true }),
    supabaseAdmin.from("contenedores").select("codigo, creado_en").eq("id", manifest.contenedor_id).maybeSingle(),
  ]);
  if (entriesError) throw entriesError;
  if (containerError) throw containerError;

  const grouped = new Map<string, any>();
  for (const entry of entries || []) {
    const { shipment: _shipment, ...entryFields } = entry;
    const key = `${entry.numero_cliente_id}:${entry.puerto}`;
    const current = grouped.get(key);
    if (current) {
      current.package_count += 1;
      current.package_ids.push(entry.paquete_id);
      if (!current.numero_reserva && entry.numero_reserva) current.numero_reserva = entry.numero_reserva;
      if (!current.nombre_receptor && entry.nombre_receptor) current.nombre_receptor = entry.nombre_receptor;
      if (!current.enviado_en && entry.enviado_en) current.enviado_en = entry.enviado_en;
    } else {
      grouped.set(key, {
        ...entryFields,
        package_count: 1,
        package_ids: [entry.paquete_id],
        etiqueta_cantidad: "BOX= 1",
      });
    }
  }
  Array.from(grouped.values()).forEach((entry) => {
    entry.etiqueta_cantidad = `BOX= ${entry.package_count}`;
  });
  return { manifest: { ...manifest, container_codigo: container?.codigo || null, container_creado_en: container?.creado_en || null }, entries: Array.from(grouped.values()) };
}

export async function GET(_request: Request, { params }: { params: { token: string } }) {
  try {
    if (!params.token || params.token.length < 32) return NextResponse.json({ error: "Invalid manifest link" }, { status: 400 });
    const result = await getManifest(params.token);
    if (!result) return NextResponse.json({ error: "Manifest not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || "Could not load manifest" }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: { token: string } }) {
  try {
    if (!params.token || params.token.length < 32) return NextResponse.json({ error: "Invalid manifest link" }, { status: 400 });
    const body = await request.json();
    const entryId = String(body?.entry_id || "");
    const bookingNumber = String(body?.numero_reserva || "").trim();
    const adminEdit = body?.admin_edit === true;
    const sendNotification = body?.notify === true;
    if (!entryId || !bookingNumber) return NextResponse.json({ error: "A booking number is required" }, { status: 400 });
    if (bookingNumber.length > 100) return NextResponse.json({ error: "The submitted value is too long" }, { status: 400 });

    const supabaseAdmin = getAdminClient();
    if (adminEdit) {
      try {
        await requireManifestEditor(request, supabaseAdmin);
      } catch (error: any) {
        const message = error?.message || "Ferry manifest access is not enabled for this staff account";
        return NextResponse.json({ error: message }, { status: message.includes("Authentication") || message.includes("password confirmation") ? 401 : 403 });
      }
    }
    const { data: manifest, error: manifestError } = await supabaseAdmin
      .from("ferry_manifests")
      .select("id, estado")
      .eq("token", params.token)
      .maybeSingle();
    if (manifestError) throw manifestError;
    if (!manifest) return NextResponse.json({ error: "Manifest not found" }, { status: 404 });
    if (manifest.estado !== "active" && !adminEdit) return NextResponse.json({ error: "This manifest is read-only" }, { status: 409 });

    const { data: entry, error: entryLookupError } = await supabaseAdmin
      .from("ferry_manifest_entries")
      .select("id, paquete_id, numero_cliente_id, numero_cuenta, nombre_cliente, puerto, email_status")
      .eq("id", entryId)
      .eq("manifiesto_id", manifest.id)
      .maybeSingle();
    if (entryLookupError) throw entryLookupError;
    if (!entry) return NextResponse.json({ error: "Manifest entry not found" }, { status: 404 });

    const { data: customerEntries, error: customerEntriesError } = await supabaseAdmin
      .from("ferry_manifest_entries")
      .select("id, paquete_id")
      .eq("manifiesto_id", manifest.id)
      .eq("numero_cliente_id", entry.numero_cliente_id)
      .eq("puerto", entry.puerto);
    if (customerEntriesError) throw customerEntriesError;

    const isNotFound = bookingNumber.toUpperCase() === "NO";
    const { error } = await supabaseAdmin
      .from("ferry_manifest_entries")
      .update({ numero_reserva: bookingNumber, enviado_en: new Date().toISOString(), email_status: isNotFound ? "not_applicable" : "not_sent", email_sent_at: null, email_error: null })
      .eq("manifiesto_id", manifest.id)
      .eq("numero_cliente_id", entry.numero_cliente_id)
      .eq("puerto", entry.puerto);
    if (error) throw error;
    if (!isNotFound) {
      const deliveredAt = new Date();
      const { error: pickupError } = await supabaseAdmin.from("paquetes_registro").update({ estado: "Entregado", fecha_entregado: deliveredAt.toISOString().slice(0, 10), hora_entregado: deliveredAt.toTimeString().slice(0, 8), entregado_por: "Ferry booking" }).in("id", (customerEntries || []).map((item) => item.paquete_id).filter(Boolean));
      if (pickupError) throw pickupError;
    }

    let emailSent = false;
    let emailStatus = isNotFound ? "not_applicable" : "not_sent";
    let emailError: string | null = null;
    if (sendNotification && !isNotFound && RESEND_API_KEY && entry.numero_cliente_id) {
      const [{ data: customer }, { data: packageRow }] = await Promise.all([
        supabaseAdmin.from("numero_cliente").select("nombre, email, puerto").eq("id", entry.numero_cliente_id).maybeSingle(),
        supabaseAdmin.from("paquetes_registro").select("tracking, contenido").in("id", (customerEntries || []).map((item) => item.paquete_id)),
      ]);
      if (!customer?.email) {
        emailStatus = "no_email";
        emailError = "Customer email address is missing";
      } else {
        const safeName = escapeHtml(formatCustomerName(customer.nombre || entry.nombre_cliente));
        const safeBooking = escapeHtml(bookingNumber);
        const safeTracking = escapeHtml((packageRow || []).map((item: any) => item.tracking).filter(Boolean).join(", ") || "your shipment");
        const safePort = escapeHtml(formatPortName(customer.puerto || entry.puerto, "-"));
        const html = `<div style="font-family:Arial,sans-serif;color:#0f172a;max-width:620px;margin:auto"><h1 style="color:#0f4c81">Caribex Logistics Group</h1><h2>Ferry booking confirmed</h2><p>Hello ${safeName},</p><p>Your ferry booking number has been confirmed for ${customerEntries?.length || 1} shipment${(customerEntries?.length || 1) === 1 ? "" : "s"}.</p><div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:16px"><p><strong>Booking number:</strong> ${safeBooking}</p><p><strong>Tracking:</strong> ${safeTracking}</p><p><strong>Port:</strong> ${safePort}</p></div><p>Please keep this booking number for pickup and future reference. You can view your shipment status and ferry bookings in the <a href="${escapeHtml(`${publicOrigin(request)}/portal/login`)}">Caribex Customer Portal</a>.</p><p>Thank you,<br />Caribex Logistics Group</p></div>`;
        try {
          const sent = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ from: "info@caribexlogisticsgroup.com", to: customer.email, subject: `Ferry booking confirmed: ${bookingNumber}`, html }) });
          emailSent = sent.ok;
          emailStatus = sent.ok ? "sent" : "failed";
          if (!sent.ok) emailError = `Resend returned HTTP ${sent.status}`;
        } catch (error: any) {
          emailStatus = "failed";
          emailError = error?.message || "Email request failed";
        }
      }
    } else if (!isNotFound && sendNotification) {
      emailStatus = "failed";
      emailError = RESEND_API_KEY ? "Customer could not be identified" : "Email service is not configured";
    }
    const { error: emailStatusError } = await supabaseAdmin
      .from("ferry_manifest_entries")
      .update({ email_status: emailStatus, email_sent_at: emailSent ? new Date().toISOString() : null, email_error: emailError })
      .eq("manifiesto_id", manifest.id)
      .eq("numero_cliente_id", entry.numero_cliente_id)
      .eq("puerto", entry.puerto);
    if (emailStatusError) throw emailStatusError;
    return NextResponse.json({ ok: true, email_sent: emailSent, email_status: emailStatus, email_error: emailError });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || "Could not submit booking" }, { status: 500 });
  }
}
