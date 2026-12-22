import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { buildInvoiceEmailOpenPixelUrl, createInvoiceEmailOpenToken, hashInvoiceEmailOpenToken } from "@/lib/invoice-email-open";
import { calculateWorkflowBilling } from "@/lib/workflow-billing";
import { parseInvoiceChargeLine } from "@/lib/invoice-pricing";
import { formatCustomerName } from "@/lib/customer-format";
import { applyShipmentVisibility } from "@/lib/shipment-visibility";
import { getInvoicePricingSettings } from "@/lib/invoice-settings-server";
import { invoiceShipmentTypeLabel } from "@/lib/invoice-consolidation";

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const escapeHtml = (value: string) => value.replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[character] || character));
const formatBoxMeasurements = (typeLabel: unknown, checkin: Record<string, unknown> | null | undefined) => {
  if (!/\b(box|caja)\b/i.test(String(typeLabel || ""))) return null;
  const dimensions = [checkin?.largo, checkin?.ancho, checkin?.alto].map(Number);
  if (!dimensions.every((value) => Number.isFinite(value) && value > 0)) return null;
  return dimensions.map((value) => String(value)).join(" × ");
};

type DisplayExtraCharge = {
  description: string;
  amount: number;
  count: number;
  isHandling: boolean;
};

function getDisplayExtraCharges(labels: string[]): DisplayExtraCharge[] {
  const regular: DisplayExtraCharge[] = [];
  const consolidation = new Map<string, DisplayExtraCharge>();
  const handling: DisplayExtraCharge[] = [];

  for (const label of labels) {
    const parsed = parseInvoiceChargeLine(label);
    const description = parsed.description.trim();
    const normalizedDescription = description.toLowerCase();
    const isConsolidation = normalizedDescription === "consolidation fee";
    const isHandling = normalizedDescription === "handling fees" && parsed.amount === 0;

    if (isConsolidation) {
      const existing = consolidation.get(normalizedDescription);
      if (existing) {
        existing.amount += parsed.amount;
        existing.count += 1;
      } else {
        consolidation.set(normalizedDescription, {
          description,
          amount: parsed.amount,
          count: 1,
          isHandling: false,
        });
      }
    } else if (isHandling) {
      handling.push({ description, amount: parsed.amount, count: 1, isHandling: true });
    } else {
      regular.push({ description, amount: parsed.amount, count: 1, isHandling: false });
    }
  }

  return [...regular, ...Array.from(consolidation.values()), ...handling];
}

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

    const safeClientName = escapeHtml(formatCustomerName(clientName, "-"));
    const normalizedCustomerNote = String(customerInvoiceNote || "").trim().replace(/\s+/g, " ").toLowerCase();
    const noteAlreadyShownUnderTracking = invoiceItems.some((item) => item.isManualInvoice) && Boolean(normalizedCustomerNote) && invoiceItems.some((item) =>
      String(item.contents || "").trim().replace(/\s+/g, " ").toLowerCase() === normalizedCustomerNote,
    );
    const safeCustomerInvoiceNote = customerInvoiceNote?.trim() && !noteAlreadyShownUnderTracking
      ? escapeHtml(customerInvoiceNote.trim())
      : "";
    const safeClientNumber =
      typeof clientNumber === "number" ? `#${clientNumber}` : "-";
    const parsedServiceDate = resolvedServiceDate ? new Date(resolvedServiceDate) : null;
    const safeServiceDate = parsedServiceDate && Number.isFinite(parsedServiceDate.getTime())
      ? new Intl.DateTimeFormat("en-US", {
          timeZone: "America/Tegucigalpa",
          month: "2-digit",
          day: "2-digit",
          year: "numeric",
        }).format(parsedServiceDate)
      : "-";

    const extrasList = (currentShipment
      ? persistedExtraCharges
      : Array.isArray(extraCharges) ? extraCharges : []
    ).filter((value): value is string => typeof value === "string" && value.trim().length > 0);
    // Grouped item subtotals already contain their extra charges. For a single
    // consolidated child, the consolidation fee is its item price, not another line.
    const isConsolidatedPackage = invoiceItems.length === 1 && invoiceItems[0].typeLabel.toLowerCase() === "consolidated package";
    const displayExtraCharges = invoiceItems.length === 1
      ? getDisplayExtraCharges(extrasList).filter((charge) => !isConsolidatedPackage || (charge.description.toLowerCase() !== "consolidation fee" && !charge.isHandling))
      : [];

    const hasHandling = !isConsolidatedPackage && extrasList.some((label) => {
      const parsed = parseInvoiceChargeLine(label);
      return parsed.description === "Handling fees" && parsed.amount === 0;
    });

    const sumFixedExtras = displayExtraCharges.reduce(
      (acc, charge) => acc + (charge.isHandling ? 0 : charge.amount),
      0,
    );

    let baseAmount = invoiceSubtotal;
    let handlingAmount = 0;

    if (invoiceItems.length === 1 && invoiceSubtotal > 0) {
      if (hasHandling) {
        const rawBase = (invoiceSubtotal - sumFixedExtras) / 1.15;
        if (Number.isFinite(rawBase) && rawBase >= 0) {
          baseAmount = rawBase;
          handlingAmount = baseAmount * 0.15;
        }
      } else {
        const rawBase = invoiceSubtotal - sumFixedExtras;
        if (Number.isFinite(rawBase) && rawBase >= 0) {
          baseAmount = rawBase;
        }
      }
    }

    const getExtraAmount = (charge: DisplayExtraCharge): number => {
      if (charge.isHandling) {
        return handlingAmount > 0 ? handlingAmount : 0;
      }
      return charge.amount;
    };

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

    const html = `<!DOCTYPE html>
<html>
  <body style="margin:0; padding:0; background-color:#0f172a; font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;">
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background-color:#0f172a; padding:24px 0;">
      <tr>
        <td align="center">
          <table role="presentation" cellpadding="0" cellspacing="0" width="600" style="max-width:600px; width:100%; background-color:#020617; color:#f9fafb; border-radius:12px 12px 0 0; padding:16px 24px; font-size:13px; text-transform:uppercase; letter-spacing:0.08em;">
            <tr>
              <td>Invoice ${invoiceNumber ? escapeHtml(invoiceNumber) : ""}</td>
              <td align="right">Date of Service ${safeServiceDate}</td>
            </tr>
          </table>
          <table role="presentation" cellpadding="0" cellspacing="0" width="600" style="max-width:600px; width:100%; background-color:#ffffff; color:#111827; border-radius:0 0 12px 12px; padding:24px 28px 24px 28px;">
            <tr>
              <td>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px;">
                  <tr>
                    <td valign="top" style="padding-right:12px;">
                      <table role="presentation" cellpadding="0" cellspacing="0">
                        <tr>
                            <td style="font-size:12px; color:#4b5563;">
                            <img src="https://www.caribexlogisticsgroup.com/imagenes/logo-pages.png" alt="Caribex Logistics Group" width="180" style="display:block; width:180px; height:auto; margin-bottom:10px;" />
                            <div style="font-size:18px; font-weight:700; color:#111827; margin-bottom:4px;">Caribex Logistics Group</div>
                            <div>Roatán, Bay Islands, Honduras</div>
                            <div>billing@caribexlogisticsgroup.com</div>
                            <div style="margin-top:6px; color:#6b7280;">This invoice email is sent from an unmonitored mailbox. Please use the Caribex customer portal or contact Caribex separately for assistance.</div>
                          </td>
                        </tr>
                      </table>
                    </td>
                    <td valign="top" align="right" style="font-size:12px; color:#4b5563;"></td>
                  </tr>
                </table>

                <div style="height:2px; background-color:#f97316; margin-bottom:20px;"></div>

                <h1 style="font-size:20px; font-weight:700; margin:0 0 20px 0;">Invoice for ${safeClientName}${
                  safeClientNumber !== "-" ? ` (${safeClientNumber})` : ""
                }</h1>
                ${safeCustomerInvoiceNote ? `<div style="margin:0 0 18px 0; padding:12px 14px; border:1px solid #dbeafe; border-radius:8px; background:#eff6ff; color:#1e3a8a;"><strong>Note</strong><div style="margin-top:4px;">${safeCustomerInvoiceNote}</div></div>` : ""}

                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px; font-size:13px;">
                  <tr>
                    <td valign="top" style="padding-right:16px;">
                      <div style="font-weight:600; margin-bottom:6px;">Customer</div>
                      <div>${safeClientName}</div>
                      <div>${safeClientNumber}</div>
                    </td>
                    <td valign="top" style="padding-right:16px;">
                      <div style="font-weight:600; margin-bottom:6px;">Invoice details</div>
                      <div>Invoice number</div>
                      <div>${invoiceNumber ? escapeHtml(invoiceNumber) : "-"}</div>
                      <div>Subtotal</div>
                      <div>$${invoiceSubtotal.toFixed(2)}</div>
                    </td>
                    <td valign="top" align="right">
                      <div style="font-weight:600; margin-bottom:6px;">Payment</div>
                      <div>Due on delivery</div>
                      <div>$${invoiceTotal.toFixed(2)}</div>
                    </td>
                  </tr>
                </table>

                <div style="font-weight:600; font-size:14px; margin-bottom:8px;">Items</div>
                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; font-size:13px; margin-bottom:20px;">
                  <thead>
                    <tr style="border-bottom:1px solid #e5e7eb;">
                      <th align="left" style="padding:6px 0; font-weight:600; font-size:12px;">Item</th>
                      <th align="right" style="padding:6px 0; font-weight:600; font-size:12px; width:110px;">Price</th>
                      <th align="right" style="padding:6px 0; font-weight:600; font-size:12px; width:110px;">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${invoiceItems.map((item) => item.isManualInvoice && extrasList.length > 0
                      ? `<tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px 0;"><div>Manual invoice</div><div style="font-size:11px; color:#6b7280;">Tracking: ${escapeHtml(item.tracking)}</div></td><td align="right"></td><td align="right"></td></tr>`
                      : `<tr style="border-bottom:1px solid #e5e7eb;">
                      <td style="padding:8px 0;"><div>${escapeHtml(item.typeLabel)}${item.dimensions ? ` — ${escapeHtml(item.dimensions)}` : ""}</div>${item.contents && item.contents.trim().length > 0 ? `<div style="font-size:12px; color:#6b7280; font-style:italic;">${escapeHtml(item.contents)}</div>` : ""}<div style="font-size:11px; color:#6b7280;">Tracking: ${escapeHtml(item.tracking)}</div></td>
                      <td align="right">$${(invoiceItems.length === 1 ? baseAmount : item.subtotal).toFixed(2)}</td>
                      <td align="right">$${(invoiceItems.length === 1 ? baseAmount : item.subtotal).toFixed(2)}</td>
                    </tr>`).join("")}
                    ${displayExtraCharges
                      .map((charge) => {
                        const amount = getExtraAmount(charge);
                        const description = `${charge.description}${charge.description.toLowerCase() === "consolidation fee" && charge.count > 1 ? ` × ${charge.count}` : ""}`;
                        return `<tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px 0;"><div>${escapeHtml(description)}</div></td><td align="right">$${amount.toFixed(
                          2,
                        )}</td><td align="right">$${amount.toFixed(2)}</td></tr>`;
                      })
                      .join("")}
                    ${
                      isConsolidationBox && typeof consolidatedPackagesCount === "number"
                        ? `<tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px 0;"><div>Consolidation box$${
                            consolidatedPackagesCount > 0
                              ? ` with ${consolidatedPackagesCount} packages`
                              : ""
                          }</div></td><td align="right">$0.00</td><td align="right">$0.00</td></tr>`
                        : ""
                    }
                  </tbody>
                </table>

                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:16px;">
                  <tr>
                    <td align="right">
                      <table role="presentation" cellpadding="0" cellspacing="0" style="width:260px; font-size:13px;">
                        <tr>
                          <td style="padding:2px 0;">Subtotal</td>
                          <td align="right" style="padding:2px 0;">$${invoiceSubtotal.toFixed(2)}</td>
                        </tr>
                        <tr>
                          <td style="padding:2px 0 6px 0; border-bottom:1px solid #e5e7eb;">${invoiceTax > 0 ? "Handling fee (15%)" : "Handling fee (not applied)"}</td>
                          <td align="right" style="padding:2px 0 6px 0; border-bottom:1px solid #e5e7eb;">$${invoiceTax.toFixed(2)}</td>
                        </tr>
                        <tr>
                          <td style="padding-top:8px; font-weight:700; font-size:15px;">Total Due</td>
                          <td align="right" style="padding-top:8px; font-weight:700; font-size:15px;">$${invoiceTotal.toFixed(2)}</td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>

                <div>
                  <div style="font-size:13px; font-weight:600; margin-bottom:4px;">Note</div>
                  <p style="font-size:12px; color:#4b5563; margin:0;">Fee is not a sales tax, but a configurable charge per item to cover customs/duty or handling costs.</p>
                </div>

                <div style="margin-top:24px; padding:16px; background-color:#eff6ff; border-radius:10px; text-align:center;">
                  <div style="font-size:14px; font-weight:700; color:#1e3a8a; margin-bottom:6px;">View your shipments and invoices online</div>
                  <div style="font-size:12px; color:#475569; margin-bottom:12px;">Sign in to your Caribex customer portal to review your shipment history, status, and invoice history.</div>
                  <a href="https://www.caribexlogisticsgroup.com/portal/login" style="display:inline-block; padding:10px 18px; background-color:#2563eb; color:#ffffff; border-radius:7px; font-size:13px; font-weight:700; text-decoration:none;">Access customer portal</a>
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
    ${invoiceOpenPixelUrl ? `<img src="${escapeHtml(invoiceOpenPixelUrl)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;outline:none;" />` : ""}
  </body>
</html>`;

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
