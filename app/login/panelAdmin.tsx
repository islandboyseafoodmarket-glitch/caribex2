"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Image from "next/image";
import { useRouter } from "next/navigation";
import { supabase } from "../../lib/supabaseClient";
import { BrowserMultiFormatReader } from "@zxing/browser";
import { Pencil, Trash2, Unlock, LogOut, Image as ImageIcon, Check, Send, DollarSign, ChevronDown, Package, ScanLine, AlertTriangle, QrCode, BarChart3, UserPlus, Bell, Receipt, Ship, Container, UserCog, Plus, Truck, Eye, EyeOff, Smartphone, History, ContactRound, Settings } from "lucide-react";
import FerryManifestAdmin from "./FerryManifestAdmin";
import DispatchesAdmin from "./DispatchesAdmin";
import Client360Admin from "./Client360Admin";
import CrmAdmin from "./CrmAdmin";
import PaymentsAdmin, { type PaymentBalance } from "./PaymentsAdmin";
import PaymentLedgerDialog from "../../components/PaymentLedgerDialog";
import AdminInvoiceActions, { type AdminInvoiceAction } from "../../components/AdminInvoiceActions";
import type { PaymentSummary } from "../../lib/payment-ledger";
import CaribexBatchLabelPrint, { BatchBoxLabel } from "../../components/CaribexBatchLabelPrint";
import { createCaribexManualLabels, listAvailableCaribexManualLabels, type CaribexManualLabel } from "../../lib/caribex-manual-labels-client";
import CaribexLabelPrint, { type CaribexLabelData, type CaribexLabelSize } from "../../components/CaribexLabelPrint";
import ContainersAdmin from "./ContainersAdmin";
import ReportsAdmin from "./ReportsAdmin";
import MobileSupportReportsAdmin from "./MobileSupportReportsAdmin";
import ExpensesAdmin from "./ExpensesAdmin";
import { formatStaffDateTime } from "../../lib/staff-date-format";
import InvoicePreview, { type InvoicePreviewProps } from "../../components/InvoicePreview";
import InvoiceViewModal, { type InvoiceViewData } from "../../components/InvoiceViewModal";
import { INVOICE_ADDITIONAL_CHARGE_OPTIONS, INVOICE_DISCOUNTS, formatCatalogCharge, roundMoney } from "../../lib/invoice-pricing";
import { invoiceDisplayAmounts, type InvoiceDisplaySummary } from "../../lib/invoice-display";
import { fetchInvoiceDisplayGroups } from "../../lib/invoice-display-client";
import { getConfiguredBillableInvoiceItems } from "../../lib/invoice-catalog-pricing";
import { INVOICE_FILTER_COLORS, tabColorStyle } from "../../lib/shipment-colors";
import { FERRY_PORT_LABELS, FERRY_PORT_ORDER } from "../../lib/shipping-rules";
import { isInvoiceOnlyShipment } from "../../lib/shipment-eligibility";
import { applyShipmentVisibility, visibleShipments } from "../../lib/shipment-visibility";
import { CARIBEX_LABEL_TAB_VERSION } from "../../lib/caribex-label-version";
import { CLIENT360_TAB_VERSION } from "../../lib/client360-version";
import { loadConsolidatedInvoicePackages } from "../../lib/invoice-consolidation";
import { CRM_TAB_VERSION } from "../../lib/crm-version";
import { SHIPMENTS_TAB_VERSION } from "../../lib/shipments-version";
import { INVOICES_TAB_VERSION, FERRY_MANIFEST_TAB_VERSION, CONTAINERS_TAB_VERSION, ADMIN_UPDATES_TAB_VERSION } from "../../lib/operations-versions";
import { RECENT_ADMIN_UPDATES } from "../../lib/admin-updates";
import ShipmentDetailsModal from "../../components/ShipmentDetailsModal";
import { adminAccountTypeLabel, adminPackageTypeLabel, adminShipmentStatusLabel } from "../../lib/admin-ui-labels";
import { fetchShipmentActivityLogs, shipmentActivityChangeLines as auditChangeLines } from "../../lib/shipment-activity";

/**
 * DASHBOARD OPERATIVO - VERSIÓN VISUAL PURA
 * Estilo: Warehouse Management System
 * Ajustes: Sin buscador, iconos específicos (Equipo/Maletín), estilo fiel a referencia.
 */

const NUEVO_CLIENTE_INITIAL = {
  nombre: "",
  email: "",
  telefono: "",
  puerto: "",
  tipoCuenta: "Personal",
  prepaidAllowanceCubicFeet: "",
  prepaidRatePerCubicFoot: "18",
};

const STAFF_PERMISSION_OPTIONS = [
  { key: "shipment_workflow", label: "Workflow App / Shipment workflow" },
  { key: "workflow_receiving", label: "Android workflow — Receiving" },
  { key: "workflow_check_in", label: "Android workflow — Check In" },
  { key: "workflow_container_unloading", label: "Operations — Live Container Unloading" },
  { key: "workflow_client_pickup", label: "Android workflow — Client Pickup" },
  { key: "admin_customer_lookup", label: "Android operations — Customer Lookup" },
  { key: "customer_notes_read", label: "Android operations — Read private customer notes" },
  { key: "admin_send_to_ferry", label: "Android operations — Send to Ferry" },
  { key: "admin_update_ferry_booking", label: "Android operations — Update ferry booking" },
  { key: "shipment_add_operational_fee", label: "Android shipment — Add approved operational fee" },
  { key: "shipment_edit_billing", label: "Protected — Edit billing information (admin only)" },
  { key: "shipment_reassign_customer", label: "Protected — Reassign shipment customer (admin only)" },
  { key: "shipment_delete_or_archive", label: "Protected — Delete or archive shipment (admin only)" },
  { key: "client360", label: "Client 360" },
  { key: "crm", label: "CRM — Customer search, notes & follow-ups" },
  { key: "invoices", label: "View and send invoices" },
  { key: "invoice_edit", label: "Edit invoice add-ons" },
  { key: "ferry_manifests", label: "Ferry manifests" },
] as const;

type StaffPermissions = Record<(typeof STAFF_PERMISSION_OPTIONS)[number]["key"], boolean>;
const DEFAULT_STAFF_PERMISSIONS: StaffPermissions = {
  shipment_workflow: true,
  workflow_receiving: true,
  workflow_check_in: true,
  workflow_container_unloading: true,
  workflow_client_pickup: true,
  admin_customer_lookup: true,
  customer_notes_read: false,
  admin_send_to_ferry: true,
  admin_update_ferry_booking: false,
  shipment_add_operational_fee: true,
  shipment_edit_billing: false,
  shipment_reassign_customer: false,
  shipment_delete_or_archive: false,
  client360: true,
  crm: true,
  invoices: true,
  invoice_edit: false,
  ferry_manifests: false,
};

const ADMIN_INVOICE_ADJUSTMENT_OPTIONS = ["Discount", "Customer credit"] as const;
const MANUAL_INVOICE_CHARGE_OPTIONS = INVOICE_ADDITIONAL_CHARGE_OPTIONS;
const PREPAID_CUSTOMER_ACCOUNT_TYPE = "Developer / Builder — Prepaid";
const PORTAL_EVENT_LABELS: Record<string, string> = {
  account_created: "Customer account created",
  portal_access_provisioned: "Portal access provisioned",
  login_attempt: "Portal login attempt",
  password_reset_requested: "Password reset requested",
};
const portalEventLabel = (eventType: string) => PORTAL_EVENT_LABELS[eventType] || eventType.replaceAll("_", " ");

const auditActionLabel = (action: unknown) => {
  const value = String(action || "Activity");
  const labels: Record<string, string> = {
    workflow_status_change: "Workflow Status Change",
    bulk_workflow_status_change: "Bulk Workflow Status Change",
    pickup_signature_saved: "Pickup Signature Saved",
    receiving_package_created: "Receiving Package Created",
    receiving_package_updated: "Receiving Package Updated",
    package_problem_noted: "Package Problem Noted",
    package_internal_note_added: "Package Note Added",
    package_issue_photo_uploaded: "Package Issue Photo Uploaded",
    mobile_support_report: "Mobile Support Report",
    send_invoice: "Invoice Sent",
    invoice_discount_applied: "Invoice Discount Applied",
    invoice_discount_removed: "Invoice Discount Removed",
    invoice_catalog_item_added: "Invoice Item Added",
    invoice_sales_tax_toggled: "Invoice Handling Fee Updated",
    manual_invoice_created: "Manual Invoice Created",
    package_scanned: "Package Scanned",
  };
  return labels[value] || value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
};

const isVisibleStaffActionLog = (log: any) => {
  // Keep the Staff Activity tab complete by category. Shipment-detail history
  // still filters scan-only noise through isMeaningfulShipmentActivity.
  if (String(log?.action || "").toLowerCase() === "package_scanned") {
    const source = String(log?.details?.source || "").toLowerCase();
    return source === "scanner_workflow_app" || source === "scanner_app";
  }
  return true;
};

type StaffActivityCategory = "ALL" | "SCANNER" | "ADMIN" | "SYSTEM";

const staffActivityCategory = (log: any): StaffActivityCategory => {
  const source = String(log?.details?.source || "").toLowerCase();
  const action = String(log?.action || "").toLowerCase();
  if (source === "scanner_workflow_app" || source === "scanner_app" || action.includes("workflow") || action === "package_scanned") return "SCANNER";
  if (source === "database_trigger" || source === "system" || action.startsWith("system_") || action === "heartbeat") return "SYSTEM";
  return "ADMIN";
};

const groupedStaffActivityLogs = (logs: any[]) => {
  const grouped: any[] = [];
  const cascadeGroups = new Map<string, any>();
  for (const log of logs) {
    const source = String(log?.details?.source || "").toLowerCase();
    const operation = String(log?.details?.operation || "").toUpperCase();
    const action = String(log?.action || "").toLowerCase();
    if (source === "database_trigger" && operation === "DELETE" && action === "delete") {
      const timestamp = new Date(log.created_at).getTime();
      const bucket = Number.isFinite(timestamp) ? Math.floor(timestamp / 3000) : log.created_at;
      const key = `${log.actor_id || log.actor_name || "unknown"}|${bucket}`;
      const existing = cascadeGroups.get(key);
      if (existing) {
        existing.groupedCount += 1;
        existing.groupedEntityTypes.add(log.entity_type || "record");
        continue;
      }
      const groupedLog = { ...log, groupedCount: 1, groupedEntityTypes: new Set([log.entity_type || "record"]) };
      cascadeGroups.set(key, groupedLog);
      grouped.push(groupedLog);
      continue;
    }
    grouped.push(log);
  }
  return grouped;
};

const shipmentStage = (status: string | null | undefined) => {
  const value = (status || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (value.includes("entregado") || value.includes("recogido") || value.includes("picked")) return "PICKED_UP";
  if (value.includes("descargado") || value.includes("unloaded")) return "UNLOADED";
  if (value.includes("transito") || value.includes("transit")) return "IN_TRANSIT";
  if (value.includes("check in") || value.includes("checkin") || value.includes("registro") || value.includes("registered")) return "REGISTERED";
  return "RECEIVED";
};

const WEB_ADMIN_VERSION = "1.0.6";
const WEB_TAB_VERSIONS: Record<string, string> = {
  pedidos: SHIPMENTS_TAB_VERSION,
  activityLogs: WEB_ADMIN_VERSION,
  finanzas: "1.0.4",
  expenses: "1.0.4",
  ferry: FERRY_MANIFEST_TAB_VERSION,
  dispatches: "1.0.7",
  facturas: INVOICES_TAB_VERSION,
  track: "1.0.3",
	  client360: CLIENT360_TAB_VERSION,
	  crm: CRM_TAB_VERSION,
	  incidencias: "1.0.3",
	  clientes: "1.0.4",
	  prepaid: "1.0.4",
  reports: "1.2.7",
  labels: CARIBEX_LABEL_TAB_VERSION,
  containers: CONTAINERS_TAB_VERSION,
  personal: "1.0.4",
  updates: ADMIN_UPDATES_TAB_VERSION,
  scannerDevices: "1.0.2",
  leads: "1.0.3",
  portal: "1.0.3",
};
const WEB_TAB_LABELS: Record<string, string> = {
  pedidos: "Shipments",
  finanzas: "Payments",
  expenses: "Expenses",
  ferry: "Ferry",
  dispatches: "Dispatches",
  facturas: "Invoices",
  track: "Track Package",
  client360: "Client 360",
  incidencias: "Issues",
  clientes: "Customers",
  prepaid: "Prepaid",
  reports: "Reports",
  labels: "Labels",
  containers: "Containers",
  personal: "Staff",
  activityLogs: "Activity Logs",
  updates: "Updates",
  scannerDevices: "Scanner Devices",
  leads: "Leads",
  portal: "Portal Alerts",
  invoiceSettings: "Invoice Settings",
};

const webTabVersion = (tab: string) => WEB_TAB_VERSIONS[tab] || WEB_ADMIN_VERSION;
const webTabLabel = (tab: string) => WEB_TAB_LABELS[tab] || "Admin";
const trackPackageStage = (shipment: { estado?: string | null; insideBox?: boolean }) =>
  shipment.insideBox && shipmentStage(shipment.estado) !== "PICKED_UP" ? "INSIDE_BOX" : shipmentStage(shipment.estado);

const SHIPMENT_STAGE_OPTIONS = [
  ["ALL", "All stages"],
  ["RECEIVED", "Received"],
  ["REGISTERED", "Registered / Check In"],
  ["INSIDE_BOX", "Inside a box"],
  ["IN_TRANSIT", "In transit"],
  ["UNLOADED", "Unloaded / Ready for pickup"],
  ["PICKED_UP", "Picked up"],
] as const;

const TRACK_STAGE_STYLES: Record<string, { color: string; background: string; border: string }> = {
  RECEIVED: { color: '#475569', background: '#f1f5f9', border: '#cbd5e1' },
  REGISTERED: { color: '#15803d', background: '#f0fdf4', border: '#86efac' },
  INSIDE_BOX: { color: '#7c3aed', background: '#f5f3ff', border: '#c4b5fd' },
  IN_TRANSIT: { color: '#0f766e', background: '#f0fdfa', border: '#5eead4' },
  UNLOADED: { color: '#15803d', background: '#f0fdf4', border: '#86efac' },
  PICKED_UP: { color: '#7e22ce', background: '#faf5ff', border: '#d8b4fe' },
};

const App = () => {
  const router = useRouter();
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    let active = true;
    void (async () => {
      const { data: authData, error: authError } = await supabase.auth.getUser();
      if (authError || !authData.user) return;
      const { data: admin, error } = await supabase.from("administradores").select("id").eq("id", authData.user.id).maybeSingle();
      if (active && !error) setIsAdmin(Boolean(admin));
    })();
    return () => { active = false; };
  }, []);
  const [activeTab, setActiveTab] = useState<
    'personal' | 'clientes' | 'prepaid' | 'client360' | 'crm' | 'pedidos' | 'track' | 'incidencias' | 'facturas' | 'finanzas' | 'expenses' | 'leads' | 'portal' | 'ferry' | 'dispatches' | 'containers' | 'labels' | 'reports' | 'activityLogs' | 'updates' | 'scannerDevices' | 'invoiceSettings'
  >('pedidos');
  const [reportsSubTab, setReportsSubTab] = useState<"mobile" | "exceptions">("mobile");
  const [incidenciaFiltro, setIncidenciaFiltro] = useState('');
  const [expandedNavGroups, setExpandedNavGroups] = useState<Record<string, boolean>>({
    operations: true,
    customers: true,
    billing: true,
    administration: true,
  });
  const toggleNavGroup = (group: string) => setExpandedNavGroups((current) => ({ ...current, [group]: !current[group] }));

  const [personal, setPersonal] = useState<{ id: string; nombre: string; rol: string; permissions?: Partial<StaffPermissions> | null }[]>([]);
  type Cliente = {
    id: string;
    nombre: string;
    numero_cliente: number;
    email: string | null;
    telefono: string | null;
    puerto: string | null;
    tipo_cuenta: string | null;
    prepaid_allowance_cubic_feet?: number | null;
    prepaid_used_cubic_feet?: number | null;
    prepaid_rate_per_cubic_foot?: number | null;
    creado_en: string | null;
    auth_user_id?: string | null;
  };
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [clientesLoaded, setClientesLoaded] = useState(false);
  const [customerLoadError, setCustomerLoadError] = useState<string | null>(null);
  const prepaidCustomers = useMemo(
    () => clientes.filter((customer) => customer.tipo_cuenta === PREPAID_CUSTOMER_ACCOUNT_TYPE),
    [clientes],
  );
  const customersForActiveTab = activeTab === "prepaid" ? prepaidCustomers : clientes;
  type Pedido = {
    id: string;
    tracking: string;
    clienteNumero: number | null;
    clienteNombre: string | null;
    clienteEmail?: string | null;
    clienteTelefono?: string | null;
    estado: string | null;
    invoice_status?: string | null;
    carrier?: string | null;
    tipo_paquete?: string | null;
    remitente?: string | null;
    destinatario?: string | null;
    contenido?: string | null;
    notas?: string | null;
    notas_imagenes?: string | string[] | null;
    numero_cliente_id?: string | null;
    // Campos de auditoría y tiempos
    registro?: string | null;
    descargado?: string | null;
    entregado_por?: string | null;
    hora_fecha?: string | null;
    fecha_transito?: string | null;
    fecha_descargado?: string | null;
    hora_descargado?: string | null;
    fecha_entregado?: string | null;
    hora_entregado?: string | null;
    invoice_number?: string | null;
    // Campos de Check In / dimensiones y problemas
    alto?: number | null;
    ancho?: number | null;
    largo?: number | null;
    peso?: number | null;
    problema?: boolean | null;
    problema_notas?: string | null;
    cubic_feet?: number | null;
    prepaid_review_required?: boolean | null;
    prepaid_review_status?: string | null;
    issue_status?: 'OPEN' | 'RESOLVED' | null;
    cargos_adicionales?: string | null;
    consolidacion?: boolean | null;
    insideBox?: boolean;
    containerLabels?: string[];
  };
  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [pedidosLoaded, setPedidosLoaded] = useState(false);
  const [pedidosLoadError, setPedidosLoadError] = useState<string | null>(null);
  type Factura = {
    id: string;
    tracking: string;
    invoice_number: string | null;
    numero_cliente_id: string | null;
    clienteNumero: number | null;
    clienteNombre: string | null;
    clienteEmail: string | null;
    carrier: string | null;
    tipo_paquete: string | null;
    contenido: string | null;
    puerto: string | null;
    creado_en: string | null;
    subtotal: number | null;
    tax: number | null;
    total: number | null;
    approval_status: string | null;
    invoice_status: string | null;
    notas: string | null;
    problema?: boolean | null;
    problema_notas?: string | null;
    issue_status?: string | null;
    payment_method: string | null;
    payment_notes: string | null;
    payment_reference: string | null;
    payment_date: string | null;
    invoice_sent_at?: string | null;
    late_fee_applied?: boolean;
    customer_invoice_note: string | null;
    cubic_feet?: number | null;
    prepaid_review_required?: boolean | null;
    prepaid_review_status?: string | null;
    containerIds: string[];
    containerLabels: string[];
    displaySummary?: InvoiceDisplaySummary;
  };

  const [facturas, setFacturas] = useState<Factura[]>([]);
  const [facturasLoaded, setFacturasLoaded] = useState(false);
  const [facturasLoadError, setFacturasLoadError] = useState<string | null>(null);
  const facturasCount = facturas.length;
  type Lead = { id: string; nombre: string; email: string; telefono: string | null; mensaje: string; service_type: string | null; source: string | null; status: 'NEW' | 'CONTACTED' | 'CLOSED' | 'SPAM'; admin_notes: string | null; created_at: string };
  const [leads, setLeads] = useState<Lead[]>([]);
  const [leadStageFilter, setLeadStageFilter] = useState<'ALL' | Lead['status']>('ALL');
  type PortalEvent = { id: string; customer_name: string | null; account_number: number | null; email: string; event_type: string; success: boolean; reason: string | null; created_at: string };
  const [portalEvents, setPortalEvents] = useState<PortalEvent[]>([]);
  const latestPortalLogins = useMemo(() => Object.fromEntries(portalEvents.filter((event) => event.success).reduce((entries: Array<[string, string]>, event) => {
    const email = event.email.trim().toLowerCase();
    if (email && !entries.some(([key]) => key === email)) entries.push([email, event.created_at]);
    return entries;
  }, [])), [portalEvents]);
  type PortalAnnouncement = { id: string; title_en: string; body_en: string; title_es: string; body_es: string; is_active: boolean; version: number; updated_at: string; };
  const [portalAnnouncement, setPortalAnnouncement] = useState<PortalAnnouncement | null>(null);
  const [portalAnnouncementForm, setPortalAnnouncementForm] = useState({ title_en: '', body_en: '', title_es: '', body_es: '', is_active: true });
  const [portalAnnouncementSaving, setPortalAnnouncementSaving] = useState(false);
  const cargarPortalEvents = useCallback(async () => {
    const [{ data }, { data: announcement }] = await Promise.all([
      supabase.from("customer_portal_login_events").select("id, customer_name, account_number, email, event_type, success, reason, created_at").order("created_at", { ascending: false }).limit(100),
      supabase.from("portal_announcements").select("id, title_en, body_en, title_es, body_es, is_active, version, updated_at").eq("id", "customer-portal").maybeSingle(),
    ]);
    if (data) setPortalEvents(data as PortalEvent[]);
    if (announcement) {
      const record = announcement as PortalAnnouncement;
      setPortalAnnouncement(record);
      setPortalAnnouncementForm({ title_en: record.title_en, body_en: record.body_en, title_es: record.title_es, body_es: record.body_es, is_active: record.is_active });
    }
  }, []);
  const guardarPortalAnnouncement = async (activeOverride?: boolean) => {
    const form = { ...portalAnnouncementForm, is_active: activeOverride ?? portalAnnouncementForm.is_active };
    if (!form.title_en.trim() || !form.body_en.trim() || !form.title_es.trim() || !form.body_es.trim()) {
      setAdminNotice('Enter an English and Spanish title and message before saving.');
      return;
    }
    setPortalAnnouncementSaving(true);
    const { data: sessionData } = await supabase.auth.getSession();
    const { data, error } = await supabase.from('portal_announcements').upsert({ id: 'customer-portal', ...form, version: (portalAnnouncement?.version || 0) + 1, updated_at: new Date().toISOString(), updated_by: sessionData.session?.user.id || null }).select('id, title_en, body_en, title_es, body_es, is_active, version, updated_at').single();
    setPortalAnnouncementSaving(false);
    if (error) { setAdminNotice(`Unable to save portal announcement: ${error.message}`); return; }
    const record = data as PortalAnnouncement;
    setPortalAnnouncement(record);
    setPortalAnnouncementForm({ title_en: record.title_en, body_en: record.body_en, title_es: record.title_es, body_es: record.body_es, is_active: record.is_active });
    setAdminNotice(record.is_active ? 'Customer Portal announcement published.' : 'Customer Portal announcement removed from customer view.');
  };
  type StaffActionLog = { id: string; actor_name: string | null; actor_email: string | null; actor_role: string; action: string; entity_type: string; entity_id: string | null; tracking: string | null; customer_name: string | null; customer_account_number: number | null; success: boolean; error_message: string | null; details: Record<string, unknown> | null; created_at: string };
  const [staffActionLogs, setStaffActionLogs] = useState<StaffActionLog[]>([]);
  const [staffLogSearch, setStaffLogSearch] = useState('');
  const [staffLogAction, setStaffLogAction] = useState('ALL');
  const [staffLogCategory, setStaffLogCategory] = useState<StaffActivityCategory>('ALL');
  const [staffLogsLoading, setStaffLogsLoading] = useState(false);
  const cargarStaffActionLogs = useCallback(async (filters?: { action?: string }) => {
    setStaffLogsLoading(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) return;
      const params = new URLSearchParams({ limit: '300' });
      if (staffLogSearch.trim()) params.set('search', staffLogSearch.trim());
      const actionFilter = filters?.action ?? staffLogAction;
      if (actionFilter !== 'ALL') params.set('action', actionFilter);
      const response = await fetch(`/api/admin/staff-action-logs?${params.toString()}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error('Unable to load staff activity logs');
      const payload = await response.json();
      setStaffActionLogs((payload.logs || []) as StaffActionLog[]);
    } catch (error) {
      setAdminNotice(error instanceof Error ? error.message : 'Unable to load staff activity logs');
    } finally {
      setStaffLogsLoading(false);
    }
  }, [staffLogAction, staffLogSearch]);
  const visibleStaffActionLogs = useMemo(() => groupedStaffActivityLogs(
    staffActionLogs
      .filter(isVisibleStaffActionLog)
      .filter((log) => staffLogCategory === 'ALL' || staffActivityCategory(log) === staffLogCategory),
  ), [staffActionLogs, staffLogCategory]);
  const [adminNotice, setAdminNotice] = useState<string | null>(null);
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false);
  const [newAdminPassword, setNewAdminPassword] = useState("");
  const [confirmAdminPassword, setConfirmAdminPassword] = useState("");
  const [showNewAdminPassword, setShowNewAdminPassword] = useState(false);
  const [showConfirmAdminPassword, setShowConfirmAdminPassword] = useState(false);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const cargarLeads = useCallback(async () => {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) return;
      const response = await fetch('/api/admin/leads', { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error('Unable to load customer leads');
      const payload = await response.json();
      const newer = (payload.leads || []).map((lead: any): Lead => ({
        id: lead.id,
        nombre: lead.nombre,
        email: lead.email,
        telefono: null,
        mensaje: lead.mensaje,
        service_type: lead.asunto || 'Landing page lead',
        source: lead.fuente || null,
        status: lead.estado === 'contactado' ? 'CONTACTED' : lead.estado === 'cerrado' ? 'CLOSED' : lead.estado === 'spam' ? 'SPAM' : 'NEW',
        admin_notes: null,
        created_at: lead.creado_en,
      }));
      const seen = new Set<string>();
      setLeads(newer.filter((lead: Lead) => { const key = `${lead.email}|${lead.mensaje}`; if (seen.has(key)) return false; seen.add(key); return true; }));
    } catch (error) {
      setAdminNotice(error instanceof Error ? error.message : 'Unable to load customer leads');
    }
  }, []);

  const cargarInvoicePricingSettings = useCallback(async () => {
    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData.session?.access_token;
    if (!token) return;
    const response = await fetch("/api/admin/invoice-pricing-settings", { headers: { Authorization: `Bearer ${token}` } });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Unable to load invoice pricing settings");
    if (payload.settings) {
      setInvoicePricingSettings(payload.settings as InvoicePricingSettings);
      invoicePricingSettingsLoadedRef.current = true;
    }
  }, []);

  const saveInvoicePricingSettings = async () => {
    setInvoicePricingSettingsSaving(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const response = await fetch("/api/admin/invoice-pricing-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${sessionData.session?.access_token || ""}` },
        body: JSON.stringify(invoicePricingSettings),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Unable to save invoice pricing settings");
      if (payload.settings) {
        setInvoicePricingSettings(payload.settings as InvoicePricingSettings);
        invoicePricingSettingsLoadedRef.current = true;
      }
      setAdminNotice("Invoice pricing settings saved. They apply to future and recalculated invoices.");
    } catch (error) {
      setAdminNotice(error instanceof Error ? error.message : "Unable to save invoice pricing settings");
    } finally {
      setInvoicePricingSettingsSaving(false);
    }
  };

  type InvoiceTab = 'sinAprobar' | 'aprobadas' | 'todas' | 'problemas' | 'enviadas' | 'pagadas';
  const [activeInvoiceTab, setActiveInvoiceTab] = useState<InvoiceTab>('sinAprobar');

  // Modal de confirmación para marcar factura como pagada
  const [pendingPayInvoice, setPendingPayInvoice] = useState<Factura | null>(null);
  const [paymentMethod, setPaymentMethod] = useState("");
  const [paymentNotes, setPaymentNotes] = useState("");
  const [paymentReference, setPaymentReference] = useState("");
  const [paymentDate, setPaymentDate] = useState("");
  const [customerInvoiceNote, setCustomerInvoiceNote] = useState("");
  const [editingInvoiceAddOns, setEditingInvoiceAddOns] = useState<Factura | null>(null);
  const [invoiceAddOnType, setInvoiceAddOnType] = useState("");
  const [invoiceAddOnAmount, setInvoiceAddOnAmount] = useState("");
  const [invoiceDiscountCode, setInvoiceDiscountCode] = useState<keyof typeof INVOICE_DISCOUNTS | "">("");
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [invoiceContainerFilter, setInvoiceContainerFilter] = useState("ALL");
  const [isManualInvoiceOpen, setIsManualInvoiceOpen] = useState(false);
  const [manualInvoiceSaving, setManualInvoiceSaving] = useState(false);
  const [manualInvoiceError, setManualInvoiceError] = useState<string | null>(null);
  const [manualInvoiceForm, setManualInvoiceForm] = useState({
    customerId: "",
    tracking: "",
    type: "PACKAGE" as "PACKAGE" | "BOX",
    description: "",
    height: "",
    width: "",
    length: "",
    weight: "",
    charges: {} as Record<string, string>,
    taxEnabled: true,
  });
  const [manualInvoiceCatalogItem, setManualInvoiceCatalogItem] = useState("");
  const [manualInvoiceCatalogQuantity, setManualInvoiceCatalogQuantity] = useState("1");
  const [manualInvoiceCatalogLines, setManualInvoiceCatalogLines] = useState<{ itemId: string; quantity: number }[]>([]);
  const [manualInvoiceCustomDescription, setManualInvoiceCustomDescription] = useState("");
  const [manualInvoiceCustomQuantity, setManualInvoiceCustomQuantity] = useState("1");
  const [manualInvoiceCustomPrice, setManualInvoiceCustomPrice] = useState("");
  type InvoicePricingSettings = { handling_fee_percent: number; business_cubic_foot_rate: number; prepaid_cubic_foot_rate: number; fragile_cubic_foot_rate: number; consolidation_fee: number; updated_at?: string | null };
  const [invoicePricingSettings, setInvoicePricingSettings] = useState<InvoicePricingSettings>({ handling_fee_percent: 15, business_cubic_foot_rate: 18, prepaid_cubic_foot_rate: 18, fragile_cubic_foot_rate: 25, consolidation_fee: 2.5 });
  const invoicePricingSettingsLoadedRef = useRef(false);
  const configuredCatalogItems = useMemo(
    () => getConfiguredBillableInvoiceItems(invoicePricingSettings.consolidation_fee),
    [invoicePricingSettings.consolidation_fee],
  );
  const [invoicePricingSettingsSaving, setInvoicePricingSettingsSaving] = useState(false);
  const [manualInvoiceCustomLines, setManualInvoiceCustomLines] = useState<{ description: string; quantity: number; unitPrice: number }[]>([]);

  const facturasFiltradas = useMemo(() => {
    const normalizeSearch = (value: unknown) =>
      String(value ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
    return facturas.filter((f) => {
      const approval = (f.approval_status || '').toUpperCase();
      const invoice = (f.invoice_status || '').toUpperCase();
      const searchTerm = normalizeSearch(invoiceSearch);
      const matchesSearch =
        !searchTerm ||
        [f.invoice_number, f.clienteNombre, f.clienteNumero, f.clienteEmail, f.tracking].some((value) => normalizeSearch(value).includes(searchTerm));
      const matchesContainer = invoiceContainerFilter === "ALL" || f.containerIds.includes(invoiceContainerFilter);

      if (activeInvoiceTab === 'sinAprobar') {
        return (!approval || approval === 'PENDING') && matchesSearch && matchesContainer;
      }
      if (activeInvoiceTab === 'aprobadas') {
        return approval === 'APPROVED' && matchesSearch && matchesContainer;
      }
      if (activeInvoiceTab === 'enviadas') {
        return invoice === 'SENT' && matchesSearch && matchesContainer;
      }
      if (activeInvoiceTab === 'pagadas') {
        return invoice === 'PAID' && matchesSearch && matchesContainer;
      }
      if (activeInvoiceTab === 'problemas') {
        return (approval === 'REJECTED' || invoice === 'OVERDUE' || Boolean(f.problema) || String(f.issue_status || '').toUpperCase() === 'OPEN' || Boolean(f.problema_notas?.trim())) && matchesSearch && matchesContainer;
      }
      return matchesSearch && matchesContainer;
    });
  }, [facturas, activeInvoiceTab, invoiceSearch, invoiceContainerFilter]);
  const invoiceContainerOptions = useMemo(() => {
    const options = new Map<string, string>();
    facturas.forEach((factura) => factura.containerIds.forEach((id, index) => options.set(id, factura.containerLabels[index] || id)));
    return Array.from(options.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [facturas]);
  const [financeDateFrom, setFinanceDateFrom] = useState("");
  const [financeDateTo, setFinanceDateTo] = useState("");
  const [financeCustomer, setFinanceCustomer] = useState("");
  const [financePort, setFinancePort] = useState("ALL");
  const [financeContainer, setFinanceContainer] = useState("ALL");
  const [financeStatusFilter, setFinanceStatusFilter] = useState<"ALL" | "PAID" | "OUTSTANDING">("ALL");
  const financeRows = useMemo(() => facturas.filter((invoice) => {
    const paymentDate = invoice.payment_date ? invoice.payment_date.slice(0, 10) : "";
    const search = financeCustomer.trim().toLowerCase();
    const customerMatches = !search || [invoice.clienteNombre, invoice.clienteEmail, invoice.clienteNumero, invoice.tracking].some((value) => String(value ?? "").toLowerCase().includes(search));
    const hasPaymentDateInRange = (!financeDateFrom && !financeDateTo) || Boolean(paymentDate && (!financeDateFrom || paymentDate >= financeDateFrom) && (!financeDateTo || paymentDate <= financeDateTo));
    return customerMatches && (financePort === "ALL" || (invoice.puerto || "Unknown") === financePort) && (financeContainer === "ALL" || invoice.containerIds.includes(financeContainer)) && hasPaymentDateInRange;
  }), [facturas, financeCustomer, financePort, financeContainer, financeDateFrom, financeDateTo]);
  const financeTotals = useMemo(() => ({
    invoiced: financeRows.reduce((sum, invoice) => sum + invoiceDisplayAmounts(invoice).total, 0),
    paid: financeRows.reduce((sum, invoice) => sum + (invoice.displaySummary?.paid ?? 0), 0),
    outstanding: financeRows.reduce((sum, invoice) => sum + (invoice.displaySummary?.balance ?? invoiceDisplayAmounts(invoice).total), 0),
  }), [financeRows]);
  const financeDisplayedRows = useMemo(
    () => financeRows.filter((invoice) => financeStatusFilter === "ALL" || (financeStatusFilter === "PAID" ? invoice.invoice_status === "PAID" : invoice.invoice_status !== "PAID")),
    [financeRows, financeStatusFilter],
  );
  const financePorts = useMemo(() => Array.from(new Set(facturas.map((invoice) => invoice.puerto || "Unknown"))).sort(), [facturas]);
  const [paymentBalances, setPaymentBalances] = useState<Record<string, PaymentBalance>>({});
  const [paymentsReady, setPaymentsReady] = useState(false);
  const [paymentsLoading, setPaymentsLoading] = useState(false);
  const [paymentsError, setPaymentsError] = useState<string | null>(null);
  const [paymentReload, setPaymentReload] = useState(0);
  const [paymentDialogInvoice, setPaymentDialogInvoice] = useState<Factura | null>(null);
  const [paymentDialogMode, setPaymentDialogMode] = useState<"record" | "history">("record");
  const paymentRows = useMemo(() => financeRows.map((invoice) => ({ ...invoice, ...invoiceDisplayAmounts(invoice), contenido: invoice.contenido || pedidos.find((shipment) => shipment.id === invoice.id)?.contenido || null })), [financeRows, pedidos]);
  const paymentTotals = useMemo(() => ({
    invoiced: roundMoney(financeRows.reduce((sum, invoice) => sum + invoiceDisplayAmounts(invoice).total, 0)),
    paid: roundMoney(financeRows.reduce((sum, invoice) => sum + (paymentBalances[invoice.id]?.paid ?? 0), 0)),
    outstanding: roundMoney(financeRows.reduce((sum, invoice) => sum + (paymentBalances[invoice.id]?.balance ?? 0), 0)),
  }), [financeRows, paymentBalances]);

  useEffect(() => {
    if (activeTab !== "finanzas" && activeTab !== "client360" && activeTab !== "crm") return;
    const controller = new AbortController();
    setPaymentsReady(false);
    setPaymentsError(null);
    if (facturas.length === 0) { setPaymentBalances({}); setPaymentsLoading(false); setPaymentsReady(true); return () => controller.abort(); }
    setPaymentsLoading(true);
    const load = async () => {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("Your Admin session has expired. Please sign in again.");
      const next: Record<string, PaymentBalance> = {};
      for (let offset = 0; offset < facturas.length; offset += 200) {
        const ids = facturas.slice(offset, offset + 200).map((invoice) => invoice.id);
        const response = await fetch(`/api/admin/payments?invoice_ids=${encodeURIComponent(ids.join(","))}`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: "no-store" });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || "Could not load payment balances.");
        Object.entries(payload.summaries || {}).forEach(([id, raw]) => { const summary = raw as PaymentSummary; next[id] = { paid: Number(summary.paid), balance: Number(summary.balance) }; });
      }
      if (facturas.some((invoice) => !next[invoice.id] || !Number.isFinite(next[invoice.id].paid) || !Number.isFinite(next[invoice.id].balance))) throw new Error("Some invoice balances could not be verified.");
      if (!controller.signal.aborted) { setPaymentBalances(next); setPaymentsReady(true); }
    };
    void load().catch((failure) => { if (!controller.signal.aborted) setPaymentsError(failure instanceof Error ? failure.message : "Could not load payment balances."); }).finally(() => { if (!controller.signal.aborted) setPaymentsLoading(false); });
    return () => controller.abort();
  }, [activeTab, facturas, paymentReload]);

  const [pedidoFiltro, setPedidoFiltro] = useState("");
  const [pedidoEtapa, setPedidoEtapa] = useState("ALL");
  const [trackCustomerQuery, setTrackCustomerQuery] = useState("");
  const [trackTrackingQuery, setTrackTrackingQuery] = useState("");
  const trackResults = useMemo(() => {
    const customerTerm = trackCustomerQuery.trim().toLowerCase();
    const trackingTerm = trackTrackingQuery.trim().toLowerCase();
    if (!customerTerm && !trackingTerm) return [];
    return pedidos.filter((shipment) => {
      const customerMatches = !customerTerm || [shipment.clienteNombre, shipment.clienteNumero, (shipment as any).clienteEmail, (shipment as any).clienteTelefono].some((value) => String(value ?? "").toLowerCase().includes(customerTerm));
      const trackingMatches = !trackingTerm || String(shipment.tracking || "").toLowerCase().includes(trackingTerm);
      return customerMatches && trackingMatches;
    });
  }, [pedidos, trackCustomerQuery, trackTrackingQuery]);
  const trackStageGroups = useMemo(() => {
    const groups: Record<string, Pedido[]> = Object.fromEntries(SHIPMENT_STAGE_OPTIONS.filter(([value]) => value !== "ALL").map(([value]) => [value, [] as Pedido[]]));
    trackResults.forEach((shipment) => {
      const stage = trackPackageStage(shipment);
      (groups[stage] ||= []).push(shipment);
    });
    return groups;
  }, [trackResults]);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isClienteModalOpen, setIsClienteModalOpen] = useState(false);

  const [nuevoPersonal, setNuevoPersonal] = useState({
    email: "",
    nombre: "",
    password: "",
    permissions: { ...DEFAULT_STAFF_PERMISSIONS },
  });
  const [editingStaff, setEditingStaff] = useState<{ id: string; nombre: string; permissions?: Partial<StaffPermissions> | null } | null>(null);
  const [editingStaffPermissions, setEditingStaffPermissions] = useState<StaffPermissions>({ ...DEFAULT_STAFF_PERMISSIONS });
  const [staffPermissionSaving, setStaffPermissionSaving] = useState(false);
  type ScannerSession = { user_id: string; operator: string; role: string; device_label: string; device_platform: string; app_version: string; created_at: string; last_seen_at: string | null; state: "active" | "idle" | "stale" | "revoked" | "unknown"; revoked_at: string | null };
  const [scannerSessions, setScannerSessions] = useState<ScannerSession[]>([]);
  const [scannerSessionsLoading, setScannerSessionsLoading] = useState(false);
  const scannerSessionsRefreshInFlightRef = useRef(false);
  type OperationsOverview = { generated_at: string; workflow: { received: number; check_in: number; in_transit: number; unloaded: number; picked_up: number }; exceptions: number; containers: number; ferry_manifests: number; ferry_dispatch_entries: number };
  const [operationsOverview, setOperationsOverview] = useState<OperationsOverview | null>(null);
  const [operationsOverviewLoading, setOperationsOverviewLoading] = useState(false);
  const [operationsOverviewError, setOperationsOverviewError] = useState<string | null>(null);
  const operationsOverviewRequestRef = useRef(0);
  const operationsOverviewInFlightRef = useRef(false);
  const operationsOverviewRefreshQueuedRef = useRef(false);

  const [nuevoCliente, setNuevoCliente] = useState({ ...NUEVO_CLIENTE_INITIAL });
  const [clienteEditandoId, setClienteEditandoId] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [clienteSaving, setClienteSaving] = useState(false);
  const [clienteModalError, setClienteModalError] = useState<string | null>(null);
  const [prepaidCustomerId, setPrepaidCustomerId] = useState("");
  const [prepaidAllowanceToAdd, setPrepaidAllowanceToAdd] = useState("");
  const [prepaidAllowanceSaving, setPrepaidAllowanceSaving] = useState(false);

  // Detalle de pedido (paquetes_registro + paquetes_checkin + numero_cliente)
  const [isPedidoDetalleOpen, setIsPedidoDetalleOpen] = useState(false);
  const [pedidoDetalle, setPedidoDetalle] = useState<any | null>(null);
  const [pedidoDetalleLoading, setPedidoDetalleLoading] = useState(false);
  const [pedidoDetalleError, setPedidoDetalleError] = useState<string | null>(null);
  const [customerSummary, setCustomerSummary] = useState<Cliente | null>(null);
  const [shipmentLabel, setShipmentLabel] = useState<CaribexLabelData | null>(null);
  const [adminPreviewPhoto, setAdminPreviewPhoto] = useState<string | null>(null);
  const [adminPreviewSignature, setAdminPreviewSignature] = useState<{ id: string; paths: string[]; tracking: string } | null>(null);
  const [trackInvoiceSummary, setTrackInvoiceSummary] = useState<InvoiceViewData | null>(null);
  const [actualInvoicePreview, setActualInvoicePreview] = useState<InvoicePreviewProps | null>(null);
  const [actualInvoicePreviewLoading, setActualInvoicePreviewLoading] = useState(false);
  const [batchNewBoxLabels, setBatchNewBoxLabels] = useState<BatchBoxLabel[] | null>(null);
  const [newBoxLabelCount, setNewBoxLabelCount] = useState(1);
  const [manualLabelAccountNumber, setManualLabelAccountNumber] = useState("");
  const [manualLabelDestinationPort, setManualLabelDestinationPort] = useState("");
  const [labelSize, setLabelSize] = useState<CaribexLabelSize>("4x6");
  const [issuedLabelHistory, setIssuedLabelHistory] = useState<CaribexManualLabel[]>([]);
  const [manualLabelsLoading, setManualLabelsLoading] = useState(false);
  const [manualLabelsSaving, setManualLabelsSaving] = useState(false);
  const [manualLabelsError, setManualLabelsError] = useState<string | null>(null);
  const manualLabelRefreshSequenceRef = useRef(0);
  const manualLabelsSavingRef = useRef(false);

  const getAdminAccessToken = useCallback(async () => {
    // Supabase restores the browser session asynchronously after a hard
    // navigation. Give that restore a brief window before showing an auth
    // error in an Admin tab.
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (token) return token;
      await new Promise((resolve) => window.setTimeout(resolve, 150));
    }
    throw new Error("Admin authentication is required");
  }, []);

  const cargarScannerSessions = useCallback(async () => {
    if (scannerSessionsRefreshInFlightRef.current) return;
    scannerSessionsRefreshInFlightRef.current = true;
    setScannerSessionsLoading(true);
    try {
      const token = await getAdminAccessToken();
      const response = await fetch("/api/admin/scanner-sessions", { headers: { Authorization: `Bearer ${token}` } });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || "Unable to load scanner devices");
      setScannerSessions((payload.sessions || []) as ScannerSession[]);
    } catch (error) {
      setAdminNotice(error instanceof Error ? error.message : "Unable to load scanner devices");
    } finally {
      setScannerSessionsLoading(false);
      scannerSessionsRefreshInFlightRef.current = false;
    }
  }, [getAdminAccessToken]);

  const revokeScannerSession = async (session: ScannerSession) => {
    if (!window.confirm(`Revoke the active scanner session for ${session.operator}?`)) return;
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Admin authentication is required");
      const response = await fetch("/api/admin/scanner-sessions", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ user_id: session.user_id, action: "revoke" }) });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || "Unable to revoke scanner session");
      await cargarScannerSessions();
    } catch (error) {
      setAdminNotice(error instanceof Error ? error.message : "Unable to revoke scanner session");
    }
  };

  const cargarOperationsOverview = useCallback(async (): Promise<void> => {
    if (operationsOverviewInFlightRef.current) {
      operationsOverviewRefreshQueuedRef.current = true;
      return;
    }
    operationsOverviewInFlightRef.current = true;
    setOperationsOverviewLoading(true);
    try {
      do {
        operationsOverviewRefreshQueuedRef.current = false;
        const requestId = ++operationsOverviewRequestRef.current;
        setOperationsOverviewError(null);
        try {
          const token = await getAdminAccessToken();
          const response = await fetch("/api/admin/operations-overview", { cache: "no-store", headers: { Authorization: `Bearer ${token}`, "Cache-Control": "no-cache", Pragma: "no-cache" } });
          const payload = await response.json();
          if (!response.ok) throw new Error(payload?.error || "Unable to load operations overview");
          if (requestId === operationsOverviewRequestRef.current) setOperationsOverview(payload as OperationsOverview);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unable to load operations overview";
          if (requestId === operationsOverviewRequestRef.current) setOperationsOverviewError(message);
        }
      } while (operationsOverviewRefreshQueuedRef.current);
    } finally {
      operationsOverviewInFlightRef.current = false;
      setOperationsOverviewLoading(false);
    }
  }, [getAdminAccessToken]);

  useEffect(() => {
    if (activeTab !== "pedidos") return;
    void cargarOperationsOverview();
    const interval = window.setInterval(() => void cargarOperationsOverview(), 10000);
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void cargarOperationsOverview();
    };
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [activeTab, cargarOperationsOverview]);

  useEffect(() => {
    if (activeTab !== "pedidos") return;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const refreshOverviewFromLiveData = () => {
      if (refreshTimer !== null) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void cargarOperationsOverview();
      }, 300);
    };
    const overviewSubscription = supabase
      .channel("realtime-shipments-overview")
      .on("postgres_changes", { event: "*", schema: "public", table: "paquetes_registro" }, refreshOverviewFromLiveData)
      .on("postgres_changes", { event: "*", schema: "public", table: "paquetes_checkin" }, refreshOverviewFromLiveData)
      .on("postgres_changes", { event: "*", schema: "public", table: "contenedores" }, refreshOverviewFromLiveData)
      .on("postgres_changes", { event: "*", schema: "public", table: "contenedor_paquetes" }, refreshOverviewFromLiveData)
      .on("postgres_changes", { event: "*", schema: "public", table: "ferry_manifests" }, refreshOverviewFromLiveData)
      .on("postgres_changes", { event: "*", schema: "public", table: "ferry_manifest_entries" }, refreshOverviewFromLiveData)
      .subscribe();
    return () => {
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      operationsOverviewRefreshQueuedRef.current = false;
      supabase.removeChannel(overviewSubscription);
    };
  }, [activeTab, cargarOperationsOverview]);

  useEffect(() => {
    if (activeTab !== "labels") return;
    let mounted = true;
    setManualLabelsLoading(true);
    const refreshLabels = async () => {
      if (manualLabelsSavingRef.current) return;
      const requestSequence = ++manualLabelRefreshSequenceRef.current;
      try {
        const labels = await listAvailableCaribexManualLabels();
        if (mounted && requestSequence === manualLabelRefreshSequenceRef.current) {
          setIssuedLabelHistory(labels);
          const availableIds = new Set(labels.map((label) => label.id));
          setBatchNewBoxLabels((current) => {
            if (!current) return current;
            const remaining = current.filter((label) => !label.id || availableIds.has(label.id));
            return remaining.length ? remaining : null;
          });
          setManualLabelsError(null);
        }
      } catch (error) {
        console.error("Unable to refresh available Caribex labels", error);
        if (mounted && requestSequence === manualLabelRefreshSequenceRef.current) {
          setIssuedLabelHistory([]);
          setBatchNewBoxLabels(null);
          setManualLabelsError("Unable to verify available labels. The list was cleared; please refresh or sign in again.");
        }
      } finally {
        if (mounted && requestSequence === manualLabelRefreshSequenceRef.current) setManualLabelsLoading(false);
      }
    };
    void refreshLabels();
    const interval = window.setInterval(() => void refreshLabels(), 10000);
    window.addEventListener("focus", refreshLabels);
    return () => {
      mounted = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshLabels);
    };
  }, [activeTab]);

  useEffect(() => {
    // Notices belong to the action that produced them. Do not carry an error
    // from one Admin tab into another.
    setAdminNotice(null);
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== "facturas" || invoicePricingSettingsLoadedRef.current) return;
    void cargarInvoicePricingSettings().catch((error) => {
      setAdminNotice(error instanceof Error ? error.message : "Unable to load invoice pricing settings");
    });
  }, [activeTab, cargarInvoicePricingSettings]);

  const generateNewBoxLabels = async (requestedCount = newBoxLabelCount) => {
    const count = Math.min(100, Math.max(1, Math.floor(Number(requestedCount) || 1)));
    manualLabelsSavingRef.current = true;
    manualLabelRefreshSequenceRef.current += 1;
    setManualLabelsSaving(true);
    setManualLabelsError(null);
    try {
      const labels = await createCaribexManualLabels(count, manualLabelAccountNumber.trim() || null, manualLabelDestinationPort || null);
      const verificationSequence = ++manualLabelRefreshSequenceRef.current;
      const available = await listAvailableCaribexManualLabels();
      if (verificationSequence !== manualLabelRefreshSequenceRef.current) throw new Error("Label verification was superseded by a newer refresh.");
      const availableIds = new Set(available.map((label) => label.id));
      const printableLabels = labels.filter((label) => availableIds.has(label.id));
      setIssuedLabelHistory(available);
      setBatchNewBoxLabels(printableLabels.length ? printableLabels : null);
      setManualLabelsLoading(false);
      if (printableLabels.length !== labels.length) setManualLabelsError("Some labels were already used before printing; only unused labels remain available.");
    } catch (error) {
      console.error("Unable to create Caribex manual labels", error);
      setIssuedLabelHistory([]);
      setBatchNewBoxLabels(null);
      setManualLabelsLoading(false);
      setManualLabelsError("Unable to create and verify labels. The list was cleared; please refresh or sign in again.");
    } finally {
      manualLabelsSavingRef.current = false;
      setManualLabelsSaving(false);
    }
  };
  const [isPedidoEditOpen, setIsPedidoEditOpen] = useState(false);
  const [pedidoEditId, setPedidoEditId] = useState<string | null>(null);
  const [pedidoClienteLabel, setPedidoClienteLabel] = useState<string>("");
  const [pedidoCheckin, setPedidoCheckin] = useState<any | null>(null);
  const [pedidoCheckinId, setPedidoCheckinId] = useState<string | null>(null);
  const [pedidoCheckinForm, setPedidoCheckinForm] = useState({
    alto: "",
    ancho: "",
    largo: "",
    peso: "",
    problema: false,
    problema_notas: "",
    cargos_adicionales: "",
    consolidacion: false,
  });
  const [pedidoForm, setPedidoForm] = useState({
    tracking: "",
    carrier: "",
    tipo_paquete: "BOX",
    remitente: "",
    destinatario: "",
    contenido: "",
    notas: "",
    estado: "Recibido",
    numero_cliente_id: "",
    // Auditoría y tiempos
    registro: "",
    descargado: "",
    entregado_por: "",
    hora_fecha: "",
    fecha_descargado: "",
    hora_descargado: "",
    fecha_entregado: "",
    hora_entregado: "",
    // Dimensiones / problemas
    alto: "",
    ancho: "",
    largo: "",
    peso: "",
    problema: false,
    problema_notas: "",
    cargos_adicionales: "",
    consolidacion: false,
  });
  const [pedidoQrUrl, setPedidoQrUrl] = useState<string | null>(null);
  const [invoicePrintData, setInvoicePrintData] = useState<InvoicePreviewProps | null>(null);
  const invoicePrintWindowRef = useRef<Window | null>(null);
  const [clients, setClients] = useState<
    { id: string; nombre: string; numero_cliente: number }[]
  >([]);

  const [incidenciaImagenes, setIncidenciaImagenes] = useState<string[] | null>(null);
  const [incidenciaTitulo, setIncidenciaTitulo] = useState<string>("");
  const [incidenciaImagenesFallidas, setIncidenciaImagenesFallidas] = useState<string[]>([]);

  const cargarPersonal = useCallback(async () => {
    const { data, error } = await supabase
      .from("personal")
      .select("id, nombre, rol, permissions")
      .order("creado_en", { ascending: false });

    if (!error && data) {
      setPersonal(data as any);
    }
  }, []);

  const openStaffPermissions = (staff: { id: string; nombre: string; permissions?: Partial<StaffPermissions> | null }) => {
    setEditingStaff(staff);
    setEditingStaffPermissions({ ...DEFAULT_STAFF_PERMISSIONS, ...(staff.permissions || {}) });
  };

  const saveStaffPermissions = async () => {
    if (!editingStaff) return;
    setStaffPermissionSaving(true);
    const { error } = await supabase.from("personal").update({ permissions: editingStaffPermissions }).eq("id", editingStaff.id);
    setStaffPermissionSaving(false);
    if (error) {
      setModalError(error.message || "Could not update staff permissions.");
      return;
    }
    await cargarPersonal();
    setEditingStaff(null);
  };

  const changeAdminPassword = async () => {
    if (newAdminPassword.length < 8) {
      setAdminNotice("The new password must contain at least 8 characters.");
      return;
    }
    if (newAdminPassword !== confirmAdminPassword) {
      setAdminNotice("The password confirmation does not match.");
      return;
    }
    setPasswordSaving(true);
    const { error } = await supabase.auth.updateUser({ password: newAdminPassword });
    setPasswordSaving(false);
    if (error) {
      setAdminNotice(error.message || "Could not change the Admin password.");
      return;
    }
    setNewAdminPassword("");
    setConfirmAdminPassword("");
    setShowNewAdminPassword(false);
    setShowConfirmAdminPassword(false);
    setIsPasswordModalOpen(false);
    setAdminNotice("Admin password changed successfully.");
  };

  const pedidosConIncidencia = useMemo(
    () => pedidos.filter((p) => {
      const hasProblemPhotos = Array.isArray(p.notas_imagenes)
        ? p.notas_imagenes.some((photo) => typeof photo === "string" && photo.trim() !== "")
        : typeof p.notas_imagenes === "string" && p.notas_imagenes.trim() !== "";
      return Boolean(p.problema)
        || Boolean(p.problema_notas?.trim())
        || String(p.issue_status || "").toUpperCase() === "OPEN"
        || hasProblemPhotos;
    }),
    [pedidos],
  );
  const incidenciasFiltradas = useMemo(() => {
    const term = incidenciaFiltro.trim().toLowerCase();
    if (!term) return pedidosConIncidencia;
    return pedidosConIncidencia.filter((p) =>
      [p.tracking, p.clienteNombre, p.clienteNumero != null ? String(p.clienteNumero) : '']
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(term)),
    );
  }, [incidenciaFiltro, pedidosConIncidencia]);

  const obtenerUrlsIncidencia = (p: Pedido): string[] => {
    const raw = p.notas_imagenes;
    if (Array.isArray(raw)) {
      return raw.filter((u) => typeof u === "string" && u.trim() !== "");
    }
    if (typeof raw === "string") {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter((u) => typeof u === "string" && u.trim() !== "");
        }
        // Si no es un JSON de array, intentamos separar por comas
        const parts = raw.split(",").map((s) => s.trim());
        return parts.filter((u) => u !== "");
      } catch {
        // No es JSON: podría ser una lista separada por comas o una sola URL
        const parts = raw.split(",").map((s) => s.trim());
        return parts.filter((u) => u !== "");
      }
    }
    return [];
  };

  const abrirDetallePedido = async (id: string) => {
    setIsPedidoDetalleOpen(true);
    setPedidoDetalle(null);
    setPedidoDetalleError(null);
    setPedidoQrUrl(null);
    setPedidoDetalleLoading(true);

    try {
      const [{ data, error }, { data: checkins, error: checkinError }, { data: links, error: linkError }, logs, { data: latestScan, error: latestScanError }, { data: pickupSignatures, error: signatureError }, { data: ferryEntries, error: ferryError }] = await Promise.all([
        supabase
          .from("paquetes_registro")
          .select("*, numero_cliente:numero_cliente_id (*)")
          .eq("id", id)
          .maybeSingle(),
        supabase
          .from("paquetes_checkin")
          .select("*")
          .eq("paquete_id", id),
        supabase
          .from("contenedor_paquetes")
          .select("contenedor_id, contenedores:contenedor_id (id, codigo, creado_en)")
          .eq("paquete_id", id),
        fetchShipmentActivityLogs(supabase, id, true),
        supabase
          .from("staff_action_logs")
          .select("created_at")
          .eq("entity_id", id)
          .eq("action", "package_scanned")
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from("pickup_signatures")
          .select("id, signed_at, shipment_ids, trackings, signature_paths, captured_by_role")
          .contains("shipment_ids", [id])
          .order("signed_at", { ascending: true })
          .limit(100),
        supabase
          .from("ferry_manifest_entries")
          .select("id, paquete_id, puerto, numero_reserva, enviado_en, despachado_en")
          .eq("paquete_id", id)
          .order("despachado_en", { ascending: false, nullsFirst: false })
          .limit(20),
      ]);

      if (error) throw error;
      if (checkinError) throw checkinError;
      if (linkError) throw linkError;
      if (latestScanError) throw latestScanError;
      if (ferryError) throw ferryError;
      if (signatureError) console.warn("Pickup signature history is unavailable for this shipment.", signatureError.message);

      if (!data) {
        setPedidoDetalleError("Shipment details could not be found.");
      } else {
        const latestCheckin = (checkins || []).slice().sort((a: any, b: any) => String(b.creado_en || '').localeCompare(String(a.creado_en || '')))[0] || null;
        const ferryDispatch = (ferryEntries || []).find((entry: any) => entry.despachado_en || String(entry.numero_reserva || '').trim()) || null;
        const ferryBookingNumber = String(ferryDispatch?.numero_reserva || '').trim() || null;
        const { data: children, error: childrenError } = await supabase
          .from("paquetes_checkin")
          .select("paquete_id, creado_en, paquetes_registro:paquete_id (id, tracking, tipo_paquete, estado, numero_cliente_id)")
          .eq("parent_box_id", id)
          .order("creado_en", { ascending: true });
        if (childrenError) throw childrenError;
        const { data: parentLink } = await supabase
          .from("paquetes_checkin")
          .select("parent_box_id")
          .eq("paquete_id", id)
          .not("parent_box_id", "is", null)
          .order("creado_en", { ascending: false })
          .limit(1)
          .maybeSingle();
        let signaturesForShipment = pickupSignatures || [];
        const { data: sessionData } = await supabase.auth.getSession();
        const signatureResponse = await fetch(`/api/pickup-signatures?shipment_id=${encodeURIComponent(id)}&tracking=${encodeURIComponent(data.tracking || "")}`, {
          headers: { Authorization: `Bearer ${sessionData.session?.access_token || ""}` },
          cache: "no-store",
        });
        const signaturePayload = await signatureResponse.json().catch(() => ({}));
        if (signatureResponse.ok && Array.isArray(signaturePayload.signatures)) {
          signaturesForShipment = signaturePayload.signatures;
        } else if (!signatureResponse.ok) {
          console.warn("Authenticated pickup signature read failed.", signaturePayload.error || signatureResponse.statusText);
        }
        if (data.tracking) {
          const { data: trackingSignatures, error: trackingSignatureError } = await supabase
            .from("pickup_signatures")
            .select("id, signed_at, shipment_ids, trackings, signature_paths, captured_by_role")
            .contains("trackings", [data.tracking])
            .order("signed_at", { ascending: true })
            .limit(100);
          if (!trackingSignatureError && trackingSignatures?.length) {
            const signaturesById = new Map<string, any>();
            [...signaturesForShipment, ...trackingSignatures].forEach((signature: any) => {
              if (signature?.id) signaturesById.set(String(signature.id), signature);
            });
            signaturesForShipment = Array.from(signaturesById.values()).sort((a, b) => String(a.signed_at || "").localeCompare(String(b.signed_at || "")));
          }
        }
        setPedidoDetalle({
          ...data,
          paquetes_checkin: checkins || [],
          detalleCheckin: latestCheckin,
          contenedores: (links || []).map((link: any) => link.contenedores).filter(Boolean),
          consolidates: (children || []).map((child: any) => child.paquetes_registro).filter(Boolean),
          parent_box_id: parentLink?.parent_box_id || null,
          activity: logs || [],
          lastScannedAt: latestScan?.created_at || null,
          pickupSignatures: signaturesForShipment,
          ferryEntries: ferryEntries || [],
          ferryDispatch,
          ferryDispatchStatus: ferryDispatch
            ? ferryBookingNumber
              ? `Sent to Ferry — booking ${ferryBookingNumber}`
              : "Sent to Ferry — awaiting booking number"
            : null,
        });
      }
    } catch (err: any) {
      console.error("Error cargando detalle de pedido", err);
      setPedidoDetalleError(
        err?.message || "An error occurred while loading shipment details."
      );
    } finally {
      setPedidoDetalleLoading(false);
    }
  };

  const generarQrPedido = (pedido: Pedido) => {
    const payload = JSON.stringify({
      id: pedido.id,
      tracking: pedido.tracking,
      carrier: pedido.carrier,
      tipo_paquete: pedido.tipo_paquete,
      remitente: pedido.remitente,
      destinatario: pedido.destinatario,
      estado: pedido.estado,
    });
    const encoded = encodeURIComponent(payload);
    setPedidoQrUrl(
      `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encoded}`,
    );
  };

  const imprimirQrPreview = () => {
    if (!pedidoQrUrl) return;
    const printWindow = window.open("", "_blank", "width=520,height=620");
    if (!printWindow) {
      alert("Allow pop-ups to print the QR code.");
      return;
    }
    printWindow.document.write(`<!doctype html><html><head><title>Caribex QR</title><style>body{font-family:Arial,sans-serif;text-align:center;padding:24px}img{width:300px;height:300px;image-rendering:pixelated}h2{margin-bottom:18px}</style></head><body><h2>Caribex Shipment QR</h2><img src="${pedidoQrUrl}" alt="Shipment QR" /><script>window.onload=function(){window.print();}</script></body></html>`);
    printWindow.document.close();
  };

  const abrirEditarPedido = (pedido: Pedido) => {
    setPedidoEditId(pedido.id);
    const label =
      pedido.clienteNumero != null && pedido.clienteNombre
        ? `#${pedido.clienteNumero} - ${pedido.clienteNombre}`
        : "No customer assigned";
    setPedidoClienteLabel(label);
    setPedidoCheckin(null);
    setPedidoCheckinId(null);
    setPedidoCheckinForm({
      alto: "",
      ancho: "",
      largo: "",
      peso: "",
      problema: false,
      problema_notas: "",
      cargos_adicionales: "",
      consolidacion: false,
    });
    setPedidoForm({
      tracking: pedido.tracking || "",
      carrier: pedido.carrier || "",
      tipo_paquete: pedido.tipo_paquete || "BOX",
      remitente: pedido.remitente || "",
      destinatario: pedido.destinatario || "",
      contenido: pedido.contenido || "",
      notas: pedido.notas || "",
      estado: pedido.estado || "Recibido",
      numero_cliente_id: pedido.numero_cliente_id || "",
      // Auditoría y tiempos
      registro: pedido.registro || "",
      descargado: pedido.descargado || "",
      entregado_por: pedido.entregado_por || "",
      hora_fecha: pedido.hora_fecha || "",
      // Los date inputs requieren formato YYYY-MM-DD; si viene un timestamp, tomamos solo la parte de fecha
      fecha_descargado: pedido.fecha_descargado
        ? String(pedido.fecha_descargado).substring(0, 10)
        : "",
      hora_descargado: pedido.hora_descargado || "",
      fecha_entregado: pedido.fecha_entregado
        ? String(pedido.fecha_entregado).substring(0, 10)
        : "",
      hora_entregado: pedido.hora_entregado || "",
      // Dimensiones / problemas
      alto: pedido.alto != null ? String(pedido.alto) : "",
      ancho: pedido.ancho != null ? String(pedido.ancho) : "",
      largo: pedido.largo != null ? String(pedido.largo) : "",
      peso: pedido.peso != null ? String(pedido.peso) : "",
      problema: !!pedido.problema,
      problema_notas: pedido.problema_notas || "",
      cargos_adicionales: pedido.cargos_adicionales || "",
      consolidacion: !!pedido.consolidacion,
    });
    // Cargar información de check-in (dimensiones, problemas) para este paquete
    (async () => {
      const { data } = await supabase
        .from("paquetes_checkin")
        .select(
          "id, alto, ancho, largo, peso, problema, problema_notas, cargos_adicionales, consolidacion",
        )
        .eq("paquete_id", pedido.id)
        .order("creado_en", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (data) {
        setPedidoCheckin(data);
        setPedidoCheckinId(data.id as string);
        setPedidoCheckinForm({
          alto: data.alto != null ? String(data.alto) : "",
          ancho: data.ancho != null ? String(data.ancho) : "",
          largo: data.largo != null ? String(data.largo) : "",
          peso: data.peso != null ? String(data.peso) : "",
          problema: !!data.problema,
          problema_notas: data.problema_notas || "",
          cargos_adicionales: data.cargos_adicionales || "",
          consolidacion: !!data.consolidacion,
        });
      }
    })();

    generarQrPedido(pedido);
    setIsPedidoEditOpen(true);
  };

  const handleDeletePedido = async (pedidoId: string) => {
    if (!window.confirm("Delete this shipment?")) return;
    const { error } = await supabase
      .from("paquetes_registro")
      .delete()
      .eq("id", pedidoId);

    if (error) {
      alert(error.message || "Could not delete the shipment");
      return;
    }

    cargarPedidos();
  };

  const handleSetIssueStatus = async (pedido: Pedido, status: "OPEN" | "RESOLVED") => {
    const label = status === "RESOLVED" ? "resolve" : "reopen";
    if (!window.confirm(`Mark shipment ${pedido.tracking || pedido.id} as ${label}?`)) return;

    const { error } = await supabase
      .from("paquetes_registro")
      .update({ issue_status: status })
      .eq("id", pedido.id);

    if (error) {
      alert(error.message || `Could not ${label} the issue`);
      return;
    }

    setPedidos((current) => current.map((item) => item.id === pedido.id ? { ...item, issue_status: status } : item));
  };

  const handleUpdatePedido = async () => {
    if (!pedidoEditId) return;
    const pedidoOriginal = pedidos.find((p) => p.id === pedidoEditId) || null;

    if (pedidoOriginal && pedidoOriginal.estado !== pedidoForm.estado) {
      const confirmado = window.confirm(
        "Changing this shipment status in Admin will also change its stage in Warehouse Management (for example, from Check In to In Transit, or from In Transit to Unloaded). Continue?",
      );
      if (!confirmado) {
        return;
      }
    }

    if (pedidoOriginal && (pedidoOriginal.numero_cliente_id || "") !== (pedidoForm.numero_cliente_id || "")) {
      const nuevoCliente = clientes.find((cliente) => cliente.id === pedidoForm.numero_cliente_id);
      const nuevoNombre = nuevoCliente
        ? `#${nuevoCliente.numero_cliente} - ${nuevoCliente.nombre}`
        : "No customer assigned";
      const confirmado = window.confirm(
        `This will reassign the shipment to ${nuevoNombre}. Continue?`,
      );
      if (!confirmado) return;
    }

    const savedNotes = pedidoForm.numero_cliente_id
      ? pedidoForm.notas
          .split(/\r?\n/)
          .filter((line) => !/^unknown owner\s*-\s*pending customer identification$/i.test(line.trim()))
          .join("\n")
          .trim() || null
      : pedidoForm.notas || null;

    const { error } = await supabase
      .from("paquetes_registro")
      .update({
        tracking: pedidoForm.tracking,
        nombre_paqueteria: pedidoForm.carrier || null,
        tipo_paquete: pedidoForm.tipo_paquete,
        contenido: pedidoForm.contenido || null,
        notas: savedNotes,
        estado: pedidoForm.estado || null,
        numero_cliente_id: pedidoForm.numero_cliente_id || null,
        registro: pedidoForm.registro || null,
        descargado: pedidoForm.descargado || null,
        entregado_por: pedidoForm.entregado_por || null,
        hora_fecha: pedidoForm.hora_fecha || null,
        fecha_descargado: pedidoForm.fecha_descargado || null,
        hora_descargado: pedidoForm.hora_descargado || null,
        fecha_entregado: pedidoForm.fecha_entregado || null,
        hora_entregado: pedidoForm.hora_entregado || null,
      })
      .eq("id", pedidoEditId);

    if (error) {
      alert(error.message || "Could not save the shipment");
      return;
    }

    // Guardar datos de Check In en paquetes_checkin (editar o crear registro)
    const hasCheckinData =
      pedidoCheckinForm.alto !== "" ||
      pedidoCheckinForm.ancho !== "" ||
      pedidoCheckinForm.largo !== "" ||
      pedidoCheckinForm.peso !== "" ||
      pedidoCheckinForm.problema ||
      pedidoCheckinForm.problema_notas.trim() !== "" ||
      pedidoCheckinForm.cargos_adicionales.trim() !== "" ||
      pedidoCheckinForm.consolidacion;

    if (hasCheckinData) {
      const payload: any = {
        paquete_id: pedidoEditId,
        alto: pedidoCheckinForm.alto ? Number(pedidoCheckinForm.alto) : null,
        ancho: pedidoCheckinForm.ancho ? Number(pedidoCheckinForm.ancho) : null,
        largo: pedidoCheckinForm.largo ? Number(pedidoCheckinForm.largo) : null,
        peso: pedidoCheckinForm.peso ? Number(pedidoCheckinForm.peso) : null,
        problema: pedidoCheckinForm.problema,
        problema_notas: pedidoCheckinForm.problema_notas || null,
        cargos_adicionales: pedidoCheckinForm.cargos_adicionales || null,
        consolidacion: pedidoCheckinForm.consolidacion,
        numero_cliente_id: pedidoForm.numero_cliente_id || null,
      };

      if (pedidoCheckinId) {
        const { error: checkinError } = await supabase
          .from("paquetes_checkin")
          .update(payload)
          .eq("id", pedidoCheckinId);

        if (checkinError) {
          alert(checkinError.message || "Could not save the check-in details");
          return;
        }
      } else {
        const { error: insertError } = await supabase
          .from("paquetes_checkin")
          .insert(payload);

        if (insertError) {
          alert(insertError.message || "Could not save the check-in details");
          return;
        }
      }
    }

    cerrarModalEditarPedido();
    cargarPedidos();
  };

  const cerrarModalEditarPedido = () => {
    setIsPedidoEditOpen(false);
    setPedidoEditId(null);
    setPedidoQrUrl(null);
  };

  const handlePedidoFormChange = (field: keyof typeof pedidoForm, value: string) => {
    setPedidoForm((prev) => ({ ...prev, [field]: value }));
  };

  const buildPedidoFromForm = (): Pedido => ({
    id: pedidoEditId || "temp",
    tracking: pedidoForm.tracking,
    carrier: pedidoForm.carrier,
    tipo_paquete: pedidoForm.tipo_paquete,
    remitente: pedidoForm.remitente,
    destinatario: pedidoForm.destinatario,
    contenido: pedidoForm.contenido,
    notas: pedidoForm.notas,
    estado: pedidoForm.estado,
    numero_cliente_id: pedidoForm.numero_cliente_id || null,
    registro: pedidoForm.registro || null,
    descargado: pedidoForm.descargado || null,
    entregado_por: pedidoForm.entregado_por || null,
    hora_fecha: pedidoForm.hora_fecha || null,
    fecha_descargado: pedidoForm.fecha_descargado || null,
    hora_descargado: pedidoForm.hora_descargado || null,
    fecha_entregado: pedidoForm.fecha_entregado || null,
    hora_entregado: pedidoForm.hora_entregado || null,
    alto: pedidoForm.alto ? Number(pedidoForm.alto) : null,
    ancho: pedidoForm.ancho ? Number(pedidoForm.ancho) : null,
    largo: pedidoForm.largo ? Number(pedidoForm.largo) : null,
    peso: pedidoForm.peso ? Number(pedidoForm.peso) : null,
        problema: pedidoForm.problema,
        problema_notas: pedidoForm.problema_notas || null,
        issue_status: pedidoForm.problema
          ? pedidos.find((item) => item.id === pedidoEditId)?.issue_status === "RESOLVED"
            ? "RESOLVED"
            : "OPEN"
          : null,
    cargos_adicionales: pedidoForm.cargos_adicionales || null,
    consolidacion: pedidoForm.consolidacion,
    clienteNumero: null,
    clienteNombre: null,
  });

  const generarQrDesdeFormulario = () => {
    const pedido = buildPedidoFromForm();
    generarQrPedido(pedido);
  };

  const handleCheckinFormChange = (
    field: keyof typeof pedidoCheckinForm,
    value: string | boolean,
  ) => {
    setPedidoCheckinForm((prev) => ({ ...prev, [field]: value }));
  };

  const cargarClientes = useCallback(async () => {
    setClientesLoaded(false);
    setCustomerLoadError(null);
    try {
    const initial = await supabase
      .from("numero_cliente")
      .select("id, nombre, numero_cliente, email, telefono, puerto, tipo_cuenta, prepaid_allowance_cubic_feet, prepaid_used_cubic_feet, prepaid_rate_per_cubic_foot, creado_en, auth_user_id")
      .order("creado_en", { ascending: false });
    let data: any[] | null = initial.data as any[] | null;
    let error = initial.error;

    if (error && /prepaid_|auth_user_id|column .* does not exist|schema cache/i.test(error.message || "")) {
      const fallback = await supabase
        .from("numero_cliente")
        .select("id, nombre, numero_cliente, email, telefono, puerto, tipo_cuenta, creado_en, auth_user_id")
        .order("creado_en", { ascending: false });
      data = fallback.data as any[] | null;
      error = fallback.error;
    }

    if (error) {
      console.error("Error cargarClientes", error);
      setCustomerLoadError(error.message || "Could not load customers");
      setClientesLoaded(true);
      return;
    }
    setCustomerLoadError(null);
    setClientes((data || []) as Cliente[]);
    setClientesLoaded(true);
    } catch (error) {
      console.error("Error cargarClientes", error);
      setCustomerLoadError(error instanceof Error ? error.message : "Could not load customers");
      setClientesLoaded(true);
    }
  }, []);

  const cerrarModalCliente = () => {
    setIsClienteModalOpen(false);
    setClienteEditandoId(null);
    setClienteModalError(null);
    setClienteSaving(false);
    setNuevoCliente({ ...NUEVO_CLIENTE_INITIAL });
  };

  const abrirModalNuevoCliente = () => {
    setClienteEditandoId(null);
    setNuevoCliente({ ...NUEVO_CLIENTE_INITIAL });
    setClienteModalError(null);
    setIsClienteModalOpen(true);
  };

  const handleEditarCliente = (cliente: Cliente) => {
    setClienteEditandoId(cliente.id);
    setNuevoCliente({
      nombre: cliente.nombre,
      email: cliente.email ?? "",
      telefono: cliente.telefono ?? "",
      puerto: cliente.puerto ?? "",
      tipoCuenta: cliente.tipo_cuenta ?? "Personal",
      prepaidAllowanceCubicFeet: cliente.prepaid_allowance_cubic_feet == null ? "" : String(cliente.prepaid_allowance_cubic_feet),
      prepaidRatePerCubicFoot: cliente.prepaid_rate_per_cubic_foot == null ? "18" : String(cliente.prepaid_rate_per_cubic_foot),
    });
    setClienteModalError(null);
    setIsClienteModalOpen(true);
  };

  const addPrepaidAllowance = async () => {
    const customer = prepaidCustomers.find((item) => item.id === prepaidCustomerId);
    const amount = Number(prepaidAllowanceToAdd);
    if (!customer || !Number.isFinite(amount) || amount <= 0) {
      alert("Select a prepaid customer and enter a cubic-foot amount greater than zero.");
      return;
    }
    setPrepaidAllowanceSaving(true);
    const nextAllowance = Number(customer.prepaid_allowance_cubic_feet || 0) + amount;
    const hadAllowance = Number(customer.prepaid_allowance_cubic_feet || 0) > 0;
    const { error } = await supabase.from("numero_cliente").update({ prepaid_allowance_cubic_feet: nextAllowance }).eq("id", customer.id);
    if (error) alert(error.message);
    else {
      setClientes((previous) => previous.map((item) => item.id === customer.id ? { ...item, prepaid_allowance_cubic_feet: nextAllowance } : item));
      if (!hadAllowance && customer.email) {
        const { data: sessionData } = await supabase.auth.getSession();
        const response = await fetch("/api/admin/prepaid-approval-email", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${sessionData.session?.access_token || ""}` }, body: JSON.stringify({ customer_id: customer.id, allowance: nextAllowance }) });
        if (!response.ok) alert("Account approved, but the approval email could not be sent.");
      }
      setPrepaidAllowanceToAdd("");
    }
    setPrepaidAllowanceSaving(false);
  };

  const printPrepaidUsageReport = (customer: Cliente) => {
    if (customer.tipo_cuenta !== 'Developer / Builder — Prepaid') {
      alert('Cubic-foot usage reports are available only for Prepaid accounts.');
      return;
    }
    const allowance = Number(customer.prepaid_allowance_cubic_feet || 0);
    const used = Number(customer.prepaid_used_cubic_feet || 0);
    const rate = Number(customer.prepaid_rate_per_cubic_foot || 18);
    const remaining = Math.max(0, allowance - used);
    const shipments = pedidos.filter((shipment) => shipment.numero_cliente_id === customer.id);
    const reportWindow = window.open('', '_blank', 'width=900,height=900');
    if (!reportWindow) { alert('Please allow pop-ups to generate the prepaid usage report.'); return; }
    const grouped = new Map<string, typeof shipments>();
    shipments.forEach((shipment) => { const key = shipment.containerLabels?.[0] || 'No container assigned'; grouped.set(key, [...(grouped.get(key) || []), shipment]); });
    const groupedSections = Array.from(grouped.entries()).map(([container, containerShipments]) => {
      const containerTotal = containerShipments.reduce((sum, shipment) => sum + Number(shipment.cubic_feet || 0), 0);
      const rows = containerShipments.map((shipment) => `<tr><td>${String(shipment.tracking || '-')}</td><td>${String(shipment.carrier || '-')}</td><td>${adminPackageTypeLabel(shipment.tipo_paquete, '-')}</td><td>${adminShipmentStatusLabel(shipment.estado, '-')}</td><td>${String(shipment.contenido || '-')}</td><td>${[shipment.largo, shipment.ancho, shipment.alto].every((value) => Number(value) > 0) ? `${shipment.largo} × ${shipment.ancho} × ${shipment.alto} in` : '-'}</td><td>${Number(shipment.cubic_feet || 0).toFixed(2)} ft³</td><td>$${(Number(shipment.cubic_feet || 0) * rate).toFixed(2)}</td><td>${formatStaffDateTime(shipment.hora_fecha || '')}</td></tr>`).join('');
      return `<section><h2>${container} <span>(${containerShipments.length} shipment${containerShipments.length === 1 ? '' : 's'} · ${containerTotal.toFixed(2)} ft³)</span></h2><table><thead><tr><th>Tracking</th><th>Carrier</th><th>Type</th><th>Stage</th><th>Contents</th><th>Dimensions</th><th>Cubic feet</th><th>Usage value</th><th>Date</th></tr></thead><tbody>${rows}</tbody></table></section>`;
    }).join('') || '<p>No shipments recorded for this prepaid account.</p>';
    const reportTotal = shipments.reduce((sum, shipment) => sum + Number(shipment.cubic_feet || 0), 0);
    reportWindow.document.write(`<!doctype html><html><head><title>Prepaid Cubic-Foot Usage — ${customer.nombre}</title><style>body{font-family:Arial,sans-serif;color:#111827;padding:28px}h1{margin:0 0 6px}h2{margin:24px 0 8px;color:#1e3a8a;font-size:16px}h2 span{font-size:12px;color:#64748b;font-weight:400}p{margin:4px 0 16px;color:#475569}.summary{display:grid;grid-template-columns:repeat(5,minmax(120px,1fr));gap:12px;margin:20px 0}.card{border:1px solid #bfdbfe;border-radius:8px;padding:12px}.card strong{display:block;font-size:20px;color:#1d4ed8}table{width:100%;border-collapse:collapse;margin-top:8px;font-size:10px}th,td{text-align:left;border-bottom:1px solid #e2e8f0;padding:6px;vertical-align:top}button{padding:8px 14px;border:0;border-radius:6px;background:#2563eb;color:#fff}@media print{button{display:none}.summary{grid-template-columns:repeat(5,1fr)}section{break-inside:avoid}}@media(max-width:800px){.summary{grid-template-columns:repeat(2,1fr)}table{font-size:9px}}</style></head><body><h1>Prepaid Cubic-Foot Usage</h1><p>${customer.nombre} · Account #${customer.numero_cliente} · ${customer.puerto || 'Port not provided'}</p><div class="summary"><div class="card">Allowance<strong>${allowance.toFixed(2)} ft³</strong></div><div class="card">Used<strong>${used.toFixed(2)} ft³</strong></div><div class="card">Remaining<strong>${remaining.toFixed(2)} ft³</strong></div><div class="card">Rate<strong>$${rate.toFixed(2)}/ft³</strong></div><div class="card">Report total<strong>${reportTotal.toFixed(2)} ft³</strong></div></div><button onclick="window.print()">Print / Save as PDF</button>${groupedSections}<script>window.onload=function(){window.focus();}</script></body></html>`);
    reportWindow.document.close();
  };

  const cargarPedidos = useCallback(async () => {
    try {
    const { data, error } = await applyShipmentVisibility(
      supabase
        .from("paquetes_registro")
        .select(
          "id, tracking, invoice_number, nombre_paqueteria, tipo_paquete, contenido, notas, notas_imagenes, estado, invoice_status, issue_status, cubic_feet, prepaid_review_required, prepaid_review_status, numero_cliente:numero_cliente_id (id, numero_cliente, nombre, email, telefono), numero_cliente_id, registro, descargado, entregado_por, hora_fecha, fecha_transito, fecha_descargado, hora_descargado, fecha_entregado, hora_entregado",
        ),
    ).order("creado_en", { ascending: false });

    if (error) {
      setPedidosLoadError(error.message || "Shipment data could not be loaded.");
      alert("Error cargando pedidos: " + (error.message || ""));
      console.error("Error cargarPedidos", error);
      return;
    }

    if (data) {
      const rows = visibleShipments<any>(data).filter((row: any) => !isInvoiceOnlyShipment(row));
      const packageIds = rows.map((row) => row.id).filter(Boolean);
      const [{ data: containerLinks }, { data: containers }, { data: checkins }] = packageIds.length
        ? await Promise.all([
            supabase.from("contenedor_paquetes").select("paquete_id, contenedor_id").in("paquete_id", packageIds),
            supabase.from("contenedores").select("id, codigo"),
            supabase.from("paquetes_checkin").select("paquete_id, parent_box_id, consolidacion, problema, problema_notas, creado_en, largo, ancho, alto, peso").in("paquete_id", packageIds).order("creado_en", { ascending: false }),
          ])
        : [{ data: [] }, { data: [] }, { data: [] }];
      const containerById = new Map((containers || []).map((container: any) => [String(container.id), String(container.codigo || container.id)]));
      const labelsByPackage = new Map<string, string[]>();
      (containerLinks || []).forEach((link: any) => {
        const labels = labelsByPackage.get(String(link.paquete_id)) || [];
        labels.push(containerById.get(String(link.contenedor_id)) || String(link.contenedor_id));
        labelsByPackage.set(String(link.paquete_id), labels);
      });
      const insideBoxIds = new Set((checkins || []).filter((row: any) => row.parent_box_id).map((row: any) => String(row.paquete_id)));
      const checkinByPackage = new Map<string, { problema?: boolean | null; problema_notas?: string | null; creado_en?: string | null; largo?: number | null; ancho?: number | null; alto?: number | null; peso?: number | null }>();
      (checkins || []).forEach((row: any) => {
        const packageId = String(row.paquete_id);
        if (!checkinByPackage.has(packageId)) checkinByPackage.set(packageId, row);
      });
      const mapped = rows.map((row) => ({
        id: row.id as string,
        tracking: (row.tracking as string) || "-",
        clienteNumero: row.numero_cliente?.numero_cliente ?? null,
        clienteNombre: row.numero_cliente?.nombre ?? null,
        clienteEmail: row.numero_cliente?.email ?? null,
        clienteTelefono: row.numero_cliente?.telefono ?? null,
        estado: (row.estado as string) || null,
        invoice_status: (row.invoice_status as string | null) ?? null,
        carrier: row.nombre_paqueteria || null,
        tipo_paquete: row.tipo_paquete || null,
        remitente: null,
        destinatario: null,
        contenido: row.contenido || null,
        notas: row.notas || null,
        notas_imagenes: row.notas_imagenes || null,
        problema: Boolean(checkinByPackage.get(String(row.id))?.problema),
        problema_notas: checkinByPackage.get(String(row.id))?.problema_notas || null,
        issue_status: row.issue_status || null,
        cubic_feet: row.cubic_feet ?? null,
        peso: checkinByPackage.get(String(row.id))?.peso ?? row.peso ?? null,
        prepaid_review_required: Boolean(row.prepaid_review_required),
        prepaid_review_status: row.prepaid_review_status || null,
        numero_cliente_id: row.numero_cliente_id || row.numero_cliente?.id || null,
        registro: row.registro || null,
        descargado: row.descargado || null,
        entregado_por: row.entregado_por || null,
        hora_fecha: row.hora_fecha || null,
        fecha_transito: row.fecha_transito || null,
        fecha_descargado: row.fecha_descargado || null,
        hora_descargado: row.hora_descargado || null,
        fecha_entregado: row.fecha_entregado || null,
        hora_entregado: row.hora_entregado || null,
        checkin_created_at: checkinByPackage.get(String(row.id))?.creado_en || null,
        largo: checkinByPackage.get(String(row.id))?.largo ?? null,
        ancho: checkinByPackage.get(String(row.id))?.ancho ?? null,
        alto: checkinByPackage.get(String(row.id))?.alto ?? null,
        invoice_number: row.invoice_number || null,
        insideBox: insideBoxIds.has(String(row.id)),
        containerLabels: labelsByPackage.get(String(row.id)) || [],
      }));

      setPedidos(mapped);
      setPedidosLoaded(true);
      setPedidosLoadError(null);
    }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Shipment data could not be loaded.";
      setPedidosLoadError(message);
      console.error("Error cargarPedidos", error);
    }
  }, []);

  const cargarFacturas = useCallback(async () => {
    const { data, error } = await supabase
      .from("paquetes_registro")
      .select(
        "id, tracking, estado, invoice_number, nombre_paqueteria, tipo_paquete, contenido, notas, notas_imagenes, issue_status, billing_subtotal, billing_tax, billing_total, approval_status, invoice_status, payment_method, payment_notes, payment_reference, payment_date, invoice_sent_at, customer_invoice_note, cubic_feet, prepaid_review_required, prepaid_review_status, creado_en, numero_cliente:numero_cliente_id (id, numero_cliente, nombre, email, puerto)",
      )
      .or("estado.ilike.%descargado%,estado.ilike.%entregado%")
      .not("billing_total", "is", null)
      .order("creado_en", { ascending: false });

    if (error) {
      console.error("Error cargarFacturas", error);
      setFacturasLoadError(error.message || "Invoices could not be loaded.");
      setFacturasLoaded(true);
      return;
    }

    if (data) {
      const visibleData = visibleShipments<any>(data);
      const packageIds = visibleData.map((row: any) => row.id).filter(Boolean);
      const [{ data: links }, { data: containers }, { data: checkins }] = packageIds.length
        ? await Promise.all([
            supabase.from("contenedor_paquetes").select("paquete_id, contenedor_id").in("paquete_id", packageIds),
            supabase.from("contenedores").select("id, codigo"),
            supabase.from("paquetes_checkin").select("paquete_id, parent_box_id, problema, problema_notas, cargos_adicionales, creado_en").in("paquete_id", packageIds).order("creado_en", { ascending: false }),
          ])
        : [{ data: [] }, { data: [] }, { data: [] }];
      const containerById = new Map((containers || []).map((container: any) => [container.id, container.codigo]));
      const containersByPackage = new Map<string, { ids: string[]; labels: string[] }>();
      (links || []).forEach((link: any) => {
        const current = containersByPackage.get(link.paquete_id) || { ids: [], labels: [] };
        current.ids.push(link.contenedor_id);
        current.labels.push(containerById.get(link.contenedor_id) || link.contenedor_id);
        containersByPackage.set(link.paquete_id, current);
      });
      const checkinByPackage = new Map<string, { parent_box_id?: string | null; problema?: boolean | null; problema_notas?: string | null; cargos_adicionales?: string | null }>();
      (checkins || []).forEach((checkin: any) => {
        if (!checkinByPackage.has(checkin.paquete_id)) {
          checkinByPackage.set(checkin.paquete_id, checkin);
        }
      });
      const mapped = visibleData.filter((row: any) => !checkinByPackage.get(row.id)?.parent_box_id).map((row: any) => ({
        id: row.id as string,
        tracking: (row.tracking as string) || "-",
        invoice_number: (row.invoice_number as string | null) ?? null,
        numero_cliente_id: row.numero_cliente?.id ?? row.numero_cliente_id ?? null,
        clienteNumero: row.numero_cliente?.numero_cliente ?? null,
        clienteNombre: row.numero_cliente?.nombre ?? null,
        clienteEmail: row.numero_cliente?.email ?? null,
        puerto: row.numero_cliente?.puerto ?? null,
        creado_en: row.creado_en ?? null,
        carrier: (row.nombre_paqueteria as string) || null,
        tipo_paquete: (row.tipo_paquete as string) || null,
        contenido: (row.contenido as string) || null,
        subtotal: (row.billing_subtotal as number | null) ?? null,
        tax: (row.billing_tax as number | null) ?? null,
        total: (row.billing_total as number | null) ?? null,
        approval_status: (row.approval_status as string | null) ?? null,
        invoice_status: (row.invoice_status as string | null) ?? null,
        notas: (row.notas as string | null) ?? null,
        problema: Boolean(checkinByPackage.get(row.id)?.problema),
        problema_notas: (checkinByPackage.get(row.id)?.problema_notas as string | null) ?? null,
        issue_status: (row.issue_status as string | null) ?? null,
        payment_method: (row.payment_method as string | null) ?? null,
        payment_notes: (row.payment_notes as string | null) ?? null,
        payment_reference: (row.payment_reference as string | null) ?? null,
        payment_date: (row.payment_date as string | null) ?? null,
        invoice_sent_at: (row.invoice_sent_at as string | null) ?? null,
        late_fee_applied: /late\s+fee\s*\(\s*5\s*%\s*\)/i.test(String(checkinByPackage.get(row.id)?.cargos_adicionales || "")),
        customer_invoice_note: (row.customer_invoice_note as string | null) ?? null,
        cubic_feet: (row.cubic_feet as number | null) ?? null,
        prepaid_review_required: Boolean(row.prepaid_review_required),
        prepaid_review_status: (row.prepaid_review_status as string | null) ?? null,
        containerIds: containersByPackage.get(row.id)?.ids || [],
        containerLabels: containersByPackage.get(row.id)?.labels || [],
      }));

      // En el panel admin mostramos todas las facturas posibles para paquetes descargados/entregados,
      // aunque todavía tengan montos en cero.
      try {
        const { summaries } = await fetchInvoiceDisplayGroups(mapped.map(row => row.id));
        const seen = new Set<string>();
        const grouped = mapped.filter(row => {
          const summary = summaries[row.id];
          const key = summary.group_id || [...summary.member_ids].sort().join(",");
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }).map(row => {
          const summary = summaries[row.id];
          const anchor = mapped.find(candidate => candidate.id === summary.anchor_id) || row;
          return { ...anchor, invoice_status: summary.invoice_status, displaySummary: summary };
        });
        setFacturas(grouped);
        setFacturasLoadError(null);
      } catch (error) {
        setFacturasLoadError(error instanceof Error ? error.message : "Invoice totals could not be verified.");
      }
      setFacturasLoaded(true);
    }
  }, []);
  const closeManualInvoice = () => {
    setIsManualInvoiceOpen(false);
    setManualInvoiceError(null);
    setManualInvoiceSaving(false);
    setManualInvoiceForm({ customerId: "", tracking: "", type: "PACKAGE", description: "", height: "", width: "", length: "", weight: "", charges: {}, taxEnabled: true });
    setManualInvoiceCatalogItem("");
    setManualInvoiceCatalogQuantity("1");
    setManualInvoiceCatalogLines([]);
    setManualInvoiceCustomDescription("");
    setManualInvoiceCustomQuantity("1");
    setManualInvoiceCustomPrice("");
    setManualInvoiceCustomLines([]);
  };
  const addManualInvoiceCatalogLine = () => {
    const quantity = Math.floor(Number(manualInvoiceCatalogQuantity));
    if (!manualInvoiceCatalogItem || !Number.isFinite(quantity) || quantity < 1) return;
    setManualInvoiceCatalogLines((previous) => {
      const existing = previous.find((line) => line.itemId === manualInvoiceCatalogItem);
      if (existing) return previous.map((line) => line.itemId === manualInvoiceCatalogItem ? { ...line, quantity: line.quantity + quantity } : line);
      return [...previous, { itemId: manualInvoiceCatalogItem, quantity }];
    });
    setManualInvoiceCatalogItem("");
    setManualInvoiceCatalogQuantity("1");
  };
  const addManualInvoiceCustomLine = () => {
    const description = manualInvoiceCustomDescription.trim().replace(/,/g, " ");
    const quantity = Math.floor(Number(manualInvoiceCustomQuantity));
    const unitPrice = Number(manualInvoiceCustomPrice);
    if (!description || !Number.isFinite(quantity) || quantity < 1 || !Number.isFinite(unitPrice) || unitPrice <= 0) return;
    setManualInvoiceCustomLines((previous) => [...previous, { description, quantity, unitPrice: Number(unitPrice.toFixed(2)) }]);
    setManualInvoiceCustomDescription("");
    setManualInvoiceCustomQuantity("1");
    setManualInvoiceCustomPrice("");
  };
  const createManualInvoice = async () => {
    const selectedQuantity = Math.floor(Number(manualInvoiceCatalogQuantity));
    const pendingCatalogLines = manualInvoiceCatalogItem && Number.isFinite(selectedQuantity) && selectedQuantity >= 1
      ? [...manualInvoiceCatalogLines.filter((line) => line.itemId !== manualInvoiceCatalogItem), { itemId: manualInvoiceCatalogItem, quantity: selectedQuantity }]
      : manualInvoiceCatalogLines;
    if (!manualInvoiceForm.customerId) {
      setManualInvoiceError("Select a customer for the invoice.");
      return;
    }
    const selectedCharges = Object.entries(manualInvoiceForm.charges);
    const invalidCharge = selectedCharges.find(([label, amount]) => !Number.isFinite(Number(amount)) || Number(amount) <= 0);
    if (invalidCharge) {
      setManualInvoiceError(`Enter a valid amount for ${invalidCharge[0]}.`);
      return;
    }
    if (selectedCharges.length === 0 && pendingCatalogLines.length === 0 && manualInvoiceCustomLines.length === 0) {
      setManualInvoiceError("Add a catalog item, operational extra, or custom line item.");
      return;
    }
    setManualInvoiceSaving(true);
    setManualInvoiceError(null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Your admin session has expired. Please sign in again.");
      const response = await fetch("/api/staff-invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          customer_id: manualInvoiceForm.customerId || null,
          tracking: manualInvoiceForm.tracking.trim() || undefined,
          description: manualInvoiceForm.description.trim(),
          additional_charges: [...selectedCharges.map(([label, amount]) => `${label} (+$${Number(amount).toFixed(2)})`), ...pendingCatalogLines.map((line) => {
            const item = configuredCatalogItems.find((candidate) => candidate.id === line.itemId);
            return item ? formatCatalogCharge(item, line.quantity) : null;
          }).filter((charge): charge is string => Boolean(charge))].join(", ") || null,
          custom_items: manualInvoiceCustomLines,
          tax_enabled: manualInvoiceForm.taxEnabled,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Could not create invoice.");
      await cargarFacturas();
      setActiveInvoiceTab(manualInvoiceForm.description.trim() ? "sinAprobar" : "aprobadas");
      closeManualInvoice();
    } catch (error) {
      setManualInvoiceError(error instanceof Error ? error.message : "Could not create invoice.");
      setManualInvoiceSaving(false);
    }
  };

  const updateFacturaEnEstado = (id: string, partial: Partial<Factura>) => {
    setFacturas((prev) =>
      prev.map((f) => (f.id === id ? { ...f, ...partial } : f)),
    );
  };

  useEffect(() => {
    cargarPersonal();
    cargarClientes();
    cargarPedidos();
    cargarFacturas();
    cargarLeads();

    const pedidoSubscription = supabase
      .channel("realtime-pedidos")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "paquetes_registro" },
        () => {
          cargarPedidos();
          cargarFacturas();
        },
      )
      .subscribe();

    const checkinSubscription = supabase
      .channel("realtime-pedido-checkins")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "paquetes_checkin" },
        () => {
          void cargarPedidos();
          void cargarFacturas();
        },
      )
      .subscribe();

    const containerLinkSubscription = supabase
      .channel("realtime-pedido-container-links")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "contenedor_paquetes" },
        () => { void cargarPedidos(); },
      )
      .subscribe();

    const containerSubscription = supabase
      .channel("realtime-pedido-containers")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "contenedores" },
        () => { void cargarPedidos(); },
      )
      .subscribe();

    const clienteSubscription = supabase
      .channel("realtime-numero-cliente")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "numero_cliente" },
        () => {
          cargarClientes();
        },
      )
      .subscribe();
    const signupSubscription = supabase.channel('realtime-customer-signups').on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'numero_cliente' }, (payload) => {
      setAdminNotice(`New customer account created: ${(payload.new as any).nombre || 'customer'}`);
    }).subscribe();
    const leadSubscription = supabase.channel('realtime-customer-leads').on('postgres_changes', { event: '*', schema: 'public', table: 'customer_leads' }, () => {
      void cargarLeads();
    }).subscribe();

    return () => {
      supabase.removeChannel(pedidoSubscription);
      supabase.removeChannel(checkinSubscription);
      supabase.removeChannel(containerLinkSubscription);
      supabase.removeChannel(containerSubscription);
      supabase.removeChannel(clienteSubscription);
      supabase.removeChannel(signupSubscription);
      supabase.removeChannel(leadSubscription);
    };
  }, [cargarPersonal, cargarClientes, cargarPedidos, cargarFacturas, cargarLeads]);

  useEffect(() => {
    if (activeTab === "portal") void cargarPortalEvents();
    if (activeTab === "leads") void cargarLeads();
  }, [activeTab, cargarLeads, cargarPortalEvents]);

  useEffect(() => {
    if (activeTab !== "scannerDevices") return;
    const interval = window.setInterval(() => { void cargarScannerSessions(); }, 10000);
    return () => window.clearInterval(interval);
  }, [activeTab, cargarScannerSessions]);

  useEffect(() => {
    if (activeTab !== "activityLogs") return;
    const refresh = () => { if (document.visibilityState === "visible") void cargarStaffActionLogs(); };
    const interval = window.setInterval(refresh, 10000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [activeTab, cargarStaffActionLogs]);

  useEffect(() => {
    const interval = setInterval(() => {
      if (activeTab === "pedidos" || activeTab === "track" || activeTab === "incidencias") {
        cargarPedidos();
      } else if (activeTab === "facturas") {
        cargarFacturas();
      } else if (activeTab === "leads") {
        cargarLeads();
      } else if (activeTab === "portal") {
        cargarPortalEvents();
      }
    }, 10000);

    return () => clearInterval(interval);
  }, [activeTab, cargarPedidos, cargarFacturas, cargarLeads, cargarPortalEvents]);

  const actualizarLead = async (id: string, changes: Partial<Lead>) => {
    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData.session?.access_token;
    if (!token) return;
    const estado = changes.status === 'CONTACTED' ? 'contactado' : changes.status === 'CLOSED' ? 'cerrado' : changes.status === 'SPAM' ? 'spam' : 'nuevo';
    const response = await fetch('/api/admin/leads', { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id, estado }) });
    if (!response.ok) { setAdminNotice('Unable to update customer lead'); return; }
    setLeads((prev) => prev.map((lead) => lead.id === id ? { ...lead, ...changes } : lead));
  };

  const handleAdminChangeApproval = async (
    factura: Factura,
    status: 'APPROVED' | 'PENDING',
  ) => {
    const { error } = await supabase
      .from('paquetes_registro')
      .update({ approval_status: status })
      .eq('id', factura.id);

    if (error) {
      alert(error.message || 'Could not update invoice approval');
      return;
    }

    updateFacturaEnEstado(factura.id, { approval_status: status });
  };

  const handleAdminChangeInvoiceStatus = async (
    factura: Factura,
    status: 'PENDING' | 'SENT' | 'PAID' | 'OVERDUE',
  ) => {
    const { error } = await supabase
      .from('paquetes_registro')
      .update({ invoice_status: status })
      .eq('id', factura.id);

    if (error) {
      alert(error.message || 'Could not update the invoice status');
      return;
    }

    updateFacturaEnEstado(factura.id, { invoice_status: status });
  };

  const handleAdminEditInvoiceAddOns = async (factura: Factura) => {
    const { data: checkin } = await supabase.from("paquetes_checkin").select("id, cargos_adicionales").eq("paquete_id", factura.id).order("creado_en", { ascending: false }).limit(1).maybeSingle();
    if (!checkin) { alert("No check-in record exists for this invoice yet."); return; }
    setInvoiceAddOnType("");
    setInvoiceAddOnAmount("");
    setInvoiceDiscountCode("");
    setEditingInvoiceAddOns(factura);
  };

  const saveAdminInvoiceAddOn = async () => {
    if (!editingInvoiceAddOns || !invoiceAddOnType) return;
    if (invoiceAddOnType === "Discount") {
      if (!invoiceDiscountCode) { alert("Select a discount and percentage."); return; }
      const { data: sessionData } = await supabase.auth.getSession();
      const response = await fetch("/api/invoice-catalog", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${sessionData.session?.access_token || ""}` },
        body: JSON.stringify({ shipment_id: editingInvoiceAddOns.id, discount_action: "apply", discount_code: invoiceDiscountCode }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) { alert(payload.error || "Could not apply the discount."); return; }
      updateFacturaEnEstado(editingInvoiceAddOns.id, { subtotal: Number(payload.subtotal), tax: Number(payload.tax), total: Number(payload.total) });
      setEditingInvoiceAddOns(null);
      await cargarFacturas();
      setPaymentReload(current => current + 1);
      return;
    }
    const amount = Number(invoiceAddOnAmount);
    if (!Number.isFinite(amount) || amount <= 0) { alert("Enter an amount greater than zero."); return; }
    const isReduction = invoiceAddOnType === "Customer credit";
    const { data: sessionData } = await supabase.auth.getSession();
    const response = await fetch("/api/invoice-catalog", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${sessionData.session?.access_token || ""}` },
      body: JSON.stringify({ shipment_id: editingInvoiceAddOns.id, adjustment_amount: isReduction ? -amount : amount, adjustment_description: invoiceAddOnType, expected_total: editingInvoiceAddOns.total }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) { alert(payload.error || "Could not update invoice add-on"); return; }
    setEditingInvoiceAddOns(null);
    await cargarFacturas();
    setPaymentReload(current => current + 1);
  };

  const reviewAdminInvoiceHandling = async (factura: Factura) => {
    if (!isAdmin) return;
    try {
      const canonical = await fetchInvoiceDisplayGroups([factura.id]);
      if (canonical.summaries[factura.id].paid > 0) { alert("A paid or partially paid invoice cannot be changed."); return; }
      const items = canonical.invoiceItems[factura.id];
      if (items.length > 1) {
        const selection = window.prompt(`Choose the shipment number to review. Only the selected shipment will change.\n${items.map((item, index) => `${index + 1}. ${item.tracking} — ${item.typeLabel}`).join("\n")}`);
        if (selection == null) return;
        const index = Number(selection) - 1;
        if (!Number.isInteger(index) || !items[index]) { alert("Choose a shipment number from the list."); return; }
        const item = items[index];
        factura = { ...factura, id: item.id, tracking: item.tracking, subtotal: item.subtotal, tax: item.tax, total: item.total };
      }
    } catch (error) { alert(error instanceof Error ? error.message : "Invoice membership could not be verified"); return; }
    const baseText = window.prompt("Enter the verified base charge for this shipment only, excluding fixed extras. This is an explicit historical billing review, not a group total.");
    if (baseText == null || !baseText.trim()) return;
    const rateText = window.prompt("Handling percentage for this invoice", String(invoicePricingSettings.handling_fee_percent));
    if (rateText == null || !rateText.trim()) return;
    const enabledText = window.prompt("Apply handling? Enter yes to apply or no for an explicit administrator waiver.");
    if (enabledText == null) return;
    const base = Number(baseText);
    const percent = Number(rateText);
    const decision = enabledText.trim().toLowerCase();
    if (!Number.isFinite(base) || base < 0 || !Number.isFinite(percent) || percent < 0 || percent > 100 || !["yes", "no"].includes(decision)) { alert("Enter a valid base, percentage from 0 to 100, and yes or no."); return; }
    if (!window.confirm(`Review ${factura.invoice_number || factura.tracking}: base $${base.toFixed(2)}, handling ${decision === "yes" ? `${percent}%` : "waived"}. Existing extras remain unchanged. This changes the selected unpaid shipment only. Continue?`)) return;
    const { data } = await supabase.auth.getSession();
    const response = await fetch("/api/invoice-catalog", { method: "PATCH", headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token || ""}` }, body: JSON.stringify({ shipment_id: factura.id, expected_total: factura.total, billing_review: { base, rate: percent / 100, handling_enabled: decision === "yes" } }) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) { alert(payload.error || "The invoice review could not be saved"); return; }
    await cargarFacturas();
    setPaymentReload(current => current + 1);
  };

  const handleAdminApplyLateFee = async (factura: Factura) => {
    const { data: sessionData } = await supabase.auth.getSession();
    const response = await fetch("/api/admin/invoice-late-fee", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${sessionData.session?.access_token || ""}` },
      body: JSON.stringify({ invoice_id: factura.id }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) { alert(body.error || "Could not apply the late fee."); return; }
    const updated = body.invoice || {};
    updateFacturaEnEstado(factura.id, {
      subtotal: Number(updated.billing_subtotal ?? factura.subtotal ?? 0),
      total: Number(updated.billing_total ?? factura.total ?? 0),
      late_fee_applied: true,
    });
    setPaymentReload((current) => current + 1);
    await cargarFacturas();
    alert(`Late fee applied: $${Number(updated.late_fee_amount || 0).toFixed(2)}`);
  };

  const handleAdminSendInvoice = async (factura: Factura) => {
    if (!factura.clienteEmail) { alert("This customer does not have an email address."); return; }
    const { data: checkin } = await supabase.from("paquetes_checkin").select("cargos_adicionales, consolidacion").eq("paquete_id", factura.id).order("creado_en", { ascending: false }).limit(1).maybeSingle();
    const extraCharges = String(checkin?.cargos_adicionales || "").split(",").map((item) => item.trim()).filter(Boolean);
    const { data: sessionData } = await supabase.auth.getSession();
    const response = await fetch("/api/send-invoice", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${sessionData.session?.access_token || ""}` }, body: JSON.stringify({ to: factura.clienteEmail, subject: `Invoice for ${factura.clienteNombre || factura.tracking}`, clientName: factura.clienteNombre, clientNumber: factura.clienteNumero, tracking: factura.tracking, typeLabel: factura.tipo_paquete || "Shipment", contents: factura.contenido, customerInvoiceNote: factura.customer_invoice_note, subtotal: factura.subtotal || 0, tax: factura.tax || 0, total: factura.total || 0, extraCharges, isConsolidationBox: Boolean(checkin?.consolidacion) }) });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) { alert(body.error || "Could not send invoice"); return; }
    await cargarFacturas();
    setPaymentReload(current => current + 1);
    alert("Invoice emailed successfully.");
  };
  useEffect(() => {
    if (!invoicePrintData || !invoicePrintWindowRef.current) return;
    const printWindow = invoicePrintWindowRef.current;
    const template = document.getElementById("admin-invoice-print-template");
    if (!template) return;
    printWindow.document.open();
    printWindow.document.write(`<!doctype html><html><head><title>Caribex Invoice ${invoicePrintData.tracking}</title><style>@page{size:auto;margin:14mm}body{font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#111827;margin:0;background:#fff}#invoice{max-width:820px;margin:0 auto;padding:12px}img{max-width:100%}table{width:100%;border-collapse:collapse}th,td{padding:6px 0}button{display:none}</style></head><body><main id="invoice">${template.innerHTML}</main><script>window.onload=function(){window.focus();window.print();}</script></body></html>`);
    printWindow.document.close();
    invoicePrintWindowRef.current = null;
    setInvoicePrintData(null);
  }, [invoicePrintData]);

  const printInvoice = async (factura: Factura) => {
    const printWindow = window.open("", "_blank", "width=900,height=900");
    if (!printWindow) { alert("Please allow pop-ups to print the invoice."); return; }
    printWindow.document.write("<p style='font-family:system-ui;padding:32px'>Preparing invoice…</p>");
    let canonical;
    try { canonical = await fetchInvoiceDisplayGroups([factura.id]); }
    catch (error) { printWindow.close(); alert(error instanceof Error ? error.message : "Invoice totals could not be verified"); return; }
    const { data: checkin } = await supabase
      .from("paquetes_checkin")
      .select("cargos_adicionales, consolidacion, parent_box_id")
      .eq("paquete_id", factura.id)
      .order("creado_en", { ascending: false })
      .limit(1)
      .maybeSingle();
    const consolidated = !checkin?.parent_box_id && /\b(box|caja)\b/i.test(factura.tipo_paquete || "")
      ? await loadConsolidatedInvoicePackages(supabase, factura.id)
      : [];
    invoicePrintWindowRef.current = printWindow;
    setInvoicePrintData({
      invoiceItems: canonical.invoiceItems[factura.id],
      invoiceNumber: canonical.summaries[factura.id].invoice_number,
      clientName: factura.clienteNombre,
      clientNumber: factura.clienteNumero,
      tracking: factura.tracking,
      carrier: factura.carrier,
      typeLabel: checkin?.parent_box_id && String(factura.tipo_paquete || "").toUpperCase() === "PACKAGE" ? "Consolidated package" : factura.tipo_paquete || "Shipment",
      contents: factura.contenido,
      extraCharges: String(checkin?.cargos_adicionales || "").split(",").map((item) => item.trim()).filter(Boolean),
      isConsolidationBox: Boolean(checkin?.consolidacion) && !checkin?.parent_box_id,
      consolidatedPackagesCount: consolidated?.length || 0,
      consolidatedPackages: consolidated,
      billingSubtotal: factura.subtotal,
      billingTax: factura.tax,
      billingTotal: factura.total,
      serviceDate: factura.creado_en,
    });
  };

  const openInvoiceSummary = (factura: Factura) => {
    const ledger = paymentBalances[factura.id];
    setTrackInvoiceSummary({ id: factura.id, tracking: factura.tracking, clientName: factura.clienteNombre, clientNumber: factura.clienteNumero, carrier: factura.carrier, typeLabel: factura.tipo_paquete || "Shipment", contents: factura.contenido, billingSubtotal: factura.subtotal, billingTax: factura.tax, billingTotal: factura.total, serviceDate: factura.creado_en, approvalStatus: factura.approval_status || "PENDING", paymentStatus: factura.invoice_status === "PAID" ? "Paid" : "Not paid", paidAmount: ledger?.paid ?? null, balanceAmount: ledger?.balance ?? null, container: factura.containerLabels?.filter(Boolean).join(", ") || "-" });
  };

  const openActualInvoice = async (factura: Factura) => {
    setActualInvoicePreviewLoading(true);
    setActualInvoicePreview({ clientName: factura.clienteNombre, clientNumber: factura.clienteNumero, invoiceNumber: factura.invoice_number, clientEmail: factura.clienteEmail, tracking: factura.tracking, carrier: factura.carrier, typeLabel: factura.tipo_paquete || "Shipment", contents: factura.contenido, billingSubtotal: factura.subtotal, billingTax: factura.tax, billingTotal: factura.total, serviceDate: factura.creado_en, invoiceStatus: factura.invoice_status });
    try {
    const canonical = await fetchInvoiceDisplayGroups([factura.id]);
    const { data: checkin } = await supabase.from("paquetes_checkin").select("alto, ancho, largo, cargos_adicionales, consolidacion, parent_box_id").eq("paquete_id", factura.id).order("creado_en", { ascending: false }).limit(1).maybeSingle();
    const consolidated = !checkin?.parent_box_id && /\b(box|caja)\b/i.test(factura.tipo_paquete || "") ? await loadConsolidatedInvoicePackages(supabase, factura.id) : [];
    const dimensions = [checkin?.largo, checkin?.ancho, checkin?.alto].map(Number);
    setActualInvoicePreview({ invoiceItems: canonical.invoiceItems[factura.id], clientName: factura.clienteNombre, clientNumber: factura.clienteNumero, invoiceNumber: canonical.summaries[factura.id].invoice_number, clientEmail: factura.clienteEmail, tracking: factura.tracking, carrier: factura.carrier, typeLabel: checkin?.parent_box_id && String(factura.tipo_paquete || "").toUpperCase() === "PACKAGE" ? "Consolidated package" : factura.tipo_paquete || "Shipment", boxSize: dimensions.every((value) => Number.isFinite(value) && value > 0) ? dimensions.join(" x ") : null, contents: factura.contenido, extraCharges: String(checkin?.cargos_adicionales || "").split(",").map((item) => item.trim()).filter(Boolean), isConsolidationBox: Boolean(checkin?.consolidacion) && !checkin?.parent_box_id, consolidatedPackagesCount: consolidated?.length || 0, consolidatedPackages: consolidated, billingSubtotal: factura.subtotal, billingTax: factura.tax, billingTotal: factura.total, serviceDate: factura.creado_en, invoiceStatus: canonical.summaries[factura.id].invoice_status, paymentMethod: factura.payment_method, paymentNotes: factura.payment_notes, paymentReference: factura.payment_reference, paymentDate: factura.payment_date, invoiceSentAt: factura.invoice_sent_at, lateFeeApplied: factura.late_fee_applied });
    } catch (error) { setActualInvoicePreview(null); alert(error instanceof Error ? error.message : "Invoice totals could not be verified"); }
    finally { setActualInvoicePreviewLoading(false); }
  };

  const openConfirmPayInvoice = (factura: Factura) => {
    setPaymentDialogMode("record");
    setPaymentDialogInvoice(factura);
  };

  const handleConfirmPayInvoice = async () => {
    if (pendingPayInvoice) openConfirmPayInvoice(pendingPayInvoice);
    setPendingPayInvoice(null);
  };

  const handlePaymentChanged = (summary: PaymentSummary) => {
    setPaymentBalances((current) => ({ ...current, [summary.invoice_id]: { paid: Number(summary.paid), balance: Number(summary.balance) } }));
    updateFacturaEnEstado(summary.invoice_id, { invoice_status: summary.invoice_status });
    setPaymentReload((current) => current + 1);
    void cargarFacturas();
  };

  const handleRemoveAccess = async (id: string) => {
    if (!window.confirm("Revoke this staff member’s access?")) return;

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const resp = await fetch("/api/personal/remove-access", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ id }),
      });

      const json = await resp.json();
      if (!resp.ok) {
        alert(json.error || "Could not revoke access");
        return;
      }

      await cargarPersonal();
    } catch (err: any) {
      alert(err?.message || "Network error while revoking access");
    }
  };

  const handleDeleteUser = async (id: string) => {
    if (!window.confirm("Permanently delete this user (staff profile and authentication account)?")) return;

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const resp = await fetch("/api/personal/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ id }),
      });

      const json = await resp.json();
      if (!resp.ok) {
        alert(json.error || "Could not delete the user");
        return;
      }

      await cargarPersonal();
    } catch (err: any) {
      alert(err?.message || "Network error while deleting the user");
    }
  };

  const handleEliminarCliente = async (clienteId: string) => {
    if (!window.confirm("Delete this customer and all of their shipments?")) return;

    try {
      await supabase.from("paquetes_checkin").delete().eq("numero_cliente_id", clienteId);
      await supabase.from("paquetes_registro").delete().eq("numero_cliente_id", clienteId);

      const { error } = await supabase
        .from("numero_cliente")
        .delete()
        .eq("id", clienteId);

      if (error) {
        alert(error.message || "Could not delete the customer");
        return;
      }

      await cargarClientes();
      await cargarPedidos();
    } catch (err: any) {
      alert(err?.message || "Network error while deleting the customer");
    }
  };

  // Iconos SVG específicos para cada sección
  const IconUsers = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
      <circle cx="9" cy="7" r="4"></circle>
      <path d="M23 21v-2a4 4 0 0 0-3-3.87"></path>
      <path d="M16 3.13a4 4 0 0 1 0 7.75"></path>
    </svg>
  );

  const IconBriefcase = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="7" width="20" height="14" rx="2" ry="2"></rect>
      <path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"></path>
    </svg>
  );

  return (
    <div className={`dashboard-root ${activeTab === 'facturas' ? 'dashboard-root--invoices' : ''} ${activeTab === 'leads' ? 'dashboard-root--leads' : ''} ${activeTab === 'containers' ? 'dashboard-root--containers' : ''} ${activeTab === 'scannerDevices' ? 'dashboard-root--scanner-devices' : ''} ${activeTab === 'crm' ? 'dashboard-root--crm' : ''}`}>
      <style suppressHydrationWarning>{`
        :root {
          --bg-main: #c9e1f3;
          --primary-blue: #2563eb;
          --success-green: #166534;
          --success-bg: #dcfce7;
          --text-dark: #0f172a;
          --text-muted: #64748b;
          --white: #ffffff;
          --border: #eef2f6;
          --radius: 24px;
        }

        body {
          margin: 0;
          font-family: 'Inter', -apple-system, system-ui, sans-serif;
          background-color: var(--bg-main);
          color: var(--text-dark);
          -webkit-font-smoothing: antialiased;
        }

        .dashboard-root {
          min-height: 100vh;
          padding: 32px clamp(18px, 4vw, 56px) 56px 310px;
          max-width: 1480px;
          margin: 0 auto;
        }

        .dashboard-root--invoices {
          max-width: 1900px;
        }
        .shipments-overview-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 1rem;
        }
        @media (max-width: 640px) {
          .shipments-overview-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @media (max-width: 420px) {
          .shipments-overview-grid { grid-template-columns: minmax(0, 1fr); }
        }
        .dashboard-root--crm {
          max-width: none;
        }
        .dashboard-root--crm .data-card {
          box-sizing: border-box;
          width: 100%;
          min-width: 0;
          max-width: none;
          padding: 14px 0;
        }
        .dashboard-root--crm .caribex-crm-main {
          padding-left: .5rem;
          padding-right: .5rem;
        }
        @media (min-width: 801px) {
          .dashboard-root--crm {
            padding-left: 278px;
            padding-right: 14px;
          }
        }
        .dashboard-root--leads {
          max-width: 1900px;
        }
        .dashboard-root--containers {
          max-width: 1900px;
        }
        .dashboard-root--scanner-devices {
          max-width: 1900px;
        }

        .admin-sidebar {
          position: fixed;
          inset: 0 auto 0 0;
          z-index: 20;
          width: 264px;
          padding: 24px 16px;
          overflow-y: auto;
          background: #ffffff;
          border-right: 1px solid #e2e8f0;
          box-shadow: 8px 0 24px rgba(15, 23, 42, 0.06);
        }

        .admin-sidebar-brand {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 0 8px 22px;
          margin-bottom: 18px;
          border-bottom: 1px solid #eef2f6;
        }

        .admin-sidebar-brand img {
          width: 218px;
          height: 96px;
          object-fit: contain;
        }

        .admin-sidebar-slogan {
          display: block;
          margin-top: 6px;
          color: #065f46;
          font-size: 0.92rem;
          font-weight: 800;
          letter-spacing: 0.1em;
          text-transform: uppercase;
        }

        .admin-sidebar-brand strong {
          display: block;
          color: #0f172a;
          font-size: 0.92rem;
          line-height: 1.15;
        }

        .admin-sidebar-brand span {
          display: block;
          margin-top: 3px;
          color: #64748b;
          font-size: 0.7rem;
        }

        .admin-sidebar-group {
          margin-bottom: 18px;
        }

        .admin-sidebar-group-title {
          display: flex;
          align-items: center;
          justify-content: space-between;
          width: 100%;
          margin-bottom: 5px;
          padding: 9px 10px;
          border: 0;
          border-radius: 0.6rem;
          background: #c9e1f3;
          color: #123b5d;
          font-size: 0.64rem;
          font-weight: 800;
          letter-spacing: 0.1em;
          text-align: left;
          text-transform: uppercase;
          cursor: pointer;
        }

        .admin-sidebar-items {
          display: grid;
          gap: 4px;
        }

        .admin-sidebar-item {
          display: flex;
          align-items: center;
          gap: 10px;
          width: 100%;
          min-height: 42px;
          padding: 9px 11px;
          border: 1px solid transparent;
          border-radius: 10px;
          background: transparent;
          color: #475569;
          font-size: 0.84rem;
          font-weight: 600;
          text-align: left;
          cursor: pointer;
          transition: background 160ms ease, color 160ms ease, border-color 160ms ease;
        }

        .admin-sidebar-item:hover {
          background: #f8fafc;
          color: #0f172a;
        }

        .admin-sidebar-item.active {
          background: #eff6ff;
          border-color: #bfdbfe;
          color: #1d4ed8;
          box-shadow: 0 4px 12px rgba(37, 99, 235, 0.12);
        }

        .admin-sidebar-item--customers.active { background: #f5f3ff; border-color: #ddd6fe; color: #6d28d9; }
        .admin-sidebar-item--billing.active { background: #fffbeb; border-color: #fde68a; color: #92400e; }
        .admin-sidebar-item--admin.active { background: #fdf2f8; border-color: #fbcfe8; color: #9d174d; }

        .admin-sidebar-item .count-badge {
          margin-left: auto;
          font-size: 0.72rem;
        }

        @media (max-width: 800px) {
          .dashboard-root {
            padding: 18px 14px 40px;
          }

          .admin-sidebar {
            position: static;
            width: auto;
            margin: -18px -14px 18px;
            padding: 16px 14px;
            border-right: 0;
            border-bottom: 1px solid #e2e8f0;
            box-shadow: 0 8px 18px rgba(15, 23, 42, 0.06);
          }

          .admin-sidebar-brand {
            padding-bottom: 14px;
            margin-bottom: 14px;
          }

          .admin-sidebar-group {
            margin-bottom: 10px;
          }
        }

        .admin-brand {
          display: flex;
          align-items: center;
          gap: 14px;
        }

        .admin-brand-logo {
          width: 156px;
          height: 70px;
          display: flex;
          align-items: center;
          justify-content: center;
          border-radius: 18px;
          background: var(--white);
          border: 1px solid var(--border);
          box-shadow: 0 8px 18px rgba(15, 23, 42, 0.08);
          overflow: hidden;
          flex: 0 0 auto;
        }

        .admin-brand-logo img {
          width: 148px;
          height: 65px;
          object-fit: contain;
        }

        .admin-brand-slogan {
          display: inline-block;
          margin-top: 9px;
          padding: 8px 16px;
          border: 1px solid #34d399;
          border-radius: 7px;
          background: #a7f3d0;
          color: #064e3b;
          font-size: 1.12rem;
          font-weight: 900;
          letter-spacing: 0.12em;
          text-transform: uppercase;
        }

        /* Header Style */
        .page-header {
          margin-bottom: 28px;
          padding: 22px 24px;
          background: rgba(255, 255, 255, 0.82);
          border: 1px solid var(--border);
          border-radius: 22px;
          box-shadow: 0 8px 24px rgba(15, 23, 42, 0.05);
        }

        .page-header h1 {
          font-size: clamp(1.7rem, 3vw, 2.25rem);
          margin: 0;
          font-weight: 700;
          color: var(--text-dark);
          letter-spacing: -0.02em;
        }

        .page-header p {
          color: var(--text-muted);
          margin: 8px 0 0;
          font-size: 1rem;
        }

        .page-header,
        .data-card {
          min-width: 0;
        }

        /* Compact icon-toolbar navigation inspired by the reference layout */
        .tabs-container {
          position: relative;
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          align-items: stretch;
          gap: 6px;
          margin: 0 0 28px;
          padding: 12px 10px;
          overflow: visible;
          border: 1px solid #e2e8f0;
          border-radius: 16px;
          background: #ffffff;
          box-shadow: 0 10px 24px rgba(15, 23, 42, 0.08);
        }

        .admin-nav-group {
          min-width: 0;
          padding: 4px;
          border-right: 1px solid #eef2f6;
        }

        .admin-nav-group:last-child {
          border-right: 0;
        }

        .admin-nav-label {
          display: flex;
          align-items: center;
          min-height: 24px;
          margin: 0 2px 6px;
          color: #64748b;
          font-size: 0.62rem;
          font-weight: 800;
          letter-spacing: 0.1em;
          text-transform: uppercase;
        }

        .admin-nav-section-toggle {
          width: 100%;
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0;
          border: 0;
          background: transparent;
          cursor: pointer;
          text-align: left;
        }

        .admin-nav-section-toggle .admin-nav-label {
          margin-bottom: 0;
          justify-content: center;
          width: 100%;
        }

        .nav-chevron {
          color: #94a3b8;
          transition: transform 0.2s ease;
        }

        .nav-chevron.is-open {
          transform: rotate(180deg);
        }

        .admin-nav-buttons {
          display: flex;
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(78px, 1fr));
          flex-wrap: wrap;
          gap: 5px;
          overflow: visible;
          padding: 0;
        }

        .tab-pill {
          width: 100%;
          min-width: 0;
          justify-content: center;
          min-height: 70px;
          padding: 8px 5px;
          border-radius: 12px;
          background: var(--white);
          border: 1px solid transparent;
          font-size: 0.66rem;
          font-weight: 500;
          color: var(--text-muted);
          cursor: pointer;
          display: flex;
          align-items: center;
          flex-direction: column;
          gap: 5px;
          transition: all 0.2s ease;
          box-shadow: 0 2px 4px rgba(0,0,0,0.02);
        }

        .tab-pill:hover {
          background: #f8fafc;
        }

        .tab-pill.active {
          background: var(--white);
          color: var(--success-green);
          border: 1px solid var(--success-bg);
          box-shadow: 0 4px 12px rgba(22, 101, 52, 0.08);
        }

        .count-badge {
          font-weight: 600;
          color: #000;
          margin-left: 4px;
          background: #f1f5f9;
          padding: 2px 8px;
          border-radius: 8px;
          font-size: 0.85rem;
        }

        .tab-pill.active .count-badge {
          background: var(--success-bg);
          color: var(--success-green);
        }

        .tab-pill--operations.active { color: #1d4ed8; border-color: #93c5fd; background: #eff6ff; box-shadow: 0 4px 12px rgba(29, 78, 216, 0.18); }
        .tab-pill--customers.active { color: #15803d; border-color: #86efac; background: #f0fdf4; box-shadow: 0 4px 12px rgba(21, 128, 61, 0.18); }
        .tab-pill--billing.active { color: #b45309; border-color: #fcd34d; background: #fffbeb; box-shadow: 0 4px 12px rgba(180, 83, 9, 0.18); }
        .tab-pill--admin.active { color: #7e22ce; border-color: #d8b4fe; background: #faf5ff; box-shadow: 0 4px 12px rgba(126, 34, 206, 0.18); }
        .tab-pill--operations.active .count-badge { background: #dbeafe; color: #1d4ed8; }
        .tab-pill--customers.active .count-badge { background: #dcfce7; color: #15803d; }
        .tab-pill--billing.active .count-badge { background: #fef3c7; color: #92400e; }
        .tab-pill--admin.active .count-badge { background: #f3e8ff; color: #7e22ce; }

        @media (max-width: 1100px) {
          .tabs-container { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .admin-nav-group:nth-child(2) { border-right: 0; }
        }

        @media (max-width: 640px) {
          .tabs-container { margin-bottom: 20px; }
          .tabs-container { grid-template-columns: 1fr; }
          .admin-nav-group { border-right: 0; border-bottom: 1px solid #eef2f6; }
          .admin-nav-group:last-child { border-bottom: 0; }
          .tab-pill { min-height: 62px; }
          .page-header, .data-card { margin-bottom: 20px; }
        }

        /* Contenedor Principal de Información */
        .data-card {
          background: var(--white);
          border-radius: var(--radius);
          box-shadow: 0 1px 3px rgba(0,0,0,0.05), 0 10px 15px -5px rgba(0,0,0,0.02);
          padding: 32px;
          border: 1px solid rgba(0,0,0,0.02);
        }

        .data-card--invoices {
          padding: 24px;
        }

        .data-card--activity {
          min-width: 0;
          max-width: 100%;
          container-type: inline-size;
        }

        .data-card--scanner-devices {
          min-width: 0;
          max-width: 100%;
          padding: 32px;
          container-type: inline-size;
        }

        .data-card--scanner-devices .activity-logs-table {
          min-width: 1120px;
        }

        .activity-logs-table-wrap {
          width: 100%;
          max-width: 100%;
          overflow-x: auto;
          overflow-y: visible;
          -webkit-overflow-scrolling: touch;
        }

        .activity-logs-table {
          width: 100%;
          min-width: 1180px;
        }

        .admin-updates-table {
          min-width: 0;
          table-layout: fixed;
        }

        .admin-updates-table col:nth-child(1) { width: 10%; }
        .admin-updates-table col:nth-child(2) { width: 16%; }
        .admin-updates-table col:nth-child(3) { width: 15%; }
        .admin-updates-table col:nth-child(4) { width: 16%; }
        .admin-updates-table col:nth-child(5) { width: 33%; }
        .admin-updates-table col:nth-child(6) { width: 10%; }

        .admin-updates-table th,
        .admin-updates-table td {
          white-space: normal;
          overflow-wrap: anywhere;
          word-break: normal;
          vertical-align: top;
        }

        @container (max-width: 1180px) {
          .activity-logs-table-wrap { overflow: visible; }
          .activity-logs-table { min-width: 0; border-collapse: separate; border-spacing: 0; }
          .activity-logs-table thead { display: none; }
          .activity-logs-table tbody { display: grid; gap: .75rem; }
          .activity-logs-table tbody tr {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            overflow: hidden;
            border: 1px solid #dbe4ed;
            border-radius: .8rem;
            background: #fff;
          }
          .activity-logs-table tbody td {
            display: grid;
            grid-template-columns: minmax(88px, .55fr) minmax(0, 1.45fr);
            gap: .5rem;
            min-width: 0;
            padding: .62rem .7rem;
            border: 0;
            border-top: 1px solid #eef2f7;
            overflow-wrap: anywhere;
            word-break: break-word;
          }
          .activity-logs-table tbody td::before {
            content: attr(data-label);
            color: #64748b;
            font-size: .75rem;
            font-weight: 750;
          }
          .activity-logs-table tbody td:nth-child(-n+2) { border-top: 0; }
          .activity-logs-table tbody td:last-child { grid-column: 1 / -1; }
        }

        @container (max-width: 640px) {
          .activity-logs-table tbody tr { grid-template-columns: minmax(0, 1fr); }
          .activity-logs-table tbody td:last-child { grid-column: auto; }
        }

        .card-header-inner {
          display: flex;
          flex-direction: column;
          gap: 4px;
          margin-bottom: 24px;
        }

        .card-header-inner h3 {
          margin: 0;
          font-size: 1.25rem;
          font-weight: 700;
          display: flex;
          align-items: center;
          gap: 12px;
          color: var(--text-dark);
        }
        
        .card-header-inner span {
          color: var(--text-muted);
          font-size: 0.95rem;
        }

        .divider {
          height: 1px;
          background: #f1f5f9;
          margin: 0 -32px 32px -32px;
        }
        .admin-leads { width: 100%; min-width: 0; }
        .admin-leads-stage-tabs { display: flex; gap: 0.5rem; flex-wrap: wrap; margin: 0 0 1rem; }
        .admin-leads-stage-tabs button { border: 1px solid #cbd5e1; border-radius: 999px; background: #fff; color: #475569; padding: 0.5rem 0.8rem; font: inherit; font-size: 0.82rem; font-weight: 700; cursor: pointer; }
        .admin-leads-stage-tabs button span { display: inline-flex; min-width: 1.35rem; justify-content: center; margin-left: 0.25rem; padding: 0.1rem 0.35rem; border-radius: 999px; background: #f1f5f9; color: #334155; }
        .admin-leads-stage-tabs button.is-active { border-color: #2563eb; background: #eff6ff; color: #1d4ed8; }
        .admin-leads-table-wrap { width: 100%; max-width: 100%; overflow-x: auto; overflow-y: visible; -webkit-overflow-scrolling: touch; border: 1px solid #e2e8f0; border-radius: 0.75rem; }
        .admin-leads-table { width: 100%; min-width: 1180px; table-layout: auto; }
        .admin-leads-table th, .admin-leads-table td { vertical-align: top; white-space: normal; overflow-wrap: anywhere; line-height: 1.45; }
        .admin-leads-table th { white-space: nowrap; }
        .admin-leads-table td { padding: 0.8rem 0.75rem; }
        .admin-leads-message { min-width: 260px; max-width: 460px; white-space: pre-wrap !important; }
        .admin-leads-table select, .admin-leads-table textarea, .admin-lead-card select, .admin-lead-card textarea { width: 100%; box-sizing: border-box; border: 1px solid #cbd5e1; border-radius: 0.5rem; background: #fff; color: #0f172a; padding: 0.5rem 0.6rem; font: inherit; font-size: 0.82rem; }
        .admin-leads-table textarea, .admin-lead-card textarea { min-height: 78px; resize: vertical; }
        .admin-leads-cards { display: none; }
        .admin-leads-empty { padding: 1.5rem; color: #64748b; border: 1px dashed #cbd5e1; border-radius: 0.75rem; }
        @media (max-width: 700px) {
          .admin-leads-table-wrap { display: none; }
          .admin-leads-cards { display: grid; gap: 0.75rem; }
          .admin-lead-card { padding: 1rem; border: 1px solid #e2e8f0; border-radius: 0.85rem; background: #fff; box-shadow: 0 4px 12px rgba(15, 23, 42, 0.05); }
          .admin-lead-card-heading { display: flex; justify-content: space-between; align-items: flex-start; gap: 0.75rem; margin-bottom: 0.85rem; }
          .admin-lead-card-heading strong, .admin-lead-card-heading small { display: block; }
          .admin-lead-card-heading small { margin-top: 0.2rem; color: #64748b; }
          .admin-lead-card-heading > span { flex: 0 0 auto; padding: 0.25rem 0.5rem; border-radius: 999px; background: #eff6ff; color: #1d4ed8; font-size: 0.75rem; font-weight: 700; }
          .admin-lead-card dl { display: grid; gap: 0.65rem; margin: 0 0 0.85rem; }
          .admin-lead-card dl div { display: grid; gap: 0.15rem; }
          .admin-lead-card dt { color: #64748b; font-size: 0.72rem; font-weight: 800; text-transform: uppercase; letter-spacing: 0.04em; }
          .admin-lead-card dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
          .admin-lead-card label { display: grid; gap: 0.3rem; margin-top: 0.7rem; color: #475569; font-size: 0.78rem; font-weight: 700; }
        }

        /* Estado Vacío / Visual */
        .empty-state {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: 100px 0;
          text-align: center;
        }

        .empty-icon-wrapper {
          width: 80px;
          height: 80px;
          background: #f8fafc;
          border-radius: 24px;
          display: flex;
          align-items: center;
          justify-content: center;
          color: #94a3b8;
          margin-bottom: 24px;
          box-shadow: inset 0 2px 4px rgba(0,0,0,0.03);
        }

        .empty-state p {
          margin: 0;
          color: var(--text-dark);
          font-weight: 600;
          font-size: 1.1rem;
        }

        .empty-state span {
          color: var(--text-muted);
          font-size: 0.95rem;
          margin-top: 8px;
        }

        .pa-modal-overlay {
          position: fixed;
          inset: 0;
          background: rgba(15, 23, 42, 0.45);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 50;
          padding: 1.5rem;
        }

        .pa-modal {
          background: #ffffff;
          border-radius: 1.25rem;
          width: 100%;
          max-width: 460px;
          max-height: 85vh;
          overflow-y: auto;
          box-shadow: 0 24px 60px rgba(15, 23, 42, 0.25);
          padding: 1.75rem 1.75rem 1.5rem;
        }

        .pa-modal-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 1rem;
        }

        .pa-modal-title {
          font-size: 1.1rem;
          font-weight: 700;
          color: #0f172a;
        }

        .pa-close-btn {
          border: none;
          background: transparent;
          cursor: pointer;
          font-size: 1.25rem;
          color: #94a3b8;
        }

        .pa-field {
          margin-bottom: 0.9rem;
        }

        .pa-field label {
          display: block;
          font-size: 0.8rem;
          font-weight: 600;
          margin-bottom: 0.25rem;
          color: #475569;
        }

        .pa-input {
          width: 100%;
          padding: 0.6rem 0.75rem;
          border-radius: 0.6rem;
          border: 1px solid #e2e8f0;
          font-size: 0.9rem;
        }

        .pa-modal-actions {
          display: flex;
          justify-content: flex-end;
          gap: 0.75rem;
          margin-top: 0.75rem;
        }

        .pa-secondary-btn {
          border-radius: 999px;
          border: 1px solid #e2e8f0;
          background: #ffffff;
          padding: 0.5rem 1.2rem;
          font-size: 0.85rem;
          cursor: pointer;
        }

        .pa-primary-btn {
          border-radius: 999px;
          border: 1px solid #22c55e;
          background: #22c55e;
          padding: 0.5rem 1.4rem;
          font-size: 0.85rem;
          color: #ffffff;
          font-weight: 600;
          cursor: pointer;
        }
      `}</style>

      {/* Cabecera del Almacén */}
      <header className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1.5rem' }}>
        <div className="admin-brand">
          <div className="admin-brand-logo">
            <Image src="/imagenes/logo-pages.png" alt="Caribex Logistics Group — Your Cargo Our Commitment" width={148} height={63} />
          </div>
          <div>
          <h1>Warehouse management</h1>
          <p>Track and manage shipments across all stages</p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <button type="button" className="pa-secondary-btn" onClick={() => { setShowNewAdminPassword(false); setShowConfirmAdminPassword(false); setIsPasswordModalOpen(true); }} title="Change Admin password">
            <Unlock size={16} /> Change password
          </button>
          <button
            type="button"
            onClick={async () => {
              await supabase.auth.signOut();
              router.push("/login");
            }}
            style={{
              padding: '0.45rem 0.7rem',
              borderRadius: '999px',
              border: '1px solid #e11d48',
              backgroundColor: '#fee2e2',
              color: '#b91c1c',
              fontSize: '0.85rem',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
            title="Sign out"
          >
            <LogOut size={16} />
          </button>
        </div>
      </header>

      {/* Overview now belongs to Shipments; other navigation and counters are preserved. */}
      <aside className="admin-sidebar" aria-label="Admin navigation">
        <div className="admin-sidebar-brand">
          <div>
            <Image src="/imagenes/logo-pages.png" alt="Caribex Logistics Group — Your Cargo Our Commitment" width={218} height={93} />
            <strong>Caribex Admin</strong><span>Warehouse management</span>
          </div>
        </div>
        <div className="admin-sidebar-group">
          <button type="button" className="admin-sidebar-group-title" onClick={() => toggleNavGroup('operations')}>Operations <ChevronDown size={14} className={expandedNavGroups.operations ? 'nav-chevron is-open' : 'nav-chevron'} /></button>
          {expandedNavGroups.operations && <div className="admin-sidebar-items">
            <button className={`admin-sidebar-item ${activeTab === 'pedidos' ? 'active' : ''}`} onClick={() => setActiveTab('pedidos')}><Package /> Shipments</button>
            <button className={`admin-sidebar-item ${activeTab === 'track' ? 'active' : ''}`} onClick={() => setActiveTab('track')}><ScanLine /> Track Package <span className="count-badge">{pedidos.length}</span></button>
            <button className={`admin-sidebar-item ${activeTab === 'client360' ? 'active' : ''}`} onClick={() => setActiveTab('client360')}><IconUsers /> Client 360</button>
            <button className={`admin-sidebar-item ${activeTab === 'incidencias' ? 'active' : ''}`} onClick={() => setActiveTab('incidencias')}><AlertTriangle /> Issues <span className="count-badge">{pedidosConIncidencia.length}</span></button>
            <button className={`admin-sidebar-item ${activeTab === 'labels' ? 'active' : ''}`} onClick={() => setActiveTab('labels')}><QrCode /> Caribex labels</button>
            <button className={`admin-sidebar-item ${activeTab === 'reports' ? 'active' : ''}`} onClick={() => setActiveTab('reports')}><BarChart3 /> Reports</button>
          </div>}
        </div>
        <div className="admin-sidebar-group">
          <button type="button" className="admin-sidebar-group-title" onClick={() => toggleNavGroup('customers')}>Customers <ChevronDown size={14} className={expandedNavGroups.customers ? 'nav-chevron is-open' : 'nav-chevron'} /></button>
          {expandedNavGroups.customers && <div className="admin-sidebar-items">
            <button className={`admin-sidebar-item admin-sidebar-item--customers ${activeTab === 'crm' ? 'active' : ''}`} onClick={() => setActiveTab('crm')}><ContactRound /> CRM <span className="count-badge">{clientes.length}</span></button>
            <button className={`admin-sidebar-item admin-sidebar-item--customers ${activeTab === 'clientes' ? 'active' : ''}`} onClick={() => setActiveTab('clientes')}><UserPlus /> Customer # <span className="count-badge">{clientes.length}</span></button>
            <button className={`admin-sidebar-item admin-sidebar-item--customers ${activeTab === 'prepaid' ? 'active' : ''}`} onClick={() => setActiveTab('prepaid')}><DollarSign /> Prepaid accounts <span className="count-badge">{prepaidCustomers.length}</span></button>
            <button className={`admin-sidebar-item admin-sidebar-item--customers ${activeTab === 'leads' ? 'active' : ''}`} onClick={() => setActiveTab('leads')}><UserPlus /> Leads <span className="count-badge">{leads.filter((lead) => lead.status === 'NEW').length}</span></button>
            <button className={`admin-sidebar-item admin-sidebar-item--customers ${activeTab === 'portal' ? 'active' : ''}`} onClick={() => setActiveTab('portal')}><Bell /> Portal alerts <span className="count-badge">{portalEvents.filter((event) => !event.success).length}</span></button>
          </div>}
        </div>
        <div className="admin-sidebar-group">
          <button type="button" className="admin-sidebar-group-title" onClick={() => toggleNavGroup('billing')}>Billing & logistics <ChevronDown size={14} className={expandedNavGroups.billing ? 'nav-chevron is-open' : 'nav-chevron'} /></button>
          {expandedNavGroups.billing && <div className="admin-sidebar-items">
            <button className={`admin-sidebar-item admin-sidebar-item--billing ${activeTab === 'facturas' ? 'active' : ''}`} onClick={() => setActiveTab('facturas')}><Receipt /> Invoices <span className="count-badge">{facturasCount}</span></button>
            <button className={`admin-sidebar-item admin-sidebar-item--billing ${activeTab === 'finanzas' ? 'active' : ''}`} onClick={() => setActiveTab('finanzas')}><DollarSign /> Payments</button>
            <button className={`admin-sidebar-item admin-sidebar-item--billing ${activeTab === 'expenses' ? 'active' : ''}`} onClick={() => setActiveTab('expenses')}><Receipt /> Expenses</button>
            <button className={`admin-sidebar-item admin-sidebar-item--billing ${activeTab === 'ferry' ? 'active' : ''}`} onClick={() => setActiveTab('ferry')}><Ship /> Ferry manifests</button>
            <button className={`admin-sidebar-item admin-sidebar-item--billing ${activeTab === 'dispatches' ? 'active' : ''}`} onClick={() => setActiveTab('dispatches')}><Truck /> Dispatches</button>
            <button className={`admin-sidebar-item admin-sidebar-item--billing ${activeTab === 'containers' ? 'active' : ''}`} onClick={() => setActiveTab('containers')}><Container /> Containers</button>
          </div>}
        </div>
        <div className="admin-sidebar-group">
          <button type="button" className="admin-sidebar-group-title" onClick={() => toggleNavGroup('administration')}>Administration <ChevronDown size={14} className={expandedNavGroups.administration ? 'nav-chevron is-open' : 'nav-chevron'} /></button>
          {expandedNavGroups.administration && <div className="admin-sidebar-items">
            <button className={`admin-sidebar-item admin-sidebar-item--admin ${activeTab === 'personal' ? 'active' : ''}`} onClick={() => setActiveTab('personal')}><UserCog /> Staff <span className="count-badge">{personal.length}</span></button>
            <button className={`admin-sidebar-item admin-sidebar-item--admin ${activeTab === 'activityLogs' ? 'active' : ''}`} onClick={() => { setActiveTab('activityLogs'); void cargarStaffActionLogs(); }}><Bell /> Activity logs</button>
            <button className={`admin-sidebar-item admin-sidebar-item--admin ${activeTab === 'updates' ? 'active' : ''}`} onClick={() => setActiveTab('updates')}><History /> Updates</button>
            <button className={`admin-sidebar-item admin-sidebar-item--admin ${activeTab === 'scannerDevices' ? 'active' : ''}`} onClick={() => { setActiveTab('scannerDevices'); void cargarScannerSessions(); }}><Smartphone /> Scanner devices</button>
            <button className={`admin-sidebar-item admin-sidebar-item--admin ${activeTab === 'invoiceSettings' ? 'active' : ''}`} onClick={() => { setActiveTab('invoiceSettings'); void cargarInvoicePricingSettings(); }}><Settings /> Invoice settings</button>
          </div>}
        </div>
      </aside>

      {/* Card de Visualización de Datos */}
        <div className={`data-card ${activeTab === 'facturas' ? 'data-card--invoices' : ''} ${activeTab === 'finanzas' ? 'data-card--payments' : ''} ${activeTab === 'expenses' ? 'data-card--expenses' : ''} ${activeTab === 'activityLogs' ? 'data-card--activity' : ''} ${activeTab === 'ferry' ? 'data-card--ferry' : ''} ${activeTab === 'scannerDevices' ? 'data-card--scanner-devices' : ''} ${activeTab === 'labels' ? 'data-card--labels' : ''}`}>
        {activeTab === 'pedidos' && <section aria-labelledby="shipments-overview-heading" style={{ width: '100%', marginBottom: '2rem', padding: '1.25rem', border: '1px solid #e2e8f0', borderRadius: '1rem', background: '#fff' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
            <div><h3 id="shipments-overview-heading" style={{ margin: 0, color: '#0f172a' }}>Operations overview</h3><p style={{ margin: '0.35rem 0 0', color: '#64748b', fontSize: '0.82rem' }}>Physical shipment counts only. PURGED and invoice-only records are excluded.</p></div>
            <button type="button" className="pa-primary-btn" onClick={() => void cargarOperationsOverview()} disabled={operationsOverviewLoading}>{operationsOverviewLoading ? 'Refreshing…' : 'Refresh overview'}</button>
          </div>
          {operationsOverviewError && <p role="alert" style={{ margin: '0 0 1rem', padding: '0.75rem 1rem', border: '1px solid #fecaca', borderRadius: '0.6rem', color: '#991b1b', background: '#fef2f2' }}>Could not refresh the overview: {operationsOverviewError}. The last successful snapshot remains displayed.</p>}
          {!operationsOverview ? <p style={{ padding: '1.5rem', color: '#64748b' }}>{operationsOverviewLoading ? 'Loading operational metrics…' : 'No operations snapshot is available.'}</p> : <>
            <div className="shipments-overview-grid" aria-live="polite" style={{ marginBottom: '1.25rem' }}>
              {[
                ['Received', operationsOverview.workflow.received],
                ['Check In', operationsOverview.workflow.check_in],
                ['In Transit', operationsOverview.workflow.in_transit],
                ['Unloaded', operationsOverview.workflow.unloaded],
                ['Picked Up', operationsOverview.workflow.picked_up],
                ['Exceptions', operationsOverview.exceptions],
                ['Containers', operationsOverview.containers],
                ['Ferry manifests', operationsOverview.ferry_manifests],
                ['Dispatch entries', operationsOverview.ferry_dispatch_entries],
              ].map(([label, value]) => <div key={String(label)} style={{ padding: '1rem', border: '1px solid #e2e8f0', borderRadius: '0.75rem', background: '#f8fafc' }}><div style={{ color: '#64748b', fontSize: '0.78rem', fontWeight: 700 }}>{label}</div><strong style={{ display: 'block', marginTop: '0.3rem', color: '#0f172a', fontSize: '1.65rem' }}>{value}</strong></div>)}
            </div>
            <p style={{ margin: 0, color: '#64748b', fontSize: '0.82rem' }}>Server snapshot: {formatStaffDateTime(operationsOverview.generated_at)}. Updates automatically while Shipments is open.</p>
          </>}
        </section>}
        <div className="card-header-inner" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem' }}>
          <div>
            <h3>
              {activeTab === 'personal' ? <IconUsers /> : <IconBriefcase />}{' '}
              {activeTab === 'personal'
                ? 'Staff List'
                : activeTab === 'activityLogs'
                  ? 'Staff Activity Logs'
                : activeTab === 'updates'
                  ? 'Admin Updates'
                : activeTab === 'scannerDevices'
                  ? 'Active Scanner Devices'
                : activeTab === 'clientes'
                  ? 'Customer List'
                : activeTab === 'prepaid'
                  ? 'Prepaid Accounts'
                  : activeTab === 'crm'
                    ? 'Customer CRM'
                  : activeTab === 'client360'
                    ? 'Client 360'
                  : activeTab === 'pedidos'
                    ? 'Shipment List'
                  : activeTab === 'track'
                    ? 'Track Package'
                  : activeTab === 'incidencias'
                    ? 'Shipments with Issues'
                  : activeTab === 'facturas'
                      ? 'Invoice Dashboard'
                      : activeTab === 'finanzas'
                        ? 'Payments'
                      : activeTab === 'expenses'
                        ? 'Expenses'
                      : activeTab === 'leads'
                        ? 'Customer leads'
                      : activeTab === 'portal'
                        ? 'Customer Portal alerts'
                      : activeTab === 'containers'
                        ? 'Container dashboard'
                      : activeTab === 'labels'
                        ? 'Caribex label generator'
                      : activeTab === 'reports'
                        ? 'Reports'
                      : 'Ferry manifests'}
            </h3>
            <span>
              {activeTab === 'personal'
                ? `${personal.length} staff member${personal.length === 1 ? '' : 's'}`
                : activeTab === 'activityLogs'
                  ? `${staffActionLogs.length} recent staff events`
                : activeTab === 'updates'
                  ? `${RECENT_ADMIN_UPDATES.length} completed improvements and version changes`
                : activeTab === 'scannerDevices'
                  ? `${scannerSessions.filter((session) => session.state === 'active').length} active, ${scannerSessions.filter((session) => session.state === 'idle').length} idle, ${scannerSessions.filter((session) => session.state === 'stale').length} stale`
                : activeTab === 'clientes'
                  ? `${clientes.length} customer${clientes.length === 1 ? '' : 's'}`
                : activeTab === 'prepaid'
                  ? `${prepaidCustomers.length} prepaid customer accounts`
                  : activeTab === 'crm'
                    ? 'Customer search, invoice numbers, balances, and follow-up workspace'
                  : activeTab === 'client360'
                    ? 'Complete customer profile and operational history'
                  : activeTab === 'pedidos'
                    ? `${pedidos.length} shipment${pedidos.length === 1 ? '' : 's'}`
                  : activeTab === 'track'
                    ? `${pedidos.length} shipments with complete history`
                  : activeTab === 'incidencias'
                    ? `${pedidosConIncidencia.length} shipment${pedidosConIncidencia.length === 1 ? '' : 's'} with issues`
                      : activeTab === 'facturas'
                        ? `${facturasFiltradas.length} invoice${facturasFiltradas.length === 1 ? '' : 's'}`
                      : activeTab === 'finanzas'
                        ? `${paymentRows.length} invoices with verified payment balances`
                      : activeTab === 'expenses'
                        ? 'Record expenses and review income and cash-flow summaries'
                      : activeTab === 'leads'
                        ? `${leads.length} leads received from the website`
                      : activeTab === 'portal'
                        ? `${portalEvents.length} recent portal and account events`
                      : activeTab === 'containers'
                        ? 'Container totals, locations, shipment details, and PDF manifest export'
                      : activeTab === 'labels'
                        ? 'Generate independent labels for new Caribex boxes'
                      : activeTab === 'reports'
                        ? 'Shipment exception reports by date range'
                      : 'Create, share, and archive weekly ferry manifests'}
            </span>
          </div>
          {activeTab !== 'labels' && <span style={{ flexShrink: 0, border: '1px solid #bfdbfe', borderRadius: '999px', background: '#eff6ff', color: '#1d4ed8', padding: '0.3rem 0.65rem', fontSize: '0.74rem', fontWeight: 800, whiteSpace: 'nowrap' }}>{activeTab === 'reports' ? `Web Reports Volume ${webTabVersion(activeTab)}` : `Web ${webTabLabel(activeTab)} v${webTabVersion(activeTab)}`}</span>}
          {activeTab === 'facturas' && (
            <button type="button" className="pa-primary-btn" onClick={() => { setManualInvoiceError(null); setIsManualInvoiceOpen(true); if (!invoicePricingSettingsLoadedRef.current) void cargarInvoicePricingSettings(); }} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', whiteSpace: 'nowrap' }}>
              <Plus size={16} /> Create invoice
            </button>
          )}

          {activeTab === 'crm' && (
            <a href="/crm/follow-ups" className="pa-primary-btn" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', whiteSpace: 'nowrap', textDecoration: 'none' }}>
              Global follow-up worklist
            </a>
          )}

          {activeTab === 'reports' && (
            <div>
              <div role="tablist" aria-label="Report types" style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", margin: "0 0 0.75rem" }}>
                <button
                  id="reports-mobile-tab"
                  type="button"
                  role="tab"
                  aria-selected={reportsSubTab === "mobile"}
                  aria-controls="reports-mobile-panel"
                  onClick={() => setReportsSubTab("mobile")}
                  style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", padding: "0.55rem 0.85rem", borderRadius: "999px", border: reportsSubTab === "mobile" ? "1px solid #2563eb" : "1px solid #dbe4ed", background: reportsSubTab === "mobile" ? "#eff6ff" : "#ffffff", color: reportsSubTab === "mobile" ? "#1d4ed8" : "#475569", fontWeight: 700, cursor: "pointer" }}
                >
                  <Smartphone size={16} aria-hidden="true" /> Mobile app reports
                </button>
                <button
                  id="reports-exceptions-tab"
                  type="button"
                  role="tab"
                  aria-selected={reportsSubTab === "exceptions"}
                  aria-controls="reports-exceptions-panel"
                  onClick={() => setReportsSubTab("exceptions")}
                  style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", padding: "0.55rem 0.85rem", borderRadius: "999px", border: reportsSubTab === "exceptions" ? "1px solid #2563eb" : "1px solid #dbe4ed", background: reportsSubTab === "exceptions" ? "#eff6ff" : "#ffffff", color: reportsSubTab === "exceptions" ? "#1d4ed8" : "#475569", fontWeight: 700, cursor: "pointer" }}
                >
                  <AlertTriangle size={16} aria-hidden="true" /> Shipment exception reports
                </button>
              </div>
              <div
                role="tabpanel"
                id={reportsSubTab === "mobile" ? "reports-mobile-panel" : "reports-exceptions-panel"}
                aria-labelledby={reportsSubTab === "mobile" ? "reports-mobile-tab" : "reports-exceptions-tab"}
              >
                {reportsSubTab === "mobile" ? <MobileSupportReportsAdmin /> : <ReportsAdmin />}
              </div>
            </div>
          )}

          {activeTab === 'prepaid' && (
            <div style={{ margin: '1rem 0', padding: '1rem 1.1rem', borderRadius: '0.9rem', border: '1px solid #f59e0b', background: '#fffbeb' }}>
              <strong style={{ color: '#92400e' }}>Prepaid allowance review</strong>
              <p style={{ margin: '0.35rem 0 0.8rem', color: '#78350f' }}>Shipments that exceed a customer’s cubic-foot allowance stay visible for Admin approval before operational completion.</p>
              <div style={{ display: 'grid', gap: '0.5rem' }}>
                {facturas.filter((invoice) => invoice.prepaid_review_required && invoice.prepaid_review_status !== 'APPROVED').slice(0, 12).map((invoice) => (
                  <div key={invoice.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', alignItems: 'center', padding: '0.65rem 0.75rem', borderRadius: '0.65rem', background: '#fff' }}>
                    <span><strong>{invoice.tracking}</strong> · {invoice.clienteNombre || 'Unknown customer'} · {Number(invoice.cubic_feet || 0).toFixed(2)} ft³</span>
                    <button type="button" className="pa-primary-btn" onClick={() => void supabase.from('paquetes_registro').update({ prepaid_review_status: 'APPROVED', prepaid_review_required: false }).eq('id', invoice.id).then(({ error }) => { if (error) alert(error.message); else updateFacturaEnEstado(invoice.id, { prepaid_review_status: 'APPROVED', prepaid_review_required: false }); })}>Approve</button>
                  </div>
                ))}
                {!facturas.some((invoice) => invoice.prepaid_review_required && invoice.prepaid_review_status !== 'APPROVED') && <span style={{ color: '#92400e' }}>No shipments currently waiting for Admin review.</span>}
              </div>
            </div>
          )}

          {activeTab === 'personal' && (
            <button
              type="button"
              style={{
                padding: '0.55rem 1.3rem',
                borderRadius: '999px',
                border: '1px solid #22c55e',
                backgroundColor: '#22c55e',
                color: '#ffffff',
                fontSize: '0.9rem',
                fontWeight: 600,
                cursor: 'pointer',
                boxShadow: '0 6px 14px rgba(34,197,94,0.25)',
                whiteSpace: 'nowrap',
              }}
              onClick={() => setIsModalOpen(true)}
            >
              + Add staff
            </button>
          )}

          {activeTab === 'clientes' && (
            <button
              type="button"
              style={{
                padding: '0.55rem 1.3rem',
                borderRadius: '999px',
                border: '1px solid #22c55e',
                backgroundColor: '#22c55e',
                color: '#ffffff',
                fontSize: '0.9rem',
                fontWeight: 600,
                cursor: 'pointer',
                boxShadow: '0 6px 14px rgba(34,197,94,0.25)',
                whiteSpace: 'nowrap',
              }}
              onClick={abrirModalNuevoCliente}
            >
              + Add customer
            </button>
          )}
        </div>

          {activeTab === 'labels' && (
            <div style={{ width: '100%', maxWidth: 1100, boxSizing: 'border-box', margin: '0 auto', padding: '1.5rem', border: '1px solid #e2e8f0', borderRadius: '1rem', background: '#ffffff' }}>
              <div style={{ display: 'inline-flex', alignItems: 'center', border: '1px solid #bfdbfe', borderRadius: '999px', background: '#eff6ff', color: '#1d4ed8', padding: '0.3rem 0.65rem', fontSize: '0.74rem', fontWeight: 800, marginBottom: '0.75rem' }}>Caribex Labels v{CARIBEX_LABEL_TAB_VERSION}</div>
              <h4 style={{ margin: 0, color: '#0f172a' }}>Generate labels for new boxes</h4>
              <p style={{ color: '#64748b', margin: '0.5rem 0 1.25rem' }}>Manual labels are shared with Staff. Once a label is registered to a shipment, it is permanently used and disappears from both available-label lists.</p>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <label htmlFor="standalone-new-box-label-count" style={{ fontWeight: 600, color: '#475569' }}>Quantity</label>
                <input id="standalone-new-box-label-count" type="number" min={1} max={100} value={newBoxLabelCount} onChange={(e) => setNewBoxLabelCount(Math.min(100, Math.max(1, Number(e.target.value) || 1)))} style={{ width: 80, padding: '0.55rem 0.65rem', border: '1px solid #cbd5e1', borderRadius: '0.6rem' }} />
                <label htmlFor="standalone-label-destination" style={{ fontWeight: 600, color: '#475569' }}>Ferry destination</label>
                <select id="standalone-label-destination" value={manualLabelDestinationPort} onChange={(event) => setManualLabelDestinationPort(event.target.value)} style={{ padding: '0.55rem 0.65rem', border: '1px solid #cbd5e1', borderRadius: '0.6rem', background: '#fff' }}>
                  <option value="">Generic label</option>
                  {FERRY_PORT_ORDER.map((port) => <option key={port} value={port}>{FERRY_PORT_LABELS[port]}</option>)}
                </select>
                <label htmlFor="standalone-label-account-number" style={{ fontWeight: 600, color: '#475569' }}>Customer account #</label>
                <input id="standalone-label-account-number" type="text" inputMode="numeric" pattern="[0-9]*" maxLength={30} value={manualLabelAccountNumber} onChange={(event) => setManualLabelAccountNumber(event.target.value.replace(/\D/g, ""))} style={{ width: 130, padding: '0.55rem 0.65rem', border: '1px solid #cbd5e1', borderRadius: '0.6rem' }} />
                <label htmlFor="standalone-label-size" style={{ fontWeight: 600, color: '#475569' }}>Label size</label>
                <select id="standalone-label-size" value={labelSize} onChange={(event) => setLabelSize(event.target.value as CaribexLabelSize)} style={{ padding: '0.55rem 0.65rem', border: '1px solid #cbd5e1', borderRadius: '0.6rem', background: '#fff' }}>
                  <option value="4x6">4 × 6 in — standard</option>
                  <option value="2x3">2 × 3 in</option>
                  <option value="2x2">2 × 2 in</option>
                  <option value="1.5x2.25">1.5 × 2.25 in</option>
                  <option value="40x60mm">40 × 60 mm</option>
                  <option value="a4-12">A4 paper — 12 per sheet</option>
                </select>
                <button type="button" className="pa-primary-btn" disabled={manualLabelsSaving || Boolean(manualLabelAccountNumber.trim()) !== Boolean(manualLabelDestinationPort)} onClick={() => void generateNewBoxLabels()}>{manualLabelsSaving ? "Generating…" : "Generate Caribex labels"}</button>
              </div>
              <p style={{ color: '#64748b', margin: '0.6rem 0 0', fontSize: '0.82rem' }}>Choose both the destination and account number to print the port color and formatted account (for example, L-1042). Leave both blank for generic labels.</p>
              {manualLabelsError && <p role="alert" style={{ color: '#b91c1c', margin: '0.75rem 0 0' }}>{manualLabelsError}</p>}
              <div style={{ marginTop: '1rem' }}>
                <strong style={{ color: '#334155' }}>Available manual labels — shared with Staff</strong>
                {manualLabelsLoading ? <p style={{ color: '#64748b' }}>Loading shared labels…</p> : issuedLabelHistory.length > 0 ? <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: '0.45rem', marginTop: '0.45rem' }}>{issuedLabelHistory.map((label) => <button key={label.id} type="button" className="pa-secondary-btn" style={{ textAlign: 'left' }} onClick={() => setBatchNewBoxLabels([label])}>{label.boxCode}</button>)}</div> : <p style={{ color: '#64748b' }}>No unused Caribex labels are currently available.</p>}
              </div>
            </div>
          )}


        <div className="divider"></div>

        {adminNotice && <div style={{ margin: '0.75rem 0', padding: '0.75rem 1rem', borderRadius: '0.75rem', background: '#dcfce7', border: '1px solid #86efac', color: '#166534', display: 'flex', justifyContent: 'space-between' }}><span>{adminNotice}</span><button type="button" onClick={() => setAdminNotice(null)} style={{ border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', fontWeight: 700 }}>Dismiss</button></div>}
        {customerLoadError && <div role="alert" style={{ margin: '0.75rem 0', padding: '0.75rem 1rem', borderRadius: '0.75rem', background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b' }}>Customers could not be loaded: {customerLoadError}</div>}

        {activeTab === 'crm' && <CrmAdmin clientes={clientes} pedidos={pedidos} facturas={facturas} clientesReady={clientesLoaded} clientesError={customerLoadError} onRetryClientes={() => { void cargarClientes(); }} pedidosReady={pedidosLoaded} pedidosError={pedidosLoadError} onRetryPedidos={() => { void cargarPedidos(); }} paymentBalances={paymentBalances} paymentBalancesReady={paymentsReady} paymentBalancesError={paymentsError} invoiceDataReady={facturasLoaded} invoiceDataError={facturasLoadError} onRetryPayments={() => setPaymentReload((current) => current + 1)} onRetryInvoices={() => { void cargarFacturas(); }} onOpenShipmentDetails={abrirDetallePedido} isAdmin={isAdmin} onCustomerUpdated={(customerId, contact) => setClientes((previous) => previous.map((customer) => customer.id === customerId ? { ...customer, ...contact } : customer))} />}

        {activeTab === 'client360' && <Client360Admin clientes={clientes} pedidos={pedidos} facturas={facturas} paymentBalances={paymentBalances} latestPortalLogins={latestPortalLogins} onOpenShipmentDetails={abrirDetallePedido} />}

        {activeTab === 'leads' && (() => {
          const stageCounts = { ALL: leads.length, NEW: leads.filter((lead) => lead.status === 'NEW').length, CONTACTED: leads.filter((lead) => lead.status === 'CONTACTED').length, CLOSED: leads.filter((lead) => lead.status === 'CLOSED').length, SPAM: leads.filter((lead) => lead.status === 'SPAM').length };
          const visibleLeads = leadStageFilter === 'ALL' ? leads : leads.filter((lead) => lead.status === leadStageFilter);
          const stageLabel = (status: Lead['status']) => status === 'NEW' ? 'New' : status === 'CONTACTED' ? 'Contacted' : status === 'CLOSED' ? 'Closed' : 'Spam';
          return <div className="admin-leads">
            <div className="admin-leads-stage-tabs" role="tablist" aria-label="Customer lead stages">
              {(['ALL', 'NEW', 'CONTACTED', 'CLOSED', 'SPAM'] as const).map((stage) => <button key={stage} type="button" role="tab" aria-selected={leadStageFilter === stage} className={leadStageFilter === stage ? 'is-active' : ''} onClick={() => setLeadStageFilter(stage)}>{stage === 'ALL' ? 'All leads' : stageLabel(stage)} <span>{stageCounts[stage]}</span></button>)}
            </div>
            {leads.length === 0 ? <p className="admin-leads-empty">No customer leads have been received yet.</p> : visibleLeads.length === 0 ? <p className="admin-leads-empty">No leads are currently in the {stageLabel(leadStageFilter as Lead['status'])} stage.</p> : <>
              <div className="admin-leads-table-wrap"><table className="admin-table admin-leads-table"><thead><tr><th>Date</th><th>Customer</th><th>Contact</th><th>Request / message</th><th>Source</th><th>Stage</th><th>Admin notes</th></tr></thead><tbody>{visibleLeads.map((lead) => <tr key={lead.id}><td>{formatStaffDateTime(lead.created_at)}</td><td><strong>{lead.nombre}</strong><br /><small>{lead.service_type || 'Website contact'}</small></td><td><a href={`mailto:${lead.email}`}>{lead.email}</a><br /><span>{lead.telefono || 'No phone provided'}</span></td><td className="admin-leads-message">{lead.mensaje}</td><td>{lead.source || 'Website'}</td><td><select aria-label={`Stage for ${lead.nombre}`} value={lead.status} onChange={(event) => actualizarLead(lead.id, { status: event.target.value as Lead['status'] })}><option value="NEW">New</option><option value="CONTACTED">Contacted</option><option value="CLOSED">Closed</option><option value="SPAM">Spam</option></select></td><td><textarea aria-label={`Admin notes for ${lead.nombre}`} defaultValue={lead.admin_notes || ''} rows={3} placeholder="Add notes" onBlur={(event) => { const notes = event.target.value; if (notes !== (lead.admin_notes || '')) actualizarLead(lead.id, { admin_notes: notes }); }} /></td></tr>)}</tbody></table></div>
              <div className="admin-leads-cards">{visibleLeads.map((lead) => <article className="admin-lead-card" key={lead.id}><div className="admin-lead-card-heading"><div><strong>{lead.nombre}</strong><small>{lead.service_type || 'Website contact'}</small></div><span>{stageLabel(lead.status)}</span></div><dl><div><dt>Date</dt><dd>{formatStaffDateTime(lead.created_at)}</dd></div><div><dt>Contact</dt><dd><a href={`mailto:${lead.email}`}>{lead.email}</a><br />{lead.telefono || 'No phone provided'}</dd></div><div><dt>Source</dt><dd>{lead.source || 'Website'}</dd></div><div><dt>Request / message</dt><dd>{lead.mensaje}</dd></div></dl><label>Stage<select value={lead.status} onChange={(event) => actualizarLead(lead.id, { status: event.target.value as Lead['status'] })}><option value="NEW">New</option><option value="CONTACTED">Contacted</option><option value="CLOSED">Closed</option><option value="SPAM">Spam</option></select></label><label>Admin notes<textarea defaultValue={lead.admin_notes || ''} rows={3} placeholder="Add notes" onBlur={(event) => { const notes = event.target.value; if (notes !== (lead.admin_notes || '')) actualizarLead(lead.id, { admin_notes: notes }); }} /></label></article>)}</div>
            </>}
          </div>;
        })()}
        {activeTab === 'portal' && <div>
          <section style={{ marginBottom: '1.25rem', padding: '1.1rem', border: '1px solid #bfdbfe', borderRadius: '0.85rem', background: '#eff6ff' }} aria-labelledby="portal-announcement-admin-title">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '.75rem', flexWrap: 'wrap', marginBottom: '.8rem' }}>
              <div><h4 id="portal-announcement-admin-title" style={{ margin: 0, color: '#163b5c' }}>Customer Portal announcement</h4><p style={{ margin: '.25rem 0 0', color: '#526579', fontSize: '.82rem' }}>Edit the bilingual notice shown in the customer portal. Save a new version to show it again to customers who dismissed the previous version.</p></div>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '.45rem', color: '#29465d', fontWeight: 700, fontSize: '.82rem' }}><input type="checkbox" checked={portalAnnouncementForm.is_active} onChange={(event) => setPortalAnnouncementForm((current) => ({ ...current, is_active: event.target.checked }))} /> Show to customers</label>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '1rem' }}>
              <label style={{ display: 'grid', gap: '.35rem', color: '#29465d', fontWeight: 700 }}>English title<input value={portalAnnouncementForm.title_en} onChange={(event) => setPortalAnnouncementForm((current) => ({ ...current, title_en: event.target.value }))} /></label>
              <label style={{ display: 'grid', gap: '.35rem', color: '#29465d', fontWeight: 700 }}>Spanish title<input value={portalAnnouncementForm.title_es} onChange={(event) => setPortalAnnouncementForm((current) => ({ ...current, title_es: event.target.value }))} /></label>
              <label style={{ display: 'grid', gap: '.35rem', color: '#29465d', fontWeight: 700 }}>English message<textarea rows={5} value={portalAnnouncementForm.body_en} onChange={(event) => setPortalAnnouncementForm((current) => ({ ...current, body_en: event.target.value }))} /></label>
              <label style={{ display: 'grid', gap: '.35rem', color: '#29465d', fontWeight: 700 }}>Spanish message<textarea rows={5} value={portalAnnouncementForm.body_es} onChange={(event) => setPortalAnnouncementForm((current) => ({ ...current, body_es: event.target.value }))} /></label>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '.65rem', flexWrap: 'wrap', marginTop: '.9rem' }}>
              <button type="button" className="pa-primary-btn" disabled={portalAnnouncementSaving} onClick={() => void guardarPortalAnnouncement()}>{portalAnnouncementSaving ? 'Saving…' : 'Save announcement'}</button>
              <button type="button" className="pa-secondary-btn" disabled={portalAnnouncementSaving || !portalAnnouncement?.is_active} onClick={() => void guardarPortalAnnouncement(false)}>Remove from customer view</button>
              {portalAnnouncement && <small style={{ color: '#526579' }}>Version {portalAnnouncement.version} · Updated {formatStaffDateTime(portalAnnouncement.updated_at)}</small>}
            </div>
          </section>
          <div className="portal-events-table-wrap">
            {portalEvents.length === 0 ? <p style={{ padding: '1.5rem', color: '#64748b' }}>No customer portal or account events have been recorded yet.</p> : <table className="admin-table portal-events-table" aria-label="Customer Portal events"><colgroup><col className="portal-events-col-date" /><col className="portal-events-col-customer" /><col className="portal-events-col-email" /><col className="portal-events-col-result" /><col className="portal-events-col-reason" /><col className="portal-events-col-event" /></colgroup><thead><tr><th>Date</th><th>Customer</th><th>Email</th><th>Result</th><th>Reason</th><th>Event</th></tr></thead><tbody>{portalEvents.map((event) => <tr key={event.id}><td>{formatStaffDateTime(event.created_at)}</td><td>{event.customer_name || '-'}{event.account_number != null && <><br /><small>Account #{event.account_number}</small></>}</td><td>{event.email}</td><td><span style={{ color: event.success ? '#166534' : '#b91c1c', fontWeight: 700 }}>{event.success ? (event.event_type === 'login_attempt' ? 'Successful' : 'Completed') : 'Problem'}</span></td><td>{event.reason || '-'}</td><td>{portalEventLabel(event.event_type)}</td></tr>)}</tbody></table>}
          </div>
        </div>}

        {activeTab === 'finanzas' && <div style={{ width: '100%' }}>
          {paymentsLoading && <p role="status" style={{ color: '#64748b' }}>Loading recorded payments and balances…</p>}
          {paymentsError && <div role="alert" style={{ padding: '.8rem', marginBottom: '1rem', border: '1px solid #fcd34d', background: '#fffbeb', color: '#92400e', borderRadius: '.7rem' }}>{paymentsError} Payment recording is disabled until balances can be verified. <button type="button" className="pa-secondary-btn" onClick={() => setPaymentReload((current) => current + 1)}>Retry</button></div>}
          <PaymentsAdmin
            invoices={paymentRows}
            totals={paymentTotals}
            balances={paymentBalances}
            recordingEnabled={paymentsReady && !paymentsLoading}
            balancesReady={paymentsReady}
            filters={{ dateFrom: financeDateFrom, dateTo: financeDateTo, customer: financeCustomer, port: financePort, container: financeContainer }}
            onFiltersChange={(patch) => { if (patch.dateFrom !== undefined) setFinanceDateFrom(patch.dateFrom); if (patch.dateTo !== undefined) setFinanceDateTo(patch.dateTo); if (patch.customer !== undefined) setFinanceCustomer(patch.customer); if (patch.port !== undefined) setFinancePort(patch.port); if (patch.container !== undefined) setFinanceContainer(patch.container); }}
            statusFilter={financeStatusFilter}
            onStatusFilterChange={setFinanceStatusFilter}
            ports={financePorts}
            containers={invoiceContainerOptions}
            onRecordPayment={openConfirmPayInvoice}
            onViewPaymentHistory={(invoice) => { setPaymentDialogMode("history"); setPaymentDialogInvoice(invoice); }}
            onEditInvoice={(invoice) => { const record = facturas.find((candidate) => candidate.id === invoice.id); if (record) void handleAdminEditInvoiceAddOns(record); }}
            onApplyLateFee={(invoice) => { const record = facturas.find((candidate) => candidate.id === invoice.id); if (record) void handleAdminApplyLateFee(record); }}
          />
        </div>}

        {activeTab === 'expenses' && <ExpensesAdmin />}

        {activeTab === 'activityLogs' && <div style={{ width: '100%' }}>
          <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '1rem' }}>
            <input value={staffLogSearch} onChange={(event) => setStaffLogSearch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void cargarStaffActionLogs(); }} placeholder="Search staff, tracking, customer, table" style={{ minWidth: 280, flex: 1, padding: '0.65rem 0.8rem', border: '1px solid #cbd5e1', borderRadius: '0.6rem' }} />
            <select aria-label="Staff activity category" value={staffLogCategory} onChange={(event) => setStaffLogCategory(event.target.value as StaffActivityCategory)} style={{ padding: '0.65rem 0.8rem', border: '1px solid #cbd5e1', borderRadius: '0.6rem' }}>
              <option value="ALL">All activity</option>
              <option value="SCANNER">Scanner Workflow Activity</option>
              <option value="ADMIN">Administrative Changes</option>
              <option value="SYSTEM">Database / System Events</option>
            </select>
            <select value={staffLogAction} onChange={(event) => { const action = event.target.value; setStaffLogAction(action); void cargarStaffActionLogs({ action }); }} style={{ padding: '0.65rem 0.8rem', border: '1px solid #cbd5e1', borderRadius: '0.6rem' }}>
              <option value="ALL">All actions</option>
              <option value="insert">Created</option>
              <option value="update">Updated</option>
              <option value="delete">Deleted</option>
              <option value="login">Login / access</option>
              <option value="send_invoice">Invoice sent</option>
            </select>
            <button type="button" className="pa-primary-btn" onClick={() => void cargarStaffActionLogs()} disabled={staffLogsLoading}>{staffLogsLoading ? 'Loading…' : 'Refresh logs'}</button>
          </div>
          <p style={{ margin: '-0.35rem 0 1rem', color: '#64748b', fontSize: '0.82rem' }}>Scanner Workflow Activity contains stage scans from the Android workflow. Administrative Changes contains actions taken by staff or Admin. Database / System Events contains trigger and system records; cascade records are grouped into one readable event.</p>
          {visibleStaffActionLogs.length === 0 ? <p style={{ padding: '1.5rem', color: '#64748b' }}>{staffLogsLoading ? 'Loading staff activity…' : 'No relevant staff activity has been recorded yet.'}</p> : (
            <div className="activity-logs-table-wrap" tabIndex={0} role="region" aria-label="Staff activity log table; scroll horizontally to view all columns on wider screens">
              <table className="admin-table activity-logs-table">
                <thead><tr><th>Date</th><th>Staff Member</th><th>Action</th><th>Area</th><th>Shipment / Customer</th><th>Result</th><th>What Changed</th></tr></thead>
                <tbody>{visibleStaffActionLogs.map((log) => {
                  const changes = auditChangeLines(log);
                  const actor = log.actor_name || log.actor_email || 'Unknown Staff';
                  const role = log.actor_role ? String(log.actor_role).replace(/^./, (letter) => letter.toUpperCase()) : 'Unknown Role';
                  return <tr key={log.id}>
                    <td data-label="Date">{formatStaffDateTime(log.created_at)}</td>
                    <td data-label="Staff Member"><strong>{actor}</strong><br /><small>{role}</small>{log.actor_email && <><br /><small>{log.actor_email}</small></>}</td>
                    <td data-label="Action">{auditActionLabel(log.action)}{log.groupedCount > 1 && <><br /><small style={{ color: '#7c2d12', fontWeight: 700 }}>Grouped cascade: {log.groupedCount} records</small></>}</td>
                    <td data-label="Area">{log.entity_type}</td>
                    <td data-label="Shipment / Customer">
                      {log.tracking && <strong>{log.tracking}</strong>}
                      {log.customer_name && <>{log.tracking && <br />}<small>{log.customer_name}</small></>}
                      {!log.tracking && !log.customer_name ? log.entity_id || '-' : null}
                    </td>
                    <td data-label="Result"><span style={{ color: log.success ? '#166534' : '#b91c1c', fontWeight: 700 }}>{log.success ? 'Success' : 'Failed'}</span>{log.error_message && <><br /><small>{log.error_message}</small></>}</td>
                    <td data-label="What Changed">{log.groupedCount > 1 ? <span style={{ color: '#7c2d12' }}>One customer action cascaded across {Array.from(log.groupedEntityTypes || []).join(', ')}. Individual trigger rows are grouped here to avoid duplicate-looking entries.</span> : changes.length ? changes.map((change) => <div key={change} style={{ whiteSpace: 'pre-wrap' }}>{change}</div>) : <span style={{ color: '#64748b' }}>No tracked field changes</span>}</td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
          )}
        </div>}



        {activeTab === 'updates' && <div style={{ width: '100%', display: 'grid', gap: '1.5rem' }}>
          <section aria-labelledby="completed-admin-updates-heading">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.75rem' }}>
              <History size={20} color="#2563eb" />
              <h4 id="completed-admin-updates-heading" style={{ margin: 0, color: '#0f172a' }}>Completed improvements</h4>
            </div>
            <div className="activity-logs-table-wrap" tabIndex={0} role="region" aria-label="Completed Admin updates table; scroll horizontally to view all columns on smaller screens">
              <table className="admin-table activity-logs-table admin-updates-table">
                <colgroup><col /><col /><col /><col /><col /><col /></colgroup>
                <thead><tr><th>Date</th><th>Version</th><th>Area</th><th>Platform</th><th>Improvement</th><th>Reference</th></tr></thead>
                <tbody>{RECENT_ADMIN_UPDATES.map((update) => <tr key={`${update.date}-${update.reference || update.version}`}>
                  <td data-label="Date" style={{ whiteSpace: 'nowrap' }}>{update.date}</td>
                  <td data-label="Version"><strong>{update.version}</strong></td>
                  <td data-label="Area">{update.area}</td>
                  <td data-label="Platform">{update.platform}</td>
                  <td data-label="Improvement" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{update.summary}</td>
                  <td data-label="Reference" style={{ minWidth: 0, overflowWrap: 'anywhere' }}><code>{update.reference || '—'}</code></td>
                </tr>)}</tbody>
              </table>
            </div>
          </section>

          <p style={{ margin: 0, color: '#64748b', fontSize: '0.82rem' }}>This is a source-controlled release log. It is separate from customer portal announcements and does not change shipment, invoice, or Android release data.</p>
        </div>}

        {activeTab === 'invoiceSettings' && <div style={{ width: '100%', maxWidth: 760, display: 'grid', gap: '1rem' }}>
          <div className="data-card" style={{ margin: 0 }}>
            <h4 style={{ margin: 0, color: '#0f172a' }}>Global invoice pricing</h4>
            <p style={{ margin: '0.4rem 0 1rem', color: '#64748b', fontSize: '0.86rem' }}>These defaults apply to new invoices and invoices recalculated from Check In. Existing saved invoice totals are not changed automatically.</p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.8rem' }}>
              {([
                ['handling_fee_percent', 'Handling fee (%)'],
                ['business_cubic_foot_rate', 'Business rate per cubic foot (USD)'],
                ['prepaid_cubic_foot_rate', 'Prepaid / Developer rate per cubic foot (USD)'],
                ['fragile_cubic_foot_rate', 'Fragile rate per cubic foot (USD)'],
                ['consolidation_fee', 'Consolidation fee per package (USD)'],
              ] as const).map(([key, label]) => <div className="pa-field" key={key}>
                <label htmlFor={`invoice-setting-${key}`}>{label}</label>
                <input id={`invoice-setting-${key}`} className="pa-input" type="number" min="0" step="0.01" value={invoicePricingSettings[key]} onChange={(event) => setInvoicePricingSettings((current) => ({ ...current, [key]: Number(event.target.value) }))} />
              </div>)}
            </div>
            <div className="pa-modal-actions" style={{ marginTop: '1rem' }}>
              <button type="button" className="pa-primary-btn" onClick={() => void saveInvoicePricingSettings()} disabled={invoicePricingSettingsSaving}>{invoicePricingSettingsSaving ? 'Saving…' : 'Save pricing settings'}</button>
            </div>
          </div>
        </div>}

        {activeTab === 'scannerDevices' && <div style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
            <p style={{ margin: 0, color: '#475569' }}>Only redacted device metadata is shown. Session tokens and hashes are never returned to the browser.</p>
            <button type="button" className="pa-primary-btn" onClick={() => void cargarScannerSessions()} disabled={scannerSessionsLoading}>{scannerSessionsLoading ? 'Refreshing…' : 'Refresh devices'}</button>
          </div>
          {scannerSessions.length === 0 ? <p style={{ padding: '1.5rem', color: '#64748b' }}>{scannerSessionsLoading ? 'Loading scanner devices…' : 'No scanner sessions are currently enrolled.'}</p> : (
            <div className="activity-logs-table-wrap" tabIndex={0} role="region" aria-label="Active scanner devices table; scroll horizontally to view all columns on smaller screens">
              <table className="admin-table activity-logs-table">
                <thead><tr><th>Operator</th><th>Device</th><th>Platform</th><th>App</th><th>State</th><th>Last seen</th><th>Action</th></tr></thead>
                <tbody>{scannerSessions.map((session) => <tr key={session.user_id}>
                  <td data-label="Operator"><strong>{session.operator}</strong><br /><small>{session.role}</small></td>
                  <td data-label="Device">{session.device_label}</td>
                  <td data-label="Platform">{session.device_platform}</td>
                  <td data-label="App">{session.app_version}</td>
                  <td data-label="State"><span style={{ color: session.state === 'active' ? '#166534' : session.state === 'revoked' ? '#b91c1c' : '#92400e', fontWeight: 800 }}>{session.state}</span></td>
                  <td data-label="Last seen">{session.last_seen_at ? formatStaffDateTime(session.last_seen_at) : '—'}</td>
                  <td data-label="Action">{session.state === 'revoked' ? <span style={{ color: '#64748b' }}>Revoked</span> : <button type="button" onClick={() => void revokeScannerSession(session)} style={{ border: '1px solid #fecaca', borderRadius: '0.5rem', background: '#fef2f2', color: '#b91c1c', padding: '0.4rem 0.65rem', fontWeight: 700, cursor: 'pointer' }}>Revoke</button>}</td>
                </tr>)}</tbody>
              </table>
            </div>
          )}
        </div>}

        {activeTab === 'ferry' && <FerryManifestAdmin showBanner={false} />}

        {activeTab === 'dispatches' && <DispatchesAdmin />}

        {activeTab === 'containers' && <ContainersAdmin />}

        {activeTab === 'personal' && personal.length > 0 && (
          <div style={{ width: '100%', overflowX: 'auto' }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '2fr 1.2fr 0.9fr',
                columnGap: '1rem',
                padding: '0.4rem 0',
                fontSize: '0.8rem',
                color: '#64748b',
                borderBottom: '1px solid #e2e8f0',
                fontWeight: 600,
                minWidth: 520,
              }}
            >
              <span style={{ minWidth: 130 }}>Name</span>
              <span style={{ minWidth: 130 }}>Role</span>
              <span style={{ textAlign: 'right', minWidth: 180 }}>Staff task access</span>
            </div>

            <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {personal.map((p) => (
                <li
                  key={p.id}
                  style={{
                    padding: '0.65rem 0',
                    borderBottom: '1px solid #e2e8f0',
                    fontSize: '0.9rem',
                    display: 'grid',
                    gridTemplateColumns: '2fr 1.2fr 0.9fr',
                    columnGap: '1rem',
                    alignItems: 'center',
                    minWidth: 520,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                    <div
                      style={{
                        width: '32px',
                        height: '32px',
                        borderRadius: '999px',
                        background: '#dbeafe',
                        color: '#1d4ed8',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: 600,
                        fontSize: '0.85rem',
                        textTransform: 'uppercase',
                      }}
                    >
                      {p.nombre?.charAt(0) || '?'}
                    </div>
                    <span style={{ color: '#0f172a', fontWeight: 600 }}>{p.nombre}</span>
                  </div>
                  <span style={{ color: '#64748b', fontSize: '0.85rem' }}>{p.rol}</span>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.35rem' }}>
                    <button
                      type="button"
                      className="pa-secondary-btn"
                      title="Edit staff task access"
                      onClick={() => openStaffPermissions(p)}
                      style={{ padding: '0.4rem 0.75rem', fontSize: '0.75rem', borderColor: '#2563eb', color: '#1d4ed8', fontWeight: 700, whiteSpace: 'nowrap' }}
                    >
                      Edit permissions
                    </button>
                    <button
                      type="button"
                      title="Delete staff member"
                      style={{
                        width: '28px',
                        height: '28px',
                        borderRadius: '999px',
                        border: '1px solid #fecaca',
                        backgroundColor: '#fee2e2',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#b91c1c',
                      }}
                      onClick={() => handleDeleteUser(p.id)}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {activeTab === 'facturas' && facturas.length > 0 && (
          <div style={{ width: '100%', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.85rem' }}>
              <input
                type="search"
                value={invoiceSearch}
                onChange={(event) => setInvoiceSearch(event.target.value)}
                placeholder="Search customer name, account, email, or tracking..."
                aria-label="Search invoices by customer or account"
                style={{ flex: '1 1 300px', minHeight: 40, padding: '0.6rem 0.75rem', border: '1px solid #cbd5e1', borderRadius: '0.65rem' }}
              />
              <select
                value={invoiceContainerFilter}
                onChange={(event) => setInvoiceContainerFilter(event.target.value)}
                aria-label="Filter invoices by container"
                style={{ minHeight: 40, minWidth: 240, padding: '0.6rem 0.75rem', border: '1px solid #cbd5e1', borderRadius: '0.65rem', background: '#fff' }}
              >
                <option value="ALL">All containers</option>
                {invoiceContainerOptions.map(([id, label]) => <option key={id} value={id}>Container: {label}</option>)}
              </select>
              {(invoiceSearch || invoiceContainerFilter !== 'ALL') && <button type="button" className="pa-secondary-btn" onClick={() => { setInvoiceSearch(''); setInvoiceContainerFilter('ALL'); }}>Clear filters</button>}
            </div>
            {/* Sub-pestañas internas para facturas (carrusel horizontal) */}
            <div
              style={{
                display: 'flex',
                gap: '0.5rem',
                marginBottom: '0.75rem',
                overflowX: 'auto',
                paddingBottom: '0.25rem',
              }}
            >
              <button
                type="button"
                className={`tab-pill ${activeInvoiceTab === 'sinAprobar' ? 'active' : ''}`}
                style={{ ...tabColorStyle(INVOICE_FILTER_COLORS.pending), ...(activeInvoiceTab === 'sinAprobar' ? { color: INVOICE_FILTER_COLORS.pending.color, backgroundColor: INVOICE_FILTER_COLORS.pending.background, borderColor: INVOICE_FILTER_COLORS.pending.border } : {}), minWidth: 120, fontSize: '0.8rem' }}
                onClick={() => setActiveInvoiceTab('sinAprobar')}
              >
                Pending approval
              </button>
              <button
                type="button"
                className={`tab-pill ${activeInvoiceTab === 'aprobadas' ? 'active' : ''}`}
                style={{ ...tabColorStyle(INVOICE_FILTER_COLORS.approved), ...(activeInvoiceTab === 'aprobadas' ? { color: INVOICE_FILTER_COLORS.approved.color, backgroundColor: INVOICE_FILTER_COLORS.approved.background, borderColor: INVOICE_FILTER_COLORS.approved.border } : {}), minWidth: 120, fontSize: '0.8rem' }}
                onClick={() => setActiveInvoiceTab('aprobadas')}
              >
                Approved
              </button>
              <button type="button" className={`tab-pill ${activeInvoiceTab === 'todas' ? 'active' : ''}`} style={{ ...tabColorStyle(INVOICE_FILTER_COLORS.all), ...(activeInvoiceTab === 'todas' ? { color: INVOICE_FILTER_COLORS.all.color, backgroundColor: INVOICE_FILTER_COLORS.all.background, borderColor: INVOICE_FILTER_COLORS.all.border } : {}), minWidth: 100, fontSize: '0.8rem' }} onClick={() => setActiveInvoiceTab('todas')}>All</button>
              <button type="button" className={`tab-pill ${activeInvoiceTab === 'problemas' ? 'active' : ''}`} style={{ ...tabColorStyle(INVOICE_FILTER_COLORS.problems), ...(activeInvoiceTab === 'problemas' ? { color: INVOICE_FILTER_COLORS.problems.color, backgroundColor: INVOICE_FILTER_COLORS.problems.background, borderColor: INVOICE_FILTER_COLORS.problems.border } : {}), minWidth: 110, fontSize: '0.8rem' }} onClick={() => setActiveInvoiceTab('problemas')}>Problems</button>
              <button
                type="button"
                className={`tab-pill ${activeInvoiceTab === 'enviadas' ? 'active' : ''}`}
                style={{ ...tabColorStyle(INVOICE_FILTER_COLORS.sent), ...(activeInvoiceTab === 'enviadas' ? { color: INVOICE_FILTER_COLORS.sent.color, backgroundColor: INVOICE_FILTER_COLORS.sent.background, borderColor: INVOICE_FILTER_COLORS.sent.border } : {}), minWidth: 120, fontSize: '0.8rem' }}
                onClick={() => setActiveInvoiceTab('enviadas')}
              >
                Sent
              </button>
              <button
                type="button"
                className={`tab-pill ${activeInvoiceTab === 'pagadas' ? 'active' : ''}`}
                style={{ ...tabColorStyle(INVOICE_FILTER_COLORS.paid), ...(activeInvoiceTab === 'pagadas' ? { color: INVOICE_FILTER_COLORS.paid.color, backgroundColor: INVOICE_FILTER_COLORS.paid.background, borderColor: INVOICE_FILTER_COLORS.paid.border } : {}), minWidth: 120, fontSize: '0.8rem' }}
                onClick={() => setActiveInvoiceTab('pagadas')}
              >
                Paid
              </button>
            </div>

            <div style={{ maxHeight: '65vh', overflowY: 'auto', overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '0.5rem' }}>
            {/* Encabezados de la tabla de facturas */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(220px, 2fr) 200px 150px 100px 140px 140px 500px',
                columnGap: '0.75rem',
                padding: '0.4rem 0',
                fontSize: '0.8rem',
                color: '#64748b',
                borderBottom: '1px solid #e2e8f0',
                fontWeight: 600,
                minWidth: 1520,
              }}
            >
              <span style={{ minWidth: 180 }}>Tracking</span>
              <span style={{ minWidth: 180 }}>Customer / account</span>
              <span style={{ minWidth: 140 }}>Carrier</span>
              <span style={{ minWidth: 90 }}>Total</span>
              <span style={{ minWidth: 150 }}>Approval</span>
              <span style={{ minWidth: 150 }}>Invoice status</span>
              <span style={{ textAlign: 'left', minWidth: 500 }}>Actions</span>
            </div>

            <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {facturasFiltradas.map((f) => {

                const approval = (f.approval_status || '').toUpperCase();
                const invoice = (f.invoice_status || '').toUpperCase();

                const approvalLabel =
                  approval === 'APPROVED'
                    ? 'Approved'
                    : approval === 'REJECTED'
                      ? 'Rejected'
                      : 'Not approved / Review';

                const invoiceLabel =
                  invoice === 'PAID'
                    ? 'Paid'
                    : invoice === 'SENT'
                      ? 'Sent'
                      : invoice === 'OVERDUE'
                        ? 'Overdue'
                        : 'Pending';

                const formatMoney = (v: number | null) => {
                  if (typeof v !== 'number' || Number.isNaN(v)) return '$0.00';
                  return `$${v.toFixed(2)}`;
                };

                const isApproved = approval === 'APPROVED';
                const isPendingApproval = !approval || approval === 'PENDING';
                const isSent = invoice === 'SENT';
                const isPaid = invoice === 'PAID';
                const invoiceActions: AdminInvoiceAction[] = [
                  { id: 'view-invoice', label: 'View invoice', group: 'Invoice', onSelect: () => void openActualInvoice(f) },
                  { id: 'edit-add-ons', label: 'Edit invoice add-ons', group: 'Invoice', onSelect: () => handleAdminEditInvoiceAddOns(f) },
                  { id: 'print-invoice', label: 'PDF / Print invoice', group: 'Invoice', onSelect: () => printInvoice(f) },
                ];
                if (isAdmin && !isPaid && !(f.displaySummary?.paid)) invoiceActions.push({ id: 'review-handling', label: 'Review base / handling', group: 'Invoice', onSelect: () => void reviewAdminInvoiceHandling(f) });

                return (
                  <li
                    key={f.id}
                    style={{
                      padding: '0.8rem 0',
                      borderBottom: '1px solid #e2e8f0',
                      fontSize: '0.9rem',
                      display: 'grid',
                      gridTemplateColumns: 'minmax(220px, 2fr) 200px 150px 100px 140px 140px 500px',
                      columnGap: '0.75rem',
                      alignItems: 'center',
                      minWidth: 1520,
                    }}
                  >
                    <span
                      style={{
                        fontWeight: 600,
                        minWidth: 180,
                        overflowWrap: 'anywhere',
                      }}
                    >
                      <button type="button" className="ga-client360-tracking" onClick={() => void abrirDetallePedido(f.id)} title="Open invoice details">
                        #{f.tracking}
                      </button>
                      <span style={{ display: 'block', marginTop: '0.25rem', color: '#7c3aed', fontSize: '0.78rem', fontWeight: 700 }}>
                        {f.invoice_number || 'Invoice number pending'}
                      </span>
                    </span>
                    <span
                      style={{
                        color: '#0f172a',
                        minWidth: 180,
                      }}
                    >
                      <span style={{ display: 'block', fontWeight: 600 }}>{f.clienteNombre || '-'}</span>
                      <span style={{ display: 'block', marginTop: '0.2rem', color: '#64748b', fontSize: '0.8rem' }}>
                        Account: {f.clienteNumero != null ? `#${f.clienteNumero}` : '-'}
                      </span>
                    </span>
                    <span
                      style={{
                        color: '#475569',
                        minWidth: 140,
                        maxWidth: 160,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {f.carrier || '-'}
                    </span>
                    <span style={{ fontFeatureSettings: '"tnum" on', minWidth: 90 }}>
                      {formatMoney(invoiceDisplayAmounts(f).total)}
                    </span>
                    <span
                      style={{
                        color: approval === 'APPROVED' ? '#166534' : '#b45309',
                        fontSize: '0.85rem',
                        minWidth: 150,
                      }}
                    >
                      {approvalLabel}
                    </span>
                    <span
                      style={{
                        color:
                          invoice === 'PAID'
                            ? '#166534'
                            : invoice === 'OVERDUE'
                              ? '#b91c1c'
                              : '#1d4ed8',
                        fontSize: '0.85rem',
                        minWidth: 150,
                      }}
                    >
                      {invoiceLabel}
                    </span>
                    <div style={{ minWidth: 500, paddingLeft: '0.35rem' }}>
                      <AdminInvoiceActions
                        tracking={f.tracking}
                        approvalLabel={isApproved ? 'Unapprove' : 'Approve'}
                        onApprovalChange={() => handleAdminChangeApproval(f, isApproved ? 'PENDING' : 'APPROVED')}
                        sendLabel={isSent ? 'Resend invoice' : 'Send invoice'}
                        onSend={() => void handleAdminSendInvoice(f)}
                        sendDisabled={isPaid}
                        onRecordPayment={() => openConfirmPayInvoice(f)}
                        recordPaymentDisabled={isPaid}
                        actions={invoiceActions}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
            </div>
          </div>
        )}

        {activeTab === 'incidencias' && pedidosConIncidencia.length > 0 && (
          <div style={{ width: "100%", overflowX: "auto" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap", marginBottom: "0.85rem" }}>
              <input
                type="search"
                value={incidenciaFiltro}
                onChange={(event) => setIncidenciaFiltro(event.target.value)}
                placeholder="Search tracking number, customer name, or account number..."
                aria-label="Search issues by tracking number, customer name, or account number"
                style={{ width: "100%", maxWidth: 460, padding: "0.55rem 0.8rem", borderRadius: "999px", border: "1px solid #cbd5e1", fontSize: "0.88rem", outline: "none", background: "#fff" }}
              />
              <span style={{ color: "#64748b", fontSize: "0.82rem" }}>
                {incidenciasFiltradas.length} of {pedidosConIncidencia.length} issues
              </span>
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1.4fr 2fr 2.6fr 1.1fr 1fr",
                columnGap: "1rem",
                padding: "0.4rem 0",
                fontSize: "0.8rem",
                color: "#64748b",
                borderBottom: "1px solid #e2e8f0",
                fontWeight: 600,
                minWidth: 640,
              }}
            >
              <span style={{ minWidth: 100 }}>Tracking</span>
              <span style={{ minWidth: 140 }}>Customer</span>
              <span style={{ minWidth: 220 }}>Issue description</span>
              <span>Issue status</span>
              <span style={{ textAlign: "right", minWidth: 120 }}>Actions</span>
            </div>

            <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {incidenciasFiltradas.map((p) => {
                const clienteLabel =
                  p.clienteNumero != null && p.clienteNombre
                    ? `#${p.clienteNumero} - ${p.clienteNombre}`
                    : "Unknown owner / pending identification";
                const urls = obtenerUrlsIncidencia(p);
                const descripcion = p.problema_notas?.trim()
                  || (p.problema
                    ? "Problem flagged"
                    : p.issue_status === "OPEN"
                      ? "Issue open"
                      : urls.length > 0
                        ? "Issue photos attached"
                        : "Problem reported");

                return (
                  <li
                    key={p.id}
                    style={{
                      padding: "0.8rem 0",
                      borderBottom: "1px solid #e2e8f0",
                      fontSize: "0.9rem",
                      display: "grid",
                      gridTemplateColumns: "1.4fr 2fr 2.6fr 1.1fr 1fr",
                      columnGap: "0.75rem",
                      alignItems: "center",
                      minWidth: 640,
                    }}
                  >
                    <span
                      style={{
                        fontWeight: 600,
                        minWidth: 100,
                        maxWidth: 140,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      #{p.tracking}
                    </span>
                    <span
                      style={{
                        color: "#0f172a",
                        minWidth: 140,
                        maxWidth: 200,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {clienteLabel}
                    </span>
                    <span
                      style={{
                        color: "#475569",
                        fontSize: "0.85rem",
                        minWidth: 220,
                        maxWidth: 260,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {descripcion}
                    </span>
                    <span
                      style={{
                        color: p.issue_status === "RESOLVED" ? "#166534" : "#b45309",
                        fontWeight: 700,
                        fontSize: "0.8rem",
                      }}
                    >
                      {p.issue_status === "RESOLVED" ? "Resolved" : "Open"}
                    </span>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "flex-end",
                        gap: "0.35rem",
                      }}
                    >
                      <button
                        type="button"
                        title="Edit shipment and owner"
                        onClick={() => abrirEditarPedido(p)}
                        style={{ borderRadius: "999px", border: "1px solid #cbd5f5", backgroundColor: "#eff6ff", cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "0.3rem", color: "#1d4ed8", padding: "0.35rem 0.65rem", fontSize: "0.75rem", fontWeight: 700, whiteSpace: "nowrap" }}
                      >
                        <Pencil size={14} /> Edit / assign owner
                      </button>
                      <button
                        type="button"
                        title={p.issue_status === "RESOLVED" ? "Reopen issue" : "Resolve issue"}
                        onClick={() => void handleSetIssueStatus(p, p.issue_status === "RESOLVED" ? "OPEN" : "RESOLVED")}
                        style={{ borderRadius: "999px", border: "1px solid #bbf7d0", backgroundColor: "#f0fdf4", cursor: "pointer", color: "#166534", padding: "0.35rem 0.65rem", fontSize: "0.75rem", fontWeight: 700, whiteSpace: "nowrap" }}
                      >
                        {p.issue_status === "RESOLVED" ? "Reopen" : "Resolve"}
                      </button>
                      <button
                        type="button"
                        title="View images"
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: "999px",
                          border: "1px solid #bfdbfe",
                          backgroundColor: "#eff6ff",
                          cursor: urls.length ? "pointer" : "not-allowed",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          color: "#1d4ed8",
                          opacity: urls.length ? 1 : 0.5,
                        }}
                        disabled={urls.length === 0}
                        onClick={() => {
                          setIncidenciaTitulo(`#${p.tracking}`);
                          setIncidenciaImagenesFallidas([]);
                          setIncidenciaImagenes(urls);
                        }}
                      >
                        <ImageIcon size={16} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
            {incidenciasFiltradas.length === 0 && (
              <div style={{ padding: "1.5rem 0", color: "#64748b" }}>
                No issues match that tracking number, customer name, or account number.
              </div>
            )}
          </div>
        )}

        {(activeTab === 'clientes' || activeTab === 'prepaid') && (activeTab === 'prepaid' || clientes.length > 0) && (
          <div style={{ width: '100%', overflowX: 'auto' }}>
            {activeTab === 'prepaid' && <section style={{ marginBottom: '1.25rem', padding: '1rem 1.1rem', borderRadius: '0.9rem', border: '1px solid #bfdbfe', background: '#eff6ff' }}>
              <h3 style={{ margin: 0, color: '#1e3a8a' }}>Prepaid allowance</h3>
              <p style={{ margin: '0.35rem 0 0.8rem', color: '#475569' }}>Select a prepaid customer to view allowance usage, remaining cubic feet, and add more prepaid space.</p>
              <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', alignItems: 'end' }}>
                <label style={{ display: 'grid', gap: '0.25rem', minWidth: 280, flex: '1 1 300px' }}><span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#475569' }}>Prepaid customer</span><select value={prepaidCustomerId} onChange={(event) => setPrepaidCustomerId(event.target.value)} style={{ padding: '0.6rem 0.7rem', border: '1px solid #cbd5e1', borderRadius: '0.55rem', background: '#fff' }}><option value="">Select a customer</option>{prepaidCustomers.map((customer) => <option key={customer.id} value={customer.id}>#{customer.numero_cliente} — {customer.nombre}</option>)}</select></label>
                {(() => { const customer = prepaidCustomers.find((item) => item.id === prepaidCustomerId); const allowance = Number(customer?.prepaid_allowance_cubic_feet || 0); const used = Number(customer?.prepaid_used_cubic_feet || 0); const remaining = Math.max(0, allowance - used); return <>
                  <div style={{ padding: '0.45rem 0.7rem', background: '#fff', borderRadius: '0.55rem', minWidth: 105 }}><small style={{ color: '#64748b' }}>Allowance</small><strong style={{ display: 'block', color: '#1d4ed8' }}>{customer ? allowance.toFixed(2) : '—'} ft³</strong></div>
                  <div style={{ padding: '0.45rem 0.7rem', background: '#fff', borderRadius: '0.55rem', minWidth: 105 }}><small style={{ color: '#64748b' }}>Used</small><strong style={{ display: 'block', color: '#475569' }}>{customer ? used.toFixed(2) : '—'} ft³</strong></div>
                  <div style={{ padding: '0.45rem 0.7rem', background: '#fff', borderRadius: '0.55rem', minWidth: 105 }}><small style={{ color: '#64748b' }}>Remaining</small><strong style={{ display: 'block', color: remaining > 0 ? '#166534' : '#b45309' }}>{customer ? remaining.toFixed(2) : '—'} ft³</strong></div>
                </>; })()}
                <label style={{ display: 'grid', gap: '0.25rem', minWidth: 155 }}><span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#475569' }}>Add cubic feet</span><input type="number" min="0.01" step="0.01" value={prepaidAllowanceToAdd} onChange={(event) => setPrepaidAllowanceToAdd(event.target.value)} placeholder="e.g. 100" style={{ padding: '0.6rem 0.7rem', border: '1px solid #cbd5e1', borderRadius: '0.55rem' }} /></label>
                <button type="button" className="pa-primary-btn" onClick={() => void addPrepaidAllowance()} disabled={prepaidAllowanceSaving || !prepaidCustomers.some((customer) => customer.id === prepaidCustomerId)}>{prepaidAllowanceSaving ? 'Saving…' : 'Add allowance'}</button>
                {(() => { const customer = prepaidCustomers.find((item) => item.id === prepaidCustomerId); return customer ? <button type="button" className="pa-secondary-btn" onClick={() => printPrepaidUsageReport(customer)}>PDF usage report</button> : null; })()}
              </div>
            </section>}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '0.7fr 1.5fr 1.8fr 1.2fr 1.1fr 1fr 0.8fr',
                columnGap: '1rem',
                padding: '0.4rem 0',
                fontSize: '0.8rem',
                color: '#64748b',
                borderBottom: '1px solid #e2e8f0',
                fontWeight: 600,
                minWidth: 960,
              }}
            >
              <span style={{ minWidth: 80 }}>Account #</span>
              <span style={{ minWidth: 140 }}>Name</span>
              <span style={{ minWidth: 220 }}>Email</span>
              <span style={{ minWidth: 120 }}>Phone</span>
              <span style={{ minWidth: 110 }}>Port</span>
              <span style={{ minWidth: 120 }}>Account type</span>
              <div style={{ display: 'flex', justifyContent: 'flex-end', minWidth: 80 }}>Actions</div>
            </div>

            <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {customersForActiveTab.length > 0 ? customersForActiveTab.map((c) => (
                <li
                  key={c.id}
                  style={{
                    padding: '0.65rem 0',
                    borderBottom: '1px solid #e2e8f0',
                    fontSize: '0.9rem',
                    display: 'grid',
                    gridTemplateColumns: '0.7fr 1.5fr 1.8fr 1.2fr 1.1fr 1fr 0.8fr',
                    columnGap: '1rem',
                    alignItems: 'center',
                    minWidth: 960,
                  }}
                >
                  <span style={{ fontWeight: 600, minWidth: 80 }}>#{c.numero_cliente}</span>
                  <span style={{ color: '#0f172a', minWidth: 140 }}>{c.nombre}</span>
                  <span
                    style={{
                      color: '#475569',
                      minWidth: 220,
                      maxWidth: 220,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {c.email || '-'}
                  </span>
                  <span
                    style={{
                      color: '#475569',
                      minWidth: 120,
                      maxWidth: 120,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {c.telefono || '-'}
                  </span>
                  <span style={{ color: '#475569', textTransform: 'capitalize', minWidth: 110 }}>{c.puerto || '-'}</span>
                  <span style={{ color: '#475569', minWidth: 120, display: 'grid', gap: '0.25rem' }}>
                    <span>{adminAccountTypeLabel(c.tipo_cuenta, '-')}</span>
                  </span>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.35rem' }}>
                    <button
                      type="button"
                      title="Edit customer"
                      onClick={() => handleEditarCliente(c)}
                      style={{
                        width: '28px',
                        height: '28px',
                        borderRadius: '999px',
                        border: '1px solid #cbd5f5',
                        backgroundColor: '#eff6ff',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#1d4ed8',
                      }}
                    >
                      <Pencil size={16} />
                    </button>
                    <button
                      type="button"
                      title="Delete customer"
                      onClick={() => handleEliminarCliente(c.id)}
                      style={{
                        width: '28px',
                        height: '28px',
                        borderRadius: '999px',
                        border: '1px solid #fecaca',
                        backgroundColor: '#fee2e2',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#b91c1c',
                      }}
                    >
                    <Trash2 size={16} />
                    </button>
                  </div>
                </li>
              )) : <li style={{ padding: '1rem 0', color: '#64748b' }}>No prepaid customer accounts found.</li>}
            </ul>
          </div>
        )}

        {activeTab === 'track' && (
          <div style={{ width: '100%', minHeight: 520, borderRadius: '0.85rem', background: 'linear-gradient(145deg, #2d78b7 0%, #8fc7e8 100%)', padding: '2rem clamp(1rem, 8vw, 6rem)', boxSizing: 'border-box' }}>
            <div style={{ maxWidth: 1120, margin: '0 auto' }}>
              <label htmlFor="track-customer-search" style={{ display: 'block', marginBottom: '0.9rem' }}>
                <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Search customer</span>
                <input id="track-customer-search" type="search" value={trackCustomerQuery} onChange={(event) => setTrackCustomerQuery(event.target.value)} placeholder="Customer name, account number, phone or email" style={{ width: '100%', boxSizing: 'border-box', padding: '1rem 1.1rem', border: '1px solid #e2e8f0', borderRadius: '0.35rem', background: '#fff', color: '#334155', fontSize: '1.05rem', outline: 'none' }} />
              </label>
              <p style={{ color: '#fff', fontWeight: 700, margin: '0.3rem 0 0.45rem', fontSize: '0.95rem' }}>or find a package by its tracking number</p>
              <label htmlFor="track-number-search" style={{ display: 'block' }}>
                <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Search tracking number</span>
                <input id="track-number-search" type="search" value={trackTrackingQuery} onChange={(event) => setTrackTrackingQuery(event.target.value)} placeholder="Enter or scan any tracking number" style={{ width: '100%', boxSizing: 'border-box', padding: '1rem 1.1rem', border: '1px solid #e2e8f0', borderRadius: '0.35rem', background: '#fff', color: '#334155', fontSize: '1.05rem', outline: 'none' }} />
              </label>
              <p style={{ color: '#fff', textAlign: 'center', margin: '1.4rem 0 0', fontSize: '0.9rem' }}>Searches the customer’s complete package history.</p>
              {(trackCustomerQuery.trim() || trackTrackingQuery.trim()) && <div style={{ marginTop: '1.25rem', background: '#fff', borderRadius: '0.65rem', padding: '1rem' }}>
                {!trackResults.length ? <p style={{ color: '#64748b', margin: '0.75rem 0' }}>No shipments found for this search.</p> : <>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.5rem', paddingBottom: '0.85rem', borderBottom: '1px solid #e2e8f0' }}>
                    <strong style={{ fontSize: '1.15rem', color: '#0f172a' }}>{trackResults.length}</strong>
                    <span style={{ color: '#475569' }}>total package{trackResults.length === 1 ? '' : 's'}</span>
                  </div>
                  {SHIPMENT_STAGE_OPTIONS.filter(([value]) => value !== 'ALL').map(([stage, label]) => {
                    const shipments = trackStageGroups[stage] || [];
                    const style = TRACK_STAGE_STYLES[stage] || TRACK_STAGE_STYLES.RECEIVED;
                    const groupedByContainer = stage === 'PICKED_UP' ? shipments.reduce<Record<string, Pedido[]>>((groups, shipment) => {
                      const key = shipment.containerLabels?.[0] || 'Collected without container';
                      (groups[key] ||= []).push(shipment);
                      return groups;
                    }, {}) : null;
                    return <section key={stage} style={{ padding: '0.9rem 0', borderBottom: '1px solid #e2e8f0' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: style.color, fontWeight: 800, fontSize: '1rem' }}>
                        <span style={{ width: 7, height: 22, borderRadius: 3, background: style.color }} />
                        <span>{label}</span>
                        <span>({shipments.length})</span>
                      </div>
                      {!shipments.length ? <p style={{ margin: '0.4rem 0 0 1rem', color: '#64748b', fontSize: '0.86rem' }}>Nothing at this stage</p> : groupedByContainer ? Object.entries(groupedByContainer).map(([container, containerShipments]) => <details key={container} open style={{ margin: '0.55rem 0 0 1rem', border: '1px solid #e2e8f0', borderRadius: 8, overflow: 'hidden' }}><summary style={{ cursor: 'pointer', padding: '0.65rem 0.8rem', background: '#f8fafc', color: '#334155', fontWeight: 700 }}>{container} <span style={{ color: '#64748b', fontWeight: 500 }}>({containerShipments.length} package{containerShipments.length === 1 ? '' : 's'})</span></summary>{containerShipments.map((shipment) => <button key={shipment.id} type="button" onClick={() => void abrirDetallePedido(shipment.id)} style={{ width: '100%', display: 'flex', justifyContent: 'space-between', gap: '0.75rem', textAlign: 'left', padding: '0.65rem 0.8rem', border: 0, borderTop: '1px solid #e2e8f0', background: '#fff', cursor: 'pointer' }}><strong style={{ color: style.color, overflowWrap: 'anywhere' }}>{shipment.tracking}</strong><span style={{ color: '#475569' }}>{shipment.clienteNombre || 'Unassigned'}{shipment.clienteNumero != null ? ` (#${shipment.clienteNumero})` : ''}</span></button>)}</details>) : shipments.map((shipment) => <button key={shipment.id} type="button" onClick={() => void abrirDetallePedido(shipment.id)} style={{ width: '100%', display: 'flex', justifyContent: 'space-between', gap: '0.75rem', textAlign: 'left', margin: '0.45rem 0 0 1rem', padding: '0.65rem 0.8rem', border: '1px solid #e2e8f0', borderRadius: 8, background: '#fff', cursor: 'pointer' }}><strong style={{ color: style.color, overflowWrap: 'anywhere' }}>{shipment.tracking}</strong><span style={{ color: '#475569' }}>{shipment.clienteNombre || 'Unassigned'}{shipment.clienteNumero != null ? ` (#${shipment.clienteNumero})` : ''}</span></button>)}
                    </section>;
                  })}
                </>}
              </div>}
            </div>
          </div>
        )}

        {activeTab === 'pedidos' && pedidos.length === 0 && <p role={pedidosLoadError ? "alert" : "status"} style={{ padding: '1.5rem', textAlign: 'center', color: '#64748b' }}>{pedidosLoadError ? `Unable to load shipments: ${pedidosLoadError}` : pedidosLoaded ? "No shipments to display" : "Loading shipments…"}</p>}

        {activeTab === 'pedidos' && pedidos.length > 0 && (
          <div style={{ width: '100%', overflowX: 'auto' }}>
            {/* Filtro por tracking, número de cuenta o nombre de cliente */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  placeholder="Search tracking, customer account, or name..."
                  value={pedidoFiltro}
                  onChange={(e) => setPedidoFiltro(e.target.value)}
                  style={{
                    width: '100%',
                    maxWidth: '320px',
                    padding: '0.45rem 0.75rem',
                    borderRadius: '999px',
                    border: '1px solid #e2e8f0',
                    fontSize: '0.85rem',
                    outline: 'none',
                  }}
                />
                <select value={pedidoEtapa} onChange={(e) => setPedidoEtapa(e.target.value)} style={{ padding: '0.45rem 0.7rem', borderRadius: '999px', border: '1px solid #e2e8f0', background: '#fff', fontSize: '0.85rem' }} aria-label="Filter shipments by stage">
                  {SHIPMENT_STAGE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </div>
              <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', width: '100%' }}>
                {SHIPMENT_STAGE_OPTIONS.map(([value, label]) => <button key={value} type="button" onClick={() => setPedidoEtapa(value)} style={{ border: pedidoEtapa === value ? '1px solid #2563eb' : '1px solid #e2e8f0', background: pedidoEtapa === value ? '#eff6ff' : '#fff', color: pedidoEtapa === value ? '#1d4ed8' : '#475569', borderRadius: '999px', padding: '0.25rem 0.55rem', fontSize: '0.74rem', cursor: 'pointer' }}>{label}{value !== 'ALL' ? ` (${pedidos.filter((p) => trackPackageStage(p) === value).length})` : ` (${pedidos.length})`}</button>)}
              </div>
            </div>

            {/* Encabezados de la tabla de pedidos */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '2fr 2fr 1.2fr 1.2fr',
                columnGap: '0.75rem',
                padding: '0.4rem 0',
                fontSize: '0.8rem',
                color: '#64748b',
                borderBottom: '1px solid #e2e8f0',
                fontWeight: 600,
                minWidth: 760,
              }}
            >
              <span style={{ minWidth: 200 }}>Tracking</span>
              <span style={{ minWidth: 140 }}>Customer</span>
              <span style={{ minWidth: 120 }}>Status</span>
              <span style={{ textAlign: 'right', minWidth: 80 }}>Actions</span>
            </div>

            <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {pedidos
                .filter((p) => {
                  const term = pedidoFiltro.trim().toLowerCase();
                  const num = p.clienteNumero != null ? String(p.clienteNumero) : "";
                  const name = p.clienteNombre ? p.clienteNombre.toLowerCase() : "";
                  const email = p.clienteEmail ? p.clienteEmail.toLowerCase() : "";
                  const phoneDigits = String(p.clienteTelefono || "").replace(/\D/g, "");
                  const searchPhoneDigits = term.replace(/\D/g, "");
                  const tracking = p.tracking ? String(p.tracking).toLowerCase() : "";
                  const matchesCustomer = !term || tracking.includes(term) || num.includes(term) || name.includes(term) || email.includes(term) || (searchPhoneDigits.length >= 3 && phoneDigits.includes(searchPhoneDigits));
                  const matchesStage = pedidoEtapa === "ALL" || trackPackageStage(p) === pedidoEtapa;
                  return matchesCustomer && matchesStage;
                })
                .map((p) => {
                const clienteLabel =
                  p.clienteNumero != null && p.clienteNombre
                    ? `#${p.clienteNumero} - ${p.clienteNombre}`
                    : '';

                return (
                  <li
                    key={p.id}
                    style={{
                      padding: '0.8rem 0',
                      borderBottom: '1px solid #e2e8f0',
                      fontSize: '0.9rem',
                      display: 'grid',
                      gridTemplateColumns: '2fr 2fr 1.2fr 1.2fr',
                      columnGap: '0.75rem',
                      alignItems: 'center',
                      minWidth: 760,
                      cursor: 'default',
                    }}
                  >
                    <span style={{ fontWeight: 600, minWidth: 200, overflowWrap: 'anywhere' }}>
                      <button
                        type="button"
                        className="ga-client360-tracking"
                        onClick={() => void abrirDetallePedido(p.id)}
                        title="Open shipment details"
                        style={String(p.invoice_status || "").trim().toUpperCase() === "PAID" ? { color: "#166534", fontWeight: 800 } : undefined}
                      >
                        #{p.tracking}
                      </button>
                    </span>
                    <span
                      style={{
                        color: '#0f172a',
                        minWidth: 140,
                        maxWidth: 200,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {clienteLabel}
                    </span>
                    <span
                      style={{
                        color: p.estado === 'Check In' ? '#16a34a' : '#0f172a',
                        background: 'transparent',
                        border: '0',
                        borderRadius: '0',
                        fontWeight: 700,
                        textTransform: 'capitalize',
                        minWidth: 120,
                        maxWidth: 160,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        padding: 0,
                        display: 'inline-block',
                      }}
                    >
                      {adminShipmentStatusLabel(p.estado, '-')}
                    </span>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.35rem' }} onClick={(event) => event.stopPropagation()}>
                      <button
                        type="button"
                        title="Edit shipment"
                        style={{
                          width: '28px',
                          height: '28px',
                          borderRadius: '999px',
                          border: '1px solid #bfdbfe',
                          backgroundColor: '#eff6ff',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#1d4ed8',
                        }}
                        onClick={() => abrirEditarPedido(p)}
                      >
                        <Pencil size={16} />
                      </button>
                      <button
                        type="button"
                        title="Delete shipment"
                        style={{
                          width: '28px',
                          height: '28px',
                          borderRadius: '999px',
                          border: '1px solid #fecaca',
                          backgroundColor: '#fee2e2',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#b91c1c',
                        }}
                        onClick={() => handleDeletePedido(p.id)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      {incidenciaImagenes && incidenciaImagenes.length > 0 && (
        <div
          className="pa-modal-overlay"
          onClick={() => {
            setIncidenciaImagenes(null);
            setIncidenciaTitulo("");
            setIncidenciaImagenesFallidas([]);
          }}
        >
          <div
            className="pa-modal"
            style={{
              maxWidth: "960px",
              maxHeight: "80vh",
              overflowY: "auto",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pa-modal-header">
              <h4
                className="pa-modal-title"
                style={{
                  maxWidth: "calc(100% - 40px)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  marginRight: "0.5rem",
                }}
              >
                {incidenciaTitulo || "Issue images"}
              </h4>
              <button
                type="button"
                className="pa-close-btn"
                onClick={() => {
                  setIncidenciaImagenes(null);
                  setIncidenciaTitulo("");
                  setIncidenciaImagenesFallidas([]);
                }}
              >
                ×
              </button>
            </div>

            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "1rem",
                justifyContent: "center",
              }}
            >
              {incidenciaImagenes.map((url, idx) => (
                <div
                  key={`${url}-${idx}`}
                  style={{
                    borderRadius: "0.75rem",
                    overflow: "hidden",
                    border: "1px solid #e5e7eb",
                    background: "#f9fafb",
                    maxWidth: "420px",
                    maxHeight: "420px",
                  }}
                >
                  {incidenciaImagenesFallidas.includes(url) ? (
                    <div
                      role="alert"
                      style={{
                        minWidth: "280px",
                        minHeight: "180px",
                        padding: "1.25rem",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: "0.75rem",
                        textAlign: "center",
                        color: "#991b1b",
                        background: "#fef2f2",
                      }}
                    >
                      <strong>Photo could not be loaded</strong>
                      <span style={{ fontSize: "0.82rem", color: "#7f1d1d" }}>
                        The storage URL was unavailable in this browser.
                      </span>
                      <a
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: "#1d4ed8", fontWeight: 700, textDecoration: "underline" }}
                      >
                        Open image in new tab
                      </a>
                    </div>
                  ) : (
                    <button type="button" onClick={() => setAdminPreviewPhoto(url)} title="Open photo" aria-label="Open issue photo" style={{ display: "block", width: "100%", padding: 0, border: 0, background: "transparent", cursor: "zoom-in" }}>
                      <Image
                        src={url}
                        alt="Issue photo"
                        width={800}
                        height={800}
                        unoptimized
                        onError={() => setIncidenciaImagenesFallidas((current) => current.includes(url) ? current : [...current, url])}
                        style={{ width: "100%", height: "100%", objectFit: "contain" }}
                      />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {editingInvoiceAddOns && (
        <div className="pa-modal-overlay">
          <div className="pa-modal">
            <div className="pa-modal-header">
              <h4 className="pa-modal-title">Edit invoice adjustment</h4>
              <button type="button" className="pa-close-btn" onClick={() => setEditingInvoiceAddOns(null)}>×</button>
            </div>
            <div className="pa-field">
              <label htmlFor="admin-invoice-charge-type">Adjustment type</label>
              <select id="admin-invoice-charge-type" className="pa-input" value={invoiceAddOnType} onChange={(event) => setInvoiceAddOnType(event.target.value)}>
                <option value="">Select an adjustment</option>
                <optgroup label="Invoice adjustments">
                  {ADMIN_INVOICE_ADJUSTMENT_OPTIONS.map((option) => <option key={option} value={option}>{option}</option>)}
                </optgroup>
                <optgroup label="Additional charges">
                  {INVOICE_ADDITIONAL_CHARGE_OPTIONS.map((option) => <option key={option} value={option}>{option}</option>)}
                </optgroup>
              </select>
            </div>
            {invoiceAddOnType === "Discount" ? <div className="pa-field">
              <label htmlFor="admin-invoice-discount-code">Available discount</label>
              <select id="admin-invoice-discount-code" className="pa-input" value={invoiceDiscountCode} onChange={(event) => setInvoiceDiscountCode(event.target.value as keyof typeof INVOICE_DISCOUNTS)}>
                <option value="">Select a discount</option>
                {Object.entries(INVOICE_DISCOUNTS).filter(([, discount]) => !("hidden" in discount && discount.hidden)).map(([code, discount]) => <option key={code} value={code}>{discount.label}</option>)}
              </select>
            </div> : <div className="pa-field">
              <label htmlFor="admin-invoice-charge-amount">Amount</label>
              <input id="admin-invoice-charge-amount" className="pa-input" type="number" min="0.01" step="0.01" value={invoiceAddOnAmount} onChange={(event) => setInvoiceAddOnAmount(event.target.value)} placeholder="0.00" />
            </div>}
            <div className="pa-modal-actions">
              <button type="button" className="pa-secondary-btn" onClick={() => setEditingInvoiceAddOns(null)}>Cancel</button>
              <button type="button" className="pa-primary-btn" disabled={!invoiceAddOnType || (invoiceAddOnType === "Discount" ? !invoiceDiscountCode : !invoiceAddOnAmount)} onClick={() => void saveAdminInvoiceAddOn()}>{invoiceAddOnType === "Discount" ? "Apply discount" : "Save adjustment"}</button>
            </div>
          </div>
        </div>
      )}

      {isManualInvoiceOpen && (
        <div className="pa-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="manual-invoice-title">
          <div className="pa-modal" style={{ maxWidth: 680, maxHeight: '90vh', overflowY: 'auto' }}>
            <div className="pa-modal-header">
              <h4 id="manual-invoice-title" className="pa-modal-title">Create manual invoice</h4>
              <button type="button" className="pa-close-btn" onClick={closeManualInvoice} aria-label="Close">×</button>
            </div>
            <p style={{ margin: '0 0 1rem', color: '#64748b', fontSize: '0.86rem' }}>
              This creates a shipment with a pending invoice using the existing billing rules. You can approve, send, print, or mark it paid from this tab afterward.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem' }}>
              <div className="pa-field">
                <label htmlFor="manual-invoice-customer">Customer</label>
                <select id="manual-invoice-customer" className="pa-input" value={manualInvoiceForm.customerId} onChange={(event) => setManualInvoiceForm((previous) => ({ ...previous, customerId: event.target.value }))}>
                  <option value="">No customer / internal invoice</option>
                  {clientes.map((customer) => <option key={customer.id} value={customer.id}>#{customer.numero_cliente} — {customer.nombre}</option>)}
                </select>
              </div>
              <div className="pa-field">
                <label htmlFor="manual-invoice-tracking">Tracking (optional)</label>
                <input id="manual-invoice-tracking" className="pa-input" value={manualInvoiceForm.tracking} onChange={(event) => setManualInvoiceForm((previous) => ({ ...previous, tracking: event.target.value }))} placeholder="Auto-generated if blank" />
              </div>
              <div className="pa-field" style={{ gridColumn: '1 / -1' }}>
                <label htmlFor="manual-invoice-description">Notes (optional)</label>
                <input id="manual-invoice-description" className="pa-input" value={manualInvoiceForm.description} onChange={(event) => setManualInvoiceForm((previous) => ({ ...previous, description: event.target.value }))} placeholder="Optional notes about this invoice" />
              </div>
            </div>
            <div style={{ marginTop: '0.85rem' }}>
              <div style={{ fontWeight: 700, color: '#334155', fontSize: '0.85rem', marginBottom: '0.45rem' }}>Additional charges</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.4rem 0.75rem' }}>
                <p style={{ margin: '0 0 0.6rem', color: '#64748b', fontSize: '0.78rem' }}>Select only the fees that apply and enter an amount for each one.</p>
                {MANUAL_INVOICE_CHARGE_OPTIONS.map((charge) => { const selected = Object.prototype.hasOwnProperty.call(manualInvoiceForm.charges, charge); return <label key={charge} style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '0.45rem', alignItems: 'center', color: '#475569', fontSize: '0.84rem' }}><input type="checkbox" checked={selected} onChange={(event) => setManualInvoiceForm((previous) => { const charges = { ...previous.charges }; if (event.target.checked) charges[charge] = charges[charge] || ''; else delete charges[charge]; return { ...previous, charges }; })} /><span>{charge}<input aria-label={`${charge} amount`} type="number" min="0.01" step="0.01" placeholder="Amount" disabled={!selected} value={manualInvoiceForm.charges[charge] || ''} onChange={(event) => setManualInvoiceForm((previous) => ({ ...previous, charges: { ...previous.charges, [charge]: event.target.value } }))} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '0.3rem', padding: '0.45rem 0.55rem', border: '1px solid #e2e8f0', borderRadius: '0.5rem' }} /></span></label>; })}
              </div>
            </div>
            <div style={{ marginTop: '1rem', paddingTop: '0.85rem', borderTop: '1px solid #e2e8f0' }}>
              <div style={{ fontWeight: 700, color: '#334155', fontSize: '0.85rem', marginBottom: '0.45rem' }}>Catalog items</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1fr) 100px auto', gap: '0.5rem', alignItems: 'end' }}>
                <div className="pa-field">
                  <label htmlFor="manual-invoice-catalog-item">Catalog item</label>
                  <select id="manual-invoice-catalog-item" className="pa-input" value={manualInvoiceCatalogItem} onChange={(event) => setManualInvoiceCatalogItem(event.target.value)}>
                    <option value="">Select an item</option>
                    {configuredCatalogItems.map((item) => <option key={item.id} value={item.id}>{item.label} — ${item.unitPrice.toFixed(2)} / {item.unit}</option>)}
                  </select>
                </div>
                <div className="pa-field">
                  <label htmlFor="manual-invoice-catalog-quantity">Qty</label>
                  <input id="manual-invoice-catalog-quantity" className="pa-input" type="number" min="1" step="1" value={manualInvoiceCatalogQuantity} onChange={(event) => setManualInvoiceCatalogQuantity(event.target.value)} />
                </div>
                <button type="button" className="pa-secondary-btn" onClick={addManualInvoiceCatalogLine} disabled={!manualInvoiceCatalogItem}>Add item</button>
              </div>
              {manualInvoiceCatalogLines.length > 0 && <div style={{ display: 'grid', gap: '0.35rem', marginTop: '0.6rem' }}>{manualInvoiceCatalogLines.map((line) => { const item = configuredCatalogItems.find((candidate) => candidate.id === line.itemId); if (!item) return null; return <div key={line.itemId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', padding: '0.45rem 0.6rem', borderRadius: '0.5rem', background: '#f8fafc', color: '#475569', fontSize: '0.82rem' }}><span>{formatCatalogCharge(item, line.quantity)}</span><button type="button" className="pa-close-btn" style={{ fontSize: '1rem' }} onClick={() => setManualInvoiceCatalogLines((previous) => previous.filter((candidate) => candidate.itemId !== line.itemId))} aria-label={`Remove ${item.label}`}>×</button></div>; })}</div>}
            </div>
            <div style={{ marginTop: '1rem', paddingTop: '0.85rem', borderTop: '1px solid #e2e8f0' }}>
              <div style={{ fontWeight: 700, color: '#334155', fontSize: '0.85rem', marginBottom: '0.45rem' }}>Custom line item</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1fr) 90px 120px auto', gap: '0.5rem', alignItems: 'end' }}>
                <div className="pa-field">
                  <label htmlFor="manual-invoice-custom-description">Description</label>
                  <input id="manual-invoice-custom-description" className="pa-input" value={manualInvoiceCustomDescription} onChange={(event) => setManualInvoiceCustomDescription(event.target.value)} placeholder="Item or service description" />
                </div>
                <div className="pa-field">
                  <label htmlFor="manual-invoice-custom-quantity">Qty</label>
                  <input id="manual-invoice-custom-quantity" className="pa-input" type="number" min="1" step="1" value={manualInvoiceCustomQuantity} onChange={(event) => setManualInvoiceCustomQuantity(event.target.value)} />
                </div>
                <div className="pa-field">
                  <label htmlFor="manual-invoice-custom-price">Unit price</label>
                  <input id="manual-invoice-custom-price" className="pa-input" type="number" min="0.01" step="0.01" value={manualInvoiceCustomPrice} onChange={(event) => setManualInvoiceCustomPrice(event.target.value)} placeholder="0.00" />
                </div>
                <button type="button" className="pa-secondary-btn" onClick={addManualInvoiceCustomLine} disabled={!manualInvoiceCustomDescription.trim() || !manualInvoiceCustomPrice}>Add custom item</button>
              </div>
              {manualInvoiceCustomLines.length > 0 && <div style={{ display: 'grid', gap: '0.35rem', marginTop: '0.6rem' }}>{manualInvoiceCustomLines.map((line, index) => <div key={`${line.description}-${index}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', padding: '0.45rem 0.6rem', borderRadius: '0.5rem', background: '#f8fafc', color: '#475569', fontSize: '0.82rem' }}><span>{line.description} × {line.quantity} — ${(line.quantity * line.unitPrice).toFixed(2)}</span><button type="button" className="pa-close-btn" style={{ fontSize: '1rem' }} onClick={() => setManualInvoiceCustomLines((previous) => previous.filter((_, candidateIndex) => candidateIndex !== index))} aria-label={`Remove ${line.description}`}>×</button></div>)}</div>}
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginTop: '0.9rem', color: '#475569', fontSize: '0.84rem' }}><input type="checkbox" checked={manualInvoiceForm.taxEnabled} onChange={(event) => setManualInvoiceForm((previous) => ({ ...previous, taxEnabled: event.target.checked }))} /> Apply handling fee (global default)</label>
            {manualInvoiceError && <p role="alert" style={{ margin: '0.9rem 0 0', color: '#b91c1c', fontSize: '0.84rem' }}>{manualInvoiceError}</p>}
            <div className="pa-modal-actions" style={{ marginTop: '1.1rem' }}>
              <button type="button" className="pa-secondary-btn" onClick={closeManualInvoice} disabled={manualInvoiceSaving}>Cancel</button>
              <button type="button" className="pa-primary-btn" onClick={() => void createManualInvoice()} disabled={manualInvoiceSaving}>{manualInvoiceSaving ? 'Creating…' : 'Create invoice'}</button>
            </div>
          </div>
        </div>
      )}

      {isPasswordModalOpen && (
        <div className="pa-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="admin-password-title">
          <div className="pa-modal" style={{ maxWidth: "460px" }}>
            <div className="pa-modal-header">
              <h4 id="admin-password-title" className="pa-modal-title">Change Admin password</h4>
          <button type="button" className="pa-close-btn" onClick={() => { setShowNewAdminPassword(false); setShowConfirmAdminPassword(false); setIsPasswordModalOpen(false); }} aria-label="Close">×</button>
            </div>
            <p style={{ margin: "0 0 1rem", color: "#64748b", fontSize: "0.88rem" }}>
              This changes the password for the Admin account currently signed in.
            </p>
            <div className="pa-field">
              <label htmlFor="new-admin-password">New password</label>
              <div className="pa-password-input-wrap">
                <input id="new-admin-password" className="pa-input" type={showNewAdminPassword ? "text" : "password"} minLength={8} value={newAdminPassword} onChange={(event) => setNewAdminPassword(event.target.value)} autoComplete="new-password" />
                <button type="button" className="pa-password-visibility-toggle" aria-label={showNewAdminPassword ? "Hide new password" : "Show new password"} aria-pressed={showNewAdminPassword} onClick={() => setShowNewAdminPassword((visible) => !visible)}>
                  {showNewAdminPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
              </div>
            </div>
            <div className="pa-field">
              <label htmlFor="confirm-admin-password">Confirm new password</label>
              <div className="pa-password-input-wrap">
                <input id="confirm-admin-password" className="pa-input" type={showConfirmAdminPassword ? "text" : "password"} minLength={8} value={confirmAdminPassword} onChange={(event) => setConfirmAdminPassword(event.target.value)} autoComplete="new-password" />
                <button type="button" className="pa-password-visibility-toggle" aria-label={showConfirmAdminPassword ? "Hide password confirmation" : "Show password confirmation"} aria-pressed={showConfirmAdminPassword} onClick={() => setShowConfirmAdminPassword((visible) => !visible)}>
                  {showConfirmAdminPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
              </div>
            </div>
            <div className="pa-modal-actions">
              <button type="button" className="pa-secondary-btn" onClick={() => { setShowNewAdminPassword(false); setShowConfirmAdminPassword(false); setIsPasswordModalOpen(false); }}>Cancel</button>
              <button type="button" className="pa-primary-btn" disabled={passwordSaving || !newAdminPassword || !confirmAdminPassword} onClick={() => void changeAdminPassword()}>
                {passwordSaving ? "Saving…" : "Change password"}
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingPayInvoice && (
        <div className="ga-modal-backdrop" role="dialog" aria-modal="true">
          <div className="ga-modal" style={{ maxWidth: 420 }}>
            <div className="ga-modal-header">
              <h4>Confirm payment</h4>
              <button
                type="button"
                className="ga-icon-button ga-icon-button-light"
                onClick={() => setPendingPayInvoice(null)}
                aria-label="Close"
              >
                <span style={{ lineHeight: 1 }}>×</span>
              </button>
            </div>
            <div className="ga-modal-body">
              <p style={{ marginBottom: '0.5rem', fontSize: '0.9rem' }}>
                {`Mark the invoice for tracking ${pendingPayInvoice.tracking} as PAID?`}
              </p>
              {pendingPayInvoice.clienteNombre && (
                <p style={{ margin: 0, fontSize: '0.85rem', color: '#6b7280' }}>
                  Customer: #{pendingPayInvoice.clienteNumero ?? '-'} - {pendingPayInvoice.clienteNombre}
                </p>
              )}
              <div className="pa-field" style={{ marginTop: '1rem' }}>
                <label htmlFor="admin-payment-method">Payment method</label>
                <select
                  id="admin-payment-method"
                  className="pa-input"
                  value={paymentMethod}
                  onChange={(event) => setPaymentMethod(event.target.value)}
                >
                  <option value="">Select a payment method</option>
                  <option value="Zelle">Zelle</option>
                  <option value="PayPal">PayPal</option>
                  <option value="Cash">Cash</option>
                  <option value="Bank Transfer / Wire">Bank Transfer / Wire</option>
                  <option value="Credit granted">Credit granted</option>
                </select>
              </div>
              <div className="pa-field">
                <label htmlFor="admin-payment-reference">Bank / payment reference</label>
                <input id="admin-payment-reference" className="pa-input" value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="Reference number" />
              </div>
              <div className="pa-field">
                <label htmlFor="admin-payment-date">Payment date</label>
                <input id="admin-payment-date" className="pa-input" type="date" value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} />
              </div>
              <div className="pa-field">
                <label htmlFor="admin-payment-notes">Payment details / notes</label>
                <textarea
                  id="admin-payment-notes"
                  className="pa-input"
                  rows={3}
                  value={paymentNotes}
                  onChange={(event) => setPaymentNotes(event.target.value)}
                  placeholder="Reference number, payer, or other payment details"
                />
              </div>
              <div className="pa-field">
                <label htmlFor="admin-customer-invoice-note">Customer-facing invoice note (optional)</label>
                <textarea id="admin-customer-invoice-note" className="pa-input" rows={2} value={customerInvoiceNote} onChange={(event) => setCustomerInvoiceNote(event.target.value)} placeholder="Only this note is shown to the customer." />
              </div>
            </div>
            <div className="ga-modal-actions" style={{ justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button
                type="button"
                className="ga-secondary-button"
                onClick={() => setPendingPayInvoice(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="ga-primary-button"
                onClick={handleConfirmPayInvoice}
              >
                Confirm payment
              </button>
            </div>
          </div>
        </div>
      )}

      {paymentDialogInvoice && <PaymentLedgerDialog key={`${paymentDialogInvoice.id}-${paymentDialogMode}`} invoice={paymentDialogInvoice} mode={paymentDialogMode} onClose={() => setPaymentDialogInvoice(null)} onChanged={handlePaymentChanged} />}
      {trackInvoiceSummary && <InvoiceViewModal invoice={trackInvoiceSummary} onClose={() => setTrackInvoiceSummary(null)} onOpenShipment={(shipmentId) => { setTrackInvoiceSummary(null); void abrirDetallePedido(shipmentId); }} actions={<button type="button" className="pa-secondary-btn" onClick={() => setTrackInvoiceSummary(null)}>Close</button>} />}
      {actualInvoicePreview && <div className="pa-modal-overlay" style={{ zIndex: 10050 }} onClick={() => setActualInvoicePreview(null)}><div className="pa-modal" role="dialog" aria-modal="true" aria-label="Actual invoice" onClick={(event) => event.stopPropagation()} style={{ width: "min(900px, 96vw)", maxHeight: "92vh", overflowY: "auto", padding: "1.5rem" }}><div className="pa-modal-header"><h2 className="pa-modal-title">Invoice</h2><button type="button" className="pa-close-btn" onClick={() => setActualInvoicePreview(null)} aria-label="Close invoice">×</button></div>{actualInvoicePreviewLoading ? <p role="status" style={{ color: "#64748b" }}>Loading invoice details…</p> : <InvoicePreview {...actualInvoicePreview} />}</div></div>}

      {customerSummary && (() => {
        const customerShipments = pedidos.filter((shipment) => shipment.numero_cliente_id === customerSummary.id || shipment.clienteNumero === customerSummary.numero_cliente);
        const waitingCount = customerShipments.filter((shipment) => shipmentStage(shipment.estado) === "UNLOADED").length;
        const customerInvoices = facturas.filter((invoice) => invoice.clienteNumero === customerSummary.numero_cliente);
        const unpaidCount = customerInvoices.filter((invoice) => paymentBalances[invoice.id]
          ? paymentBalances[invoice.id].balance > 0.005
          : String(invoice.invoice_status || "").toUpperCase() !== "PAID").length;
        const location = String(customerSummary.puerto || "Not specified").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
        return <div className="pa-modal-overlay" style={{ zIndex: 80 }} onClick={() => setCustomerSummary(null)}>
          <div className="pa-modal" role="dialog" aria-modal="true" aria-labelledby="shipment-customer-summary-title" onClick={(event) => event.stopPropagation()} style={{ width: "min(620px, 94vw)", maxHeight: "86vh", overflowY: "auto", padding: "1.35rem" }}>
            <div className="pa-modal-header" style={{ borderBottom: "1px solid #e2e8f0", paddingBottom: "0.75rem" }}>
              <h2 id="shipment-customer-summary-title" className="pa-modal-title">{customerSummary.nombre}, account #{customerSummary.numero_cliente}</h2>
              <button type="button" className="pa-close-btn" onClick={() => setCustomerSummary(null)} aria-label="Close customer summary">×</button>
            </div>
            <div style={{ padding: "0.75rem 0 0.6rem" }}>
              {[["Email", customerSummary.email || "Not provided"], ["Phone", customerSummary.telefono || "Not provided"], ["Location", location]].map(([label, value]) => <div key={label} style={{ display: "grid", gridTemplateColumns: "140px minmax(0,1fr)", gap: "0.75rem", padding: "0.35rem 0", color: "#334155", overflowWrap: "anywhere" }}><span style={{ color: "#64748b" }}>{label}</span><strong>{value}</strong></div>)}
              <div style={{ borderTop: "1px solid #e2e8f0", margin: "0.5rem 0", paddingTop: "0.5rem" }} />
              {[["Account", customerSummary.auth_user_id ? "Active" : "No portal login"], ["Boxes waiting", `${waitingCount} unloaded, not collected`], ["Unpaid", `${unpaidCount} invoice(s)`]].map(([label, value]) => <div key={label} style={{ display: "grid", gridTemplateColumns: "140px minmax(0,1fr)", gap: "0.75rem", padding: "0.35rem 0", color: "#334155", overflowWrap: "anywhere" }}><span style={{ color: "#64748b" }}>{label}</span><strong>{value}</strong></div>)}
            </div>
            <div className="pa-modal-actions" style={{ justifyContent: "flex-end", marginTop: "0.5rem" }}><button type="button" className="pa-secondary-btn" onClick={() => setCustomerSummary(null)}>Back to the package</button></div>
          </div>
        </div>;
      })()}
      {shipmentLabel && <CaribexLabelPrint label={shipmentLabel} onClose={() => setShipmentLabel(null)} mode="qr-reprint" labelSize={labelSize} />}

      {isPedidoDetalleOpen && (
        <ShipmentDetailsModal
          shipment={(pedidoDetalle || { id: "loading" }) as any}
          role="admin"
          lastScannedAt={pedidoDetalle?.lastScannedAt ?? null}
          versionLabel={`Web shipments v${webTabVersion("pedidos")}`}
          loading={pedidoDetalleLoading && !pedidoDetalle}
          error={pedidoDetalleError}
          onClose={() => {
            setIsPedidoDetalleOpen(false);
            if (!pedidoDetalleLoading) setPedidoDetalle(null);
          }}
          onPrintLabel={(shipment) => setShipmentLabel({
            tracking: String(shipment.tracking || ""),
            customerName: (Array.isArray(shipment.numero_cliente) ? shipment.numero_cliente[0] : shipment.numero_cliente)?.nombre || null,
            accountNumber: (Array.isArray(shipment.numero_cliente) ? shipment.numero_cliente[0] : shipment.numero_cliente)?.numero_cliente != null ? Number((Array.isArray(shipment.numero_cliente) ? shipment.numero_cliente[0] : shipment.numero_cliente)?.numero_cliente) : null,
            carrier: shipment.nombre_paqueteria || null,
            packageType: shipment.tipo_paquete || null,
            details: shipment.contenido || null,
          })}
          onOpenShipment={(shipmentId) => void abrirDetallePedido(shipmentId)}
          onOpenCustomer={(customer) => setCustomerSummary(customer as Cliente)}
          onOpenInvoice={(shipment) => {
            const customer = Array.isArray(shipment.numero_cliente) ? shipment.numero_cliente[0] || {} : shipment.numero_cliente || {};
            setTrackInvoiceSummary({
              id: String(shipment.id),
              tracking: String(shipment.tracking || "-"),
              clientName: customer.nombre || null,
              clientNumber: customer.numero_cliente != null ? Number(customer.numero_cliente) : null,
              carrier: shipment.nombre_paqueteria || null,
              typeLabel: shipment.tipo_paquete || "Shipment",
              contents: shipment.contenido || null,
              billingSubtotal: shipment.billing_subtotal ?? null,
              billingTax: shipment.billing_tax ?? null,
              billingTotal: shipment.billing_total ?? null,
              serviceDate: shipment.creado_en || shipment.hora_fecha || null,
              approvalStatus: String(shipment.approval_status || "PENDING").toUpperCase(),
              paymentStatus: String(shipment.invoice_status || "").toUpperCase() === "PAID" ? "Paid" : "Not paid",
              container: (shipment.contenedores || []).map((container: any) => container.codigo || container.id).join(", ") || "-",
            });
          }}
          onPreviewPhoto={setAdminPreviewPhoto}
          onPreviewSignature={(signature) => setAdminPreviewSignature(signature)}
          adjacent={pedidoDetalle ? (() => {
            const index = facturasFiltradas.findIndex((invoice) => invoice.id === pedidoDetalle.id);
            return index >= 0 ? { index, total: facturasFiltradas.length, onMove: (offset: number) => {
              const nextInvoice = facturasFiltradas[index + offset];
              if (nextInvoice) void abrirDetallePedido(nextInvoice.id);
            }} : undefined;
          })() : undefined}
        />
      )}

      {adminPreviewPhoto && <div className="pa-modal-overlay" onClick={() => setAdminPreviewPhoto(null)}><div className="pa-modal" role="dialog" aria-modal="true" aria-label="Enlarged problem photo" onClick={(event) => event.stopPropagation()} style={{ maxWidth: 1000, width: "min(94vw, 1000px)" }}><div className="pa-modal-header"><h4 className="pa-modal-title">Problem photo</h4><button type="button" className="pa-close-btn" onClick={() => setAdminPreviewPhoto(null)} aria-label="Close photo">×</button></div><div style={{ display: "flex", justifyContent: "center", padding: "1rem 0" }}><img src={adminPreviewPhoto} alt="Enlarged problem photo" style={{ display: "block", maxWidth: "100%", maxHeight: "72vh", width: "auto", height: "auto", objectFit: "contain", borderRadius: 10 }} /></div></div></div>}
      {adminPreviewSignature && <div className="pa-modal-overlay" onClick={() => setAdminPreviewSignature(null)}><div className="pa-modal" role="dialog" aria-modal="true" aria-label="Enlarged pickup signature" onClick={(event) => event.stopPropagation()} style={{ maxWidth: 900, width: "min(94vw, 900px)" }}><div className="pa-modal-header"><h4 className="pa-modal-title">Pickup signature</h4><button type="button" className="pa-close-btn" onClick={() => setAdminPreviewSignature(null)} aria-label="Close signature">×</button></div><div style={{ display: "flex", justifyContent: "center", padding: "1rem 0" }}><svg viewBox="0 0 340 250" role="img" aria-label={`Enlarged pickup signature for ${adminPreviewSignature.tracking}`} style={{ width: "min(680px, 86vw)", height: "min(500px, 62vh)", background: "#fff", border: "1px solid #cbd5e1", borderRadius: 10 }}>{adminPreviewSignature.paths.map((path, index) => <path key={`${adminPreviewSignature.id}-${index}`} d={path} stroke="#21395c" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />)}</svg></div></div></div>}

      {batchNewBoxLabels && (
        <CaribexBatchLabelPrint
          labels={batchNewBoxLabels}
          labelSize={labelSize}
          onClose={() => {
            setBatchNewBoxLabels(null);
          }}
        />
      )}

      {invoicePrintData && (
        <div id="admin-invoice-print-template" style={{ position: "absolute", left: "-100000px", top: 0, width: 820, background: "#fff", padding: 12 }} aria-hidden="true">
          <InvoicePreview {...invoicePrintData} />
        </div>
      )}

      {isPedidoEditOpen && (
        <div className="pa-modal-overlay">
          <div className="pa-modal" style={{ maxWidth: "640px" }}>
            <div className="pa-modal-header">
              <h4 className="pa-modal-title">Edit shipment</h4>
              <button type="button" className="pa-close-btn" onClick={cerrarModalEditarPedido}>
                ×
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await handleUpdatePedido();
              }}
            >
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: "1rem",
                  marginBottom: "1rem",
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
                  <label>Tracking</label>
                  <input
                    className="pa-input"
                    value={pedidoForm.tracking}
                    onChange={(e) => handlePedidoFormChange("tracking", e.target.value)}
                    required
                  />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
                  <label>Carrier</label>
                  <input
                    className="pa-input"
                    value={pedidoForm.carrier}
                    onChange={(e) => handlePedidoFormChange("carrier", e.target.value)}
                  />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
                  <label>Package type</label>
                  <select
                    className="pa-input"
                    value={pedidoForm.tipo_paquete}
                    onChange={(e) => handlePedidoFormChange("tipo_paquete", e.target.value)}
                  >
                    <option value="BOX">Box</option>
                    <option value="PACKAGE">Package</option>
                  </select>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
                  <label>Status</label>
                  <select
                    className="pa-input"
                    value={pedidoForm.estado}
                    onChange={(e) => handlePedidoFormChange("estado", e.target.value)}
                  >
                    {(() => {
                      const BASE = [
                        "Recibido",
                        "Registro",
                        "En transito",
                        "Descargado",
                        "Entregado",
                      ];
                      const current = pedidoForm.estado || "";
                      const options =
                        current && !BASE.includes(current) ? [current, ...BASE] : BASE;

                      return options.map((opt) => (
                        <option key={opt} value={opt}>
                          {adminShipmentStatusLabel(opt, opt)}
                        </option>
                      ));
                    })()}
                  </select>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
                  <label>Contents</label>
                  <input
                    className="pa-input"
                    value={pedidoForm.contenido}
                    onChange={(e) => handlePedidoFormChange("contenido", e.target.value)}
                  />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
                  <label>Notes</label>
                  <input
                    className="pa-input"
                    value={pedidoForm.notas}
                    onChange={(e) => handlePedidoFormChange("notas", e.target.value)}
                  />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
                  <label>Shipment owner</label>
                  <select
                    className="pa-input"
                    value={pedidoForm.numero_cliente_id || ""}
                    onChange={(e) => {
                      handlePedidoFormChange("numero_cliente_id", e.target.value);
                      const selected = clientes.find((cliente) => cliente.id === e.target.value);
                      setPedidoClienteLabel(selected ? `#${selected.numero_cliente} - ${selected.nombre}` : "No customer assigned");
                    }}
                  >
                    <option value="">Unassigned / owner unknown</option>
                    {clientes
                      .slice()
                      .sort((a, b) => String(a.nombre || "").localeCompare(String(b.nombre || "")))
                      .map((cliente) => (
                        <option key={cliente.id} value={cliente.id}>
                          #{cliente.numero_cliente} - {cliente.nombre}{cliente.email ? ` (${cliente.email})` : ""}
                        </option>
                      ))}
                  </select>
                  <small style={{ color: "#64748b" }}>Changing this owner updates where the shipment appears in Client 360 and the customer portal.</small>
                </div>
              </div>

              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "0.75rem",
                  marginBottom: "1.25rem",
                  borderTop: "1px solid #e5e7eb",
                  paddingTop: "0.75rem",
                }}
              >
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                    gap: "0.75rem 1rem",
                    fontSize: "0.8rem",
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, color: "#4b5563" }}>Received by</div>
                    <div style={{ color: "#111827" }}>{pedidoForm.registro || "-"}</div>
                  </div>
                  <div>
                    <div style={{ fontWeight: 600, color: "#4b5563" }}>Received date/time</div>
                    <div style={{ color: "#111827" }}>{formatStaffDateTime(pedidoForm.hora_fecha)}</div>
                  </div>
                  <div>
                    <div style={{ fontWeight: 600, color: "#4b5563" }}>Unloaded by</div>
                    <div style={{ color: "#111827" }}>{pedidoForm.descargado || "-"}</div>
                  </div>
                  <div>
                    <div style={{ fontWeight: 600, color: "#4b5563" }}>Unloaded date/time</div>
                    <div style={{ color: "#111827" }}>
                      {pedidoForm.fecha_descargado || "-"} {pedidoForm.hora_descargado ? formatStaffDateTime(pedidoForm.hora_descargado) : ""}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontWeight: 600, color: "#4b5563" }}>Delivered by</div>
                    <div style={{ color: "#111827" }}>{pedidoForm.entregado_por || "-"}</div>
                  </div>
                  <div>
                    <div style={{ fontWeight: 600, color: "#4b5563" }}>Delivered date/time</div>
                    <div style={{ color: "#111827" }}>
                      {pedidoForm.fecha_entregado || "-"} {pedidoForm.hora_entregado ? formatStaffDateTime(pedidoForm.hora_entregado) : ""}
                    </div>
                  </div>
                </div>

                {(
                  pedidoCheckin ||
                  pedidoCheckinForm.alto !== "" ||
                  pedidoCheckinForm.ancho !== "" ||
                  pedidoCheckinForm.largo !== "" ||
                  pedidoCheckinForm.peso !== "" ||
                  pedidoCheckinForm.problema ||
                  pedidoCheckinForm.consolidacion ||
                  pedidoCheckinForm.problema_notas.trim() !== "" ||
                  pedidoCheckinForm.cargos_adicionales.trim() !== ""
                ) && (
                  <div
                    style={{
                      marginTop: "0.5rem",
                      padding: "0.6rem 0.75rem",
                      borderRadius: "0.75rem",
                      background: "#f9fafb",
                      border: "1px solid #e5e7eb",
                    }}
                  >
                    <div
                      style={{
                        fontWeight: 600,
                        fontSize: "0.85rem",
                        marginBottom: "0.4rem",
                        color: "#374151",
                      }}
                    >
                      Check-in details
                    </div>
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                        gap: "0.4rem 1rem",
                        fontSize: "0.8rem",
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600, color: "#4b5563" }}>Height</div>
                        <input
                          className="pa-input"
                          type="number"
                          value={pedidoCheckinForm.alto}
                          onChange={(e) =>
                            handleCheckinFormChange("alto", e.target.value)
                          }
                        />
                      </div>
                      <div>
                        <div style={{ fontWeight: 600, color: "#4b5563" }}>Width</div>
                        <input
                          className="pa-input"
                          type="number"
                          value={pedidoCheckinForm.ancho}
                          onChange={(e) =>
                            handleCheckinFormChange("ancho", e.target.value)
                          }
                        />
                      </div>
                      <div>
                        <div style={{ fontWeight: 600, color: "#4b5563" }}>Length</div>
                        <input
                          className="pa-input"
                          type="number"
                          value={pedidoCheckinForm.largo}
                          onChange={(e) =>
                            handleCheckinFormChange("largo", e.target.value)
                          }
                        />
                      </div>
                      <div>
                        <div style={{ fontWeight: 600, color: "#4b5563" }}>Weight</div>
                        <input
                          className="pa-input"
                          type="number"
                          value={pedidoCheckinForm.peso}
                          onChange={(e) =>
                            handleCheckinFormChange("peso", e.target.value)
                          }
                        />
                      </div>
                      <div>
                        <div style={{ fontWeight: 600, color: "#4b5563" }}>Issue</div>
                        <label style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
                          <input
                            type="checkbox"
                            checked={pedidoCheckinForm.problema}
                            onChange={(e) =>
                              handleCheckinFormChange("problema", e.target.checked)
                            }
                          />
                          <span style={{ color: "#111827" }}>
                            {pedidoCheckinForm.problema ? "Yes" : "No"}
                          </span>
                        </label>
                      </div>
                      <div>
                        <div style={{ fontWeight: 600, color: "#4b5563" }}>Consolidation</div>
                        <label style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
                          <input
                            type="checkbox"
                            checked={pedidoCheckinForm.consolidacion}
                            onChange={(e) =>
                              handleCheckinFormChange("consolidacion", e.target.checked)
                            }
                          />
                          <span style={{ color: "#111827" }}>
                            {pedidoCheckinForm.consolidacion ? "Yes" : "No"}
                          </span>
                        </label>
                      </div>
                      <div style={{ gridColumn: "1 / -1" }}>
                        <div style={{ fontWeight: 600, color: "#4b5563" }}>Issue notes</div>
                        <textarea
                          className="pa-input"
                          rows={2}
                          value={pedidoCheckinForm.problema_notas}
                          onChange={(e) =>
                            handleCheckinFormChange("problema_notas", e.target.value)
                          }
                        />
                      </div>
                      <div style={{ gridColumn: "1 / -1" }}>
                        <div style={{ fontWeight: 600, color: "#4b5563" }}>Additional charges</div>
                        <textarea
                          className="pa-input"
                          rows={2}
                          value={pedidoCheckinForm.cargos_adicionales}
                          onChange={(e) =>
                            handleCheckinFormChange("cargos_adicionales", e.target.value)
                          }
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(2, 1fr)",
                  gap: "1rem",
                  marginBottom: "1rem",
                }}
              >
                <div style={{ display: "grid", gap: "0.35rem" }}>
                  <label>Unloaded date</label>
                  <input
                    type="date"
                    className="pa-input"
                    value={pedidoForm.fecha_descargado}
                    onChange={(e) => handlePedidoFormChange("fecha_descargado", e.target.value)}
                  />
                </div>
                <div style={{ display: "grid", gap: "0.35rem" }}>
                  <label>Unloaded time</label>
                  <input
                    type="time"
                    className="pa-input"
                    value={pedidoForm.hora_descargado}
                    onChange={(e) => handlePedidoFormChange("hora_descargado", e.target.value)}
                  />
                </div>
                <div style={{ display: "grid", gap: "0.35rem" }}>
                  <label>Delivered date</label>
                  <input
                    type="date"
                    className="pa-input"
                    value={pedidoForm.fecha_entregado}
                    onChange={(e) => handlePedidoFormChange("fecha_entregado", e.target.value)}
                  />
                </div>
                <div style={{ display: "grid", gap: "0.35rem" }}>
                  <label>Delivered time</label>
                  <input
                    type="time"
                    className="pa-input"
                    value={pedidoForm.hora_entregado}
                    onChange={(e) => handlePedidoFormChange("hora_entregado", e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "1rem", marginBottom: "1rem" }}>
                <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="pa-secondary-btn"
                    onClick={generarQrDesdeFormulario}
                  >
                    Generate QR code
                  </button>
                </div>
                {pedidoQrUrl && (
                  <div style={{ textAlign: "center" }}>
                    <Image
                      src={pedidoQrUrl}
                      alt="Shipment QR code"
                      width={200}
                      height={200}
                      unoptimized
                      style={{ maxWidth: "200px" }}
                    />
                  </div>
                )}
              </div>

              <div className="pa-modal-actions">
                <button
                  type="button"
                  className="pa-secondary-btn"
                  onClick={cerrarModalEditarPedido}
                >
                  Cancel
                </button>
                <button type="submit" className="pa-primary-btn">
                  Save changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isModalOpen && (
        <div className="pa-modal-overlay">
          <div className="pa-modal">
            <div className="pa-modal-header">
              <h4 className="pa-modal-title">Add staff member</h4>
              <button
                type="button"
                className="pa-close-btn"
                onClick={() => setIsModalOpen(false)}
              >
                ×
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setModalError(null);
                setSaving(true);

                try {
                  const { data: sessionData } = await supabase.auth.getSession();
                  const token = sessionData.session?.access_token;
                  const resp = await fetch("/api/personal/create", {
                    method: "POST",
                    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
                    body: JSON.stringify(nuevoPersonal),
                  });

                  const json = await resp.json();

                  if (!resp.ok) {
                    setModalError(json.error || "Could not create the user");
                    setSaving(false);
                    return;
                  }

                  // éxito: recargar lista, limpiar y cerrar
                  await cargarPersonal();
                  setNuevoPersonal({ email: "", nombre: "", password: "", permissions: { ...DEFAULT_STAFF_PERMISSIONS } });
                  setSaving(false);
                  setIsModalOpen(false);
                } catch (err: any) {
                  setModalError(err?.message || "Network error while creating the user");
                  setSaving(false);
                }
              }}
            >
              <div className="pa-field">
                <label htmlFor="pa-email">Email address</label>
                <input
                  id="pa-email"
                  type="email"
                  className="pa-input"
                  value={nuevoPersonal.email}
                  onChange={(e) =>
                    setNuevoPersonal((prev) => ({ ...prev, email: e.target.value }))
                  }
                  required
                />
              </div>

              <div className="pa-field">
                <label htmlFor="pa-nombre">Staff name</label>
                <input
                  id="pa-nombre"
                  type="text"
                  className="pa-input"
                  value={nuevoPersonal.nombre}
                  onChange={(e) =>
                    setNuevoPersonal((prev) => ({ ...prev, nombre: e.target.value }))
                  }
                  required
                />
              </div>

              <div className="pa-field">
                <label htmlFor="pa-password">Password</label>
                <input
                  id="pa-password"
                  type="text"
                  className="pa-input"
                  value={nuevoPersonal.password}
                  onChange={(e) =>
                    setNuevoPersonal((prev) => ({ ...prev, password: e.target.value }))
                  }
                  required
                />
              </div>

              <fieldset className="pa-permission-grid">
                <legend>Task access</legend>
                {STAFF_PERMISSION_OPTIONS.map((permission) => (
                  <label key={permission.key} className="pa-permission-option">
                    <input
                      type="checkbox"
                      checked={nuevoPersonal.permissions[permission.key]}
                      onChange={(event) => setNuevoPersonal((prev) => ({ ...prev, permissions: { ...prev.permissions, [permission.key]: event.target.checked } }))}
                    />
                    <span>{permission.label}</span>
                  </label>
                ))}
              </fieldset>

              <div className="pa-modal-actions">
                <button
                  type="button"
                  className="pa-secondary-btn"
                  onClick={() => setIsModalOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="pa-primary-btn" disabled={saving}>
                  {saving ? "Saving…" : "Save"}
                </button>
              </div>

              {modalError && (
                <p style={{ marginTop: "0.6rem", color: "#dc2626", fontSize: "0.8rem" }}>
                  {modalError}
                </p>
              )}
            </form>
          </div>
        </div>
      )}

      {editingStaff && (
        <div className="pa-modal-overlay">
          <div className="pa-modal">
            <div className="pa-modal-header">
              <h4 className="pa-modal-title">Task access: {editingStaff.nombre}</h4>
              <button type="button" className="pa-close-btn" onClick={() => setEditingStaff(null)}>×</button>
            </div>
            <fieldset className="pa-permission-grid">
              <legend>Select the tasks this staff member may access</legend>
              {STAFF_PERMISSION_OPTIONS.map((permission) => (
                <label key={permission.key} className="pa-permission-option">
                  <input
                    type="checkbox"
                    checked={editingStaffPermissions[permission.key]}
                    onChange={(event) => setEditingStaffPermissions((prev) => ({ ...prev, [permission.key]: event.target.checked }))}
                  />
                  <span>{permission.label}</span>
                </label>
              ))}
            </fieldset>
            <div className="pa-modal-actions">
              <button type="button" className="pa-secondary-btn" onClick={() => setEditingStaff(null)}>Cancel</button>
              <button type="button" className="pa-primary-btn" disabled={staffPermissionSaving} onClick={() => void saveStaffPermissions()}>{staffPermissionSaving ? "Saving…" : "Save access"}</button>
            </div>
          </div>
        </div>
      )}

      {isClienteModalOpen && (
        <div className="pa-modal-overlay">
          <div className="pa-modal">
            <div className="pa-modal-header">
              <h4 className="pa-modal-title">
                {clienteEditandoId ? "Edit customer" : "Add customer"}
              </h4>
              <button
                type="button"
                className="pa-close-btn"
                onClick={cerrarModalCliente}
              >
                ×
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setClienteModalError(null);
                setClienteSaving(true);

                try {
                  if (nuevoCliente.email) {
                    let emailQuery = supabase
                      .from("numero_cliente")
                      .select("id")
                      .eq("email", nuevoCliente.email);

                    if (clienteEditandoId) {
                      emailQuery = emailQuery.neq("id", clienteEditandoId);
                    }

                    const { data: emailMatch, error: emailError } = await emailQuery.maybeSingle();

                    if (emailError) {
                      setClienteModalError(emailError.message || "Could not validate the email address");
                      setClienteSaving(false);
                      return;
                    }

                    if (emailMatch) {
                      setClienteModalError("This email address is already registered.");
                      setClienteSaving(false);
                      return;
                    }
                  }

                  if (clienteEditandoId) {
                    const { error } = await supabase
                      .from("numero_cliente")
                      .update({
                        nombre: nuevoCliente.nombre,
                        email: nuevoCliente.email || null,
                        telefono: nuevoCliente.telefono || null,
                        puerto: nuevoCliente.puerto || null,
                        tipo_cuenta: nuevoCliente.tipoCuenta,
                        prepaid_allowance_cubic_feet: nuevoCliente.prepaidAllowanceCubicFeet ? Number(nuevoCliente.prepaidAllowanceCubicFeet) : 0,
                        prepaid_rate_per_cubic_foot: nuevoCliente.prepaidRatePerCubicFoot ? Number(nuevoCliente.prepaidRatePerCubicFoot) : 18,
                      })
                      .eq("id", clienteEditandoId);

                    if (error) {
                      setClienteModalError(error.message || "Could not update the customer");
                      setClienteSaving(false);
                      return;
                    }
                  } else {
                    const { data: maxRow, error: maxError } = await supabase
                      .from("numero_cliente")
                      .select("numero_cliente")
                      .order("numero_cliente", { ascending: false })
                      .limit(1)
                      .maybeSingle();

                    let siguienteNumero = 300;
                    if (!maxError && maxRow?.numero_cliente != null) {
                      const ultimo = Number(maxRow.numero_cliente) || 0;
                      siguienteNumero = ultimo >= 300 ? ultimo + 1 : 300;
                    }

                    const { error: insertError } = await supabase
                      .from("numero_cliente")
                      .insert({
                        nombre: nuevoCliente.nombre,
                        email: nuevoCliente.email,
                        telefono: nuevoCliente.telefono,
                        puerto: nuevoCliente.puerto,
                        tipo_cuenta: nuevoCliente.tipoCuenta,
                        prepaid_allowance_cubic_feet: nuevoCliente.prepaidAllowanceCubicFeet ? Number(nuevoCliente.prepaidAllowanceCubicFeet) : 0,
                        prepaid_rate_per_cubic_foot: nuevoCliente.prepaidRatePerCubicFoot ? Number(nuevoCliente.prepaidRatePerCubicFoot) : 18,
                        numero_cliente: siguienteNumero,
                      });

                    if (insertError) {
                      setClienteModalError(insertError.message || "Could not create the customer");
                      setClienteSaving(false);
                      return;
                    }
                  }

                  await cargarClientes();
                  cerrarModalCliente();
                } catch (err: any) {
                  setClienteModalError(err?.message || "Network error while saving the customer");
                  setClienteSaving(false);
                }
              }}
            >
              <div className="pa-field">
                <label htmlFor="cliente-nombre">Full name</label>
                <input
                  id="cliente-nombre"
                  type="text"
                  className="pa-input"
                  value={nuevoCliente.nombre}
                  onChange={(e) =>
                    setNuevoCliente((prev) => ({ ...prev, nombre: e.target.value }))
                  }
                  required
                />
              </div>

              <div className="pa-field">
                <label htmlFor="cliente-email">Email address</label>
                <input
                  id="cliente-email"
                  type="email"
                  className="pa-input"
                  value={nuevoCliente.email}
                  onChange={(e) =>
                    setNuevoCliente((prev) => ({ ...prev, email: e.target.value }))
                  }
                  required
                />
              </div>

              <div className="pa-field">
                <label htmlFor="cliente-telefono">Phone</label>
                <input
                  id="cliente-telefono"
                  type="tel"
                  className="pa-input"
                  value={nuevoCliente.telefono}
                  onChange={(e) =>
                    setNuevoCliente((prev) => ({ ...prev, telefono: e.target.value }))
                  }
                  required
                />
              </div>

              <div className="pa-field">
                <label htmlFor="cliente-puerto">Port / location</label>
                <input
                  id="cliente-puerto"
                  type="text"
                  className="pa-input"
                  value={nuevoCliente.puerto}
                  onChange={(e) =>
                    setNuevoCliente((prev) => ({ ...prev, puerto: e.target.value }))
                  }
                  required
                />
              </div>

              <div className="pa-field">
                <label htmlFor="cliente-tipo">Account type</label>
                <select
                  id="cliente-tipo"
                  className="pa-input"
                  value={nuevoCliente.tipoCuenta}
                  onChange={(e) =>
                    setNuevoCliente((prev) => ({ ...prev, tipoCuenta: e.target.value }))
                  }
                >
                  <option value="Personal">Personal</option>
                  <option value="Negocios">Business</option>
                  <option value="Developer / Builder — Prepaid">Prepaid</option>
                </select>
              </div>

              <div className="pa-field">
                <label htmlFor="cliente-prepaid-allowance">Prepaid allowance (cubic ft)</label>
                <input
                  id="cliente-prepaid-allowance"
                  type="number"
                  min="0"
                  step="0.01"
                  className="pa-input"
                  value={nuevoCliente.prepaidAllowanceCubicFeet}
                  onChange={(e) =>
                    setNuevoCliente((prev) => ({ ...prev, prepaidAllowanceCubicFeet: e.target.value }))
                  }
                  placeholder="0"
                />
                {clienteEditandoId && (
                  <small style={{ color: '#64748b' }}>
                    Used: {Number(clientes.find((cliente) => cliente.id === clienteEditandoId)?.prepaid_used_cubic_feet || 0).toFixed(2)} cubic ft. New allowance is added to the account record.
                  </small>
                )}
              </div>

              <div className="pa-field">
                <label htmlFor="cliente-prepaid-rate">Prepaid price per cubic foot (USD)</label>
                <input
                  id="cliente-prepaid-rate"
                  type="number"
                  min="0"
                  step="0.01"
                  className="pa-input"
                  value={nuevoCliente.prepaidRatePerCubicFoot}
                  onChange={(e) => setNuevoCliente((prev) => ({ ...prev, prepaidRatePerCubicFoot: e.target.value }))}
                  placeholder="18"
                />
                <small style={{ color: '#64748b' }}>Current standard rate: $18/ft³. This field is editable for prepaid accounts.</small>
              </div>

              <div className="pa-modal-actions">
                <button
                  type="button"
                  className="pa-secondary-btn"
                  onClick={cerrarModalCliente}
                >
                  Cancel
                </button>
                <button type="submit" className="pa-primary-btn" disabled={clienteSaving}>
                  {clienteSaving ? "Saving…" : clienteEditandoId ? "Update" : "Save"}
                </button>
              </div>

              {clienteModalError && (
                <p style={{ marginTop: "0.6rem", color: "#dc2626", fontSize: "0.8rem" }}>
                  {clienteModalError}
                </p>
              )}
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
