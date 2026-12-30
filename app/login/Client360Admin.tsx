"use client";

import { useMemo, useState } from "react";
import { AlertCircle, ArrowLeft, CalendarDays, Mail, MapPin, Phone, PackageOpen, Search, UserRound, Users } from "lucide-react";
import { supabase } from "../../lib/supabaseClient";
import { formatStaffDateTime } from "../../lib/staff-date-format";
import { formatPortName } from "../../lib/port-format";
import InvoicePreview from "../../components/InvoicePreview";
import { invoiceShipmentTypeLabel, loadConsolidatedInvoicePackages, type ConsolidatedInvoicePackage } from "../../lib/invoice-consolidation";
import { fetchInvoiceDisplayGroups } from "../../lib/invoice-display-client";
import { invoiceDisplayAmounts, type InvoiceDisplayItem, type InvoiceDisplaySummary } from "../../lib/invoice-display";
import CustomerScreenToggle from "../../components/CustomerScreenToggle";
import { isReferralSource, REFERRAL_SOURCE_LABELS } from "../../lib/referral-source";
import type { PaymentBalance } from "./PaymentsAdmin";

type Cliente = { id: string; nombre: string; numero_cliente: number; email: string | null; telefono: string | null; puerto: string | null; tipo_cuenta: string | null; prepaid_allowance_cubic_feet?: number | null; prepaid_used_cubic_feet?: number | null; creado_en: string | null; auth_user_id?: string | null; heard_about_us?: string | null; heard_about_us_details?: string | null };
type Pedido = { id: string; tracking: string; clienteNumero: number | null; clienteNombre: string | null; estado: string | null; carrier?: string | null; tipo_paquete?: string | null; contenido?: string | null; notas?: string | null; notas_imagenes?: string | string[] | null; numero_cliente_id?: string | null; registro?: string | null; hora_fecha?: string | null; fecha_entregado?: string | null; problema?: boolean | null; problema_notas?: string | null; cubic_feet?: number | null; prepaid_review_required?: boolean | null; prepaid_review_status?: string | null; containerCode?: string | null; containerLabels?: string[] };
type Factura = { id: string; tracking: string; clienteNumero: number | null; clienteNombre: string | null; carrier: string | null; tipo_paquete: string | null; subtotal: number | null; tax: number | null; total: number | null; approval_status: string | null; invoice_status: string | null; notas: string | null; displaySummary?: InvoiceDisplaySummary | null };

const STAGE_LABELS = ["Received", "Registered", "In transit", "Unloaded", "Picked up", "Consolidated"];

function containerLabel(shipment: Pick<Pedido, "containerLabels" | "containerCode">) {
  const labels = Array.from(new Set((shipment.containerLabels || []).map((label) => String(label).trim()).filter(Boolean)));
  return labels.length ? labels.join(", ") : shipment.containerCode?.trim() || "No container assigned";
}


function safeDate(value: string | null | undefined) {
  const raw = String(value || "").trim();
  if (!raw) return "-";
  const dayFirst = raw.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:\s+(.*))?$/);
  const normalized = dayFirst
    ? `${dayFirst[3]}-${dayFirst[2].padStart(2, "0")}-${dayFirst[1].padStart(2, "0")}${dayFirst[4] ? `T${dayFirst[4]}` : "T00:00:00"}`
    : raw;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return "-";
  return /(?:T|\s)\d{1,2}:\d{2}/.test(raw) ? formatStaffDateTime(date) : date.toLocaleDateString("en-US");
}

function customerTenureLabel(value: string | null) {
  const raw = String(value || "").trim();
  if (!raw) return "Customer registration date unavailable";
  const dateOnly = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const year = dateOnly ? Number(dateOnly[1]) : null;
  const month = dateOnly ? Number(dateOnly[2]) : null;
  const day = dateOnly ? Number(dateOnly[3]) : null;
  const start = dateOnly ? new Date(year!, month! - 1, day!) : new Date(raw);
  if (Number.isNaN(start.getTime())) return "Customer registration date unavailable";
  if (dateOnly && (start.getFullYear() !== year || start.getMonth() !== month! - 1 || start.getDate() !== day)) {
    return "Customer registration date unavailable";
  }

  const today = new Date();
  let years = today.getFullYear() - start.getFullYear();
  let months = today.getMonth() - start.getMonth();
  let days = today.getDate() - start.getDate();
  if (days < 0) {
    months -= 1;
    days += new Date(today.getFullYear(), today.getMonth(), 0).getDate();
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }

  const dateLabel = start.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  if (years < 0) return `Customer since ${dateLabel}`;
  const duration = [
    years ? `${years} ${years === 1 ? "year" : "years"}` : "",
    months ? `${months} ${months === 1 ? "month" : "months"}` : "",
  ].filter(Boolean).join(", ") || (days > 0 ? `${days} ${days === 1 ? "day" : "days"}` : "less than a month");
  return `Customer since ${dateLabel} · ${duration}`;
}

function stageFor(status: string | null) {
  const normalized = (status || "").toLowerCase();
  if (normalized.includes("entregado") || normalized.includes("recogido") || normalized.includes("picked")) return "Picked up";
  if (normalized.includes("descargado") || normalized.includes("unloaded")) return "Unloaded";
  if (normalized.includes("transito") || normalized.includes("tránsito") || normalized.includes("transit")) return "In transit";
  if (normalized.includes("consolidado") || normalized.includes("consolidated")) return "Consolidated";
  if (normalized.includes("registro") || normalized.includes("registered")) return "Registered";
  return "Received";
}

export default function Client360Admin({ clientes, pedidos, facturas, paymentBalances = {}, latestPortalLogins = {}, onOpenShipmentDetails }: { clientes: Cliente[]; pedidos: Pedido[]; facturas: Factura[]; paymentBalances?: Record<string, PaymentBalance>; latestPortalLogins?: Record<string, string>; onOpenShipmentDetails?: (id: string) => void }) {
  const [selectedId, setSelectedId] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [balanceFilter, setBalanceFilter] = useState("ALL");
  const [dateFilter, setDateFilter] = useState("ALL");
  const [packageStageFilter, setPackageStageFilter] = useState("ALL");
  const [message, setMessage] = useState<string | null>(null);
  const [selectedPackage, setSelectedPackage] = useState<Pedido | null>(null);
  const [selectedPhoto, setSelectedPhoto] = useState<string | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<{ package: Pedido; invoice: Factura; typeLabel: string; extraCharges: string[]; boxSize: string | null; isConsolidationBox: boolean; consolidatedPackages?: ConsolidatedInvoicePackage[]; invoiceItems: InvoiceDisplayItem[] | null; loading: boolean; error: string | null } | null>(null);
  const selected = clientes.find((client) => client.id === selectedId) || null;
  const now = Date.now();

  const records = useMemo(() => clientes.map((client) => {
    const packages = pedidos.filter((item) => item.numero_cliente_id === client.id || item.clienteNumero === client.numero_cliente);
    return { client, packages };
  }), [clientes, pedidos]);

  const invoiceBalance = (invoice: Factura | undefined) => {
    if (!invoice) return { paid: 0, balance: 0, total: 0 };
    const total = invoiceDisplayAmounts(invoice).total;
    const ledger = paymentBalances[invoice.id];
    if (ledger) return { paid: Number(ledger.paid || 0), balance: Math.max(0, Number(ledger.balance || 0)), total };
    const paid = (invoice.invoice_status || "").toLowerCase() === "paid" ? total : 0;
    return { paid, balance: Math.max(0, total - paid), total };
  };

  const filteredRecords = records.filter(({ client, packages }) => {
    const term = search.trim().toLowerCase();
    const matchesClient = [client.nombre, client.email, client.puerto, String(client.numero_cliente)].filter(Boolean).some((value) => String(value).toLowerCase().includes(term));
    const matchesTracking = packages.some((pkg) => String(pkg.tracking || "").toLowerCase().includes(term));
    const matchesSearch = !term || matchesClient || matchesTracking;
    const matchesStatus = statusFilter === "ALL" || packages.some((pkg) => stageFor(pkg.estado) === statusFilter);
    const balances = packages.map((pkg) => invoiceBalance(facturas.find((invoice) => invoice.id === pkg.id)));
    const total = balances.reduce((sum, item) => sum + item.total, 0);
    const balance = balances.reduce((sum, item) => sum + item.balance, 0);
    const matchesBalance = balanceFilter === "ALL" || (balanceFilter === "OUTSTANDING" && balance > 0) || (balanceFilter === "PAID" && balance === 0 && total > 0);
    const latest = Math.max(...packages.map((pkg) => new Date(pkg.hora_fecha || pkg.registro || 0).getTime()).filter((value) => Number.isFinite(value)), 0);
    const matchesDate = dateFilter === "ALL" || (dateFilter === "30" && latest >= now - 30 * 86400000) || (dateFilter === "90" && latest >= now - 90 * 86400000);
    return matchesSearch && matchesStatus && matchesBalance && matchesDate;
  });

  const selectedRecord = records.find((record) => record.client.id === selectedId) || null;
  const clientPackages = selectedRecord?.packages || [];
  const lastPortalSignIn = selected?.email ? latestPortalLogins[selected.email.trim().toLowerCase()] : null;
  const visiblePackages = packageStageFilter === "ALL"
    ? clientPackages
    : clientPackages.filter((pkg) => stageFor(pkg.estado) === packageStageFilter);
  const clientInvoices = selected ? facturas.filter((invoice) => invoice.clienteNumero === selected.numero_cliente || invoice.clienteNombre === selected.nombre) : [];
  const summary = {
    packages: clientPackages.length,
    active: clientPackages.filter((pkg) => !["Picked up", "Unloaded"].includes(stageFor(pkg.estado))).length,
    invoices: clientInvoices.length,
    invoiced: clientInvoices.reduce((sum, invoice) => sum + invoiceDisplayAmounts(invoice).total, 0),
    paid: clientInvoices.reduce((sum, invoice) => sum + invoiceBalance(invoice).paid, 0),
  };
  const outstanding = Math.max(0, summary.invoiced - summary.paid);
  const selectedPackagePhotos = selectedPackage ? (Array.isArray(selectedPackage.notas_imagenes) ? selectedPackage.notas_imagenes : selectedPackage.notas_imagenes ? [selectedPackage.notas_imagenes] : []).filter(Boolean) : [];

  const openInvoice = async (pkg: Pedido, invoice: Factura) => {
    setSelectedInvoice({ package: pkg, invoice, typeLabel: pkg.tipo_paquete || invoice.tipo_paquete || "Shipment", extraCharges: [], boxSize: null, isConsolidationBox: false, invoiceItems: null, loading: true, error: null });
    try {
      const { data, error } = await supabase
        .from("paquetes_checkin")
        .select("alto, ancho, largo, cargos_adicionales, consolidacion, parent_box_id")
        .eq("paquete_id", pkg.id)
        .order("creado_en", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      const length = Number(data?.largo);
      const width = Number(data?.ancho);
      const height = Number(data?.alto);
      const boxSize = [length, width, height].every((value) => Number.isFinite(value) && value > 0)
        ? `${length} x ${width} x ${height}`
        : null;
      const extraCharges = String(data?.cargos_adicionales || "").split(",").map((charge) => charge.trim()).filter(Boolean);
      const rawType = pkg.tipo_paquete || invoice.tipo_paquete || "Shipment";
      const typeLabel = invoiceShipmentTypeLabel(rawType, data?.parent_box_id);
      const consolidatedPackages = !data?.parent_box_id && /\b(box|caja)\b/i.test(rawType)
        ? await loadConsolidatedInvoicePackages(supabase, pkg.id)
        : [];
      const displayGroups = await fetchInvoiceDisplayGroups([invoice.id]);
      const invoiceItems = displayGroups.invoiceItems[invoice.id];
      if (!Array.isArray(invoiceItems) || invoiceItems.length === 0) {
        throw new Error("The server returned no canonical invoice items");
      }
      setSelectedInvoice((current) => current?.package.id === pkg.id
        ? { ...current, typeLabel, extraCharges, boxSize, consolidatedPackages, invoiceItems, isConsolidationBox: Boolean(data?.consolidacion) && !data?.parent_box_id, loading: false }
        : current);
    } catch {
      setSelectedInvoice((current) => current?.package.id === pkg.id
        ? { ...current, loading: false, error: "Saved invoice item details could not be loaded. Close this invoice and try again." }
        : current);
    }
  };

  const sendResetLink = async () => {
    if (!selected) return;
    const { data } = await supabase.auth.getSession();
    const response = await fetch("/api/admin/customer-reset", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token || ""}` }, body: JSON.stringify({ customer_id: selected.id }) });
    const body = await response.json();
    setMessage(response.ok ? "Password-reset link emailed to the customer." : (body.error || "Could not send reset link."));
  };

  const provisionPortal = async () => {
    if (!selected) return;
    const { data } = await supabase.auth.getSession();
    const response = await fetch("/api/admin/customer-provision", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token || ""}` }, body: JSON.stringify({ customer_id: selected.id }) });
    const body = await response.json();
    setMessage(response.ok ? `Portal access created. Initial password: ${body.initial_password}` : (body.error || "Could not provision portal access."));
  };

  if (!selected) return <section className="ga-client360">
    <div className="ga-client360-heading"><div><h2><Users size={22} /> Client 360</h2><p>Search by account number, email, customer name, or location.</p></div></div>
    <div className="ga-client360-toolbar"><label className="ga-client360-search"><Search size={17} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search tracking, client, email, location, or number..." /></label><div className="ga-client360-filters"><select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="ALL">All statuses</option>{STAGE_LABELS.map((stage) => <option key={stage} value={stage}>{stage}</option>)}</select><select value={balanceFilter} onChange={(event) => setBalanceFilter(event.target.value)}><option value="ALL">Any balance</option><option value="OUTSTANDING">Outstanding balance</option><option value="PAID">Paid</option></select><select value={dateFilter} onChange={(event) => setDateFilter(event.target.value)}><option value="ALL">Any activity</option><option value="30">Activity in 30 days</option><option value="90">Activity in 90 days</option></select></div></div>
    {filteredRecords.length ? <div className="ga-client360-layout"><aside className="ga-client360-list"><div className="ga-client360-list-heading"><Users size={16} /> Clients ({filteredRecords.length})</div>{filteredRecords.map(({ client }) => <button type="button" key={client.id} className="ga-client360-list-item" onClick={() => setSelectedId(client.id)}><span className="ga-client360-avatar"><UserRound size={16} /></span><span><strong>{client.nombre}</strong><small>#{client.numero_cliente} · {formatPortName(client.puerto, "Location not recorded")}</small></span></button>)}</aside><div className="ga-client360-empty"><Users size={28} /><p>Select a customer to view the complete profile.</p></div></div> : <div className="ga-client360-empty"><Users size={28} /><p>No clients found.</p></div>}
  </section>;

  return <section className="ga-client360">
    <button type="button" className="pa-secondary-btn" onClick={() => setSelectedId("")} style={{ display: "inline-flex", alignItems: "center", gap: ".35rem", marginBottom: "1rem" }}><ArrowLeft size={15} /> All clients</button>
    <div className="ga-client360-profile"><div className="ga-client360-profile-icon"><UserRound size={28} /></div><div><h3>{selected.nombre} <span>#{selected.numero_cliente}</span></h3><p><MapPin size={14} /> {formatPortName(selected.puerto, "Location not recorded")}</p><p><Mail size={14} /> {selected.email || "No email"}</p><p><Phone size={14} /> {selected.telefono || "No phone"}</p><p className="ga-client360-customer-since"><CalendarDays size={14} /> {customerTenureLabel(selected.creado_en)}</p><p className="ga-client360-customer-since"><CalendarDays size={14} /> Last portal sign-in: {lastPortalSignIn ? safeDate(lastPortalSignIn) : "No successful sign-in recorded"}</p></div><div style={{ marginLeft: "auto", display: "flex", gap: ".45rem", flexWrap: "wrap" }}><CustomerScreenToggle customerId={selected.id} />{selected.auth_user_id ? <button type="button" className="pa-secondary-btn" onClick={() => void sendResetLink()}>Email password-reset link</button> : <button type="button" className="pa-secondary-btn" onClick={() => void provisionPortal()}>Create customer portal access</button>}</div></div>
    <div className="ga-client360-card" style={{ padding: '.85rem 1rem', marginBottom: '1rem' }}><strong>How did you hear about us?</strong><p style={{ margin: '.3rem 0 0', color: '#475569' }}>{selected.heard_about_us ? (isReferralSource(selected.heard_about_us) ? REFERRAL_SOURCE_LABELS[selected.heard_about_us].en : selected.heard_about_us) : 'Not provided'}{selected.heard_about_us_details && <span style={{ display: 'block', marginTop: '.2rem' }}>{selected.heard_about_us_details}</span>}</p></div>
    {message && <div className="c360-alert">{message}</div>}
    {selected.tipo_cuenta === "Developer / Builder — Prepaid" && (() => { const allowance = Number(selected.prepaid_allowance_cubic_feet || 0); const used = Number(selected.prepaid_used_cubic_feet || 0); const remaining = Math.max(0, allowance - used); const pendingReviews = clientPackages.filter((pkg) => pkg.prepaid_review_required && pkg.prepaid_review_status !== "APPROVED").length; return <div className="ga-client360-card" style={{ borderColor: "#bfdbfe", background: "#eff6ff" }}><div className="ga-client360-card-header"><div><h3>Prepaid account</h3><p>Cubic-foot allowance</p></div></div><div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: ".65rem" }}><div><small>Allowance</small><strong style={{ display: "block", fontSize: "1.2rem" }}>{allowance.toFixed(2)} ft³</strong></div><div><small>Used</small><strong style={{ display: "block", fontSize: "1.2rem" }}>{used.toFixed(2)} ft³</strong></div><div><small>Remaining</small><strong style={{ display: "block", fontSize: "1.2rem", color: remaining > 0 ? "#166534" : "#92400e" }}>{remaining.toFixed(2)} ft³</strong></div><div><small>Pending shipment reviews</small><strong style={{ display: "block", fontSize: "1.2rem" }}>{pendingReviews}</strong></div></div></div>; })()}
    <div className="ga-client360-metrics"><div><small>Packages ever</small><strong>{summary.packages}</strong></div><div><small>Active now</small><strong>{summary.active}</strong></div><div><small>Invoices</small><strong>{summary.invoices}</strong></div><div><small>Invoiced</small><strong>${summary.invoiced.toFixed(2)}</strong></div><div><small>Paid</small><strong>${summary.paid.toFixed(2)}</strong></div><div className="ga-client360-metric-alert"><small>Outstanding</small><strong>${outstanding.toFixed(2)}</strong></div></div>
    <div className="ga-client360-card"><div className="ga-client360-card-header"><div><h3>Where their packages are</h3><p>Click a stage to show those shipments below.</p></div><CalendarDays size={18} /></div><div className="ga-client360-statuses">{STAGE_LABELS.map((stage) => { const count = clientPackages.filter((pkg) => stageFor(pkg.estado) === stage).length; const active = packageStageFilter === stage; return <button type="button" key={stage} onClick={() => setPackageStageFilter(active ? "ALL" : stage)} aria-pressed={active} style={{ border: active ? "1px solid #2563eb" : "1px solid #dbe3ec", background: active ? "#eff6ff" : "#fff", color: "#1e293b", borderRadius: "999px", padding: ".45rem .7rem", cursor: "pointer" }}><strong>{count}</strong> {stage}</button>; })}<button type="button" onClick={() => setPackageStageFilter("ALL")} aria-pressed={packageStageFilter === "ALL"} style={{ border: packageStageFilter === "ALL" ? "1px solid #2563eb" : "1px solid #dbe3ec", background: packageStageFilter === "ALL" ? "#eff6ff" : "#fff", color: "#1e293b", borderRadius: "999px", padding: ".45rem .7rem", cursor: "pointer" }}>All shipments</button></div></div>
    <div className="ga-client360-card"><div className="ga-client360-card-header"><div><h3>{packageStageFilter === "ALL" ? "Package history" : `${packageStageFilter} shipments`}</h3><p>{packageStageFilter === "ALL" ? "Most recent first. Click a shipment to see details." : "Showing every shipment in the selected stage. Click a row to see details."}</p></div><PackageOpen size={18} /></div><div className="ga-client360-table-wrap"><table className="ga-client360-table"><thead><tr><th>Recorded</th><th>Tracking</th><th>Status</th><th>Container</th><th>Invoice</th></tr></thead><tbody>{visiblePackages.map((pkg) => { const invoice = facturas.find((item) => item.id === pkg.id); const displayTotal = invoice ? invoiceDisplayAmounts(invoice).total : null; return <tr key={pkg.id} onClick={() => { if (onOpenShipmentDetails) { void onOpenShipmentDetails(pkg.id); } else { setSelectedPackage(pkg); } }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); if (onOpenShipmentDetails) { void onOpenShipmentDetails(pkg.id); } else { setSelectedPackage(pkg); } } }} tabIndex={0} role="button" title="Open shipment details" style={{ cursor: "pointer" }}><td>{safeDate(pkg.hora_fecha || pkg.registro)}</td><td><span style={{ color: "#2563eb", textDecoration: "underline", textUnderlineOffset: "2px", fontWeight: 700 }}>{pkg.tracking}</span></td><td><span className="ga-client360-status">{pkg.estado || "-"}</span>{pkg.problema && <AlertCircle size={14} color="#b91c1c" />}</td><td>{containerLabel(pkg)}</td><td>{invoice && displayTotal != null ? <button type="button" onClick={(event) => { event.stopPropagation(); void openInvoice(pkg, invoice); }} style={{ border: 0, padding: 0, background: "transparent", color: "#2563eb", textDecoration: "underline", fontWeight: 700, cursor: "pointer" }} onKeyDown={(event) => event.stopPropagation()} aria-label={`Open invoice for ${pkg.tracking}`}>${displayTotal.toFixed(2)}</button> : "-"}</td></tr>; })}</tbody></table></div>{visiblePackages.length === 0 && <p style={{ margin: 0, color: "#64748b" }}>No shipments are currently in this stage.</p>}</div>
    {selectedPackage && <div className="pa-modal-overlay" onClick={() => setSelectedPackage(null)}><div className="pa-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Shipment details"><div className="pa-modal-header"><h4 className="pa-modal-title">Shipment details</h4><button type="button" className="pa-close-btn" onClick={() => setSelectedPackage(null)} aria-label="Close">×</button></div><div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "0.75rem", padding: "1rem 0" }}><div><strong>Tracking</strong><div>{selectedPackage.tracking || "-"}</div></div><div><strong>Status</strong><div>{selectedPackage.estado || "-"}</div></div><div><strong>Container</strong><div>{containerLabel(selectedPackage)}</div></div><div><strong>Carrier</strong><div>{selectedPackage.carrier || "-"}</div></div><div><strong>Package type</strong><div>{selectedPackage.tipo_paquete || "-"}</div></div><div><strong>Recorded</strong><div>{safeDate(selectedPackage.hora_fecha || selectedPackage.registro)}</div></div><div><strong>Delivered</strong><div>{safeDate(selectedPackage.fecha_entregado)}</div></div><div style={{ gridColumn: "1 / -1" }}><strong>Contents</strong><div>{selectedPackage.contenido || "-"}</div></div><div style={{ gridColumn: "1 / -1" }}><strong>Notes</strong><div>{selectedPackage.notas || "-"}</div></div>{selectedPackage.problema && <div style={{ gridColumn: "1 / -1", color: "#b91c1c" }}><strong>Problem</strong><div>{selectedPackage.problema_notas || "Reported problem"}</div></div>}{selectedPackagePhotos.length > 0 && <div style={{ gridColumn: "1 / -1" }}><strong>Problem photos</strong><div style={{ display: "flex", flexWrap: "wrap", gap: "0.65rem", marginTop: "0.45rem" }}>{selectedPackagePhotos.map((url, index) => <img key={`${url}-${index}`} src={url} alt={`Problem photo ${index + 1}`} role="button" tabIndex={0} title="Open photo" onClick={() => setSelectedPhoto(url)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedPhoto(url); } }} style={{ width: 150, height: 110, objectFit: "cover", borderRadius: 8, border: "1px solid #cbd5e1", cursor: "zoom-in" }} onError={(event) => { event.currentTarget.style.display = "none"; }} />)}</div></div>}</div><div style={{ display: "flex", justifyContent: "flex-end" }}><button type="button" className="pa-secondary-btn" onClick={() => setSelectedPackage(null)}>Close</button></div></div></div>}
    {selectedPhoto && <div className="pa-modal-overlay" onClick={() => setSelectedPhoto(null)}><div className="pa-modal" style={{ maxWidth: 1000, width: "min(94vw, 1000px)" }} onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Enlarged shipment photo"><div className="pa-modal-header"><h4 className="pa-modal-title">Shipment photo</h4><button type="button" className="pa-close-btn" onClick={() => setSelectedPhoto(null)} aria-label="Close photo">×</button></div><div style={{ display: "flex", justifyContent: "center", padding: "1rem 0" }}><img src={selectedPhoto} alt="Enlarged shipment photo" style={{ display: "block", maxWidth: "100%", maxHeight: "72vh", width: "auto", height: "auto", objectFit: "contain", borderRadius: 10, background: "#f8fafc" }} /></div></div></div>}
    {selectedInvoice && <div className="pa-modal-overlay" onClick={() => setSelectedInvoice(null)}><div className="pa-modal" style={{ width: "min(900px, calc(100vw - 2rem))", maxWidth: "calc(100vw - 2rem)", boxSizing: "border-box", maxHeight: "90vh", overflowX: "auto", overflowY: "auto" }} onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Invoice"><div className="pa-modal-header"><h4 className="pa-modal-title">Invoice</h4><button type="button" className="pa-close-btn" onClick={() => setSelectedInvoice(null)} aria-label="Close">×</button></div>{selectedInvoice.loading && <p role="status" style={{ color: "#64748b", marginBottom: "1rem" }}>Loading invoice items…</p>}{selectedInvoice.error && <p role="alert" style={{ color: "#b91c1c", marginBottom: "1rem" }}>{selectedInvoice.error}</p>}{!selectedInvoice.loading && !selectedInvoice.error && selectedInvoice.invoiceItems && <InvoicePreview invoiceItems={selectedInvoice.invoiceItems} clientName={selectedInvoice.invoice.clienteNombre || selectedInvoice.package.clienteNombre} clientNumber={selectedInvoice.invoice.clienteNumero || selectedInvoice.package.clienteNumero} tracking={selectedInvoice.package.tracking} carrier={selectedInvoice.package.carrier || selectedInvoice.invoice.carrier} typeLabel={selectedInvoice.typeLabel} contents={selectedInvoice.package.contenido} boxSize={selectedInvoice.boxSize} extraCharges={selectedInvoice.extraCharges} isConsolidationBox={selectedInvoice.isConsolidationBox} consolidatedPackages={selectedInvoice.consolidatedPackages} consolidatedPackagesCount={selectedInvoice.consolidatedPackages?.length} billingSubtotal={selectedInvoice.invoice.subtotal} billingTax={selectedInvoice.invoice.tax} billingTotal={selectedInvoice.invoice.total} serviceDate={selectedInvoice.package.hora_fecha || selectedInvoice.package.registro} />}<div style={{ display: "flex", justifyContent: "flex-end", marginTop: "1rem" }}><button type="button" className="pa-secondary-btn" onClick={() => setSelectedInvoice(null)}>Close</button></div></div></div>}
  </section>;
}
