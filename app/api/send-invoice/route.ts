import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { buildInvoiceEmailOpenPixelUrl, createInvoiceEmailOpenToken, hashInvoiceEmailOpenToken } from "@/lib/invoice-email-open";
import { applyShipmentVisibility } from "@/lib/shipment-visibility";
import { renderCustomerInvoiceDocument } from "@/lib/customer-invoice-document";
import { InvoiceDisplayError, loadInvoiceDisplayGroup } from "@/lib/invoice-display-server";
import { ensureInvoiceGroup, InvoiceGroupPaymentError } from "@/lib/invoice-group-payments-server";

export async function POST(request: Request) {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const bearer = request.headers.get("authorization") || "";
    if (!url || !serviceKey || !bearer.startsWith("Bearer ")) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const supabase = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: auth, error: authError } = await supabase.auth.getUser(bearer.slice(7));
    if (authError || !auth.user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const actorId = auth.user.id;
    const [{ data: admin, error: adminError }, { data: staff, error: staffError }] = await Promise.all([
      supabase.from("administradores").select("id").eq("id", actorId).maybeSingle(),
      supabase.from("personal").select("id, nombre, nombre_personal, rol").eq("id", actorId).maybeSingle(),
    ]);
    if (adminError || staffError) throw adminError || staffError;
    if (!admin && !staff) return NextResponse.json({ error: "Admin or staff access required" }, { status: 403 });
    const body = await request.json();
    const tracking = typeof body.tracking === "string" ? body.tracking.trim() : "";
    const to = typeof body.to === "string" ? body.to.trim() : "";
    const subject = typeof body.subject === "string" ? body.subject.trim() : "";
    if (!to || !subject || !tracking) return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    const resendKey = process.env.RESEND_API_KEY;
    if (!resendKey) return NextResponse.json({ error: "Email service not configured" }, { status: 500 });

    const { data: selected, error: selectedError } = await applyShipmentVisibility(supabase.from("paquetes_registro")
      .select("id, numero_cliente_id").eq("tracking", tracking)).neq("estado", "Archivado")
      .order("creado_en", { ascending: false }).limit(1).maybeSingle();
    if (selectedError) throw selectedError;
    if (!selected) return NextResponse.json({ error: "Saved invoice not found" }, { status: 404 });
    const { data: checkin, error: checkinError } = await supabase.from("paquetes_checkin")
      .select("parent_box_id, cargos_adicionales, consolidacion").eq("paquete_id", selected.id)
      .order("creado_en", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
    if (checkinError) throw checkinError;
    if (checkin?.parent_box_id) return NextResponse.json({ error: "Consolidated child packages must be included on the parent box invoice." }, { status: 409 });

    // Read-only discovery is shared by previews, portal documents and payments.
    // Every monetary value comes from saved rows or issued group snapshots.
    const display = await loadInvoiceDisplayGroup(supabase, selected.id);
    if (display.summary.total > 0 && display.summary.balance <= 0) return NextResponse.json({ error: "This invoice is already paid. Use payment history instead of sending a new payment request." }, { status: 409 });
    const { data: customer, error: customerError } = await supabase.from("numero_cliente")
      .select("id, nombre, numero_cliente").eq("id", selected.numero_cliente_id).maybeSingle();
    if (customerError) throw customerError;
    if (!customer) return NextResponse.json({ error: "Invoice customer not found" }, { status: 409 });
    const sentAt = new Date().toISOString();
    let invoiceNumber = display.summary.invoice_number;
    if (!invoiceNumber) {
      const { data, error } = await supabase.rpc("allocate_invoice_number", { p_account_number: customer.numero_cliente, p_invoice_date: sentAt });
      if (error || !data) throw error || new Error("Could not allocate invoice number");
      invoiceNumber = String(data);
    }
    const group = await ensureInvoiceGroup(supabase, { invoiceId: display.summary.anchor_id, memberIds: display.summary.member_ids, actorId, invoiceNumber });
    // A concurrent charge/payment must never cause a different email than the
    // verified snapshot. Retry discovery rather than silently sending stale data.
    if (group.total !== display.summary.total || group.subtotal !== display.summary.subtotal || group.tax !== display.summary.tax || group.paid !== display.summary.paid) {
      return NextResponse.json({ error: "Invoice changed while preparing the email. Reload it and try again.", code: "INVOICE_CONCURRENT_CHANGE" }, { status: 409 });
    }
    let serviceDate = display.anchor.creado_en;
    if (!/manual[\s_]+invoice/i.test(String(display.anchor.nombre_paqueteria || display.anchor.tipo_paquete || ""))) {
      const { data: link, error } = await supabase.from("contenedor_paquetes").select("contenedor_id").eq("paquete_id", display.summary.anchor_id).limit(1).maybeSingle();
      if (error) throw error;
      if (link?.contenedor_id) {
        const { data: container, error: containerError } = await supabase.from("contenedores").select("creado_en").eq("id", link.contenedor_id).maybeSingle();
        if (containerError) throw containerError;
        serviceDate = container?.creado_en || serviceDate;
      }
    }
    const token = createInvoiceEmailOpenToken();
    const tokenHash = hashInvoiceEmailOpenToken(token);
    let pixelUrl: string | null = null;
    const { error: trackingError } = await supabase.from("invoice_email_open_tracking").insert({ token_hash: tokenHash, invoice_ids: group.member_ids });
    if (trackingError) console.warn("Invoice email open tracking unavailable:", trackingError.message);
    else pixelUrl = buildInvoiceEmailOpenPixelUrl(token);
    const html = renderCustomerInvoiceDocument({
      invoiceItems: display.items, invoiceNumber: group.invoice_number || invoiceNumber,
      clientName: customer.nombre, clientNumber: customer.numero_cliente, serviceDate,
      extraCharges: display.items.length === 1 ? String(checkin?.cargos_adicionales || "").split(",").map(value => value.trim()).filter(Boolean) : [],
      customerInvoiceNote: typeof body.customerInvoiceNote === "string" ? body.customerInvoiceNote : null,
      isConsolidationBox: Boolean(checkin?.consolidacion),
      consolidatedPackagesCount: display.items.filter(item => item.typeLabel === "Consolidated package").length,
      invoiceOpenPixelUrl: pixelUrl,
    });
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "CARIBEX <no-reply@caribexlogisticsgroup.com>", to, subject, html }),
    });
    if (!response.ok) {
      if (pixelUrl) await supabase.from("invoice_email_open_tracking").delete().eq("token_hash", tokenHash);
      console.error("Invoice provider rejected email:", response.status);
      return NextResponse.json({ error: "Failed to send email" }, { status: 502 });
    }
    const { error: timestampError } = await supabase.from("paquetes_registro")
      .update({ invoice_number: group.invoice_number || invoiceNumber, invoice_sent_at: sentAt }).in("id", group.member_ids).is("invoice_sent_at", null);
    if (timestampError) throw timestampError;
    const { error: statusError } = await supabase.from("paquetes_registro").update({ invoice_status: "SENT" }).in("id", group.member_ids).or("invoice_status.is.null,invoice_status.neq.PAID");
    if (statusError) throw statusError;
    const { error: auditError } = await supabase.from("staff_action_logs").insert({
      actor_id: actorId, actor_name: admin ? "Admin" : staff?.nombre || staff?.nombre_personal || auth.user.email || null,
      actor_email: auth.user.email || null, actor_role: admin ? "admin" : "staff", action: "send_invoice", entity_type: "invoice_email", tracking,
      customer_name: customer.nombre, customer_account_number: customer.numero_cliente, success: true,
      details: { recipient: to, subject, total: group.total, group_id: group.group_id, member_ids: group.member_ids, sender: "CARIBEX <no-reply@caribexlogisticsgroup.com>" },
      user_agent: request.headers.get("user-agent") || null,
    });
    if (auditError) console.warn("Invoice email sent but activity logging failed:", auditError.message);
    return NextResponse.json({ ok: true, groupedItemCount: display.items.length, invoiceNumber: group.invoice_number || invoiceNumber, total: group.total });
  } catch (error: unknown) {
    if (error instanceof InvoiceDisplayError || error instanceof InvoiceGroupPaymentError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    console.error("Error in /api/send-invoice:", error);
    return NextResponse.json({ error: "Unexpected error" }, { status: 500 });
  }
}
