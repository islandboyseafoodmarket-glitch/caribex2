import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { parseInvoiceChargeLine, invalidInvoiceChargeLines, invalidStaffInvoiceChargeLines, roundMoney } from "@/lib/invoice-pricing";
import { getInvoicePricingSettings } from "@/lib/invoice-settings-server";

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}
async function actor(request: Request, supabase: SupabaseClient) {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) throw new Error("Authentication is required");
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) throw new Error("Invalid authentication token");
  const [{ data: admin }, { data: staff }] = await Promise.all([
    supabase.from("administradores").select("id").eq("id", data.user.id).maybeSingle(),
    supabase.from("personal").select("id, nombre, nombre_personal").eq("id", data.user.id).maybeSingle(),
  ]);
  if (!admin && !staff) throw new Error("Staff access is required");
  return { user: data.user, name: admin ? "Admin" : staff?.nombre || staff?.nombre_personal || data.user.email || "Staff", role: admin ? "admin" : "staff" };
}
export async function POST(request: Request) {
  try {
    const supabase = adminClient();
    const staff = await actor(request, supabase);
    const body = await request.json();
    const customerId = String(body?.customer_id || "").trim() || null;
    const tracking = String(body?.tracking || `MANUAL-${Date.now()}`).trim().toUpperCase();
    const requestedInvoiceDate = String(body?.invoice_date || "").trim();
    const dateParts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Tegucigalpa", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    const todayInHonduras = `${dateParts.find((part) => part.type === "year")?.value}-${dateParts.find((part) => part.type === "month")?.value}-${dateParts.find((part) => part.type === "day")?.value}`;
    const invoiceDate = requestedInvoiceDate || todayInHonduras;
    const parsedInvoiceDate = new Date(`${invoiceDate}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate) || !Number.isFinite(parsedInvoiceDate.getTime()) || parsedInvoiceDate.toISOString().slice(0, 10) !== invoiceDate) {
      return NextResponse.json({ error: "Choose a valid invoice date" }, { status: 400 });
    }
    const chargeLines = String(body?.additional_charges || "").split(",").map((line) => line.trim()).filter(Boolean);
    const customItems: unknown[] = Array.isArray(body?.custom_items) ? body.custom_items : [];
    const customChargeLines: string[] = customItems.map((item: unknown): string | null => {
      const value = item && typeof item === "object" ? item as { description?: unknown; quantity?: unknown; unitPrice?: unknown } : {};
      const description = String(value.description || "").trim().replace(/,/g, " ");
      const quantity = Math.floor(Number(value.quantity));
      const unitPrice = Number(value.unitPrice);
      if (!description || !Number.isFinite(quantity) || quantity < 1 || !Number.isFinite(unitPrice) || unitPrice <= 0) return null;
      const amount = roundMoney(quantity * unitPrice);
      return `${description} × ${quantity} (+$${amount.toFixed(2)})`;
    }).filter((line): line is string => Boolean(line));
    if (customItems.length !== customChargeLines.length) return NextResponse.json({ error: "Each custom item needs a description, quantity, and positive unit price" }, { status: 400 });
    const allChargeLines = [...chargeLines, ...customChargeLines];
    const fragileChargeLine = allChargeLines.find((line) => /fragile shipment|fragile.*cubic|cargo por envio fragil/i.test(line));
    if (fragileChargeLine) return NextResponse.json({ error: "Fragile shipment charges can only be selected and calculated during Check In." }, { status: 400 });
    const invalidChargeLines = invalidInvoiceChargeLines(allChargeLines);
    const invalidStaffPrices = staff.role === "staff" ? invalidStaffInvoiceChargeLines(chargeLines) : [];
    if (invalidStaffPrices.length) return NextResponse.json({ error: "Staff can use preset charge and catalog prices only. Ask an Admin to change a charge amount." }, { status: 403 });
    if (invalidChargeLines.length) return NextResponse.json({ error: `Each selected charge needs a positive amount: ${invalidChargeLines.join(", ")}` }, { status: 400 });
    const invoiceNote = String(body?.description ?? "").trim();
    const description = invoiceNote || allChargeLines.map((line) => parseInvoiceChargeLine(line).description).join(", ") || "Invoice items";
    const approvalStatus = invoiceNote ? "PENDING" : "APPROVED";
    if (!customerId) return NextResponse.json({ error: "Select a customer" }, { status: 400 });
    if (!allChargeLines.length) return NextResponse.json({ error: "Add a catalog item, operational extra, or custom line item" }, { status: 400 });
    const customer = customerId ? (await supabase.from("numero_cliente").select("id, numero_cliente, nombre").eq("id", customerId).maybeSingle()).data : null;
    if (customerId && !customer) return NextResponse.json({ error: "Customer not found" }, { status: 404 });
    const finalSubtotal = roundMoney(allChargeLines.reduce((sum, line) => sum + parseInvoiceChargeLine(line).amount, 0));
    if (finalSubtotal <= 0) return NextResponse.json({ error: "The selected items do not have a billable amount" }, { status: 400 });
    const pricing = await getInvoicePricingSettings(supabase);
    const taxEnabled = staff.role === "admin" && typeof body?.tax_enabled === "boolean" ? body.tax_enabled : true;
    const finalTax = taxEnabled ? roundMoney(finalSubtotal * pricing.handlingFeeRate) : 0;
    const finalTotal = roundMoney(finalSubtotal + finalTax);
    const { data: allocatedInvoiceNumber, error: allocationError } = await supabase.rpc("allocate_invoice_number", {
      p_account_number: customer!.numero_cliente,
      p_invoice_date: new Date(`${invoiceDate}T12:00:00-06:00`).toISOString(),
    });
    if (allocationError || !allocatedInvoiceNumber) throw new Error(`Could not allocate invoice number: ${allocationError?.message || "no number returned"}`);
    const { data: shipment, error } = await supabase.from("paquetes_registro").insert({ tracking, nombre_paqueteria: "Manual Invoice", tipo_paquete: "MANUAL_INVOICE", contenido: description, numero_cliente_id: customerId, registro: staff.name, estado: "Descargado", billing_subtotal: finalSubtotal, billing_tax: finalTax, billing_total: finalTotal, approval_status: approvalStatus, invoice_status: "PENDING", invoice_date: invoiceDate, invoice_number: String(allocatedInvoiceNumber) }).select("id, tracking, tipo_paquete, contenido, numero_cliente_id, billing_subtotal, billing_tax, billing_total, approval_status, invoice_status, invoice_date, invoice_number").single();
    if (error) throw new Error(`Could not create manual invoice shipment: ${error.message}`);
    const { error: checkinError } = await supabase.from("paquetes_checkin").insert({ paquete_id: shipment.id, numero_cliente_id: customerId, cargos_adicionales: allChargeLines.join(", ") || null });
    if (checkinError) {
      await supabase.from("paquetes_registro").delete().eq("id", shipment.id);
      throw new Error(`Could not create manual invoice check-in record: ${checkinError.message}`);
    }
    await supabase.from("staff_action_logs").insert({ actor_id: staff.user.id, actor_name: staff.name, actor_email: staff.user.email || null, actor_role: staff.role, action: "manual_invoice_created", entity_type: "paquetes_registro", entity_id: shipment.id, tracking, customer_name: customer?.nombre || null, customer_account_number: customer?.numero_cliente || null, success: true, details: { source: "staff_invoice_panel", description, invoice_kind: "MANUAL_INVOICE" } });
    return NextResponse.json({ ok: true, shipment });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not create manual invoice";
    return NextResponse.json({ error: message }, { status: /authentication|token|access|required/i.test(message) ? 401 : 500 });
  }
}
