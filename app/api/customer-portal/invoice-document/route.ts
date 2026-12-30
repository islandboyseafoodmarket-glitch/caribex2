import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { InvoiceDisplayError, loadInvoiceDisplayGroup } from "@/lib/invoice-display-server";
import { renderCustomerInvoiceDocument } from "@/lib/customer-invoice-document";
import { applyShipmentVisibility } from "@/lib/shipment-visibility";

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
    const userId = auth.user?.id;
    if (authError || !userId) return NextResponse.json({ error: "Invalid customer session" }, { status: 401 });
    const { data: customer, error: customerError } = await supabase.from("numero_cliente")
      .select("id, nombre, numero_cliente").eq("auth_user_id", userId).maybeSingle();
    if (customerError) throw customerError;
    if (!customer) return NextResponse.json({ error: "Customer profile not found" }, { status: 404 });

    // Keep the customer ownership and visibility check ahead of the canonical loader.
    // Do not filter incomplete billing values here: the loader must return the explicit
    // 409 review response for null or malformed saved amounts.
    const { data: invoice, error: invoiceError } = await applyShipmentVisibility(supabase.from("paquetes_registro")
      .select(INVOICE_FIELDS).eq("id", invoiceId).eq("numero_cliente_id", customer.id)).maybeSingle();
    if (invoiceError) throw invoiceError;
    if (!invoice) return NextResponse.json({ error: "Invoice not found for this customer" }, { status: 404 });

    const { data: invoiceCheckin, error: invoiceCheckinError } = await supabase.from("paquetes_checkin")
      .select("parent_box_id, cargos_adicionales").eq("paquete_id", invoice.id)
      .order("creado_en", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
    if (invoiceCheckinError) throw invoiceCheckinError;
    if (invoiceCheckin?.parent_box_id) return NextResponse.json({ error: "This package is included on its parent box invoice" }, { status: 404 });

    const display = await loadInvoiceDisplayGroup(supabase, invoiceId);
    if (display.rows.some((row) => String(row.numero_cliente_id) !== String(customer.id))) {
      throw new InvoiceDisplayError(409, "INVOICE_MEMBERSHIP_INVALID", "Invoice membership could not be verified.");
    }

    // Preserve the portal's manual-date and physical-container-date behavior. The
    // canonical loader supplies all members/items; this lookup only supplies the
    // document's service date and never changes billing or membership.
    let serviceDate = invoice.creado_en;
    const { data: link, error: linkError } = await supabase.from("contenedor_paquetes")
      .select("contenedor_id").eq("paquete_id", invoice.id).limit(1).maybeSingle();
    if (linkError) throw linkError;
    let containerId = link?.contenedor_id;
    if (!containerId && invoiceCheckin?.parent_box_id) {
      const { data: parentLink, error: parentLinkError } = await supabase.from("contenedor_paquetes")
        .select("contenedor_id").eq("paquete_id", invoiceCheckin.parent_box_id).limit(1).maybeSingle();
      if (parentLinkError) throw parentLinkError;
      containerId = parentLink?.contenedor_id;
    }
    if (containerId) {
      const { data: container, error: containerError } = await supabase.from("contenedores")
        .select("creado_en").eq("id", containerId).limit(1).maybeSingle();
      if (containerError) throw containerError;
      serviceDate = container?.creado_en || serviceDate;
    }

    const extraCharges = display.items.length === 1
      ? String(invoiceCheckin?.cargos_adicionales || "").split(",").map((value) => value.trim()).filter(Boolean)
      : [];
    const html = renderCustomerInvoiceDocument({
      invoiceItems: display.items,
      invoiceNumber: display.summary.invoice_number,
      clientName: customer.nombre,
      clientNumber: customer.numero_cliente,
      serviceDate,
      extraCharges,
      paid: display.summary.invoice_status === "PAID",
    });
    return NextResponse.json({ html }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error: unknown) {
    if (error instanceof InvoiceDisplayError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    // Do not expose database/RPC details through the customer portal. Storage,
    // schema, and transient read failures are all retryable service failures.
    return NextResponse.json({ error: "The invoice document is temporarily unavailable", code: "INVOICE_DISPLAY_UNAVAILABLE" }, { status: 503 });
  }
}
