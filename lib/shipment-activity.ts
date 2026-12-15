import { adminShipmentStatusLabel } from "./admin-ui-labels.ts";
import { INVOICE_DISCOUNTS } from "./invoice-pricing.ts";

export type ShipmentActivityEvent = {
  id?: string | number;
  action?: string | null;
  entity_type?: string | null;
  tracking?: string | null;
  created_at?: string | null;
  details?: Record<string, any> | null;
  [key: string]: any;
};

const FIELD_LABELS: Record<string, { en: string; es: string; money?: boolean; photos?: boolean }> = {
  tracking: { en: "Tracking number", es: "Número de seguimiento" },
  tipo_paquete: { en: "Package type", es: "Tipo de paquete" },
  nombre_paqueteria: { en: "Carrier", es: "Transportista" },
  contenido: { en: "Contents", es: "Contenido" },
  notas: { en: "Notes", es: "Notas" },
  registro: { en: "Received by", es: "Recibido por" },
  numero_cliente_id: { en: "Customer", es: "Cliente" },
  customer_id: { en: "Customer", es: "Cliente" },
  contenedor_id: { en: "Container", es: "Contenedor" },
  billing_subtotal: { en: "Invoice subtotal", es: "Subtotal de factura", money: true },
  billing_tax: { en: "Handling fee", es: "Cargo de manejo", money: true },
  billing_total: { en: "Invoice total", es: "Total de factura", money: true },
  approval_status: { en: "Invoice approval", es: "Aprobación de factura" },
  invoice_status: { en: "Invoice status", es: "Estado de factura" },
  invoice_number: { en: "Invoice number", es: "Número de factura" },
  invoice_sent_at: { en: "Invoice sent", es: "Factura enviada" },
  payment_method: { en: "Payment method", es: "Método de pago" },
  payment_date: { en: "Payment date", es: "Fecha de pago" },
  payment_reference: { en: "Payment reference", es: "Referencia de pago" },
  problema: { en: "Problem flag", es: "Indicador de problema" },
  problema_notas: { en: "Problem note", es: "Nota del problema" },
  notas_imagenes: { en: "Problem photos", es: "Fotos del problema", photos: true },
  problema_imagenes: { en: "Problem photos", es: "Fotos del problema", photos: true },
  cargos_adicionales: { en: "Invoice charges / discount", es: "Cargos / descuento de factura" },
  estado: { en: "Workflow status", es: "Estado del flujo" },
};

const ACTION_LABELS: Record<string, { en: string; es: string }> = {
  pickup_signature_saved: { en: "Partial pickup", es: "Retiro parcial" },
  workflow_status_change: { en: "Workflow status change", es: "Cambio de estado del flujo" },
  bulk_workflow_status_change: { en: "Bulk workflow status change", es: "Cambio masivo de estado del flujo" },
  receiving_package_created: { en: "Receiving package created", es: "Paquete recibido" },
  receiving_package_updated: { en: "Receiving package updated", es: "Paquete actualizado" },
  receiving_package_photo_attached: { en: "Receiving package photo attached", es: "Foto adjuntada al paquete" },
  package_problem_noted: { en: "Package problem noted", es: "Problema del paquete registrado" },
  package_internal_note_added: { en: "Package note added", es: "Nota del paquete agregada" },
  package_issue_photo_uploaded: { en: "Package issue photo uploaded", es: "Foto del problema subida" },
  send_invoice: { en: "Invoice sent", es: "Factura enviada" },
  invoice_discount_applied: { en: "Invoice discount applied", es: "Descuento aplicado a la factura" },
  invoice_discount_removed: { en: "Invoice discount removed", es: "Descuento eliminado de la factura" },
  invoice_catalog_item_added: { en: "Invoice item added", es: "Artículo agregado a la factura" },
  invoice_sales_tax_toggled: { en: "Invoice handling fee updated", es: "Cargo de manejo de factura actualizado" },
  manual_invoice_created: { en: "Manual invoice created", es: "Factura manual creada" },
};

const DISCOUNT_LABELS_ES: Record<string, string> = {
  business_discount: "Descuento para empresas (10%)",
  vip_discount: "Descuento VIP (25%)",
  customer_appreciation: "Agradecimiento al cliente (10%)",
  ferry_charge_offset: "Compensación del cargo de ferry (10%)",
  church_missionary_discount: "Descuento para iglesia o misioneros (10%)",
  container_discount: "Descuento de contenedor (20%)",
  customer_satisfaction_discount: "Descuento por satisfacción del cliente (20%)",
  donator_discount: "Descuento para donantes (15%)",
  air_freight_shipping_offset: "Descuento para compensar envío aéreo (10%)",
  air_freight_offset: "Descuento para compensar carga aérea (10%)",
  sap_air_cargo_offset: "Descuento SAP para carga aérea (10%)",
  teguc_airfare_offset: "Descuento Teguc para tarifa aérea (10%)",
};

const isObject = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const asText = (value: unknown) => String(value ?? "").trim();
const isTrue = (value: unknown) => value === true || value === 1 || ["true", "1", "yes", "si", "sí"].includes(asText(value).toLowerCase());
const hasText = (value: unknown) => asText(value).length > 0;

function photoCount(value: unknown): number {
  if (Array.isArray(value)) return value.filter((item) => hasText(item)).length;
  if (typeof value !== "string" || !value.trim()) return 0;
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.filter((item) => hasText(item)).length;
  } catch {
    // Older records may store one URL or a comma-separated list.
  }
  return value.split(",").map((item) => item.trim()).filter(Boolean).length;
}

function displayValue(value: unknown, field: string, isEs: boolean): string {
  if (value == null || value === "") return isEs ? "Vacío" : "Empty";
  if (FIELD_LABELS[field]?.photos) {
    const count = photoCount(value);
    return isEs ? `${count} ${count === 1 ? "foto" : "fotos"}` : `${count} ${count === 1 ? "photo" : "photos"}`;
  }
  if (FIELD_LABELS[field]?.money) {
    const amount = Number(value);
    if (Number.isFinite(amount)) return `$${amount.toFixed(2)}`;
  }
  if (typeof value === "boolean") return value ? (isEs ? "Sí" : "Yes") : (isEs ? "No" : "No");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function comparableValue(value: unknown, field: string) {
  return FIELD_LABELS[field]?.photos ? photoCount(value) : value ?? null;
}

function money(value: unknown): string | null {
  const amount = Number(value);
  return Number.isFinite(amount) ? `$${Math.abs(amount).toFixed(2)}` : null;
}

export function shipmentActivityChangeLines(event: ShipmentActivityEvent, isEs = false): string[] {
  const details = isObject(event.details) ? event.details : {};
  const current = isObject(details.new) ? details.new : {};
  const previous = isObject(details.old) ? details.old : {};
  const fromStatus = details.from_status ?? previous.estado;
  const toStatus = details.to_status ?? current.estado;
  const lines: string[] = [];

  if (fromStatus !== undefined && toStatus !== undefined && String(fromStatus) !== String(toStatus)) {
    const from = isEs ? String(fromStatus || "Vacío") : adminShipmentStatusLabel(fromStatus, "Empty");
    const to = isEs ? String(toStatus || "Vacío") : adminShipmentStatusLabel(toStatus, "Empty");
    lines.push(`${isEs ? "Estado del flujo" : "Workflow status"}: ${from} → ${to}`);
  }

  for (const [field, labels] of Object.entries(FIELD_LABELS)) {
    if (field === "estado") continue;
    const before = previous[field];
    const after = current[field];
    if (JSON.stringify(comparableValue(after, field)) !== JSON.stringify(comparableValue(before, field)) && (after !== undefined || before !== undefined)) {
      lines.push(`${isEs ? labels.es : labels.en}: ${displayValue(before, field, isEs)} → ${displayValue(after, field, isEs)}`);
    }
  }

  if (details.report_message) lines.push(`${isEs ? "Informe" : "Report"}: ${String(details.report_message)}`);
  if (details.app_version) lines.push(`${isEs ? "Versión de la aplicación" : "App version"}: ${String(details.app_version)}`);
  if (details.signature_id && details.partial_pickup_reason) {
    lines.push(`${isEs ? "Motivo del retiro parcial" : "Reason"}: ${String(details.partial_pickup_reason)}`);
  } else if (details.signature_id) {
    const count = Number(details.shipment_count || 1);
    lines.push(isEs ? `Firma de retiro guardada para ${count} envío${count === 1 ? "" : "s"} escaneado${count === 1 ? "" : "s"}` : `Pickup signature saved for ${count} scanned shipment${count === 1 ? "" : "s"}`);
  }
  if (details.owner_unknown === true) lines.push(isEs ? "Cliente: desconocido al recibir" : "Customer: unknown at receipt");

  const uploadedPhotos = Number(details.photo_count || 0) || (details.photo_uploaded === true ? 1 : 0);
  if (uploadedPhotos > 0) lines.push(isEs ? `Fotos agregadas: ${uploadedPhotos}` : `Photos added: ${uploadedPhotos}`);

  if (details.discount_code || details.discount_amount != null) {
    const code = String(details.discount_code || "");
    const definition = Object.prototype.hasOwnProperty.call(INVOICE_DISCOUNTS, code)
      ? INVOICE_DISCOUNTS[code as keyof typeof INVOICE_DISCOUNTS]
      : null;
    const discountLabel = shipmentDiscountLabel(code, definition?.label, isEs);
    const amount = money(details.discount_amount);
    const removed = String(event.action || "").toLowerCase() === "invoice_discount_removed";
    const actionLabel = removed ? (isEs ? "Descuento eliminado" : "Discount removed") : (isEs ? "Descuento aplicado" : "Discount applied");
    lines.push(`${actionLabel}: ${discountLabel}${amount ? ` (${amount})` : ""}`);
  }
  if (details.description && details.amount != null) {
    const quantity = Number(details.quantity || 1);
    const amount = money(details.amount);
    lines.push(`${isEs ? "Artículo de factura" : "Invoice item"}: ${String(details.description)}${quantity > 1 ? ` × ${quantity}` : ""}${amount ? ` (+${amount})` : ""}`);
  }
  if (details.tax_enabled !== undefined) {
    lines.push(`${isEs ? "Cargo de manejo" : "Handling fee"}: ${isTrue(details.tax_enabled) ? (isEs ? "Activado" : "Enabled") : (isEs ? "Desactivado" : "Disabled")}`);
  }
  for (const [field, label] of [["subtotal", isEs ? "Subtotal de factura" : "Invoice subtotal"], ["tax", isEs ? "Cargo de manejo" : "Handling fee"], ["total", isEs ? "Total de factura" : "Invoice total"], ["tax_amount", isEs ? "Cargo de manejo" : "Handling fee"]] as const) {
    const amount = money(details[field]);
    if (amount && (field !== "tax_amount" || details.tax == null)) lines.push(`${label}: ${amount}`);
  }
  if (details.invoice_reason) lines.push(`${isEs ? "Factura" : "Invoice"}: ${String(details.invoice_reason)}`);
  if (details.container_code) lines.push(`${isEs ? "Contenedor" : "Container"}: ${String(details.container_code)}`);
  if (details.partial_pickup_reason && !details.signature_id) lines.push(`${isEs ? "Motivo del retiro parcial" : "Reason"}: ${String(details.partial_pickup_reason)}`);
  if (Array.isArray(details.unscanned_tracking_numbers)) {
    lines.push(`${isEs ? "Seguimientos no escaneados" : "Unscanned tracking"}: ${details.unscanned_tracking_numbers.length ? details.unscanned_tracking_numbers.join(", ") : (isEs ? "Ninguno" : "None")}`);
  }
  if (Array.isArray(details.changed_fields) && details.changed_fields.length) lines.push(`${isEs ? "Campos actualizados" : "Updated fields"}: ${details.changed_fields.join(", ")}`);

  return lines;
}

function meaningfulInsert(details: Record<string, any>, entityType: string): boolean {
  const row = isObject(details.new) ? details.new : isObject(details.old) ? details.old : {};
  const photos = photoCount(row.notas_imagenes) + photoCount(row.problema_imagenes);
  const checkinInsert = /checkin|check.in/i.test(entityType);
  return isTrue(row.problema)
    || hasText(row.problema_notas)
    || photos > 0
    || hasText(row.cargos_adicionales)
    || hasText(row.notas)
    || hasText(row.invoice_number)
    || hasText(row.payment_method)
    || hasText(row.payment_reference)
    || hasText(row.approval_status)
    || (checkinInsert && hasText(row.invoice_status));
}

export function isMeaningfulShipmentActivity(event: ShipmentActivityEvent): boolean {
  const action = String(event.action || "").toLowerCase();
  const details = isObject(event.details) ? event.details : {};
  const source = String(details.source || "").toLowerCase();
  const operation = String(details.operation || "").toUpperCase();

  if (action === "package_scanned") return false;
  if (action === "receiving_package_created") {
    return details.owner_unknown === true
      || details.photo_uploaded === true
      || Number(details.photo_count || 0) > 0
      || hasText(details.note)
      || hasText(details.problem_notes);
  }

  if ((source === "database_trigger" && operation === "INSERT") || action === "insert") {
    return meaningfulInsert(details, String(event.entity_type || ""));
  }

  const changes = shipmentActivityChangeLines(event);
  if (source === "database_trigger" && changes.length === 0) return false;
  if (changes.length > 0) return true;
  return /(workflow|status|problem|issue|note|photo|invoice|discount|payment|customer|tracking)/.test(action);
}

export function shipmentActivityActionLabel(action: unknown, isEs = false, details?: Record<string, any> | null): string {
  const value = String(action || "activity").toLowerCase();
  if (value === "pickup_signature_saved" && details?.partial_pickup_reason) return isEs ? "Retiro parcial" : "Partial pickup";
  if (value === "pickup_signature_saved") return isEs ? "Firma de retiro guardada" : "Pickup signature saved";
  const known = ACTION_LABELS[value];
  return known ? (isEs ? known.es : known.en) : String(action || "Activity").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function shipmentDiscountLabel(code: unknown, fallback?: unknown, isEs = false): string {
  const value = String(code || "");
  if (isEs) return DISCOUNT_LABELS_ES[value] || String(fallback || value.replaceAll("_", " ") || "Descuento");
  return String(fallback || value.replaceAll("_", " ") || "Discount");
}

export async function fetchShipmentActivityLogs(client: any, shipmentId: string, ascending: boolean) {
  const select = "id, actor_name, actor_email, actor_role, action, entity_type, entity_id, tracking, success, error_message, details, created_at";
  const query = () => client
    .from("staff_action_logs")
    .select(select)
    .neq("action", "package_scanned")
    .order("created_at", { ascending });
  const results = await Promise.all([
    query().eq("entity_id", shipmentId).limit(500),
    query().contains("details", { new: { paquete_id: shipmentId } }).limit(500),
    query().contains("details", { old: { paquete_id: shipmentId } }).limit(500),
  ]);
  const error = results.find((result: any) => result.error)?.error;
  if (error) throw error;
  const unique = new Map<string, any>();
  results.flatMap((result: any) => result.data || []).forEach((event: any) => unique.set(String(event.id), event));
  return Array.from(unique.values()).sort((left, right) => {
    const delta = String(left.created_at || "").localeCompare(String(right.created_at || ""));
    return ascending ? delta : -delta;
  });
}
