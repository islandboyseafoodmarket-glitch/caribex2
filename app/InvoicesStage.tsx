"use client";

import React, { useMemo, useState } from "react";
import { FileText, Plus } from "lucide-react";
import { BILLABLE_INVOICE_ITEMS, MANUAL_INVOICE_CHARGE_DEFAULTS, MANUAL_INVOICE_CHARGE_OPTIONS, formatCatalogCharge, getLocalDateInputValue } from "../lib/invoice-pricing";
import InvoiceStatusTabs from "../components/InvoiceStatusTabs";
import AdminInvoiceActions from "../components/AdminInvoiceActions";
import { supabase } from "../lib/supabaseClient";

// Este tipo refleja el tipo Package definido en GestionAlmacen,
// pero solo con los campos que necesitamos para facturas.
type PackageForInvoice = {
  id: string;
  tracking: string;
  remitente?: string | null;
  destinatario?: string | null;
  carrier?: string | null;
  type: "BOX" | "PACKAGE" | null;
  numeroCliente?: number | null;
  numeroClienteId?: string | null;
  estado?: string | null;
  clienteNombre?: string | null;
  billing_subtotal?: number | null;
  billing_tax?: number | null;
  billing_total?: number | null;
  invoice_number?: string | null;
  invoice_date?: string | null;
  approval_status?: string | null;
  invoice_status?: string | null;
  issue_status?: string | null;
  containerCode?: string | null;
  containerCreatedAt?: string | null;
  horaFecha?: string | null;
  payment_method?: string | null;
  payment_reference?: string | null;
  payment_date?: string | null;
  payment_notes?: string | null;
};

type InvoicesStageProps = {
  isEs: boolean;
  packages: PackageForInvoice[];
  onView: (pkg: PackageForInvoice) => void;
  onPrint?: (pkg: PackageForInvoice) => void | Promise<void>;
  onBulkGenerate?: () => void | Promise<void>;
  onChangeApproval?: (pkg: PackageForInvoice, status: "APPROVED" | "REJECTED") => void | Promise<void>;
  onChangeInvoiceStatus?: (
    pkg: PackageForInvoice,
    status: "PENDING" | "SENT" | "PAID" | "OVERDUE",
  ) => void | Promise<void>;
  onPaymentRecorded?: () => void | Promise<void>;
  onDeleteInvoice?: (pkg: PackageForInvoice) => void | Promise<void>;
  canReversePayments?: boolean;
  onApplyLateFee?: (pkg: PackageForInvoice) => void | Promise<void>;
  onCreateManualInvoice?: (input: { customer_id: string; description: string; invoice_date: string; additional_charges: string | null; custom_items: { description: string; quantity: number; unitPrice: number }[] }) => void | Promise<void>;
};

const getClientName = (pkg: PackageForInvoice): string => {
  // Preferimos el nombre del cliente proveniente de numero_cliente.
  if (pkg.clienteNombre && pkg.clienteNombre.trim().length > 0) {
    return pkg.clienteNombre.trim();
  }
  // Como respaldo, usamos destinatario o remitente si existen.
  const name = (pkg.destinatario || pkg.remitente || "").toString().trim();
  return name || "-";
};

const formatCurrency = (value: number | null | undefined): string => {
  if (typeof value !== "number" || Number.isNaN(value)) return "$0.00";
  return `$${value.toFixed(2)}`;
};

const getApprovalLabel = (status: string | null | undefined, isEs: boolean): string => {
  const s = (status || "").toUpperCase();
  if (s === "APPROVED") return isEs ? "Aprobado" : "Approved";
  if (s === "REJECTED") return isEs ? "Rechazado" : "Rejected";
  return isEs ? "Pendiente" : "Pending";
};

const getInvoiceStatusLabel = (status: string | null | undefined, isEs: boolean): string => {
  const s = (status || "").toUpperCase();
  if (s === "PAID") return isEs ? "Pagada" : "Paid";
  if (s === "SENT") return isEs ? "Enviada" : "Sent";
  if (s === "OVERDUE") return isEs ? "Vencida" : "Overdue";
  return isEs ? "Pendiente" : "Pending";
};

const InvoicesStage: React.FC<InvoicesStageProps> = ({
  isEs,
  packages,
  onView,
  onPrint,
  onBulkGenerate,
  onChangeApproval,
  onChangeInvoiceStatus,
  onPaymentRecorded,
  onDeleteInvoice,
  canReversePayments = false,
  onApplyLateFee,
  onCreateManualInvoice,
}) => {
  const [search, setSearch] = useState("");
  const [activeFilter, setActiveFilter] = useState<"pending" | "approved" | "all" | "problems" | "sent" | "paid">("pending");
  const [containerFilter, setContainerFilter] = useState("ALL");
  const [manualOpen, setManualOpen] = useState(false);
  const [paymentInvoice, setPaymentInvoice] = useState<PackageForInvoice | null>(null);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("");
  const [paymentReference, setPaymentReference] = useState("");
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().slice(0, 10));
  const [paymentNotes, setPaymentNotes] = useState("");
  const [ledgerEntries, setLedgerEntries] = useState<Array<{ id: string; amount: number | string; method: string | null; reference: string | null; payment_date: string | null; entry_type: string }>>([]);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [manual, setManual] = useState({ customer_id: "", invoiceDate: getLocalDateInputValue(), description: "", charges: {} as Record<string, string>, catalogLines: [] as { itemId: string; quantity: number }[], catalogItem: "", catalogQuantity: "1", customLines: [] as { description: string; quantity: number; unitPrice: number }[], customDescription: "", customQuantity: "1", customPrice: "" });
  const customerOptions = useMemo(() => Array.from(new Map(packages.filter((p) => p.numeroClienteId).map((p) => [p.numeroClienteId, { id: p.numeroClienteId as string, label: `${p.clienteNombre || "Customer"} · ${p.numeroCliente || ""}` }])).values()), [packages]);
  const operationalCharges = MANUAL_INVOICE_CHARGE_OPTIONS.filter((charge) => Boolean(MANUAL_INVOICE_CHARGE_DEFAULTS[charge]));
  const addCatalogLine = () => {
    const quantity = Math.floor(Number(manual.catalogQuantity));
    if (!manual.catalogItem || !Number.isFinite(quantity) || quantity < 1) return;
    setManual((previous) => {
      const existing = previous.catalogLines.find((line) => line.itemId === previous.catalogItem);
      const catalogLines = existing
        ? previous.catalogLines.map((line) => line.itemId === previous.catalogItem ? { ...line, quantity: line.quantity + quantity } : line)
        : [...previous.catalogLines, { itemId: previous.catalogItem, quantity }];
      return { ...previous, catalogLines, catalogItem: "", catalogQuantity: "1" };
    });
  };
  const addCustomLine = () => {
    const description = manual.customDescription.trim().replace(/,/g, " ");
    const quantity = Math.floor(Number(manual.customQuantity));
    const unitPrice = Number(manual.customPrice);
    if (!description || !Number.isFinite(quantity) || quantity < 1 || !Number.isFinite(unitPrice) || unitPrice <= 0) return;
    setManual((previous) => ({ ...previous, customLines: [...previous.customLines, { description, quantity, unitPrice: Number(unitPrice.toFixed(2)) }], customDescription: "", customQuantity: "1", customPrice: "" }));
  };
  const submitManualInvoice = () => {
    const selectedQuantity = Math.floor(Number(manual.catalogQuantity));
    const pendingCatalogLines = manual.catalogItem && Number.isFinite(selectedQuantity) && selectedQuantity >= 1
      ? [...manual.catalogLines.filter((line) => line.itemId !== manual.catalogItem), { itemId: manual.catalogItem, quantity: selectedQuantity }]
      : manual.catalogLines;
    const customDescription = manual.customDescription.trim().replace(/,/g, " ");
    const customQuantity = Math.floor(Number(manual.customQuantity));
    const customUnitPrice = Number(manual.customPrice);
    const hasPartialCustomLine = Boolean(customDescription || manual.customPrice) && (!customDescription || !Number.isFinite(customQuantity) || customQuantity < 1 || !Number.isFinite(customUnitPrice) || customUnitPrice <= 0);
    const pendingCustomLines = customDescription && !hasPartialCustomLine
      ? [...manual.customLines, { description: customDescription, quantity: customQuantity, unitPrice: Number(customUnitPrice.toFixed(2)) }]
      : manual.customLines;
    if (!manual.customer_id) {
      window.alert(isEs ? "Seleccione un cliente." : "Select a customer.");
      return;
    }
    if (!manual.invoiceDate) {
      window.alert(isEs ? "Seleccione una fecha de factura." : "Select an invoice date.");
      return;
    }
    if (hasPartialCustomLine) {
      window.alert(isEs ? "Complete la descripción, cantidad y precio del artículo personalizado." : "Complete the custom item's description, quantity, and price.");
      return;
    }
    const selectedCharges = Object.entries(manual.charges);
    const invalidCharge = selectedCharges.find(([, amount]) => !Number.isFinite(Number(amount)) || Number(amount) <= 0);
    if (invalidCharge) {
      window.alert(isEs ? "Ingrese un monto válido para cada cargo seleccionado." : "Enter a valid amount for each selected charge.");
      return;
    }
    if (!selectedCharges.length && !pendingCatalogLines.length && !pendingCustomLines.length) {
      window.alert(isEs ? "Seleccione un artículo del catálogo, cargo operativo o artículo personalizado." : "Select a catalog item, operational extra, or custom item.");
      return;
    }
    const catalogCharges = pendingCatalogLines.map((line) => {
      const item = BILLABLE_INVOICE_ITEMS.find((candidate) => candidate.id === line.itemId);
      return item ? formatCatalogCharge(item, line.quantity) : null;
    }).filter((charge): charge is string => Boolean(charge));
    void onCreateManualInvoice?.({ customer_id: manual.customer_id, description: manual.description, invoice_date: manual.invoiceDate, additional_charges: [...selectedCharges.map(([label, amount]) => `${label} (+$${Number(amount).toFixed(2)})`), ...catalogCharges].join(", ") || null, custom_items: pendingCustomLines });
  };

  const openPayment = async (pkg: PackageForInvoice) => {
    setPaymentInvoice(pkg);
    setPaymentAmount(String(pkg.billing_total ?? ""));
    setPaymentMethod(pkg.payment_method || "");
    setPaymentReference(pkg.payment_reference || "");
    setPaymentDate(pkg.payment_date || new Date().toISOString().slice(0, 10));
    setLedgerEntries([]);
    setLedgerError(null);
    setLedgerLoading(true);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("Authentication is required");
      const response = await fetch(`/api/admin/payments?invoice_id=${encodeURIComponent(pkg.id)}`, { headers: { Authorization: `Bearer ${token}` } });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to load payment ledger");
      setLedgerEntries(payload.entries || []);
    } catch (error) { setLedgerError(error instanceof Error ? error.message : "Unable to load payment ledger"); }
    finally { setLedgerLoading(false); }
  };

  const submitPayment = async () => {
    if (!paymentInvoice || !paymentAmount || !paymentMethod || !paymentDate) return;
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("Authentication is required");
      const response = await fetch("/api/admin/payments", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ invoice_id: paymentInvoice.id, amount: paymentAmount, method: paymentMethod, reference: paymentReference, notes: paymentNotes, payment_date: paymentDate, idempotency_key: crypto.randomUUID() }) });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to record payment");
      setPaymentInvoice(null);
      await onPaymentRecorded?.();
    } catch (error) { window.alert(error instanceof Error ? error.message : "Unable to record payment"); }
  };

  const invoiceReady = useMemo(
    () => packages.filter((p) => {
      const raw = (p.estado || "").toLowerCase();
      return raw.includes("descargado") || raw.includes("entregado");
    }),
    [packages],
  );
  const containerOptions = useMemo(
    () => Array.from(new Set(invoiceReady.map((p) => p.containerCode?.trim()).filter((code): code is string => Boolean(code)))).sort((a, b) => a.localeCompare(b)),
    [invoiceReady],
  );
  const filtered = useMemo(() => {
    const normalize = (value: unknown) => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
    const term = normalize(search);
    return invoiceReady.filter((p) => {
      const approval = (p.approval_status || "").toUpperCase();
      const invoice = (p.invoice_status || "").toUpperCase();
      const hasProblem = approval === "REJECTED" || invoice === "OVERDUE" || (p.issue_status || "").toUpperCase() === "OPEN";
      const matchesSearch = !term || [p.tracking, p.clienteNombre, p.numeroCliente, p.carrier].some((value) => normalize(value).includes(term));
      const matchesContainer = containerFilter === "ALL" || p.containerCode === containerFilter;
      let matchesStatus = true;
      if (activeFilter === "pending") matchesStatus = !approval || approval === "PENDING";
      else if (activeFilter === "approved") matchesStatus = approval === "APPROVED";
      else if (activeFilter === "sent") matchesStatus = invoice === "SENT";
      else if (activeFilter === "paid") matchesStatus = invoice === "PAID";
      else if (activeFilter === "problems") matchesStatus = hasProblem;
      return matchesSearch && matchesContainer && matchesStatus;
    });
  }, [invoiceReady, search, containerFilter, activeFilter]);


  const hasPackages = filtered.length > 0;

  return (
    <>
      <style>{`
        .staff-invoice-modal-overlay { position: fixed; inset: 0; z-index: 50; display: flex; align-items: center; justify-content: center; padding: 1.5rem; background: rgba(15, 23, 42, .45); }
        .staff-invoice-modal { width: 100%; max-width: 680px; max-height: 90vh; overflow-y: auto; box-sizing: border-box; background: #fff; border: 1.25px solid #e2e8f0; border-radius: 1.25rem; box-shadow: 0 24px 60px rgba(15, 23, 42, .25); padding: 1.75rem 1.75rem 1.5rem; }
        .staff-invoice-modal-header { display: flex; align-items: center; justify-content: space-between; gap: .75rem; margin-bottom: 1rem; }
        .staff-invoice-modal-title { margin: 0; color: #0f172a; font-size: 1.1rem; font-weight: 700; }
        .staff-invoice-modal-close { border: none; background: transparent; cursor: pointer; font-size: 1.25rem; color: #94a3b8; }
        .staff-invoice-modal-field { display: grid; gap: .3rem; margin-bottom: .9rem; }
        .staff-invoice-modal-field label { color: #475569; font-size: .8rem; font-weight: 600; }
        .staff-invoice-modal-field input, .staff-invoice-modal-field select { width: 100%; box-sizing: border-box; padding: .6rem .75rem; border: 1px solid #e2e8f0; border-radius: .6rem; background: #fff; color: #0f172a; font-size: .9rem; }
        .staff-invoice-modal-actions { display: flex; justify-content: flex-end; gap: .75rem; margin-top: 1.1rem; }
        .staff-invoice-catalog-grid { display: grid; grid-template-columns: minmax(220px, 1fr) 100px auto; gap: .5rem; align-items: end; }
        .staff-invoice-catalog-grid .staff-invoice-modal-field { margin-bottom: 0; }
        @media (max-width: 600px) { .staff-invoice-catalog-grid { grid-template-columns: 1fr; align-items: stretch; } .staff-invoice-catalog-grid .ga-secondary-button { width: 100%; } }
      `}</style>
      <header className="invoice-panel-header">
        <div>
          <h3 className="invoice-panel-heading"><FileText size={20} />{isEs ? "Facturas" : "Invoices"}</h3>
          <p className="invoice-panel-count">{isEs ? `${filtered.length} de ${invoiceReady.length} facturas` : `${filtered.length} of ${invoiceReady.length} invoices`}</p>
        </div>
        <div className="invoice-panel-actions">
          {onBulkGenerate && (
            <button
              type="button"
              className="ga-secondary-button"
              onClick={() => onBulkGenerate()}
            >
              {isEs
                ? "Generar facturas descargadas"
                : "Generate unloaded invoices"}
            </button>
          )}
          {onCreateManualInvoice && (
            <button type="button" className="ga-primary-button" onClick={() => setManualOpen((open) => !open)}>
              <Plus size={16} />
              {isEs ? "Crear factura" : "Create invoice"}
            </button>
          )}
        </div>
      </header>

      {invoiceReady.length > 0 && (
        <>
          <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", alignItems: "center", marginBottom: "0.85rem" }}>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={isEs ? "Buscar nombre, cuenta, email o tracking..." : "Search customer name, account, email, or tracking..."}
              aria-label={isEs ? "Buscar facturas por cliente o cuenta" : "Search invoices by customer or account"}
              style={{ flex: "1 1 300px", minHeight: 40, padding: "0.6rem 0.75rem", border: "1px solid #cbd5e1", borderRadius: "0.65rem" }}
            />
            <select
              value={containerFilter}
              onChange={(event) => setContainerFilter(event.target.value)}
              aria-label={isEs ? "Filtrar facturas por contenedor" : "Filter invoices by container"}
              style={{ minHeight: 40, minWidth: 240, padding: "0.6rem 0.75rem", border: "1px solid #cbd5e1", borderRadius: "0.65rem", background: "#fff" }}
            >
              <option value="ALL">{isEs ? "Todos los contenedores" : "All containers"}</option>
              {containerOptions.map((code) => <option key={code} value={code}>{isEs ? `Contenedor: ${code}` : `Container: ${code}`}</option>)}
            </select>
            {(search || containerFilter !== "ALL") && <button type="button" className="ga-secondary-button" onClick={() => { setSearch(""); setContainerFilter("ALL"); }}>{isEs ? "Limpiar filtros" : "Clear filters"}</button>}
          </div>

          <InvoiceStatusTabs value={activeFilter} onChange={setActiveFilter} isEs={isEs} />
        </>
      )}

      {manualOpen && onCreateManualInvoice && (
        <div className="staff-invoice-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="staff-manual-invoice-title">
          <div className="staff-invoice-modal">
            <div className="staff-invoice-modal-header">
              <h3 id="staff-manual-invoice-title" className="staff-invoice-modal-title">{isEs ? "Crear factura manual" : "Create manual invoice"}</h3>
              <button type="button" className="staff-invoice-modal-close" onClick={() => setManualOpen(false)} aria-label={isEs ? "Cerrar" : "Close"}>×</button>
            </div>
            <p style={{ margin: "0 0 1rem", color: "#64748b", fontSize: ".86rem" }}>{isEs ? "Crea una factura pendiente usando las mismas reglas de facturación del panel Admin." : "Create a pending invoice using the same billing rules as the Admin panel."}</p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: ".75rem" }}>
              <div className="staff-invoice-modal-field"><label htmlFor="staff-manual-invoice-customer">Customer</label><select id="staff-manual-invoice-customer" value={manual.customer_id} onChange={(e) => setManual({ ...manual, customer_id: e.target.value })}><option value="">No customer selected</option>{customerOptions.map((customer) => <option key={customer.id} value={customer.id}>{customer.label}</option>)}</select></div>
              <div className="staff-invoice-modal-field"><label htmlFor="staff-manual-invoice-date">Invoice date</label><input id="staff-manual-invoice-date" type="date" value={manual.invoiceDate} onChange={(e) => setManual({ ...manual, invoiceDate: e.target.value })} /></div>
              <div className="staff-invoice-modal-field" style={{ gridColumn: "1 / -1" }}><label htmlFor="staff-manual-invoice-description">Notes (optional)</label><input id="staff-manual-invoice-description" value={manual.description} onChange={(e) => setManual({ ...manual, description: e.target.value })} placeholder="Optional notes about this invoice" /></div>
            </div>
            <div style={{ marginTop: ".85rem" }}><strong style={{ display: "block", marginBottom: ".45rem", color: "#334155", fontSize: ".85rem" }}>Additional charges</strong><p style={{ margin: "0 0 .6rem", color: "#64748b", fontSize: ".78rem" }}>Select applicable charges. Preset prices are fixed for Staff; only Admin can edit them.</p><div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: ".6rem .75rem" }}>{operationalCharges.map((charge) => { const selected = Object.prototype.hasOwnProperty.call(manual.charges, charge); const amount = MANUAL_INVOICE_CHARGE_DEFAULTS[charge]; return <label key={charge} style={{ display: "flex", gap: ".45rem", alignItems: "center", color: "#475569", fontSize: ".84rem" }}><input type="checkbox" checked={selected} onChange={(e) => { const charges = { ...manual.charges }; if (e.target.checked) charges[charge] = amount; else delete charges[charge]; setManual({ ...manual, charges }); }} /><span>{charge} — ${Number(amount).toFixed(2)}</span></label>; })}</div></div>
            <div style={{ marginTop: "1rem", paddingTop: ".85rem", borderTop: "1px solid #e2e8f0" }}><strong style={{ display: "block", marginBottom: ".45rem", color: "#334155", fontSize: ".85rem" }}>Catalog items</strong><div className="staff-invoice-catalog-grid"><div className="staff-invoice-modal-field"><label htmlFor="staff-manual-invoice-catalog-item">Catalog item</label><select id="staff-manual-invoice-catalog-item" value={manual.catalogItem} onChange={(e) => setManual({ ...manual, catalogItem: e.target.value })}><option value="">Select an item</option>{BILLABLE_INVOICE_ITEMS.map((item) => <option key={item.id} value={item.id}>{item.label} — ${item.unitPrice.toFixed(2)} / {item.unit}</option>)}</select></div><div className="staff-invoice-modal-field"><label htmlFor="staff-manual-invoice-catalog-quantity">Qty</label><input id="staff-manual-invoice-catalog-quantity" type="number" min="1" step="1" value={manual.catalogQuantity} onChange={(e) => setManual({ ...manual, catalogQuantity: e.target.value })} /></div><button type="button" className="ga-secondary-button" disabled={!manual.catalogItem} onClick={addCatalogLine}>Add item</button></div>{manual.catalogLines.length > 0 && <div style={{ display: "grid", gap: ".35rem", marginTop: ".6rem" }}>{manual.catalogLines.map((line) => { const item = BILLABLE_INVOICE_ITEMS.find((candidate) => candidate.id === line.itemId); if (!item) return null; return <div key={line.itemId} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: ".75rem", padding: ".45rem .6rem", borderRadius: ".5rem", background: "#f8fafc", color: "#475569", fontSize: ".82rem" }}><span>{formatCatalogCharge(item, line.quantity)}</span><button type="button" className="staff-invoice-modal-close" style={{ fontSize: "1rem" }} onClick={() => setManual({ ...manual, catalogLines: manual.catalogLines.filter((candidate) => candidate.itemId !== line.itemId) })} aria-label={`Remove ${item.label}`}>×</button></div>; })}</div>}</div>
            <div style={{ marginTop: "1rem", paddingTop: ".85rem", borderTop: "1px solid #e2e8f0" }}><strong style={{ display: "block", marginBottom: ".45rem", color: "#334155", fontSize: ".85rem" }}>Custom line item</strong><div className="staff-invoice-catalog-grid" style={{ gridTemplateColumns: "minmax(180px, 1fr) 80px 110px auto" }}><div className="staff-invoice-modal-field"><label htmlFor="staff-manual-invoice-custom-description">Description</label><input id="staff-manual-invoice-custom-description" value={manual.customDescription} onChange={(e) => setManual({ ...manual, customDescription: e.target.value })} /></div><div className="staff-invoice-modal-field"><label htmlFor="staff-manual-invoice-custom-quantity">Qty</label><input id="staff-manual-invoice-custom-quantity" type="number" min="1" step="1" value={manual.customQuantity} onChange={(e) => setManual({ ...manual, customQuantity: e.target.value })} /></div><div className="staff-invoice-modal-field"><label htmlFor="staff-manual-invoice-custom-price">Unit price</label><input id="staff-manual-invoice-custom-price" type="number" min="0.01" step="0.01" value={manual.customPrice} onChange={(e) => setManual({ ...manual, customPrice: e.target.value })} /></div><button type="button" className="ga-secondary-button" onClick={addCustomLine} disabled={!manual.customDescription.trim() || !manual.customPrice}>Add item</button></div>{manual.customLines.length > 0 && <div style={{ display: "grid", gap: ".35rem", marginTop: ".6rem" }}>{manual.customLines.map((line, index) => <div key={`${line.description}-${index}`} style={{ display: "flex", justifyContent: "space-between", gap: ".75rem", padding: ".45rem .6rem", borderRadius: ".5rem", background: "#f8fafc", color: "#475569", fontSize: ".82rem" }}><span>{line.description} × {line.quantity} — ${(line.quantity * line.unitPrice).toFixed(2)}</span><button type="button" className="staff-invoice-modal-close" onClick={() => setManual({ ...manual, customLines: manual.customLines.filter((_, lineIndex) => lineIndex !== index) })} aria-label={`Remove ${line.description}`}>×</button></div>)}</div>}</div>
            <p style={{ margin: ".9rem 0 0", color: "#475569", fontSize: ".84rem" }}>A 15% handling fee is applied to Staff invoices. Only Admin can turn it off.</p>
            <div className="staff-invoice-modal-actions"><button type="button" className="ga-secondary-button" onClick={() => setManualOpen(false)}>Cancel</button><button type="button" className="ga-primary-button" onClick={submitManualInvoice}>Create invoice</button></div>
          </div>
        </div>
      )}

      {paymentInvoice && (
        <div className="staff-invoice-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="staff-payment-title">
          <div className="staff-invoice-modal">
            <div className="staff-invoice-modal-header"><h3 id="staff-payment-title" className="staff-invoice-modal-title">{isEs ? "Registrar pago" : "Post payment"}</h3><button type="button" className="staff-invoice-modal-close" onClick={() => setPaymentInvoice(null)} aria-label="Close">×</button></div>
            <p style={{ margin: "0 0 1rem", color: "#64748b", fontSize: ".86rem" }}>#{paymentInvoice.tracking} · {getClientName(paymentInvoice)} · Total {formatCurrency(paymentInvoice.billing_total)}</p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: ".75rem" }}><div className="staff-invoice-modal-field"><label>Payment amount</label><input type="number" min="0.01" step="0.01" value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} /></div><div className="staff-invoice-modal-field"><label>Payment method</label><select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}><option value="">Select a payment method</option><option>Zelle</option><option>PayPal</option><option>Cash</option><option>Bank Transfer / Wire</option><option>Credit granted</option></select></div><div className="staff-invoice-modal-field"><label>Payment date</label><input type="date" value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} /></div><div className="staff-invoice-modal-field"><label>Reference</label><input value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="Bank or payment reference" /></div><div className="staff-invoice-modal-field" style={{ gridColumn: "1 / -1" }}><label>Internal payment notes</label><textarea rows={2} value={paymentNotes} onChange={(event) => setPaymentNotes(event.target.value)} /></div></div>
            <section style={{ marginTop: "1rem", borderTop: "1px solid #e2e8f0", paddingTop: ".85rem" }}><strong>Payment ledger</strong>{ledgerLoading ? <p>Loading ledger…</p> : ledgerError ? <p style={{ color: "#b91c1c" }}>{ledgerError}</p> : ledgerEntries.length === 0 ? <p style={{ color: "#64748b" }}>No payments recorded.</p> : <div style={{ display: "grid", gap: ".35rem", marginTop: ".5rem" }}>{ledgerEntries.map((entry) => <div key={entry.id} style={{ padding: ".5rem", background: "#f8fafc", borderRadius: ".5rem", fontSize: ".82rem" }}><strong>{entry.entry_type}</strong> · {formatCurrency(Number(entry.amount))} · {entry.method || "—"} · {entry.payment_date || "—"}{entry.reference ? ` · ${entry.reference}` : ""}</div>)}</div>}</section>
            <div className="staff-invoice-modal-actions"><button type="button" className="ga-secondary-button" onClick={() => setPaymentInvoice(null)}>Cancel</button><button type="button" className="ga-primary-button" disabled={!paymentAmount || !paymentMethod || !paymentDate} onClick={() => void submitPayment()}>Post payment</button></div>
          </div>
        </div>
      )}
      {hasPackages ? (
        <div className="invoice-table-scroll">
          <div className="invoice-table-header">
            <span>Tracking</span>
            <span>{isEs ? "Cliente / cuenta" : "Customer / account"}</span>
            <span>{isEs ? "Paquetería" : "Carrier"}</span>
            <span>Total</span>
            <span>{isEs ? "Aprobación" : "Approval"}</span>
            <span>{isEs ? "Estado factura" : "Invoice status"}</span>
            <span>{isEs ? "Acciones" : "Actions"}</span>
          </div>
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {filtered.map((p) => {
              const approval = (p.approval_status || "").toUpperCase();
              const invoice = (p.invoice_status || "").toUpperCase();
              const approvalColor = approval === "APPROVED" ? "#166534" : approval === "REJECTED" ? "#b91c1c" : "#b45309";
              const invoiceColor = invoice === "PAID" ? "#166534" : invoice === "OVERDUE" ? "#b91c1c" : invoice === "SENT" ? "#1d4ed8" : "#64748b";
              return (
                <li key={p.id} className="invoice-table-row">
                  <span style={{ fontWeight: 600, overflowWrap: "anywhere" }}><button type="button" className="ga-client360-tracking" onClick={() => onView(p)} title={isEs ? "Abrir factura" : "Open invoice"}>#{p.tracking || "-"}</button></span>
                  <span style={{ color: "#0f172a" }}>
                    <span style={{ display: "block", fontWeight: 600 }}>{getClientName(p)}</span>
                    <span style={{ display: "block", marginTop: "0.2rem", color: "#64748b", fontSize: "0.8rem" }}>{isEs ? "Cuenta" : "Account"}: {p.numeroCliente != null ? `#${p.numeroCliente}` : "-"}</span>
                  </span>
                  <span style={{ color: "#475569", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.carrier || "-"}</span>
                  <span style={{ fontFeatureSettings: '"tnum" on' }}>{formatCurrency(p.billing_total ?? null)}</span>
                  <span style={{ color: approvalColor, fontSize: "0.85rem" }}>{getApprovalLabel(p.approval_status, isEs)}</span>
                  <span style={{ color: invoiceColor, fontSize: "0.85rem" }}>{getInvoiceStatusLabel(p.invoice_status, isEs)}</span>
                  <AdminInvoiceActions
                    tracking={p.tracking || "-"}
                    approvalLabel={isEs ? "Aprobar" : "Approve"}
                    onApprovalChange={() => onChangeApproval?.(p, "APPROVED")}
                    approvalDisabled={!onChangeApproval || approval === "APPROVED"}
                    sendLabel={isEs ? "Ver factura" : "View invoice"}
                    onSend={() => onView(p)}
                    onRecordPayment={() => openPayment(p)}
                    recordPaymentDisabled={invoice === "PAID"}
                    actions={[
                      ...(onChangeApproval ? [
                        { id: "approve", label: isEs ? "Aprobar factura" : "Approve invoice", group: "Approval" as const, disabled: approval === "APPROVED", onSelect: () => onChangeApproval(p, "APPROVED") },
                        { id: "review", label: isEs ? "Marcar para revisión" : "Mark for review", group: "Approval" as const, disabled: approval !== "APPROVED", onSelect: () => onChangeApproval(p, "REJECTED") },
                      ] : []),
                      { id: "payment", label: isEs ? "Registrar pago" : "Record payment", group: "Payments" as const, disabled: invoice === "PAID", onSelect: () => openPayment(p) },
                      { id: "history", label: isEs ? "Historial de pagos" : "Payment history", group: "Payments" as const, onSelect: () => openPayment(p) },
                      ...(onPrint ? [{ id: "print", label: isEs ? "PDF / Imprimir factura" : "PDF / Print invoice", group: "Invoice" as const, onSelect: () => onPrint(p) }] : []),
                      ...(onApplyLateFee ? [{ id: "late-fee", label: isEs ? "Aplicar cargo por mora" : "Apply late fee", group: "Payments" as const, onSelect: () => onApplyLateFee(p) }] : []),
                      ...(canReversePayments && onDeleteInvoice ? [{ id: "delete", label: isEs ? "Eliminar factura" : "Delete invoice", group: "Invoice" as const, onSelect: () => onDeleteInvoice(p) }] : []),
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <div className="ga-empty-state">
          <div className="ga-empty-icon">
            <FileText size={24} />
          </div>
          <p className="ga-empty-title">
            {isEs
              ? "No hay facturas que coincidan con estos filtros"
              : "No invoices match these filters"}
          </p>
          {(search || containerFilter !== "ALL" || activeFilter !== "all") && <button type="button" className="ga-secondary-button" onClick={() => { setSearch(""); setContainerFilter("ALL"); setActiveFilter("all"); }}>{isEs ? "Ver todas las facturas" : "Show all invoices"}</button>}
        </div>
      )}
    </>
  );
};

export default InvoicesStage;
