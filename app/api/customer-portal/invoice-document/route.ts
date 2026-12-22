import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { applyShipmentVisibility } from "@/lib/shipment-visibility";
import { invoiceShipmentTypeLabel } from "@/lib/invoice-consolidation";
import { renderCustomerInvoiceDocument, type CustomerInvoiceItem } from "@/lib/customer-invoice-document";

export const dynamic = "force-dynamic";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INVOICE_FIELDS = "id, numero_cliente_id, invoice_number, tracking, tipo_paquete, nombre_paqueteria, contenido, billing_subtotal, billing_tax, billing_total, invoice_status, creado_en, invoice_sent_at";

/** Read-only invoice presentation. Never recalculate billing or send an email from the portal. */
export async function GET(request: Request) {
  try {
    const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    if (!token) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const invoiceId = new URL(request.url).searchParams.get("invoice_id") || "";
    if (!UUID_PATTERN.test(invoiceId)) return NextResponse.json({ error: "A valid invoice ID is required" }, { status: 400 });
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error("Server configuration unavailable");
    const supabase = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: auth, error: authError } = await supabase.auth.getUser(token);
    const email = auth.user?.email?.trim().toLowerCase();
    if (authError || !email) return NextResponse.json({ error: "Invalid customer session" }, { status: 401 });
    const { data: customer, error: customerError } = await supabase.from("numero_cliente")
      .select("id, nombre, numero_cliente").eq("email", email).maybeSingle();
    if (customerError) throw customerError;
    if (!customer) return NextResponse.json({ error: "Customer profile not found" }, { status: 404 });
    const { data: invoice, error: invoiceError } = await applyShipmentVisibility(supabase.from("paquetes_registro")
      .select(INVOICE_FIELDS).eq("id", invoiceId).eq("numero_cliente_id", customer.id))
      .not("billing_total", "is", null).maybeSingle();
    if (invoiceError) throw invoiceError;
    if (!invoice) return NextResponse.json({ error: "Invoice not found for this customer" }, { status: 404 });
    const { data: invoiceCheckin, error: invoiceCheckinError } = await supabase.from("paquetes_checkin")
      .select("parent_box_id").eq("paquete_id", invoice.id).order("creado_en", { ascending: false }).limit(1).maybeSingle();
    if (invoiceCheckinError) throw invoiceCheckinError;
    if (invoiceCheckin?.parent_box_id) return NextResponse.json({ error: "This package is included on its parent box invoice" }, { status: 404 });

    // The send-invoice route persists the same invoice number on its grouped rows.
    // Unsent/unnumbered invoices remain individual; never guess or mix customers.
    let rows = [invoice];
    if (invoice.invoice_number) {
      rows = [];
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await applyShipmentVisibility(supabase.from("paquetes_registro")
          .select(INVOICE_FIELDS).eq("numero_cliente_id", customer.id).eq("invoice_number", invoice.invoice_number))
          .not("billing_total", "is", null).order("id", { ascending: true }).range(offset, offset + 499);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < 500) break;
      }
      if (!rows.some((row) => row.id === invoice.id)) throw new Error("Invoice group unavailable");
    }
    const latest = new Map<string, any>();
    for (let start = 0; start < rows.length; start += 100) {
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await supabase.from("paquetes_checkin")
          .select("paquete_id, parent_box_id, largo, ancho, alto, cargos_adicionales, creado_en")
          .in("paquete_id", rows.slice(start, start + 100).map((row) => row.id))
          .order("creado_en", { ascending: false }).order("id", { ascending: false }).range(offset, offset + 499);
        if (error) throw error;
        for (const checkin of data || []) if (!latest.has(checkin.paquete_id)) latest.set(checkin.paquete_id, checkin);
        if (!data || data.length < 500) break;
      }
    }
    const items: CustomerInvoiceItem[] = rows.map((row) => {
      const checkin = latest.get(row.id);
      const amounts = [row.billing_subtotal, row.billing_tax, row.billing_total];
      if (amounts.some((value) => value == null || !Number.isFinite(Number(value)))) throw new Error("Stored invoice amounts unavailable");
      const dimensions = [checkin?.largo, checkin?.ancho, checkin?.alto].map(Number);
      return {
        id: row.id, tracking: row.tracking || "-", typeLabel: invoiceShipmentTypeLabel(row.tipo_paquete, checkin?.parent_box_id),
        contents: row.contenido || null, isManualInvoice: /manual\s+invoice/i.test(String(row.nombre_paqueteria || "")),
        dimensions: /\b(box|caja)\b/i.test(String(row.tipo_paquete || "")) && dimensions.every((value) => Number.isFinite(value) && value > 0) ? dimensions.join(" × ") : null,
        subtotal: Number(row.billing_subtotal), tax: Number(row.billing_tax), total: Number(row.billing_total),
      };
    });
    const parentIds = new Set(Array.from(latest.values()).map((checkin) => checkin.parent_box_id).filter(Boolean));
    items.sort((left, right) => Number(parentIds.has(right.id)) - Number(parentIds.has(left.id)) || right.total - left.total || right.subtotal - left.subtotal);
    const extraCharges = rows.length === 1 ? String(latest.get(invoice.id)?.cargos_adicionales || "").split(",").map((value) => value.trim()).filter(Boolean) : [];
    const { data: link, error: linkError } = await supabase.from("contenedor_paquetes").select("contenedor_id").eq("paquete_id", invoice.id).limit(1).maybeSingle();
    if (linkError) throw linkError;
    let containerId = link?.contenedor_id;
    if (!containerId && latest.get(invoice.id)?.parent_box_id) {
      const { data: parentLink, error } = await supabase.from("contenedor_paquetes").select("contenedor_id").eq("paquete_id", latest.get(invoice.id).parent_box_id).limit(1).maybeSingle();
      if (error) throw error;
      containerId = parentLink?.contenedor_id;
    }
    let serviceDate = invoice.creado_en;
    if (containerId) {
      const { data: container, error } = await supabase.from("contenedores").select("creado_en").eq("id", containerId).limit(1).maybeSingle();
      if (error) throw error;
      serviceDate = container?.creado_en || serviceDate;
    }
    const html = renderCustomerInvoiceDocument({ invoiceItems: items, invoiceNumber: invoice.invoice_number,
      clientName: customer.nombre, clientNumber: customer.numero_cliente, serviceDate, extraCharges,
      paid: rows.every((row) => String(row.invoice_status || "").toUpperCase() === "PAID"),
    });
    return NextResponse.json({ html }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "The invoice document is temporarily unavailable" }, { status: 500 });
  }
}
