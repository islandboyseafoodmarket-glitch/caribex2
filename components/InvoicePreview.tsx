"use client";

import React from "react";
import { parseInvoiceChargeLine } from "../lib/invoice-pricing";
import { formatCustomerName } from "../lib/customer-name";

export type InvoicePreviewProps = {
  clientName?: string | null;
  clientNumber?: number | null;
  invoiceNumber?: string | null;
  clientEmail?: string | null;
  port?: string | null;
  containerLabels?: string[];
  tracking: string;
  carrier?: string | null;
  typeLabel: string;
  boxSize?: string | null;
  contents?: string | null;
  extraCharges?: string[];
  isConsolidationBox?: boolean;
  consolidatedPackagesCount?: number;
  consolidatedPackages?: { id: string; tracking: string; typeLabel?: string; subtotal?: number | null; tax?: number | null; total?: number | null }[];
  billingSubtotal?: number | null;
  billingTax?: number | null;
  billingTotal?: number | null;
  serviceDate?: string | null;
  invoiceStatus?: string | null;
  paymentMethod?: string | null;
  paymentNotes?: string | null;
  paymentReference?: string | null;
  paymentDate?: string | null;
  invoiceSentAt?: string | null;
  lateFeeApplied?: boolean;
};

function formatServiceDate(value: string | null | undefined) {
  if (!value) return "-";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "-";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Tegucigalpa",
    month: "2-digit",
    day: "2-digit",
    year: "numeric",
  }).format(date);
}

type DisplayExtraCharge = {
  description: string;
  amount: number;
  count: number;
  isHandling: boolean;
};

function getDisplayExtraCharges(labels: string[], hideConsolidationFee = false): DisplayExtraCharge[] {
  const regular: DisplayExtraCharge[] = [];
  const consolidation = new Map<string, DisplayExtraCharge>();
  const handling: DisplayExtraCharge[] = [];

  for (const label of labels) {
    const parsed = parseInvoiceChargeLine(label);
    const description = parsed.description.trim();
    const normalizedDescription = description.toLowerCase();
    const isConsolidation = normalizedDescription === "consolidation fee";
    const isHandling = normalizedDescription === "handling fees" && parsed.amount === 0;

    if (isConsolidation && hideConsolidationFee) {
      continue;
    }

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

const InvoicePreview: React.FC<InvoicePreviewProps> = ({
  clientName,
  clientNumber,
  invoiceNumber,
  clientEmail,
  port,
  containerLabels,
  tracking,
  carrier,
  typeLabel,
  boxSize,
  contents,
  extraCharges,
  isConsolidationBox,
  consolidatedPackagesCount,
  consolidatedPackages,
  billingSubtotal,
  billingTax,
  billingTotal,
  serviceDate,
  invoiceStatus,
  paymentMethod,
  paymentNotes,
  paymentReference,
  paymentDate,
  invoiceSentAt,
  lateFeeApplied,
}) => {
  const safeClientName = formatCustomerName(clientName) || "-";
  const safeClientNumber =
    typeof clientNumber === "number" ? `#${clientNumber}` : "-";
  const safeContainers = (containerLabels || []).filter(Boolean).join(", ");

  const subtotal =
    typeof billingSubtotal === "number" && !Number.isNaN(billingSubtotal)
      ? billingSubtotal
      : 0;
  const tax =
    typeof billingTax === "number" && !Number.isNaN(billingTax) ? billingTax : 0;
  const total =
    typeof billingTotal === "number" && !Number.isNaN(billingTotal)
      ? billingTotal
      : subtotal + tax;

  // Calcular desglose de BASE y cargos extra a partir del subtotal y la lista
  // de extraCharges. Esto es solo para mostrar la factura; no modifica los
  // montos ya guardados en la BD.
  const extrasList = extraCharges || [];
  const isConsolidatedPackage = typeLabel.trim().replace(/\s+/g, " ").toLowerCase() === "consolidated package";
  const displayExtraCharges = getDisplayExtraCharges(extrasList, isConsolidatedPackage)
    .filter((charge) => !isConsolidatedPackage || !charge.isHandling);
  const isBoxItem = /\b(box|caja)\b/i.test(typeLabel.trim());
  const isManualInvoice = /manual\s+invoice/i.test(carrier || "");
  const itemLabel = isManualInvoice
    ? "Manual invoice"
    : isBoxItem && boxSize
      ? `${typeLabel.trim()} — ${boxSize}`
      : typeLabel;
  const itemDetail = contents && contents.trim().length > 0 && contents.trim() !== tracking.trim() ? contents : null;
  const paymentDetails = [
    invoiceStatus && `Status: ${invoiceStatus}`,
    paymentMethod && `Method: ${paymentMethod}`,
    paymentReference && `Reference: ${paymentReference}`,
    paymentDate && `Paid date: ${formatServiceDate(paymentDate)}`,
    invoiceSentAt && `Sent: ${formatServiceDate(invoiceSentAt)}`,
    lateFeeApplied && "Late fee: 5% applied",
  ].filter(Boolean) as string[];

  const hasHandling = !isConsolidatedPackage && extrasList.some((label) => {
    const parsed = parseInvoiceChargeLine(label);
    return parsed.description.trim().toLowerCase() === "handling fees" && parsed.amount === 0;
  });

  const displayedFixedExtras = displayExtraCharges.reduce(
    (acc, charge) => acc + (charge.isHandling ? 0 : charge.amount),
    0,
  );
  const sumFixedExtras = displayedFixedExtras;

  let baseAmount = subtotal;
  let handlingAmount = 0;

  if (subtotal > 0) {
    if (hasHandling) {
      // Fórmula: subtotal = base + extrasFijos + 0.15 * base = 1.15 * base + extrasFijos
      // => base = (subtotal - extrasFijos) / 1.15
      const rawBase = (subtotal - sumFixedExtras) / 1.15;
      if (Number.isFinite(rawBase) && rawBase >= 0) {
        baseAmount = rawBase;
        handlingAmount = baseAmount * 0.15;
      }
    } else {
      // Sin manejo de carga: subtotal = base + extrasFijos
      const rawBase = subtotal - sumFixedExtras;
      if (Number.isFinite(rawBase) && rawBase >= 0) {
        baseAmount = rawBase;
      }
    }
  }

  // Helper para obtener el monto de cada cargo extra individual
  const getExtraAmount = (charge: DisplayExtraCharge): number => {
    if (charge.isHandling) {
      return handlingAmount > 0 ? handlingAmount : 0;
    }
    return charge.amount;
  };
  const itemChargeAmount = baseAmount;
  const actualConsolidatedPackages = (consolidatedPackages || []).filter((child) => {
    const childType = child.typeLabel?.trim().replace(/\s+/g, " ").toLowerCase();
    return !childType || childType === "package" || childType === "consolidated package";
  });
  const consolidatedSubtotal = actualConsolidatedPackages.reduce((sum, child) => sum + (Number.isFinite(Number(child.subtotal)) ? Number(child.subtotal) : 0), 0);
  const consolidatedTax = actualConsolidatedPackages.reduce((sum, child) => sum + (Number.isFinite(Number(child.tax)) ? Number(child.tax) : 0), 0);
  const consolidatedTotal = actualConsolidatedPackages.reduce((sum, child) => sum + (Number.isFinite(Number(child.total)) ? Number(child.total) : 0), 0);
  const displayedSubtotal = subtotal + consolidatedSubtotal;
  const displayedTax = tax + consolidatedTax;
  const displayedTotal = total + consolidatedTotal;

  return (
    <div
      style={{
        fontFamily:
          "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        color: "#111827",
      }}
    >
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 16,
          marginBottom: 24,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <img
            src="/imagenes/logo-pages.png"
            alt="Caribex logo"
            style={{ width: 120, height: 52, objectFit: "contain" }}
          />
          <div>
            <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 4 }}>
              Caribex Logistics Group
            </div>
            <div style={{ fontSize: 12, color: "#4b5563" }}>
              <div>Roatán, Bay Islands, Honduras</div>
              <div>billing@caribexlogisticsgroup.com</div>
            </div>
          </div>
        </div>

        <div style={{ textAlign: "right", fontSize: 12, color: "#4b5563", marginLeft: "auto" }}>
          <div>Date of service</div>
          <div style={{ fontWeight: 600 }}>{formatServiceDate(serviceDate)}</div>
        </div>
      </header>

      <div
        style={{
          height: 2,
          backgroundColor: "#f97316",
          marginBottom: 20,
        }}
      />

      <h1
        style={{
          fontSize: 20,
          fontWeight: 700,
          marginBottom: 20,
        }}
      >
        Invoice for {safeClientName} {safeClientNumber !== "-" ? `(${safeClientNumber})` : ""}
        {invoiceNumber ? <span style={{ display: "block", marginTop: 6, color: "#7c3aed", fontSize: 14 }}>{invoiceNumber}</span> : null}
      </h1>

      <section
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(230px, 100%), 1fr))",
          gap: 20,
          marginBottom: 24,
          fontSize: 13,
        }}
      >
        <div>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Customer</div>
          <div>{safeClientName}</div>
          <div>{safeClientNumber}</div>
          {clientEmail && <div>{clientEmail}</div>}
          {port && <div>{port}</div>}
          {safeContainers && <div>Container: {safeContainers}</div>}
        </div>

        <div>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Invoice details</div>
          <div>Invoice number</div>
          <div>{invoiceNumber || "-"}</div>
          <div>Subtotal</div>
          <div>${subtotal.toFixed(2)}</div>
        </div>

        <div>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Payment</div>
          <div>Due on delivery</div>
          <div>${total.toFixed(2)}</div>
        </div>
      </section>

      {(paymentDetails.length > 0 || paymentNotes) && (
        <section style={{ marginBottom: 20, padding: "12px 14px", border: "1px solid #e5e7eb", borderRadius: 8, background: "#f9fafb", fontSize: 13 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Payment details</div>
          {paymentDetails.map((detail) => <div key={detail}>{detail}</div>)}
          {paymentNotes && <div style={{ marginTop: 6, color: "#4b5563" }}>Notes: {paymentNotes}</div>}
        </section>
      )}

      <section style={{ marginBottom: 20 }}>
        <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>Items</div>
        <table
          style={{
            width: "100%",
            borderCollapse: "collapse",
            fontSize: 13,
          }}
        >
          <thead>
            <tr style={{ borderBottom: "1px solid #e5e7eb" }}>
              <th style={{ textAlign: "left", padding: "6px 0" }}>Item</th>
              <th style={{ textAlign: "right", padding: "6px 0", width: 110 }}>
                Price
              </th>
              <th style={{ textAlign: "right", padding: "6px 0", width: 110 }}>
                Amount
              </th>
            </tr>
          </thead>
          <tbody>
            {isManualInvoice && extrasList.length > 0 ? <tr style={{ borderBottom: "1px solid #e5e7eb" }}>
              <td style={{ padding: "8px 0" }}>
                <div>{itemLabel}</div>
                <div style={{ fontSize: 11, color: "#6b7280" }}>Tracking: {tracking}</div>
              </td>
              <td style={{ textAlign: "right" }}></td>
              <td style={{ textAlign: "right" }}></td>
            </tr> : <tr style={{ borderBottom: "1px solid #e5e7eb" }}>
              <td style={{ padding: "8px 0" }}>
                <div>{itemLabel}</div>
                <div
                  style={{
                    fontSize: 12,
                    color: "#6b7280",
                    fontStyle: "italic",
                  }}
                >
                  {itemDetail || ""}
                </div>
                <div style={{ fontSize: 11, color: "#6b7280" }}>Tracking: {tracking}</div>
              </td>
              <td style={{ textAlign: "right" }}>${itemChargeAmount.toFixed(2)}</td>
              <td style={{ textAlign: "right" }}>${itemChargeAmount.toFixed(2)}</td>
            </tr>}

            {displayExtraCharges.map((charge, idx) => {
              const amount = getExtraAmount(charge);
              const hasAmount = typeof amount === "number" && amount !== 0;
              const formattedAmount = amount < 0
                ? `-$${Math.abs(amount).toFixed(2)}`
                : `$${amount.toFixed(2)}`;

              return (
                <tr key={`extra-${idx}`} style={{ borderBottom: "1px solid #e5e7eb" }}>
                  <td style={{ padding: "8px 0" }}>
                    <div>
                      {charge.description}
                      {charge.description.toLowerCase() === "consolidation fee" && charge.count > 1
                        ? ` × ${charge.count}`
                        : ""}
                    </div>
                  </td>
                  <td style={{ textAlign: "right" }}>
                    {hasAmount ? formattedAmount : ""}
                  </td>
                  <td style={{ textAlign: "right" }}>
                    {hasAmount ? formattedAmount : ""}
                  </td>
                </tr>
              );
            })}

            {actualConsolidatedPackages.length > 0
              ? actualConsolidatedPackages.map((child) => (
                <tr key={`consolidated-${child.id}`} style={{ borderBottom: "1px solid #e5e7eb" }}>
                  <td style={{ padding: "8px 0" }}>
                    <div>Consolidated package</div>
                    <div style={{ fontSize: 11, color: "#6b7280" }}>Tracking: {child.tracking}</div>
                  </td>
                  <td style={{ textAlign: "right" }}>${Number(child.subtotal || 0).toFixed(2)}</td>
                  <td style={{ textAlign: "right" }}>${Number(child.subtotal || 0).toFixed(2)}</td>
                </tr>
              ))
              : isConsolidationBox && typeof consolidatedPackagesCount === "number" && consolidatedPackagesCount > 0 && (
                <tr style={{ borderBottom: "1px solid #e5e7eb" }}>
                  <td style={{ padding: "8px 0" }}>
                    <div>
                      {consolidatedPackagesCount > 0
                        ? `Consolidations: ${consolidatedPackagesCount}`
                        : "Consolidations"}
                    </div>
                  </td>
                  <td style={{ textAlign: "right" }}>$0.00</td>
                  <td style={{ textAlign: "right" }}>$0.00</td>
                </tr>
              )}
          </tbody>
        </table>
      </section>

      <section
        style={{
          display: "flex",
          justifyContent: "flex-end",
          marginBottom: 16,
        }}
      >
        <div style={{ width: 260, fontSize: 13 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              padding: "2px 0",
            }}
          >
            <span>Subtotal</span>
            <span>${displayedSubtotal.toFixed(2)}</span>
          </div>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              padding: "2px 0 6px 0",
              borderBottom: "1px solid #e5e7eb",
            }}
          >
            <span>{tax > 0 ? "Handling fee (15%)" : "Handling fee (not applied)"}</span>
            <span>${displayedTax.toFixed(2)}</span>
          </div>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              paddingTop: 8,
              fontWeight: 700,
              fontSize: 15,
            }}
          >
            <span>Total Due</span>
            <span>${displayedTotal.toFixed(2)}</span>
          </div>
        </div>
      </section>

      <section>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Note</div>
        <p style={{ fontSize: 12, color: "#4b5563", margin: 0 }}>
          Fee is not a sales tax, but a configurable charge per item to cover
          customs/duty or handling costs.
        </p>
      </section>
    </div>
  );
};

export default InvoicePreview;
