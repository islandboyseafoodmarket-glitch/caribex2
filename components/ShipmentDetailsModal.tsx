"use client";

import React from "react";
import { formatStaffDateTime } from "../lib/staff-date-format";
import { adminPackageTypeLabel, adminShipmentStatusLabel } from "../lib/admin-ui-labels";

type ShipmentCustomer = {
  id?: string | null;
  nombre?: string | null;
  numero_cliente?: number | string | null;
};

type ShipmentActivity = {
  id?: string | number;
  actor_name?: string | null;
  actor_email?: string | null;
  actor_role?: string | null;
  action?: string | null;
  success?: boolean | null;
  error_message?: string | null;
  details?: Record<string, any> | null;
  entity_type?: string | null;
  created_at?: string | null;
};

type PickupSignature = {
  id: string | number;
  signed_at?: string | null;
  trackings?: string[] | null;
  signature_paths?: unknown;
  captured_by_role?: string | null;
};

export type ShipmentDetailData = Record<string, any> & {
  id: string;
  tracking?: string | null;
  estado?: string | null;
  tipo_paquete?: string | null;
  nombre_paqueteria?: string | null;
  contenido?: string | null;
  numero_cliente?: ShipmentCustomer | ShipmentCustomer[] | null;
  numero_cliente_id?: string | null;
  detalleCheckin?: Record<string, any> | null;
  contenedores?: Array<Record<string, any>>;
  consolidates?: Array<Record<string, any>>;
  activity?: ShipmentActivity[];
  pickupSignatures?: PickupSignature[];
  ferryDispatchStatus?: string | null;
  notas_imagenes?: string[] | string | null;
};

type PreviewSignature = { id: string; paths: string[]; tracking: string };

type Props = {
  shipment: ShipmentDetailData;
  role: "admin" | "staff";
  isEs?: boolean;
  versionLabel?: string;
  lastScannedAt?: string | null;
  loading?: boolean;
  error?: string | null;
  onClose: () => void;
  onOpenShipment?: (shipmentId: string) => void;
  onPrintLabel?: (shipment: ShipmentDetailData) => void;
  onOpenInvoice?: (shipment: ShipmentDetailData) => void;
  onOpenCustomer?: (customer: ShipmentCustomer) => void;
  onPreviewPhoto?: (url: string) => void;
  onPreviewSignature?: (signature: PreviewSignature) => void;
  adjacent?: { index: number; total: number; onMove: (offset: number) => void };
  shellClassName?: string;
};

const displayDate = (value: unknown, isEs: boolean) => value
  ? formatStaffDateTime(String(value), isEs ? "es-ES" : "en-US")
  : "—";

const nonEmptyPhotoUrls = (value: unknown): string[] => {
  const values = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  return values.filter((url): url is string => typeof url === "string" && url.trim().length > 0);
};

const signaturePaths = (signature: PickupSignature): string[] => Array.isArray(signature.signature_paths)
  ? signature.signature_paths.filter((path): path is string => typeof path === "string" && path.trim().length > 0)
  : [];

const statusColor = (status: string) => {
  const normalized = status.toUpperCase();
  if (normalized === "PICKED_UP") return "#8b5cf6";
  if (normalized === "UNLOADED") return "#2563eb";
  if (normalized === "IN_TRANSIT") return "#0f766e";
  return "#64748b";
};

const activityLabel = (action: unknown) => String(action || "Update").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());

const changedLines = (event: ShipmentActivity, isEs = false) => {
  const details = event.details || {};
  const current = details.new && typeof details.new === "object" ? details.new : {};
  const previous = details.old && typeof details.old === "object" ? details.old : {};
  const from = details.from_status ?? previous.estado;
  const to = details.to_status ?? current.estado;
  const lines: string[] = [];
  if (from !== undefined && to !== undefined && String(from) !== String(to)) lines.push(`Status: ${isEs ? String(from || "Empty") : adminShipmentStatusLabel(from, "Empty")} → ${isEs ? String(to || "Empty") : adminShipmentStatusLabel(to, "Empty")}`);
  const fields: Record<string, string> = {
    tracking: "Tracking",
    tipo_paquete: "Package type",
    nombre_paqueteria: "Carrier",
    contenido: "Contents",
    notas: "Notes",
    registro: "Received by",
    numero_cliente_id: "Customer",
    contenedor_id: "Container",
    billing_subtotal: "Subtotal",
    billing_tax: "Tax",
    billing_total: "Total",
    approval_status: "Invoice approval",
    invoice_status: "Invoice status",
    payment_method: "Payment method",
    payment_date: "Payment date",
    payment_reference: "Payment reference",
    problema: "Problem flag",
    problema_notas: "Problem note",
    cargos_adicionales: "Additional charges",
  };
  for (const [field, label] of Object.entries(fields)) {
    if (JSON.stringify(current[field] ?? null) !== JSON.stringify(previous[field] ?? null) && (current[field] !== undefined || previous[field] !== undefined)) {
      lines.push(`${label}: ${String(previous[field] ?? "Empty")} → ${String(current[field] ?? "Empty")}`);
    }
  }
  if (Array.isArray(details.changed_fields) && details.changed_fields.length) lines.push(`Updated fields: ${details.changed_fields.join(", ")}`);
  if (details.report_message) lines.push(`Report: ${String(details.report_message)}`);
  return lines;
};

const isMeaningfulActivity = (event: ShipmentActivity) => {
  const action = String(event.action || "").toLowerCase();
  const changes = changedLines(event);
  const operation = String(event.details?.operation || "").toUpperCase();
  if (String(event.details?.source || "").toLowerCase() === "database_trigger" && (operation === "INSERT" || action === "insert")) return false;
  if (action === "receiving_package_created") return false;
  if (event.details?.source === "database_trigger" && changes.length === 0) return false;
  if (changes.length > 0) return true;
  return action.includes("workflow") || action.includes("status") || action.includes("problem") || action.includes("issue") || action.includes("note");
};

export default function ShipmentDetailsModal({
  shipment,
  role,
  isEs = false,
  versionLabel,
  lastScannedAt,
  loading = false,
  error = null,
  onClose,
  onOpenShipment,
  onPrintLabel,
  onOpenInvoice,
  onOpenCustomer,
  onPreviewPhoto,
  onPreviewSignature,
  adjacent,
  shellClassName,
}: Props) {
  const customerValue = Array.isArray(shipment.numero_cliente) ? shipment.numero_cliente[0] : shipment.numero_cliente;
  const customer: ShipmentCustomer = customerValue || {
    id: shipment.numero_cliente_id,
    nombre: shipment.clienteNombre,
    numero_cliente: shipment.numeroCliente,
  };
  const checkin = shipment.detalleCheckin || {};
  const activity = Array.isArray(shipment.activity) ? shipment.activity : [];
  const visibleActivity = activity.filter(isMeaningfulActivity);
  const signatures = Array.isArray(shipment.pickupSignatures) ? shipment.pickupSignatures : [];
  const children = Array.isArray(shipment.consolidates) ? shipment.consolidates : [];
  const containers = Array.isArray(shipment.contenedores) ? shipment.contenedores : [];
  const rawStatus = String(shipment.estado || (isEs ? "Desconocido" : "Unknown"));
  const status = isEs ? rawStatus : adminShipmentStatusLabel(rawStatus, "Unknown");
  const packageType = isEs ? shipment.tipo_paquete || "Package" : adminPackageTypeLabel(shipment.tipo_paquete, "Package");
  const photos = nonEmptyPhotoUrls(shipment.notas_imagenes);
  const isAdmin = role === "admin";

  if (loading) {
    return <div className={shellClassName || "pa-modal-overlay"} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Loading shipment details" onClick={(event) => event.stopPropagation()} style={{ width: "min(760px, 96vw)", borderRadius: "1.2rem", background: "#fff", boxShadow: "0 25px 80px rgba(15,23,42,.28)", padding: "1.25rem 1.4rem" }}>
        <strong>{isEs ? "Detalle del envío" : "Shipment details"}</strong>
        <button type="button" onClick={onClose} aria-label="Close" style={{ float: "right", border: 0, background: "transparent", fontSize: "1.4rem", cursor: "pointer" }}>×</button>
        <p style={{ margin: "1.2rem 0 0", color: "#64748b" }}>{isEs ? "Cargando historial…" : "Loading complete shipment history…"}</p>
      </div>
    </div>;
  }

  return <div className={shellClassName || (isAdmin ? "pa-modal-overlay" : "ga-modal-backdrop")} onClick={onClose}>
    <div role="dialog" aria-modal="true" aria-label="Shipment details" onClick={(event) => event.stopPropagation()} style={{ width: "min(900px, 96vw)", maxHeight: "90vh", overflowY: "auto", borderRadius: "1.2rem", background: "#fff", boxShadow: "0 25px 80px rgba(15,23,42,.28)", padding: "1rem 1.35rem 1.25rem", color: "#1e293b" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "0.65rem", borderBottom: "1px solid #e2e8f0", padding: "0.1rem 0 0.8rem" }}>
        {onPrintLabel && <button type="button" disabled={!shipment.tracking} onClick={() => onPrintLabel(shipment)} title="View and print Caribex tracking label" style={{ display: "grid", placeItems: "center", width: 34, height: 34, border: "1px solid #bfdbfe", borderRadius: 8, background: "#eff6ff", color: "#1d4ed8", cursor: shipment.tracking ? "pointer" : "not-allowed", flex: "0 0 auto" }}>QR</button>}
        <strong style={{ flex: 1, fontSize: "1.08rem", overflowWrap: "anywhere" }}>{shipment.tracking || (isEs ? "Envío" : "Shipment")}</strong>
        <span style={{ background: "#fbbf24", color: "#78350f", borderRadius: "0.35rem", padding: "0.45rem 0.7rem", fontWeight: 800 }}>{packageType}</span>
        {versionLabel && <span style={{ color: "#1d4ed8", background: "#eff6ff", border: "1px solid #bfdbfe", borderRadius: "999px", padding: "0.25rem 0.55rem", fontSize: "0.72rem", fontWeight: 800, whiteSpace: "nowrap" }}>{versionLabel}</span>}
        {adjacent && <div style={{ display: "flex", gap: "0.3rem", alignItems: "center" }}><button type="button" disabled={adjacent.index <= 0} onClick={() => adjacent.onMove(-1)}>‹</button><span style={{ color: "#64748b", fontSize: "0.75rem", whiteSpace: "nowrap" }}>{adjacent.index + 1} of {adjacent.total}</span><button type="button" disabled={adjacent.index >= adjacent.total - 1} onClick={() => adjacent.onMove(1)}>›</button></div>}
        <span style={{ color: statusColor(status), fontWeight: 800, whiteSpace: "nowrap" }}>{status}</span>
        <button type="button" onClick={onClose} aria-label="Close shipment details" style={{ border: 0, background: "transparent", color: "#64748b", fontSize: "1.5rem", lineHeight: 1, cursor: "pointer" }}>×</button>
      </div>
      {error && <p style={{ color: "#dc2626", fontSize: "0.85rem" }}>{error}</p>}
      <div style={{ padding: "0.65rem 0 0.35rem", display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "0.25rem 1rem" }}>
        {[
          ["Customer", customer.nombre ? (onOpenCustomer ? <button type="button" onClick={() => onOpenCustomer(customer)} style={{ border: 0, background: "transparent", padding: 0, color: "#2563eb", textDecoration: "underline", font: "inherit", fontWeight: 700, cursor: "pointer" }}>{customer.nombre} (#{customer.numero_cliente ?? "—"})</button> : `${customer.nombre} (#${customer.numero_cliente ?? "—"})`) : "Unassigned"],
          ["Tracking", shipment.tracking || "—"],
          ["Workflow status", status],
          ["Ferry dispatch", shipment.ferryDispatchStatus || (isEs ? "No enviado al ferry" : "Not sent to ferry")],
          ["Carrier", shipment.nombre_paqueteria || shipment.carrier || "—"],
          ["Item", `${isEs ? shipment.tipo_paquete || "Shipment" : adminPackageTypeLabel(shipment.tipo_paquete)}${shipment.billing_subtotal != null ? ` ($${Number(shipment.billing_subtotal).toFixed(2)})` : ""}`],
          ["Container", containers.map((container) => container.codigo || container.id).join(", ") || shipment.containerCode || "Not assigned"],
          ["Received", displayDate(shipment.hora_fecha || shipment.creado_en || shipment.horaFecha, isEs)],
          ["Last scanned", displayDate(lastScannedAt, isEs)],
          ["Invoice approval", shipment.approval_status || "PENDING"],
          ["Payment status", `${shipment.invoice_status || "UNPAID"}${shipment.billing_total != null ? ` · $${Number(shipment.billing_total).toFixed(2)}` : ""}`],
          ["Payment method", [shipment.payment_method, shipment.payment_reference, shipment.payment_date].filter(Boolean).join(" · ") || "—"],
          ["Note", shipment.notas || "No note"],
        ].map(([label, value]) => <div key={label} style={{ display: "grid", gridTemplateColumns: "125px minmax(0,1fr)", gap: "0.5rem", padding: "0.34rem 0", alignItems: "baseline" }}><span style={{ color: "#64748b", fontSize: "0.82rem" }}>{label}</span><span style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{value || "—"}</span></div>)}
      </div>
      {onOpenInvoice && <div style={{ borderTop: "1px solid #e2e8f0", paddingTop: "0.65rem" }}><button type="button" onClick={() => onOpenInvoice(shipment)} style={{ border: 0, background: "transparent", padding: 0, color: "#2563eb", textDecoration: "underline", font: "inherit", cursor: "pointer" }}>Open invoice summary</button></div>}
      <section style={{ borderTop: "1px solid #e2e8f0", paddingTop: "0.75rem", marginTop: "0.25rem" }}>
        <h4 style={{ margin: 0, fontSize: "1rem" }}>{isEs ? "Detalles de Check In" : "Check-In details"}</h4>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "0.5rem", marginTop: "0.55rem", alignItems: "start" }}>{[["Height", checkin.alto], ["Width", checkin.ancho], ["Length", checkin.largo]].map(([label, value]) => <div key={label} style={{ display: "grid", gridTemplateRows: "1.1rem minmax(1.4rem, auto)", minWidth: 0, alignContent: "start" }}><small style={{ color: "#64748b", lineHeight: 1.1, whiteSpace: "nowrap" }}>{label}</small><div style={{ fontWeight: 700, minWidth: 0, overflowWrap: "anywhere" }}>{value ?? "—"}</div></div>)}</div>
        <p style={{ margin: "0.65rem 0 0" }}><strong>{isEs ? "Consolidación" : "Consolidation"}:</strong> {children.length ? children.map((child) => child.tracking).filter(Boolean).join(", ") : shipment.parent_box_id ? `In box ${shipment.consolidatedIntoBoxTracking || shipment.parent_box_id}` : "None"}</p>
        <p style={{ margin: "0.45rem 0 0" }}><strong>{isEs ? "Notas del problema" : "Problem notes"}:</strong> {checkin.problema_notas || "None"}</p>
        <p style={{ margin: "0.45rem 0 0" }}><strong>{isEs ? "Cargos adicionales" : "Extra charges"}:</strong> {checkin.cargos_adicionales || "None"}</p>
      </section>
      {photos.length > 0 && <section style={{ borderTop: "1px solid #e2e8f0", paddingTop: "0.75rem", marginTop: "0.75rem" }}><h4 style={{ margin: 0 }}>Problem photos ({photos.length})</h4><div style={{ display: "flex", flexWrap: "wrap", gap: "0.65rem", marginTop: "0.55rem" }}>{photos.map((url, index) => <button key={`${url}-${index}`} type="button" onClick={() => onPreviewPhoto?.(url)} style={{ padding: 0, border: 0, background: "transparent", cursor: "zoom-in" }}><img src={url} alt={`Problem photo ${index + 1}`} style={{ width: 150, height: 110, objectFit: "cover", borderRadius: 8, border: "1px solid #cbd5e1", display: "block" }} /></button>)}</div></section>}
      <section style={{ borderTop: "1px solid #e2e8f0", paddingTop: "0.75rem", marginTop: "0.75rem" }}><h4 style={{ margin: 0 }}>Pickup signatures {signatures.length ? `(${signatures.length})` : ""}</h4>{signatures.length ? signatures.map((signature) => { const paths = signaturePaths(signature); return <div key={signature.id} style={{ border: "1px solid #cbd5e1", borderRadius: "0.7rem", padding: "0.65rem", background: "#f8fafc", display: "flex", justifyContent: "space-between", gap: "0.75rem", alignItems: "center", marginTop: "0.55rem" }}><div><strong>Tracking: {Array.isArray(signature.trackings) && signature.trackings.length ? signature.trackings.join(", ") : shipment.tracking || "—"}</strong><div style={{ color: "#64748b", fontSize: "0.78rem", marginTop: "0.15rem" }}>{displayDate(signature.signed_at, isEs)} · {String(signature.captured_by_role || "staff").toUpperCase()}</div></div>{paths.length && onPreviewSignature ? <button type="button" onClick={() => onPreviewSignature({ id: String(signature.id), paths, tracking: String(shipment.tracking || "") })} style={{ display: "grid", justifyItems: "center", gap: "0.2rem", padding: 0, border: 0, background: "transparent", cursor: "zoom-in" }}><svg viewBox="0 0 340 250" role="img" aria-label="Pickup signature" style={{ width: 130, height: 76, background: "#fff", border: "1px solid #e2e8f0", borderRadius: "0.4rem" }}>{paths.map((path, index) => <path key={`${signature.id}-${index}`} d={path} stroke="#21395c" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />)}</svg><span style={{ color: "#2563eb", fontSize: "0.7rem", fontWeight: 700 }}>Click to enlarge</span></button> : <span style={{ color: "#94a3b8", fontSize: "0.8rem" }}>Signature skipped</span>}</div>; }) : <p style={{ color: "#94a3b8" }}>No pickup signature has been saved.</p>}</section>
      {children.length > 0 && <section style={{ borderTop: "1px solid #e2e8f0", paddingTop: "0.75rem", marginTop: "0.75rem" }}><h4 style={{ margin: 0 }}>Consolidated packages</h4><div style={{ display: "flex", flexDirection: "column", gap: "0.3rem", padding: "0.45rem 0 0.75rem 1rem" }}>{children.map((child) => <button key={child.id} type="button" onClick={() => onOpenShipment?.(String(child.id))} disabled={!onOpenShipment} style={{ border: 0, background: "transparent", color: "#2563eb", textAlign: "left", cursor: onOpenShipment ? "pointer" : "default", fontSize: "0.9rem" }}>{child.tracking || child.id}</button>)}</div></section>}
      <section style={{ borderTop: "1px solid #e2e8f0", paddingTop: "0.75rem", marginTop: "0.75rem" }}><h4 style={{ margin: 0 }}>{isEs ? `Historial del envío (${visibleActivity.length})` : `Shipment history (${visibleActivity.length})`}</h4>{visibleActivity.length ? <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", marginTop: "0.55rem" }}>{visibleActivity.map((event) => { const changes = changedLines(event, isEs); return <div key={event.id} style={{ borderLeft: `3px solid ${event.success === false ? "#dc2626" : "#2563eb"}`, padding: "0.5rem 0.65rem", background: "#f8fafc", fontSize: "0.82rem" }}><strong>{activityLabel(event.action)}</strong><span style={{ color: "#64748b" }}> · {event.actor_name || event.actor_email || "Staff"}{event.actor_role ? ` (${event.actor_role})` : ""} · {displayDate(event.created_at, isEs)}</span>{changes.map((line) => <div key={line} style={{ color: "#475569" }}>{line}</div>)}{event.error_message && <div style={{ color: "#991b1b" }}>{event.error_message}</div>}</div>; })}</div> : <p style={{ color: "#94a3b8" }}>{isEs ? "No hay cambios de envío, cambios de flujo de trabajo ni problemas registrados." : "No shipment updates, workflow changes, or problems have been recorded."}</p>}</section>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem", marginTop: "1rem", paddingTop: "0.75rem", borderTop: "1px solid #e2e8f0" }}><button type="button" onClick={onClose} style={{ border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff", padding: "0.55rem 0.9rem", cursor: "pointer" }}>{isEs ? "Cerrar" : "Close"}</button></div>
    </div>
  </div>;
}
