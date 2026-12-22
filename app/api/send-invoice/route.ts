import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { buildInvoiceEmailOpenPixelUrl, createInvoiceEmailOpenToken, hashInvoiceEmailOpenToken } from "@/lib/invoice-email-open";
import { calculateWorkflowBilling } from "@/lib/workflow-billing";
import { applyShipmentVisibility } from "@/lib/shipment-visibility";
import { getInvoicePricingSettings } from "@/lib/invoice-settings-server";
import { invoiceShipmentTypeLabel } from "@/lib/invoice-consolidation";

import { renderCustomerInvoiceDocument } from "@/lib/customer-invoice-document";

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const formatBoxMeasurements = (typeLabel: unknown, checkin: Record<string, unknown> | null | undefined) => {
  if (!/\b(box|caja)\b/i.test(String(typeLabel || ""))) return null;
  const dimensions = [checkin?.largo, checkin?.ancho, checkin?.alto].map(Number);
  if (!dimensions.every((value) => Number.isFinite(value) && value > 0)) return null;
  return dimensions.map((value) => String(value)).join(" × ");
};

if (!RESEND_API_KEY) {
  console.warn("RESEND_API_KEY is not set. Email sending will fail.");
}

export async function POST(request: Request) {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const bearer = request.headers.get("authorization") || "";
    if (!url || !serviceKey || !bearer.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }
    const authClient = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: authData } = await authClient.auth.getUser(bearer.slice(7));
    if (!authData.user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const [{ data: admin }, { data: staff }] = await Promise.all([
      authClient.from("administradores").select("id").eq("id", authData.user.id).maybeSingle(),
      authClient.from("personal").select("id").eq("id", authData.user.id).maybeSingle(),
    ]);
    if (!admin && !staff) return NextResponse.json({ error: "Admin or staff access required" }, { status: 403 });
    const body = await request.json();

    const {
      to,
      subject,
      clientName,
      clientNumber,
      tracking,
      typeLabel,
      contents,
      subtotal,
      tax,
      total,
      extraCharges,
      isConsolidationBox,
      consolidatedPackagesCount,
      serviceDate,
      customerInvoiceNote,
    } = body as {
      to: string;
      subject: string;
      clientName?: string | null;
      clientNumber?: number | null;
      tracking: string;
      typeLabel: string;
      contents?: string | null;
      subtotal: number;
      tax: number;
      total: number;
      extraCharges?: string[];
      isConsolidationBox?: boolean;
      consolidatedPackagesCount?: number | null;
      serviceDate?: string | null;
      customerInvoiceNote?: string | null;
    };

    if (!to || !subject || !tracking) {
      return NextResponse.json(
        { error: "Missing required fields" },
        { status: 400 },
      );
    }

    if (!RESEND_API_KEY) {
      return NextResponse.json(
        { error: "Email service not configured" },
        { status: 500 },
      );
    }

    const pricing = await getInvoicePricingSettings(authClient);
    type InvoiceItem = { id?: string; tracking: string; typeLabel: string; contents?: string | null; dimensions?: string | null; isManualInvoice?: boolean; subtotal: number; tax: number; total: number };
    let invoiceItems: InvoiceItem[] = [{
      tracking,
      typeLabel,
      contents,
      dimensions: null,
      isManualInvoice: false,
      subtotal: Number(subtotal) || 0,
      tax: Number(tax) || 0,
      total: Number(total) || 0,
    }];
    let resolvedServiceDate = serviceDate || null;
    let groupedShipmentIds: string[] = [];
    let persistedExtraCharges: string[] = [];
    let parentBoxIds = new Set<string>();

    // Invoices are grouped by customer and operational container. This keeps
    // one customer from receiving a separate email for every item in the same
    // shipment/container while preserving each item's tracking and charge.
    const { data: currentShipment } = await applyShipmentVisibility(authClient
      .from("paquetes_registro")
      .select("id, tracking, nombre_paqueteria, tipo_paquete, contenido, numero_cliente_id, estado, billing_subtotal, billing_tax, billing_total, invoice_status, invoice_number, creado_en"))
      .eq("tracking", tracking)
      .neq("estado", "Archivado")
      .order("creado_en", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (currentShipment) {
      if (String(currentShipment.invoice_status || "").toUpperCase() === "PAID") {
        return NextResponse.json({ error: "This invoice is already paid. Use payment history instead of sending a new payment request." }, { status: 409 });
      }
      const [{ data: currentLink }, { data: currentCheckin }] = await Promise.all([
        authClient
        .from("contenedor_paquetes")
        .select("contenedor_id")
        .eq("paquete_id", currentShipment.id)
        .limit(1)
        .maybeSingle(),
        authClient
          .from("paquetes_checkin")
          .select("parent_box_id, alto, ancho, largo, cargos_adicionales")
          .eq("paquete_id", currentShipment.id)
          .order("creado_en", { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);
      if (currentCheckin?.parent_box_id) {
        return NextResponse.json({ error: "Consolidated child packages must be included on the parent box invoice." }, { status: 409 });
      }
      persistedExtraCharges = String(currentCheckin?.cargos_adicionales || "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
      const currentStoredTotal = Number(currentShipment.billing_total);
      // Customer-facing invoice content comes from package contents. Never
      // allow the internal notas/staff-notes field to be rendered here.
      invoiceItems[0] = {
        ...invoiceItems[0],
        id: currentShipment.id,
        typeLabel: invoiceShipmentTypeLabel(currentShipment.tipo_paquete, currentCheckin?.parent_box_id),
        contents: currentShipment.contenido || null,
        subtotal: Number(currentShipment.billing_subtotal ?? invoiceItems[0].subtotal),
        tax: Number(currentShipment.billing_tax ?? invoiceItems[0].tax),
        total: Number(currentShipment.billing_total ?? invoiceItems[0].total),
        dimensions: formatBoxMeasurements(currentShipment.tipo_paquete, currentCheckin),
        isManualInvoice: /manual\s+invoice/i.test(String(currentShipment.nombre_paqueteria || "")),
      };
      if (!Number.isFinite(currentStoredTotal) || currentStoredTotal <= 0) {
        const currentBilling = calculateWorkflowBilling({ ...currentShipment, ...currentCheckin, pricing });
        if (currentBilling) {
          invoiceItems[0] = {
            ...invoiceItems[0],
            subtotal: currentBilling.subtotal,
            tax: currentBilling.tax,
            total: currentBilling.total,
          };
          await authClient.from("paquetes_registro").update({
            billing_subtotal: currentBilling.subtotal,
            billing_tax: currentBilling.tax,
            billing_total: currentBilling.total,
          }).eq("id", currentShipment.id);
        }
      }
      let containerId = currentLink?.contenedor_id || null;
      if (!containerId && currentCheckin?.parent_box_id) {
        const { data: parentLink } = await authClient
          .from("contenedor_paquetes")
          .select("contenedor_id")
          .eq("paquete_id", currentCheckin.parent_box_id)
          .limit(1)
          .maybeSingle();
        containerId = parentLink?.contenedor_id || null;
      }
      if (containerId) {
        const [{ data: container }, { data: links }] = await Promise.all([
          authClient.from("contenedores").select("creado_en").eq("id", containerId).limit(1).maybeSingle(),
          authClient.from("contenedor_paquetes").select("paquete_id").eq("contenedor_id", containerId).limit(5000),
        ]);
        resolvedServiceDate = resolvedServiceDate || container?.creado_en || null;
        const packageIds = (links || []).map((link) => link.paquete_id).filter(Boolean);
        if (packageIds.length) {
          const { data: directRows } = await applyShipmentVisibility(authClient
            .from("paquetes_registro")
            .select("id, tracking, nombre_paqueteria, tipo_paquete, contenido, numero_cliente_id, estado, billing_subtotal, billing_tax, billing_total"))
            .in("id", packageIds)
            .eq("numero_cliente_id", currentShipment.numero_cliente_id)
            .neq("estado", "Archivado")
            .limit(5000);
          const direct = directRows || [];
          const directIds = direct.map((row) => row.id);
          const { data: childLinks } = directIds.length
            ? await authClient.from("paquetes_checkin").select("paquete_id, parent_box_id").in("parent_box_id", directIds).limit(5000)
            : { data: [] };
          const childIds = Array.from(new Set((childLinks || []).map((link) => link.paquete_id).filter((id) => !directIds.includes(id))));
          const { data: childRows } = childIds.length
              ? await applyShipmentVisibility(authClient
                .from("paquetes_registro")
                .select("id, tracking, nombre_paqueteria, tipo_paquete, contenido, numero_cliente_id, estado, billing_subtotal, billing_tax, billing_total"))
                .in("id", childIds)
                .eq("numero_cliente_id", currentShipment.numero_cliente_id)
                .neq("estado", "Archivado")
                .limit(5000)
            : { data: [] };
          const rows = [...direct, ...(childRows || [])];
          if (rows.length > 1) {
            groupedShipmentIds = rows.map((row) => row.id);
            parentBoxIds = new Set(
              (childLinks || [])
                .map((link) => link.parent_box_id)
                .filter((id): id is string => Boolean(id))
                .map(String),
            );
            if (currentCheckin?.parent_box_id) {
              parentBoxIds.add(String(currentCheckin.parent_box_id));
            }
            const { data: checkins } = await authClient
              .from("paquetes_checkin")
              .select("paquete_id, parent_box_id, alto, ancho, largo, cargos_adicionales, creado_en")
              .in("paquete_id", groupedShipmentIds)
              .order("creado_en", { ascending: false })
              .limit(5000);
            const latestCheckin = new Map<string, any>();
            for (const checkin of checkins || []) {
              if (!latestCheckin.has(checkin.paquete_id)) latestCheckin.set(checkin.paquete_id, checkin);
            }
            const activeRows = rows.filter((row) => directIds.includes(row.id)
              || directIds.includes(String(latestCheckin.get(row.id)?.parent_box_id || "")));
            groupedShipmentIds = activeRows.map((row) => row.id);
            parentBoxIds = new Set(activeRows.map((row) => latestCheckin.get(row.id)?.parent_box_id).filter(Boolean).map(String));
            const billingUpdates: Promise<unknown>[] = [];
            invoiceItems = activeRows.map((row) => {
              const isCurrent = row.id === currentShipment.id;
              const checkin = latestCheckin.get(row.id) || null;
              const storedTotal = Number(row.billing_total);
              const calculated = (!Number.isFinite(storedTotal) || storedTotal <= 0)
                ? calculateWorkflowBilling({ ...row, ...checkin, pricing })
                : null;
              if (calculated) {
                billingUpdates.push(
                  Promise.resolve(authClient.from("paquetes_registro").update({
                    billing_subtotal: calculated.subtotal,
                    billing_tax: calculated.tax,
                    billing_total: calculated.total,
                  }).eq("id", row.id)),
                );
              }
              return {
                id: row.id,
                tracking: row.tracking,
                typeLabel: invoiceShipmentTypeLabel(row.tipo_paquete, checkin?.parent_box_id),
                contents: row.contenido || null,
                dimensions: formatBoxMeasurements(row.tipo_paquete, checkin),
                isManualInvoice: /manual\s+invoice/i.test(String(row.nombre_paqueteria || "")),
                subtotal: calculated?.subtotal ?? (Number(isCurrent && !Number(row.billing_subtotal) ? subtotal : row.billing_subtotal) || 0),
                tax: calculated?.tax ?? (Number(isCurrent && !Number(row.billing_tax) ? tax : row.billing_tax) || 0),
                total: calculated?.total ?? (Number(isCurrent && !Number(row.billing_total) ? total : row.billing_total) || 0),
              };
            });
            await Promise.all(billingUpdates);
          }
        }
      }
    }
    // Keep the parent BOX (and its tracking) ahead of consolidated children.
    // Preserve the previous value ordering only within each parent/child group.
    invoiceItems.sort((left, right) => {
      const leftIsParent = left.id ? parentBoxIds.has(left.id) : false;
      const rightIsParent = right.id ? parentBoxIds.has(right.id) : false;
      return Number(rightIsParent) - Number(leftIsParent)
        || right.total - left.total
        || right.subtotal - left.subtotal;
    });
    const invoiceSubtotal = invoiceItems.reduce((sum, item) => sum + item.subtotal, 0);
    const invoiceTax = invoiceItems.reduce((sum, item) => sum + item.tax, 0);
    const invoiceTotal = invoiceItems.reduce((sum, item) => sum + item.total, 0);
    const invoiceSentAt = new Date().toISOString();
    let invoiceNumber = currentShipment?.invoice_number || null;
    if (!invoiceNumber && currentShipment && typeof clientNumber === "number") {
      const { data: allocatedInvoiceNumber, error: allocationError } = await authClient.rpc("allocate_invoice_number", {
        p_account_number: clientNumber,
        p_invoice_date: invoiceSentAt,
      });
      if (allocationError || !allocatedInvoiceNumber) throw allocationError || new Error("Could not allocate invoice number");
      invoiceNumber = String(allocatedInvoiceNumber);
    }

    const trackingInvoiceIds = groupedShipmentIds.length
      ? groupedShipmentIds
      : currentShipment?.id
        ? [currentShipment.id]
        : [];
    const invoiceOpenToken = trackingInvoiceIds.length ? createInvoiceEmailOpenToken() : null;
    const invoiceOpenTrackingHash = invoiceOpenToken ? hashInvoiceEmailOpenToken(invoiceOpenToken) : null;
    let invoiceOpenPixelUrl: string | null = null;
    if (invoiceOpenToken && invoiceOpenTrackingHash) {
      const { error: trackingInsertError } = await authClient
        .from("invoice_email_open_tracking")
        .insert({ token_hash: invoiceOpenTrackingHash, invoice_ids: trackingInvoiceIds });
      if (trackingInsertError) {
        console.warn("Invoice email open tracking could not be initialized:", trackingInsertError.message);
      } else {
        invoiceOpenPixelUrl = buildInvoiceEmailOpenPixelUrl(invoiceOpenToken);
      }
    }

    const html = renderCustomerInvoiceDocument({
      invoiceItems, invoiceNumber, clientName, clientNumber, serviceDate: resolvedServiceDate,
      extraCharges: currentShipment ? persistedExtraCharges : extraCharges,
      customerInvoiceNote, isConsolidationBox, consolidatedPackagesCount, invoiceOpenPixelUrl,
    });

    const resendResponse = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: "CARIBEX <no-reply@caribexlogisticsgroup.com>",
        to,
        subject,
        html,
      }),
    });

    if (!resendResponse.ok) {
      const errText = await resendResponse.text();
      console.error("Resend API error:", errText);
      if (invoiceOpenTrackingHash) {
        const { error: cleanupError } = await authClient
          .from("invoice_email_open_tracking")
          .delete()
          .eq("token_hash", invoiceOpenTrackingHash);
        if (cleanupError) console.warn("Could not clean up rejected invoice email tracking:", cleanupError.message);
      }
      return NextResponse.json(
        { error: "Failed to send email" },
        { status: 502 },
      );
    }

    const sentShipmentIds = trackingInvoiceIds;
    if (sentShipmentIds.length) {
      const { error: timestampError } = await authClient
        .from("paquetes_registro")
        .update({ invoice_number: invoiceNumber, invoice_sent_at: invoiceSentAt })
        .in("id", sentShipmentIds)
        .is("invoice_sent_at", null);
      if (timestampError) throw timestampError;
      const { error: groupedStatusError } = await authClient
        .from("paquetes_registro")
        .update({ invoice_status: "SENT" })
        .in("id", sentShipmentIds)
        .or("invoice_status.is.null,invoice_status.neq.PAID");
      if (groupedStatusError) throw groupedStatusError;
    }

    const { data: actorProfile } = await authClient
      .from("personal")
      .select("nombre, nombre_personal, rol")
      .eq("id", authData.user.id)
      .maybeSingle();
    await authClient.from("staff_action_logs").insert({
      actor_id: authData.user.id,
      actor_name: admin ? "Admin" : actorProfile?.nombre || actorProfile?.nombre_personal || authData.user.email || null,
      actor_email: authData.user.email || null,
      actor_role: admin ? "admin" : "staff",
      action: "send_invoice",
      entity_type: "invoice_email",
      tracking,
      customer_name: clientName || null,
      customer_account_number: typeof clientNumber === "number" ? clientNumber : null,
      success: true,
      details: { recipient: to, subject, total, sender: "CARIBEX <billing@caribexlogisticsgroup.com>" },
      user_agent: request.headers.get("user-agent") || null,
    });

    return NextResponse.json({ ok: true, groupedItemCount: invoiceItems.length });
  } catch (e: any) {
    console.error("Error in /api/send-invoice:", e);
    return NextResponse.json(
      { error: "Unexpected error" },
      { status: 500 },
    );
  }
}
