import { parseInvoiceChargeLine } from "./invoice-pricing";
import { formatCustomerName } from "./customer-format";

const escapeHtml = (value: string) => value.replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[character] || character));

export type CustomerInvoiceItem = {
  id?: string;
  tracking: string;
  typeLabel: string;
  contents?: string | null;
  dimensions?: string | null;
  isManualInvoice?: boolean;
  subtotal: number;
  tax: number;
  total: number;
};

export type CustomerInvoiceDocumentInput = {
  invoiceItems: CustomerInvoiceItem[];
  invoiceNumber?: string | null;
  clientName?: string | null;
  clientNumber?: number | null;
  serviceDate?: string | null;
  extraCharges?: string[];
  customerInvoiceNote?: string | null;
  isConsolidationBox?: boolean;
  consolidatedPackagesCount?: number | null;
  invoiceOpenPixelUrl?: string | null;
  paid?: boolean;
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

/** One escaped, customer-facing template for email and the authenticated portal. */
export function renderCustomerInvoiceDocument({ invoiceItems, invoiceNumber, clientName, clientNumber,
  serviceDate, extraCharges, customerInvoiceNote, isConsolidationBox, consolidatedPackagesCount,
  invoiceOpenPixelUrl, paid = false }: CustomerInvoiceDocumentInput): string {
    const invoiceSubtotal = invoiceItems.reduce((sum, item) => sum + item.subtotal, 0);
    const invoiceTax = invoiceItems.reduce((sum, item) => sum + item.tax, 0);
    const invoiceTotal = invoiceItems.reduce((sum, item) => sum + item.total, 0);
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
    const parsedServiceDate = serviceDate ? new Date(serviceDate) : null;
    const safeServiceDate = parsedServiceDate && Number.isFinite(parsedServiceDate.getTime())
      ? new Intl.DateTimeFormat("en-US", {
          timeZone: "America/Tegucigalpa",
          month: "2-digit",
          day: "2-digit",
          year: "numeric",
        }).format(parsedServiceDate)
      : "-";

    const extrasList = (Array.isArray(extraCharges) ? extraCharges : [])
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0);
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

    return `<!DOCTYPE html>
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
                      <div>${paid ? "Paid" : "Due on delivery"}</div>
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
                          <td style="padding-top:8px; font-weight:700; font-size:15px;">${paid ? "Total Paid" : "Total Due"}</td>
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

}
