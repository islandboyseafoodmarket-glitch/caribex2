import { isInvoiceOnlyShipment } from "./shipment-eligibility.ts";
import { isVisibleShipment, SHIPMENT_VISIBILITY_FILTER } from "./shipment-visibility.ts";

export type PhysicalShipmentFields = {
  estado?: string | null;
  tipo_paquete?: string | null;
  nombre_paqueteria?: string | null;
  tracking?: string | null;
  invoiceOnly?: boolean;
  invoice_status?: string | null;
};

/** The prefix generated for invoice-only shipments when no tracking is supplied. */
export const MANUAL_INVOICE_TRACKING_PREFIX = "MANUAL-";

export function hasKnownInvoiceTrackingPrefix(tracking: unknown): boolean {
  return String(tracking ?? "").trim().toUpperCase().startsWith(MANUAL_INVOICE_TRACKING_PREFIX);
}

/**
 * A physical shipment is visible, is not an invoice-only placeholder, and does
 * not use the generated manual-invoice tracking prefix. Null legacy fields are
 * intentionally retained as physical candidates.
 */
export function isPhysicalShipment(
  shipment: PhysicalShipmentFields | null | undefined,
): shipment is PhysicalShipmentFields {
  if (!shipment || !isVisibleShipment(shipment)) return false;
  if (isInvoiceOnlyShipment(shipment)) return false;
  if (hasKnownInvoiceTrackingPrefix(shipment.tracking)) return false;
  return true;
}

export function physicalShipments<T extends PhysicalShipmentFields>(
  shipments: readonly T[] | null | undefined,
): T[] {
  return (shipments ?? []).filter(isPhysicalShipment);
}

// Keep legacy NULL fields while excluding both representations used by the
// manual-invoice endpoint: MANUAL_INVOICE and "Manual Invoice". The tracking
// clause covers the generated MANUAL-<timestamp> fallback without excluding
// ordinary physical shipments that merely have billing fields/invoices.
export const PHYSICAL_SHIPMENT_FILTER =
  `and(${SHIPMENT_VISIBILITY_FILTER},or(tipo_paquete.is.null,and(tipo_paquete.not.ilike.MANUAL_INVOICE,tipo_paquete.not.ilike.MANUAL INVOICE)),or(nombre_paqueteria.is.null,nombre_paqueteria.not.ilike.Manual Invoice),or(tracking.is.null,tracking.not.ilike.MANUAL-*))`;

export function applyPhysicalShipmentVisibility<T extends { or(filters: string): unknown }>(query: T): T {
  return query.or(PHYSICAL_SHIPMENT_FILTER) as T;
}
