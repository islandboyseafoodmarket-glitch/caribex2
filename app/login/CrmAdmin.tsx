"use client";

import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  ClipboardList,
  Clock3,
  ContactRound,
  FileText,
  Mail,
  MapPin,
  Monitor,
  MessageCircle,
  PackageOpen,
  Pencil,
  Phone,
  Plus,
  Save,
  Search,
  Send,
  Trash2,
  UserRound,
  WalletCards,
} from "lucide-react";
import { formatPortName } from "../../lib/port-format";
import { formatStaffDateTime } from "../../lib/staff-date-format";
import { loadConsolidatedInvoicePackages } from "../../lib/invoice-consolidation";
import { fetchInvoiceDisplayGroups } from "../../lib/invoice-display-client";
import { invoiceDisplayAmounts, type InvoiceDisplaySummary } from "../../lib/invoice-display";
import { createCrmSearchTerms, hasCrmSearchTerms, matchesCrmSearch, resolveCrmInvoiceCustomerId, summarizeOpenCrmFollowUps } from "../../lib/crm-data";
import InvoicePreview, { type InvoicePreviewProps } from "../../components/InvoicePreview";
import PaymentLedgerDialog from "../../components/PaymentLedgerDialog";
import CustomerScreenToggle from "../../components/CustomerScreenToggle";
import { reauthenticateCurrentUser } from "../../lib/admin-reauth";
import { supabase } from "../../lib/supabaseClient";
import { visibleShipments } from "../../lib/shipment-visibility";
import type { PaymentBalance } from "./PaymentsAdmin";
import { buildCrmPresetMessage, type CrmMessageLanguage, type CrmMessageTemplate, type CrmMessageTemplateOptions } from "../../lib/crm-email-presets";

function getLocalDateInputValue(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

type Customer = {
  id: string;
  nombre: string;
  numero_cliente: number;
  email: string | null;
  telefono: string | null;
  puerto: string | null;
  tipo_cuenta: string | null;
  creado_en: string | null;
  auth_user_id?: string | null;
};

type Shipment = {
  id: string;
  tracking: string;
  clienteNumero: number | null;
  clienteNombre: string | null;
  estado: string | null;
  carrier?: string | null;
  tipo_paquete?: string | null;
  contenido?: string | null;
  numero_cliente_id?: string | null;
  hora_fecha?: string | null;
  registro?: string | null;
  fecha_transito?: string | null;
  fecha_descargado?: string | null;
  hora_descargado?: string | null;
  fecha_entregado?: string | null;
  hora_entregado?: string | null;
  checkin_created_at?: string | null;
  largo?: number | string | null;
  ancho?: number | string | null;
  alto?: number | string | null;
  invoice_number?: string | null;
  notas?: string | null;
  problema?: boolean | null;
  problema_notas?: string | null;
  containerLabels?: string[];
};

type Invoice = {
  id: string;
  tracking: string;
  invoice_number: string | null;
  numero_cliente_id?: string | null;
  clienteNumero: number | null;
  clienteNombre: string | null;
  clienteEmail: string | null;
  carrier: string | null;
  tipo_paquete?: string | null;
  contenido?: string | null;
  subtotal?: number | null;
  tax?: number | null;
  total: number | null;
  invoice_status: string | null;
  approval_status: string | null;
  creado_en: string | null;
  invoice_sent_at?: string | null;
  payment_method?: string | null;
  payment_notes?: string | null;
  payment_reference?: string | null;
  payment_date?: string | null;
  customer_invoice_note?: string | null;
  late_fee_applied?: boolean;
  displaySummary?: InvoiceDisplaySummary | null;
};

type CrmTab = "invoices" | "packages" | "payments" | "contact" | "notes" | "message";
type Queue = "ONE" | "UNPAID" | "FOLLOW_UP";
type FollowUpStatus = "OPEN" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
type FollowUpPriority = "LOW" | "NORMAL" | "HIGH";

type CrmNote = {
  id: string;
  body: string;
  created_by_name: string;
  created_by_email: string | null;
  created_at: string;
  archived_at?: string | null;
  archived_by_name?: string | null;
  archive_reason?: string | null;
};

type CrmMessage = {
  id: string;
  template_key: CrmMessageTemplate;
  template_options: CrmMessageTemplateOptions;
  language_code: CrmMessageLanguage;
  recipient_email: string;
  subject: string;
  body: string;
  status: "PENDING" | "SENT" | "FAILED";
  provider_error: string | null;
  created_by_name: string;
  created_by_email: string | null;
  created_at: string;
  sent_at: string | null;
  opened_at: string | null;
};

type CrmFollowUp = {
  id: string;
  title: string;
  details: string;
  due_date: string | null;
  priority: FollowUpPriority;
  status: FollowUpStatus;
  created_by_name: string;
  created_by_email: string | null;
  assignee_id: string | null;
  assignee_name: string | null;
  assignee_email: string | null;
  assigned_at: string | null;
  created_at: string;
  updated_at: string;
};

type CrmFollowUpEvent = {
  id: string;
  follow_up_id: string;
  event_type: "CREATED" | "STATUS_CHANGED";
  from_status: FollowUpStatus | null;
  to_status: FollowUpStatus;
  actor_name: string;
  details: Record<string, unknown> | null;
  created_at: string;
};

type ContactHistory = {
  id: string;
  actor_name: string | null;
  action: string;
  details: Record<string, unknown> | null;
  created_at: string;
};

type OpenFollowUp = {
  id: string;
  customer_id: string;
  title: string;
  due_date: string | null;
  priority: FollowUpPriority;
  status: FollowUpStatus;
  assignee_name?: string | null;
};

type CrmAssignee = { id: string; name: string; email: string | null };

type ContactDraft = { nombre: string; email: string; telefono: string; puerto: string };

const EMPTY_CONTACT: ContactDraft = { nombre: "", email: "", telefono: "", puerto: "" };
const EMPTY_RECORDS = { notes: [] as CrmNote[], followups: [] as CrmFollowUp[], followupEvents: [] as CrmFollowUpEvent[], contactHistory: [] as ContactHistory[], messages: [] as CrmMessage[] };
type SectionKey = keyof typeof EMPTY_RECORDS;
type PageMeta = { total: number; offset: number; limit: number; hasMore: boolean; nextOffset: number | null };
const emptyPage = (): PageMeta => ({ total: 0, offset: 0, limit: 50, hasMore: false, nextOffset: null });
const CRM_SECTIONS: SectionKey[] = ["notes", "followups", "followupEvents", "contactHistory", "messages"];

class CrmRequestError extends Error {
  constructor(message: string, readonly retryable = false) {
    super(message);
  }
}

function mergeById<T extends { id: string }>(current: T[], next: T[]) {
  const rows = new Map(current.map((row) => [row.id, row]));
  next.forEach((row) => rows.set(row.id, row));
  return Array.from(rows.values());
}

async function crmFetch(path: string, method = "GET", body?: Record<string, unknown>) {
  const { data, error } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (error || !token) throw new Error("Your session has expired. Sign in again and retry.");
  const response = await fetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new CrmRequestError(result.error || "CRM request could not be completed", result.retryable === true);
  return result;
}

function dateLabel(value: string | null | undefined) {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "-" : formatStaffDateTime(date);
}

function dateOnlyLabel(value: string | null | undefined) {
  if (!value) return "No due date";
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function money(value: number) {
  return `$${value.toFixed(2)}`;
}

function maybeMoney(value: number | null) {
  return value === null ? "—" : money(value);
}

function statusLabel(value: string | null | undefined) {
  return String(value || "Pending").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

type CrmPackageStage = "FLORIDA" | "WAITING_CONTAINER" | "ON_CONTAINER" | "ROATAN_PICKUP" | "PICKED_UP" | "OTHER";

function normalizedShipmentStatus(value: string | null | undefined) {
  return String(value || "").trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function crmPackageStage(shipment: Shipment): CrmPackageStage {
  const status = normalizedShipmentStatus(shipment.estado);
  if (status.includes("entregado") || status.includes("recogido") || status.includes("picked up") || status.includes("picked")) return "PICKED_UP";
  if (status.includes("descargado") || status.includes("unloaded") || status === "ready for pickup") return "ROATAN_PICKUP";
  const hasContainer = Boolean(shipment.containerLabels?.some((label) => String(label).trim()));
  if (status.includes("transito") || status.includes("transit") || status.includes("en container") || hasContainer) return "ON_CONTAINER";
  if (status.includes("registrado") || status.includes("registro") || status.includes("check in") || status.includes("check-in") || status.includes("checkin") || status.includes("checked in")) return "WAITING_CONTAINER";
  if (!status || status.includes("recibido") || status.includes("received")) return "FLORIDA";
  return "OTHER";
}

function packageStageLabel(stage: CrmPackageStage) {
  if (stage === "FLORIDA") return "Received in Florida";
  if (stage === "WAITING_CONTAINER") return "Checked in · waiting for container";
  if (stage === "ON_CONTAINER") return "On container";
  if (stage === "ROATAN_PICKUP") return "Roatán · waiting for pickup";
  if (stage === "PICKED_UP") return "Picked up";
  return "Status not classified";
}

function parseShipmentScan(value: string | null | undefined, dateValue?: string | null) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const time = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  const date = String(dateValue || "").match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
  if (time && date) {
    let hours = Number(time[1]);
    const meridiem = time[4]?.toUpperCase();
    if (meridiem === "PM" && hours < 12) hours += 12;
    if (meridiem === "AM" && hours === 12) hours = 0;
    const combined = new Date(`${date}T${String(hours).padStart(2, "0")}:${time[2]}:${time[3] || "00"}-06:00`);
    return Number.isFinite(combined.getTime()) ? combined.toISOString() : null;
  }
  const parsed = new Date(raw);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

function latestShipmentScan(shipment: Shipment) {
  const candidates = [
    parseShipmentScan(shipment.hora_entregado, shipment.fecha_entregado),
    parseShipmentScan(shipment.fecha_entregado),
    parseShipmentScan(shipment.hora_descargado, shipment.fecha_descargado),
    parseShipmentScan(shipment.fecha_descargado),
    parseShipmentScan(shipment.fecha_transito),
    parseShipmentScan(shipment.checkin_created_at),
    parseShipmentScan(shipment.hora_fecha),
    parseShipmentScan(shipment.registro),
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => ({ value, time: new Date(value).getTime() }))
    .filter((item) => Number.isFinite(item.time))
    .sort((left, right) => right.time - left.time);
  return candidates[0]?.value || null;
}

function packageKind(shipment: Shipment) {
  return /\b(box|caja)\b/i.test(String(shipment.tipo_paquete || "")) ? "Box" : "Package";
}

function packageDimensions(shipment: Shipment) {
  const dimensions = [shipment.largo, shipment.ancho, shipment.alto].map(Number);
  return dimensions.every((value) => Number.isFinite(value) && value > 0) ? dimensions.join(" × ") : "—";
}

function detailsObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export default function CrmAdmin({
  clientes,
  pedidos: pedidosInput,
  facturas: facturasInput,
  clientesReady = true,
  clientesError = null,
  onRetryClientes,
  pedidosReady = true,
  pedidosError = null,
  onRetryPedidos,
  paymentBalances = {},
  paymentBalancesReady = true,
  paymentBalancesError = null,
  invoiceDataReady = true,
  invoiceDataError = null,
  onRetryPayments,
  onRetryInvoices,
  onOpenShipmentDetails,
  onCustomerUpdated,
  isAdmin = false,
}: {
  clientes: Customer[];
  pedidos: Shipment[];
  facturas: Invoice[];
  clientesReady?: boolean;
  clientesError?: string | null;
  onRetryClientes?: () => void;
  pedidosReady?: boolean;
  pedidosError?: string | null;
  onRetryPedidos?: () => void;
  paymentBalances?: Record<string, PaymentBalance>;
  paymentBalancesReady?: boolean;
  paymentBalancesError?: string | null;
  invoiceDataReady?: boolean;
  invoiceDataError?: string | null;
  onRetryPayments?: () => void;
  onRetryInvoices?: () => void;
  onOpenShipmentDetails?: (id: string) => void;
  onCustomerUpdated?: (customerId: string, contact: ContactDraft) => void;
  isAdmin?: boolean;
}) {
  const pedidos = useMemo(() => visibleShipments(pedidosInput), [pedidosInput]);
  const facturas = useMemo(() => visibleShipments(facturasInput), [facturasInput]);
  const [customerSearch, setCustomerSearch] = useState("");
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [queue, setQueue] = useState<Queue>("ONE");
  const [selectedId, setSelectedId] = useState("");
  const [packageStageFilter, setPackageStageFilter] = useState<CrmPackageStage | "ALL">("ALL");
  const [tab, setTab] = useState<CrmTab>("invoices");
  const [paymentHistoryInvoice, setPaymentHistoryInvoice] = useState<Invoice | null>(null);
  const [globalPaymentReportLoading, setGlobalPaymentReportLoading] = useState(false);
  const [globalPaymentReportFrom, setGlobalPaymentReportFrom] = useState("");
  const [globalPaymentReportTo, setGlobalPaymentReportTo] = useState("");
  const [globalPaymentReportStatus, setGlobalPaymentReportStatus] = useState<"ALL" | "PAYMENT" | "REVERSAL">("ALL");
  const [invoiceDetailInvoice, setInvoiceDetailInvoice] = useState<Invoice | null>(null);
  const [invoiceDetailPreview, setInvoiceDetailPreview] = useState<InvoicePreviewProps | null>(null);
  const [invoiceDetailLoading, setInvoiceDetailLoading] = useState(false);
  const [invoiceResending, setInvoiceResending] = useState(false);
  const [invoiceActionError, setInvoiceActionError] = useState<string | null>(null);
  const [invoiceActionNotice, setInvoiceActionNotice] = useState<string | null>(null);
  const [showDeleteInvoicePassword, setShowDeleteInvoicePassword] = useState(false);
  const [deleteInvoicePassword, setDeleteInvoicePassword] = useState("");
  const [deleteInvoiceBusy, setDeleteInvoiceBusy] = useState(false);
  const [deletedInvoiceIds, setDeletedInvoiceIds] = useState<string[]>([]);
  const [invoiceViewedAtById, setInvoiceViewedAtById] = useState<Record<string, string | null>>({});
  const [invoiceEmailOpenedAtById, setInvoiceEmailOpenedAtById] = useState<Record<string, string | null>>({});
  const [invoiceViewTrackingAvailable, setInvoiceViewTrackingAvailable] = useState<boolean | null>(null);
  const [invoiceEmailTrackingAvailable, setInvoiceEmailTrackingAvailable] = useState<boolean | null>(null);
  const [invoiceViewTrackingLoading, setInvoiceViewTrackingLoading] = useState(false);
  const [records, setRecords] = useState(EMPTY_RECORDS);
  const [sectionPages, setSectionPages] = useState<Record<SectionKey, PageMeta>>({ notes: emptyPage(), followups: emptyPage(), followupEvents: emptyPage(), contactHistory: emptyPage(), messages: emptyPage() });
  const [sectionLoading, setSectionLoading] = useState<Record<SectionKey, boolean>>({ notes: false, followups: false, followupEvents: false, contactHistory: false, messages: false });
  const [sectionErrors, setSectionErrors] = useState<Record<SectionKey, string | null>>({ notes: null, followups: null, followupEvents: null, contactHistory: null, messages: null });
  const invoiceStaffNotes = useMemo(() => {
    if (!invoiceDetailInvoice) return [] as Array<{ source: string; body: string }>;
    const accountNotes = records.notes
      .filter((note) => !note.archived_at)
      .map((note) => ({ source: "Customer account", body: note.body }));
    const invoiceShipment = pedidos.find((shipment) => shipment.id === invoiceDetailInvoice.id);
    const shipmentNotes = [invoiceShipment?.notas, invoiceShipment?.problema_notas]
      .filter((note): note is string => Boolean(note?.trim()))
      .map((body) => ({ source: "Invoice shipment", body: body.trim() }));
    return [...accountNotes, ...shipmentNotes];
  }, [invoiceDetailInvoice, pedidos, records.notes]);
  const [expandedMessageId, setExpandedMessageId] = useState<string | null>(null);
  const [openFollowUps, setOpenFollowUps] = useState<OpenFollowUp[]>([]);
  const [openFollowUpsLoading, setOpenFollowUpsLoading] = useState(false);
  const [openFollowUpsError, setOpenFollowUpsError] = useState<string | null>(null);
  const [assignees, setAssignees] = useState<CrmAssignee[]>([]);
  const [assigneesError, setAssigneesError] = useState<string | null>(null);
  const [crmLoading, setCrmLoading] = useState(false);
  const [crmError, setCrmError] = useState<string | null>(null);
  const [crmNotice, setCrmNotice] = useState<string | null>(null);
  const [crmBusy, setCrmBusy] = useState(false);
  const [refreshSequence, setRefreshSequence] = useState(0);
  const [contactEditing, setContactEditing] = useState(false);
  const [contactDraft, setContactDraft] = useState<ContactDraft>(EMPTY_CONTACT);
  const [noteDraft, setNoteDraft] = useState("");
  const [messageTemplate, setMessageTemplate] = useState<CrmMessageTemplate>("CUSTOM");
  const [messageTemplateOptions, setMessageTemplateOptions] = useState<CrmMessageTemplateOptions>({ include_unpaid_invoices: false, include_pickup_boxes: false });
  const [messageLanguage, setMessageLanguage] = useState<CrmMessageLanguage>("EN");
  const [messageSubject, setMessageSubject] = useState("Message from Caribex Logistics");
  const [messageDraft, setMessageDraft] = useState("");
  const [messageSending, setMessageSending] = useState(false);
  const [messageRetryPending, setMessageRetryPending] = useState(false);
  const [taskDraft, setTaskDraft] = useState({ title: "", details: "", due_date: getLocalDateInputValue(), priority: "NORMAL" as FollowUpPriority, assignee_id: "" });
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const requestGeneration = useRef(0);
  const messageAttemptIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const invoiceDetailRequestRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!crmNotice) return;
    const timeout = window.setTimeout(() => setCrmNotice(null), 10_000);
    return () => window.clearTimeout(timeout);
  }, [crmNotice]);

  const invoiceIdsKey = useMemo(() => facturas.map((invoice) => invoice.id).filter(Boolean).sort().join(","), [facturas]);

  useEffect(() => {
    let active = true;
    const invoiceIds = invoiceIdsKey ? invoiceIdsKey.split(",") : [];
    setInvoiceViewedAtById({});
    setInvoiceEmailOpenedAtById({});
    setInvoiceViewTrackingAvailable(null);
    setInvoiceEmailTrackingAvailable(null);
    if (invoiceIds.length === 0) {
      setInvoiceViewTrackingLoading(false);
      setInvoiceViewTrackingAvailable(true);
      setInvoiceEmailTrackingAvailable(true);
      return () => { active = false; };
    }
    const loadViews = async () => {
      if (active) setInvoiceViewTrackingLoading(true);
      const portalMapped: Record<string, string | null> = {};
      const emailMapped: Record<string, string | null> = {};
      let portalTrackingAvailable = true;
      let emailTrackingAvailable = true;
      for (let index = 0; index < invoiceIds.length; index += 200) {
        const batch = invoiceIds.slice(index, index + 200);
        const { data, error } = await supabase.from("paquetes_registro").select("id, invoice_viewed_at, invoice_email_opened_at").in("id", batch);
        if (!error) {
          (data || []).forEach((row: any) => {
            portalMapped[String(row.id)] = row.invoice_viewed_at || null;
            emailMapped[String(row.id)] = row.invoice_email_opened_at || null;
          });
          continue;
        }
        if (/invoice_email_opened_at|column .* does not exist|schema cache/i.test(error.message || "")) {
          emailTrackingAvailable = false;
          const fallback = await supabase.from("paquetes_registro").select("id, invoice_viewed_at").in("id", batch);
          if (fallback.error) {
            if (/invoice_viewed_at|column .* does not exist|schema cache/i.test(fallback.error.message || "")) {
              portalTrackingAvailable = false;
              continue;
            }
            throw fallback.error;
          }
          (fallback.data || []).forEach((row: any) => { portalMapped[String(row.id)] = row.invoice_viewed_at || null; });
          continue;
        }
        if (/invoice_viewed_at|column .* does not exist|schema cache/i.test(error.message || "")) {
          portalTrackingAvailable = false;
          const emailOnly = await supabase.from("paquetes_registro").select("id, invoice_email_opened_at").in("id", batch);
          if (emailOnly.error) {
            if (/invoice_email_opened_at|column .* does not exist|schema cache/i.test(emailOnly.error.message || "")) {
              emailTrackingAvailable = false;
              continue;
            }
            throw emailOnly.error;
          }
          (emailOnly.data || []).forEach((row: any) => { emailMapped[String(row.id)] = row.invoice_email_opened_at || null; });
          continue;
        }
        throw error;
      }
      if (active) {
        setInvoiceViewedAtById(portalMapped);
        setInvoiceEmailOpenedAtById(emailMapped);
        setInvoiceViewTrackingAvailable(portalTrackingAvailable);
        setInvoiceEmailTrackingAvailable(emailTrackingAvailable);
      }
    };
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") {
        void loadViews().catch(() => {
          if (active) {
            setInvoiceViewTrackingAvailable(false);
            setInvoiceEmailTrackingAvailable(false);
          }
        }).finally(() => { if (active) setInvoiceViewTrackingLoading(false); });
      }
    };
    void loadViews().catch(() => {
      if (active) {
        setInvoiceViewTrackingAvailable(false);
        setInvoiceEmailTrackingAvailable(false);
      }
    }).finally(() => { if (active) setInvoiceViewTrackingLoading(false); });
    const interval = window.setInterval(refreshIfVisible, 30000);
    window.addEventListener("focus", refreshIfVisible);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshIfVisible);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [invoiceIdsKey]);

  const invoiceBalance = (invoice: Invoice) => {
    const ledger = paymentBalances[invoice.id];
    const total = invoiceDisplayAmounts(invoice).total;
    if (ledger && Number.isFinite(ledger.paid) && Number.isFinite(ledger.balance)) return { paid: Number(ledger.paid), balance: Math.max(0, Number(ledger.balance)), total };
    if (!paymentBalancesReady || paymentBalancesError) return { paid: null, balance: null, total };
    const paid = String(invoice.invoice_status || "").toLowerCase() === "paid" ? total : 0;
    return { paid, balance: Math.max(0, total - paid), total };
  };

  const invoiceIsUnpaid = (invoice: Invoice) => {
    const balance = invoiceBalance(invoice).balance;
    return balance === null ? String(invoice.invoice_status || "").toLowerCase() !== "paid" : balance > 0;
  };

  const invoicesByCustomer = useMemo(() => {
    const map = new Map<string, Invoice[]>();
    const identities = clientes.map((customer) => ({ id: customer.id, accountNumber: customer.numero_cliente, name: customer.nombre }));
    for (const invoice of facturas) {
      if (deletedInvoiceIds.includes(invoice.id)) continue;
      if (invoice.total == null && !invoice.invoice_number && !invoice.invoice_status && !invoice.invoice_sent_at) continue;
      const customerId = resolveCrmInvoiceCustomerId({ customerId: invoice.numero_cliente_id, accountNumber: invoice.clienteNumero, customerName: invoice.clienteNombre }, identities);
      if (!customerId) continue;
      map.set(customerId, [...(map.get(customerId) || []), invoice]);
    }
    return map;
  }, [clientes, facturas, deletedInvoiceIds]);

  const packagesByCustomer = useMemo(() => {
    const map = new Map<string, Shipment[]>();
    for (const shipment of pedidos) {
      if (!shipment.numero_cliente_id) continue;
      map.set(shipment.numero_cliente_id, [...(map.get(shipment.numero_cliente_id) || []), shipment]);
    }
    return map;
  }, [pedidos]);

  const openFollowUpSummary = useMemo(() => summarizeOpenCrmFollowUps(openFollowUps), [openFollowUps]);
  const customersWithFollowUps = openFollowUpSummary.customerIds;
  const searchTerms = useMemo(() => createCrmSearchTerms(customerSearch, invoiceSearch), [customerSearch, invoiceSearch]);
  const hasSearchQuery = hasCrmSearchTerms(searchTerms);
  const filteredCustomers = useMemo(() => {
    if (!hasCrmSearchTerms(searchTerms)) return [];
    return clientes.filter((customer) => {
      const invoices = invoicesByCustomer.get(customer.id) || [];
      const packages = packagesByCustomer.get(customer.id) || [];
      const customerMatch = matchesCrmSearch({
        customer: [customer.nombre, customer.email, customer.telefono, customer.puerto, customer.numero_cliente],
        trackingNumbers: packages.map((item) => item.tracking),
        invoiceNumbers: invoices.map((invoice) => invoice.invoice_number),
      }, searchTerms);
      const unpaid = invoices.some(invoiceIsUnpaid);
      const followUp = customersWithFollowUps.has(customer.id);
      const queueMatch = queue === "ONE" || (queue === "UNPAID" && unpaid) || (queue === "FOLLOW_UP" && followUp);
      return customerMatch && queueMatch;
    });
  }, [clientes, searchTerms, invoicesByCustomer, packagesByCustomer, queue, paymentBalances, paymentBalancesReady, paymentBalancesError, customersWithFollowUps]);

  const selected = clientes.find((customer) => customer.id === selectedId) || null;
  const selectedInvoices = selected ? invoicesByCustomer.get(selected.id) || [] : [];
  const selectedPackages = selected ? packagesByCustomer.get(selected.id) || [] : [];
  const filteredPackages = packageStageFilter === "ALL"
    ? selectedPackages
    : selectedPackages.filter((shipment) => crmPackageStage(shipment) === packageStageFilter);
  const canIncludeUnpaidEmailData = invoiceDataReady && !invoiceDataError && paymentBalancesReady && !paymentBalancesError;
  const canIncludePickupEmailData = pedidosReady && !pedidosError;
  const selectedReadyPickupBoxes = selectedPackages.filter((shipment) => crmPackageStage(shipment) === "ROATAN_PICKUP");
  const canSendPickupReadyMessage = canIncludePickupEmailData && selectedReadyPickupBoxes.length > 0;
  const messageDataReady = (messageTemplate !== "BOXES_READY" || canSendPickupReadyMessage)
    && (!messageTemplateOptions.include_unpaid_invoices || canIncludeUnpaidEmailData)
    && (!messageTemplateOptions.include_pickup_boxes || canIncludePickupEmailData);
  const totals = selectedInvoices.reduce((summary, invoice) => {
    const balance = invoiceBalance(invoice);
    return {
      invoiced: summary.invoiced + balance.total,
      paid: summary.paid === null || balance.paid === null ? null : summary.paid + balance.paid,
      owed: summary.owed === null || balance.balance === null ? null : summary.owed + balance.balance,
    };
  }, { invoiced: 0, paid: 0 as number | null, owed: 0 as number | null });
  const unpaidCount = selectedInvoices.filter(invoiceIsUnpaid).length;
  const waitingPickup = selectedPackages.filter((item) => /descargado|unloaded|ready/i.test(String(item.estado || ""))).length;

  useEffect(() => {
    let active = true;
    setOpenFollowUpsLoading(true);
    setOpenFollowUpsError(null);
    const loadAll = async () => {
      let offset = 0;
      const all: OpenFollowUp[] = [];
      while (active) {
        const payload = await crmFetch(`/api/admin/crm?view=open_followups&offset=${offset}&limit=100`);
        if (!active) return;
        const page = Array.isArray(payload.followups) ? payload.followups as OpenFollowUp[] : [];
        all.push(...page);
        setOpenFollowUps(mergeById(all, []));
        if (!payload.hasMore) return;
        const nextOffset = Number(payload.nextOffset);
        if (!Number.isFinite(nextOffset) || nextOffset <= offset) throw new Error("Follow-up queue returned an invalid next page.");
        offset = nextOffset;
      }
    };
    void loadAll().catch((error) => { if (active) setOpenFollowUpsError(error instanceof Error ? error.message : "Follow-up queue could not be loaded"); }).finally(() => { if (active) setOpenFollowUpsLoading(false); });
    return () => { active = false; };
  }, [refreshSequence]);

  useEffect(() => {
    let active = true;
    void crmFetch("/api/admin/crm?view=assignees").then((payload) => {
      if (active) setAssignees(Array.isArray(payload.assignees) ? payload.assignees : []);
    }).catch((error) => {
      if (active) setAssigneesError(error instanceof Error ? error.message : "Assignee directory could not be loaded");
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    setContactDraft(selected ? { nombre: selected.nombre || "", email: selected.email || "", telefono: selected.telefono || "", puerto: selected.puerto || "" } : EMPTY_CONTACT);
    setContactEditing(false);
    setMessageTemplate("CUSTOM");
    setMessageTemplateOptions({ include_unpaid_invoices: false, include_pickup_boxes: false });
    setMessageSubject("Message from Caribex Logistics");
    setMessageDraft("");
    setMessageRetryPending(false);
    messageAttemptIdRef.current = null;
  }, [selected?.id, selected?.nombre, selected?.email, selected?.telefono, selected?.puerto]);

  useEffect(() => {
    if (!selected?.id) {
      setRecords(EMPTY_RECORDS);
      setSectionPages({ notes: emptyPage(), followups: emptyPage(), followupEvents: emptyPage(), contactHistory: emptyPage(), messages: emptyPage() });
      setSectionErrors({ notes: null, followups: null, followupEvents: null, contactHistory: null, messages: null });
      setSectionLoading({ notes: false, followups: false, followupEvents: false, contactHistory: false, messages: false });
      setCrmLoading(false);
      return;
    }
    let active = true;
    const generation = ++requestGeneration.current;
    setCrmLoading(true);
    setSectionLoading({ notes: true, followups: true, followupEvents: true, contactHistory: true, messages: true });
    setSectionErrors({ notes: null, followups: null, followupEvents: null, contactHistory: null, messages: null });
    setNoteDraft("");
    setMessageDraft("");
    setTaskDraft({ title: "", details: "", due_date: getLocalDateInputValue(), priority: "NORMAL", assignee_id: "" });
    const loadFirstPage = async (section: SectionKey) => {
      try {
        const query = new URLSearchParams({ customer_id: selected.id, section, offset: "0", limit: "50" });
        const payload = await crmFetch(`/api/admin/crm?${query.toString()}`);
        if (!active || selectedIdRef.current !== selected.id || requestGeneration.current !== generation) return;
        const rows = Array.isArray(payload[section]) ? payload[section] : [];
        setRecords((current) => ({ ...current, [section]: rows }));
        setSectionPages((current) => ({ ...current, [section]: { total: Number(payload.total) || 0, offset: Number(payload.offset) || 0, limit: Number(payload.limit) || 50, hasMore: Boolean(payload.hasMore), nextOffset: typeof payload.nextOffset === "number" ? payload.nextOffset : null } }));
      } catch (error) {
        if (!active || selectedIdRef.current !== selected.id || requestGeneration.current !== generation) return;
        setSectionErrors((current) => ({ ...current, [section]: error instanceof Error ? error.message : "CRM history could not be loaded" }));
      } finally {
        if (active && selectedIdRef.current === selected.id && requestGeneration.current === generation) {
          setSectionLoading((current) => ({ ...current, [section]: false }));
        }
      }
    };
    void Promise.all(CRM_SECTIONS.map(loadFirstPage)).finally(() => { if (active && requestGeneration.current === generation) setCrmLoading(false); });
    return () => { active = false; };
  }, [selected?.id, refreshSequence]);

  const loadOlder = async (section: SectionKey) => {
    const customerId = selectedId;
    const generation = requestGeneration.current;
    const page = sectionPages[section];
    if (!customerId || !page.hasMore || page.nextOffset === null || sectionLoading[section]) return;
    setSectionLoading((current) => ({ ...current, [section]: true }));
    setSectionErrors((current) => ({ ...current, [section]: null }));
    try {
      const query = new URLSearchParams({ customer_id: customerId, section, offset: String(page.nextOffset), limit: "50" });
      const payload = await crmFetch(`/api/admin/crm?${query.toString()}`);
      if (!mountedRef.current || selectedIdRef.current !== customerId || requestGeneration.current !== generation) return;
      const rows = Array.isArray(payload[section]) ? payload[section] : [];
      setRecords((current) => ({ ...current, [section]: mergeById(current[section] as Array<{ id: string }>, rows) as typeof current[typeof section] }));
      setSectionPages((current) => ({ ...current, [section]: { total: Number(payload.total) || page.total, offset: Number(payload.offset) || page.nextOffset, limit: Number(payload.limit) || 50, hasMore: Boolean(payload.hasMore), nextOffset: typeof payload.nextOffset === "number" ? payload.nextOffset : null } }));
    } catch (error) {
      if (mountedRef.current && selectedIdRef.current === customerId && requestGeneration.current === generation) setSectionErrors((current) => ({ ...current, [section]: error instanceof Error ? error.message : "Older CRM history could not be loaded" }));
    } finally {
      if (mountedRef.current && selectedIdRef.current === customerId && requestGeneration.current === generation) setSectionLoading((current) => ({ ...current, [section]: false }));
    }
  };

  const selectCustomer = (id: string) => {
    requestGeneration.current += 1;
    setSelectedId(id);
    setPackageStageFilter("ALL");
    setRecords(EMPTY_RECORDS);
    setSectionPages({ notes: emptyPage(), followups: emptyPage(), followupEvents: emptyPage(), contactHistory: emptyPage(), messages: emptyPage() });
    setSectionErrors({ notes: null, followups: null, followupEvents: null, contactHistory: null, messages: null });
    setSectionLoading({ notes: false, followups: false, followupEvents: false, contactHistory: false, messages: false });
    setTab("invoices");
    setCrmError(null);
    setCrmNotice(null);
  };

  const clearCustomerSelection = () => {
    requestGeneration.current += 1;
    setSelectedId("");
    setPackageStageFilter("ALL");
    setCrmNotice(null);
    setCrmError(null);
  };

  const submitContact = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected) return;
    setCrmBusy(true);
    setCrmError(null);
    setCrmNotice(null);
    try {
      const payload = await crmFetch("/api/admin/crm", "PATCH", {
        action: "update_contact",
        customer_id: selected.id,
        contact: contactDraft,
      });
      const updated: ContactDraft = {
        nombre: payload.customer?.nombre || contactDraft.nombre,
        email: payload.customer?.email || "",
        telefono: payload.customer?.telefono || "",
        puerto: payload.customer?.puerto || "",
      };
      onCustomerUpdated?.(selected.id, updated);
      setContactDraft(updated);
      setContactEditing(false);
      setCrmNotice("Contact details saved and added to CRM activity history.");
      setRefreshSequence((value) => value + 1);
    } catch (error) {
      setCrmError(error instanceof Error ? error.message : "Contact details could not be saved");
    } finally {
      setCrmBusy(false);
    }
  };

  const submitNote = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected || !noteDraft.trim()) return;
    setCrmBusy(true);
    setCrmError(null);
    setCrmNotice(null);
    try {
      await crmFetch("/api/admin/crm", "POST", { action: "add_note", customer_id: selected.id, body: noteDraft.trim() });
      setNoteDraft("");
      setCrmNotice("CRM note added. Notes are kept as an append-only customer history.");
      setRefreshSequence((value) => value + 1);
    } catch (error) {
      setCrmError(error instanceof Error ? error.message : "Note could not be saved");
    } finally {
      setCrmBusy(false);
    }
  };

  const archiveNote = async (note: CrmNote) => {
    if (!isAdmin || note.archived_at || crmBusy) return;
    if (!window.confirm("Archive this CRM note? It will remain in CRM history but stop appearing in scanner staff notices.")) return;
    const archiveReason = window.prompt("Optional archive reason", "")?.trim() || null;
    setCrmBusy(true);
    setCrmError(null);
    setCrmNotice(null);
    try {
      await crmFetch("/api/admin/crm", "PATCH", { action: "archive_note", note_id: note.id, archive_reason: archiveReason });
      setCrmNotice("CRM note archived. It remains in history and is no longer shown to scanner staff.");
      setRefreshSequence((value) => value + 1);
    } catch (error) {
      setCrmError(error instanceof Error ? error.message : "Note could not be archived");
    } finally {
      setCrmBusy(false);
    }
  };

  const applyMessagePreset = (template: Exclude<CrmMessageTemplate, "CUSTOM">, options: CrmMessageTemplateOptions, language = messageLanguage) => {
    if (!selected) return;
    setMessageTemplate(template);
    setMessageTemplateOptions(options);
    const unpaidInvoices = options.include_unpaid_invoices && canIncludeUnpaidEmailData
      ? selectedInvoices.flatMap((invoice) => {
        if (!invoiceIsUnpaid(invoice)) return [];
        const balance = invoiceBalance(invoice).balance;
        return balance === null ? [] : [{ invoiceNumber: invoice.invoice_number, tracking: invoice.tracking, balance }];
      })
      : [];
    const pickupBoxes = (template === "BOXES_READY" || options.include_pickup_boxes) && canIncludePickupEmailData
      ? selectedReadyPickupBoxes.map((shipment) => ({
        tracking: shipment.tracking,
        description: shipment.tipo_paquete || "Ready for pickup",
      }))
      : [];
    const message = buildCrmPresetMessage(template, selected.nombre, options, unpaidInvoices, pickupBoxes, language);
    setMessageSubject(message.subject);
    setMessageDraft(message.body);
  };

  const selectCustomMessage = () => {
    setMessageTemplate("CUSTOM");
    setMessageTemplateOptions({ include_unpaid_invoices: false, include_pickup_boxes: false });
    setMessageSubject("Message from Caribex Logistics");
    setMessageDraft("");
  };

  const submitMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected || !selected.email || !messageSubject.trim() || !messageDraft.trim() || !messageDataReady) return;
    setMessageSending(true);
    setCrmError(null);
    setCrmNotice(null);
    const messageId = messageAttemptIdRef.current || crypto.randomUUID();
    messageAttemptIdRef.current = messageId;
    try {
      const payload = await crmFetch("/api/admin/crm", "POST", {
        action: "send_message",
        message_id: messageId,
        customer_id: selected.id,
        template_key: messageTemplate,
        template_options: messageTemplateOptions,
        language_code: messageLanguage,
        subject: messageSubject.trim(),
        body: messageDraft.trim(),
      });
      messageAttemptIdRef.current = null;
      setMessageRetryPending(false);
      setMessageTemplate("CUSTOM");
      setMessageTemplateOptions({ include_unpaid_invoices: false, include_pickup_boxes: false });
      setMessageDraft("");
      setMessageSubject("Message from Caribex Logistics");
      setCrmNotice(payload.alreadySent
        ? "This message had already been accepted by Resend. Customer delivery is not confirmed."
        : "Resend accepted the message. Delivery to the customer’s inbox is not confirmed.");
      setRefreshSequence((value) => value + 1);
    } catch (error) {
      const retryable = error instanceof CrmRequestError && error.retryable;
      if (!retryable) messageAttemptIdRef.current = null;
      setMessageRetryPending(retryable);
      setCrmError(error instanceof Error ? error.message : "Message could not be sent");
    } finally {
      setMessageSending(false);
    }
  };

  const submitFollowUp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected) return;
    setCrmBusy(true);
    setCrmError(null);
    setCrmNotice(null);
    try {
      await crmFetch("/api/admin/crm", "POST", {
        action: "create_followup",
        customer_id: selected.id,
        title: taskDraft.title.trim(),
        details: taskDraft.details.trim(),
        due_date: taskDraft.due_date || null,
        priority: taskDraft.priority,
        assignee_id: taskDraft.assignee_id || null,
      });
      setTaskDraft({ title: "", details: "", due_date: getLocalDateInputValue(), priority: "NORMAL", assignee_id: "" });
      setCrmNotice("Follow-up task created and recorded in history.");
      setRefreshSequence((value) => value + 1);
    } catch (error) {
      setCrmError(error instanceof Error ? error.message : "Follow-up task could not be created");
    } finally {
      setCrmBusy(false);
    }
  };

  const changeFollowUpStatus = async (followUpId: string, status: FollowUpStatus) => {
    if (!selected) return;
    setCrmBusy(true);
    setCrmError(null);
    setCrmNotice(null);
    try {
      await crmFetch("/api/admin/crm", "PATCH", { action: "update_followup_status", follow_up_id: followUpId, status });
      setCrmNotice("Task status updated and recorded in follow-up history.");
      setRefreshSequence((value) => value + 1);
    } catch (error) {
      setCrmError(error instanceof Error ? error.message : "Follow-up status could not be updated");
    } finally {
      setCrmBusy(false);
    }
  };

  const assignFollowUp = async (followUpId: string, assigneeId: string) => {
    setCrmBusy(true);
    setCrmError(null);
    try {
      await crmFetch("/api/admin/crm", "PATCH", { action: "assign_followup", follow_up_id: followUpId, assignee_id: assigneeId || null });
      setCrmNotice("Task owner updated and recorded in follow-up history.");
      setRefreshSequence((value) => value + 1);
    } catch (error) {
      setCrmError(error instanceof Error ? error.message : "Task owner could not be updated");
    } finally {
      setCrmBusy(false);
    }
  };

  const openInvoiceDetails = async (invoice: Invoice) => {
    const requestId = ++invoiceDetailRequestRef.current;
    setInvoiceDetailInvoice(invoice);
    setInvoiceDetailPreview(null);
    setInvoiceDetailLoading(true);
    setInvoiceActionError(null);
    setInvoiceActionNotice(null);
    setShowDeleteInvoicePassword(false);
    setDeleteInvoicePassword("");
    try {
      const { data: checkin, error } = await supabase
        .from("paquetes_checkin")
        .select("alto, ancho, largo, cargos_adicionales, consolidacion")
        .eq("paquete_id", invoice.id)
        .order("creado_en", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      const consolidatedPackages = checkin?.consolidacion
        ? await loadConsolidatedInvoicePackages(supabase, invoice.id)
        : [];
      const displayGroups = await fetchInvoiceDisplayGroups([invoice.id]);
      const invoiceItems = displayGroups.invoiceItems[invoice.id];
      if (!Array.isArray(invoiceItems) || invoiceItems.length === 0) {
        throw new Error("The server returned no canonical invoice items");
      }
      if (requestId !== invoiceDetailRequestRef.current) return;
      const dimensions = [checkin?.largo, checkin?.ancho, checkin?.alto].map(Number);
      const shipment = pedidos.find((item) => item.id === invoice.id);
      const extraCharges = String(checkin?.cargos_adicionales || "").split(",").map((charge) => charge.trim()).filter(Boolean);
      setInvoiceDetailPreview({
        clientName: invoice.clienteNombre || selected?.nombre,
        invoiceItems,
        clientNumber: invoice.clienteNumero || selected?.numero_cliente,
        invoiceNumber: invoice.invoice_number,
        clientEmail: invoice.clienteEmail,
        port: selected?.puerto ? formatPortName(selected.puerto, "Location not recorded") : null,
        containerLabels: shipment?.containerLabels || [],
        tracking: invoice.tracking,
        carrier: invoice.carrier,
        typeLabel: invoice.tipo_paquete || shipment?.tipo_paquete || "Shipment",
        boxSize: dimensions.every((value) => Number.isFinite(value) && value > 0) ? dimensions.join(" × ") : null,
        contents: invoice.contenido || shipment?.contenido || null,
        extraCharges,
        isConsolidationBox: Boolean(checkin?.consolidacion),
        consolidatedPackagesCount: consolidatedPackages.length,
        consolidatedPackages,
        billingSubtotal: invoice.subtotal,
        billingTax: invoice.tax,
        billingTotal: invoice.total,
        serviceDate: invoice.creado_en,
        invoiceStatus: invoice.invoice_status,
        paymentMethod: invoice.payment_method,
        paymentNotes: invoice.payment_notes,
        paymentReference: invoice.payment_reference,
        paymentDate: invoice.payment_date,
        invoiceSentAt: invoice.invoice_sent_at,
        lateFeeApplied: invoice.late_fee_applied,
      });
    } catch (error) {
      if (requestId === invoiceDetailRequestRef.current) {
        setInvoiceActionError(error instanceof Error ? error.message : "Saved invoice details could not be loaded.");
      }
    } finally {
      if (requestId === invoiceDetailRequestRef.current) setInvoiceDetailLoading(false);
    }
  };

  const resendInvoice = async () => {
    const invoice = invoiceDetailInvoice;
    if (!invoice) return;
    if (!invoice.clienteEmail) { setInvoiceActionError("This customer does not have an email address on file."); return; }
    if (String(invoice.invoice_status || "").toUpperCase() === "PAID") { setInvoiceActionError("This invoice is paid and cannot be resent as a payment request."); return; }
    if (!window.confirm(`Resend invoice ${invoice.invoice_number || invoice.tracking} to ${invoice.clienteEmail}?`)) return;
    setInvoiceResending(true);
    setInvoiceActionError(null);
    setInvoiceActionNotice(null);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (sessionError || !token) throw new Error("Your session has expired. Sign in again and retry.");
      const response = await fetch("/api/send-invoice", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          to: invoice.clienteEmail,
          subject: `Caribex invoice ${invoice.invoice_number || invoice.tracking}`,
          clientName: invoice.clienteNombre || selected?.nombre || null,
          clientNumber: invoice.clienteNumero ?? selected?.numero_cliente ?? null,
          tracking: invoice.tracking,
          typeLabel: invoice.tipo_paquete || "Shipment",
          contents: invoice.contenido || null,
          subtotal: invoice.subtotal ?? invoice.total ?? 0,
          tax: invoice.tax ?? 0,
          total: invoice.total ?? 0,
          extraCharges: invoiceDetailPreview?.extraCharges || [],
          isConsolidationBox: invoiceDetailPreview?.isConsolidationBox || false,
          consolidatedPackagesCount: invoiceDetailPreview?.consolidatedPackagesCount || 0,
          serviceDate: invoice.creado_en,
          customerInvoiceNote: invoice.customer_invoice_note || null,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Invoice could not be resent.");
      setInvoiceActionNotice("The resend request was accepted by the email service. Delivery to the customer’s inbox is not confirmed.");
      onRetryInvoices?.();
    } catch (error) {
      setInvoiceActionError(error instanceof Error ? error.message : "Invoice could not be resent.");
    } finally {
      setInvoiceResending(false);
    }
  };

  const printAllPaymentsReport = async () => {
    if (!isAdmin || globalPaymentReportLoading) return;
    const reportWindow = window.open("", "_blank", "width=1080,height=800");
    if (!reportWindow) { setCrmError("Please allow pop-ups to generate the all-payments PDF report."); return; }
    setGlobalPaymentReportLoading(true);
    setCrmError(null);
    try {
      const reportQuery = new URLSearchParams({ scope: "all", status: globalPaymentReportStatus });
      if (globalPaymentReportFrom) reportQuery.set("from", globalPaymentReportFrom);
      if (globalPaymentReportTo) reportQuery.set("to", globalPaymentReportTo);
      const payload = await crmFetch(`/api/admin/payments?${reportQuery.toString()}`);
      const entries = Array.isArray(payload.entries) ? payload.entries as Array<Record<string, unknown>> : [];
      const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>\"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[character] || character);
      const moneyValue = (value: unknown) => `$${Number(value || 0).toFixed(2)}`;
      const rows = entries.map((entry) => `<tr><td>${escapeHtml(entry.payment_date || "—")}<br><small>${escapeHtml(new Date(String(entry.created_at)).toLocaleString("en-US", { timeZone: "America/Tegucigalpa" }))}</small></td><td>${escapeHtml(entry.customer_name || "Client unavailable")}</td><td>${escapeHtml(entry.customer_number ?? "—")}</td><td>${escapeHtml(entry.invoice_number || "Not assigned")}<small class="notes">ID: ${escapeHtml(entry.invoice_id)}</small></td><td>${escapeHtml(entry.entry_type)}</td><td class="amount ${entry.entry_type === "REVERSAL" ? "negative" : "positive"}">${entry.entry_type === "REVERSAL" ? "−" : ""}${escapeHtml(moneyValue(entry.amount))}</td><td>${escapeHtml(entry.method || "—")}</td><td>${escapeHtml(entry.reference || "—")}${entry.notes ? `<small class="notes">${escapeHtml(entry.notes)}</small>` : ""}</td></tr>`).join("");
      const paymentEntries = entries.filter((entry) => entry.entry_type === "PAYMENT");
      const reversalEntries = entries.filter((entry) => entry.entry_type === "REVERSAL");
      const paymentTotal = paymentEntries.reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
      const reversalTotal = reversalEntries.reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
      const total = paymentTotal - reversalTotal;
      const rangeLabel = `${globalPaymentReportFrom || "Any date"} – ${globalPaymentReportTo || "Any date"}`;
      const statusLabel = globalPaymentReportStatus === "ALL" ? "All statuses" : globalPaymentReportStatus === "PAYMENT" ? "Payments only" : "Reversals only";
      reportWindow.document.write(`<!doctype html><html><head><title>All active payments — Caribex</title><style>@page{size:auto;margin:14mm}body{font-family:Arial,sans-serif;color:#172b3a;margin:0}main{max-width:1080px;margin:0 auto}h1{margin:0 0 6px;color:#0f4c81;font-size:22px}p{color:#475569;margin:4px 0 16px}.summary{display:flex;gap:18px;flex-wrap:wrap;border-block:1px solid #cbd5e1;padding:14px 0;margin:18px 0}.summary strong{display:block;color:#0f4c81;font-size:17px;margin-top:3px}table{width:100%;border-collapse:collapse;font-size:11px}th,td{text-align:left;vertical-align:top;border-bottom:1px solid #e2e8f0;padding:8px;overflow-wrap:anywhere}th{background:#f1f5f9;color:#334155}.amount{font-weight:700}.positive{color:#166534}.negative{color:#b45309}.notes{display:block;white-space:pre-wrap;margin-top:4px;color:#475569}button{margin-top:18px;border:0;border-radius:6px;background:#2563eb;color:#fff;padding:9px 14px;font-weight:700}@media print{button{display:none}}</style></head><body><main><h1>All active payments</h1><p>Current payment ledger only.</p><div class="summary"><div>Date range<strong>${escapeHtml(rangeLabel)}</strong></div><div>Status<strong>${escapeHtml(statusLabel)}</strong></div><div>Records<strong>${entries.length}</strong></div><div>Payments<strong>${paymentEntries.length} · ${escapeHtml(moneyValue(paymentTotal))}</strong></div><div>Reversals<strong>${reversalEntries.length} · ${escapeHtml(moneyValue(reversalTotal))}</strong></div><div>Net amount<strong>${escapeHtml(moneyValue(total))}</strong></div><div>Generated<strong>${escapeHtml(new Date().toLocaleString("en-US", { timeZone: "America/Tegucigalpa" }))}</strong></div></div><table><thead><tr><th>Date</th><th>Client name</th><th>Account number</th><th>Invoice number</th><th>Entry type</th><th>Amount</th><th>Method</th><th>Reference / notes</th></tr></thead><tbody>${rows || `<tr><td colspan="8">No active payment records found.</td></tr>`}</tbody></table><button onclick="window.print()">Print / Save as PDF</button></main></body></html>`);
      reportWindow.document.close();
    } catch (error) {
      reportWindow.close();
      setCrmError(error instanceof Error ? error.message : "Could not generate the all-payments report.");
    } finally {
      setGlobalPaymentReportLoading(false);
    }
  };

  const exportAllPayments = async (format: "csv" | "xlsx") => {
    if (!isAdmin || globalPaymentReportLoading) return;
    setGlobalPaymentReportLoading(true);
    setCrmError(null);
    try {
      const reportQuery = new URLSearchParams({ scope: "all", status: globalPaymentReportStatus });
      if (globalPaymentReportFrom) reportQuery.set("from", globalPaymentReportFrom);
      if (globalPaymentReportTo) reportQuery.set("to", globalPaymentReportTo);
      const payload = await crmFetch(`/api/admin/payments?${reportQuery.toString()}`);
      const entries = Array.isArray(payload.entries) ? payload.entries as Array<Record<string, unknown>> : [];
      const rows = entries.map((entry) => [entry.payment_date || "", entry.customer_name || "Client unavailable", entry.customer_number ?? "", entry.invoice_number || "", entry.invoice_id || "", entry.entry_type || "", Number(entry.amount || 0), entry.method || "", entry.reference || "", entry.notes || "", entry.created_at || ""]);
      const header = ["Payment date", "Client name", "Account number", "Invoice number", "Invoice ID", "Entry type", "Amount", "Method", "Reference", "Notes", "Created at"];
      if (format === "csv") {
        const csv = "\uFEFF" + [header, ...rows].map((row) => row.map((value) => {
          const text = String(value);
          const safe = typeof value === "string" && /^[=+\-@\t\r\n]/.test(text) ? `'${text}` : text;
          return `"${safe.replaceAll('"', '""')}"`;
        }).join(",")).join("\n");
        const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        const link = document.createElement("a"); link.href = url; link.download = "caribex-active-payments.csv"; link.click(); URL.revokeObjectURL(url);
      } else {
        const ExcelJS = await import("exceljs");
        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet("Active payments");
        worksheet.columns = header.map((name, index) => ({ header: name, key: `column${index}`, width: name === "Notes" || name === "Invoice ID" ? 36 : name === "Client name" || name === "Created at" ? 28 : 18 }));
        rows.forEach((row) => worksheet.addRow(row));
        worksheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
        worksheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F4C81" } };
        worksheet.getColumn(header.indexOf("Amount") + 1).numFmt = "$#,##0.00;[Red]-$#,##0.00";
        worksheet.views = [{ state: "frozen", ySplit: 1 }];
        const buffer = await workbook.xlsx.writeBuffer();
        const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
        const link = document.createElement("a"); link.href = url; link.download = "caribex-active-payments.xlsx"; link.click(); URL.revokeObjectURL(url);
      }
    } catch (error) {
      setCrmError(error instanceof Error ? error.message : "Could not export the filtered payment report.");
    } finally {
      setGlobalPaymentReportLoading(false);
    }
  };

  const deleteInvoice = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const invoice = invoiceDetailInvoice;
    if (!invoice || !isAdmin) return;
    setDeleteInvoiceBusy(true);
    setInvoiceActionError(null);
    try {
      const token = await reauthenticateCurrentUser(deleteInvoicePassword);
      const response = await fetch("/api/admin/invoice-delete", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ invoice_id: invoice.id }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Invoice could not be deleted.");
      setDeletedInvoiceIds((current) => Array.from(new Set([...current, invoice.id])));
      setInvoiceDetailInvoice(null);
      setInvoiceDetailPreview(null);
      setShowDeleteInvoicePassword(false);
      setDeleteInvoicePassword("");
      setCrmNotice("Invoice deleted. The shipment record remains in the customer’s package history.");
      onRetryInvoices?.();
    } catch (error) {
      setInvoiceActionError(error instanceof Error ? error.message : "Invoice could not be deleted.");
    } finally {
      setDeleteInvoiceBusy(false);
    }
  };

  const activity = useMemo(() => {
    const taskById = new Map(records.followups.map((task) => [task.id, task]));
    const items = [
      ...records.notes.map((note) => ({ id: `note-${note.id}`, kind: "note" as const, title: "Customer note added", text: note.body, actor: note.created_by_name, createdAt: note.created_at })),
      ...records.followupEvents.map((item) => {
        const task = taskById.get(item.follow_up_id);
        const details = detailsObject(item.details);
        return {
          id: `task-${item.id}`,
          kind: "followup" as const,
          title: item.event_type === "CREATED" ? "Follow-up task created" : `Follow-up marked ${statusLabel(item.to_status).toLowerCase()}`,
          text: task?.title || String(details.title || "Follow-up task"),
          actor: item.actor_name,
          createdAt: item.created_at,
        };
      }),
      ...records.contactHistory.map((item) => {
        const details = detailsObject(item.details);
        const fields = Array.isArray(details.changed_fields) ? details.changed_fields.map(String).join(", ") : "contact details";
        return { id: `contact-${item.id}`, kind: "contact" as const, title: "Contact details updated", text: `Changed: ${fields}`, actor: item.actor_name || "CRM user", createdAt: item.created_at };
      }),
    ];
    return items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [records]);
  const activityLoadedCount = records.notes.length + records.followupEvents.length + records.contactHistory.length;
  const activityTotalCount = sectionPages.notes.total + sectionPages.followupEvents.total + sectionPages.contactHistory.total;
  const followUpCountReady = !openFollowUpsLoading && !openFollowUpsError;
  const searchRequiresPaymentBalances = queue === "UNPAID";
  const customerSearchReady = clientesReady && !clientesError && invoiceDataReady && !invoiceDataError
    && pedidosReady && !pedidosError
    && (!searchRequiresPaymentBalances || paymentBalancesReady && !paymentBalancesError)
    && (queue !== "FOLLOW_UP" || !openFollowUpsLoading && !openFollowUpsError);
  const customerSearchHasError = Boolean(clientesError || invoiceDataError || pedidosError
    || (searchRequiresPaymentBalances && paymentBalancesError)
    || (queue === "FOLLOW_UP" && openFollowUpsError));
  const customerSearchLoading = !customerSearchReady && !customerSearchHasError;

  const tabOptions = [
    ["invoices", "Invoices", FileText],
    ["packages", "Packages", PackageOpen],
    ["payments", "Payments", WalletCards],
    ["contact", "Contact details", ContactRound],
    ["notes", "Notes & follow-ups", ClipboardList],
    ["message", "Send a message", MessageCircle],
  ] as const;

  return <section className="caribex-crm" aria-label="Customer relationship management">
    {invoiceDataError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Invoice data could not be refreshed; invoice searches or totals may be incomplete. {onRetryInvoices && <button type="button" className="pa-secondary-btn" onClick={onRetryInvoices}>Retry invoice load</button>}</div>}
    {!invoiceDataReady && <div className="caribex-crm-loading" role="status">Loading invoice data…</div>}
    {paymentBalancesError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Payment balances could not be verified: {paymentBalancesError} {onRetryPayments && <button type="button" className="pa-secondary-btn" onClick={onRetryPayments}>Retry payment load</button>}</div>}
    {!paymentBalancesReady && !paymentBalancesError && <div className="caribex-crm-loading" role="status">Verifying payment balances…</div>}
    {openFollowUpsLoading && <div className="caribex-crm-loading" role="status">Loading all open follow-up pages… The task count and results will be complete when loading finishes.</div>}
    {openFollowUpsError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Open follow-up tasks could not be loaded; the task count and results may be incomplete. <button type="button" className="pa-secondary-btn" onClick={() => setRefreshSequence((value) => value + 1)}>Retry follow-up load</button></div>}
    <div className="caribex-crm-queuebar">
      <button type="button" className={queue === "ONE" ? "is-active" : ""} onClick={() => { setQueue("ONE"); clearCustomerSelection(); }}>One customer</button>
      <button type="button" className={queue === "UNPAID" ? "is-active" : ""} onClick={() => { setQueue("UNPAID"); clearCustomerSelection(); }}>Unpaid invoices <span>{paymentBalancesReady && !paymentBalancesError ? facturas.filter(invoiceIsUnpaid).length : "—"}</span></button>
      <button type="button" className={queue === "FOLLOW_UP" ? "is-active" : ""} onClick={() => { setQueue("FOLLOW_UP"); clearCustomerSelection(); }}>Follow-up tasks <span>{followUpCountReady ? openFollowUpSummary.taskCount : "—"}</span></button>
    </div>
    {queue === "FOLLOW_UP" && <p role="note" style={{ margin: "-.35rem 0 1rem", color: "#64748b", fontSize: ".78rem" }}>This queue shows customers with an Open or In progress CRM task. Unpaid invoices and shipment issues are tracked separately.</p>}

    <div className="caribex-crm-searchbar">
      <label className="caribex-crm-invoice-search"><FileText size={17} /><span>Invoice number</span><input value={invoiceSearch} onChange={(event) => { setInvoiceSearch(event.target.value); clearCustomerSelection(); }} placeholder="Search invoice number" /></label>
      <label className="caribex-crm-customer-search"><Search size={17} /><span>Customer search</span><input value={customerSearch} onChange={(event) => { setCustomerSearch(event.target.value); clearCustomerSelection(); }} placeholder="Name, account, tracking, phone, or email" /></label>
    </div>

    <div className="caribex-crm-layout">
      {!selected ? <div className={`caribex-crm-results ${hasSearchQuery ? "" : "is-idle"}`}>
        {hasSearchQuery ? <>
          {customerSearchReady && <><div className="caribex-crm-list-heading"><ContactRound size={16} /> Customer results ({filteredCustomers.length})</div><div className="caribex-crm-results-grid">{filteredCustomers.map((customer) => <button type="button" key={customer.id} className="caribex-crm-list-item" onClick={() => selectCustomer(customer.id)}><span className="caribex-crm-avatar"><UserRound size={16} /></span><span><strong>{customer.nombre}</strong><small>#{customer.numero_cliente} · {formatPortName(customer.puerto, "Location not recorded")}</small></span></button>)}</div></>}
          {customerSearchLoading && <p className="caribex-crm-loading" role="status">{!clientesReady ? "Loading customer records…" : !invoiceDataReady ? "Loading invoice records…" : !pedidosReady ? "Loading shipment records…" : queue === "FOLLOW_UP" && openFollowUpsLoading ? "Loading follow-up records…" : "Loading verified payment balances…"}</p>}
          {clientesError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Customer data could not be loaded: {clientesError} {onRetryClientes && <button type="button" className="pa-secondary-btn" onClick={onRetryClientes}>Retry customer load</button>}</div>}
          {invoiceDataError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Invoice data could not be loaded, so search results may be incomplete. {onRetryInvoices && <button type="button" className="pa-secondary-btn" onClick={onRetryInvoices}>Retry invoice load</button>}</div>}
          {pedidosError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Shipment data could not be loaded, so tracking searches may be incomplete: {pedidosError} {onRetryPedidos && <button type="button" className="pa-secondary-btn" onClick={onRetryPedidos}>Retry shipment load</button>}</div>}
          {customerSearchReady && filteredCustomers.length === 0 && <p className="caribex-crm-empty">No customers match these search terms and filters.</p>}
        </> : <div className="caribex-crm-placeholder"><Search size={30} /><strong>Search for a customer</strong><span>Use the fields above to find a customer by name, account number, tracking, phone, email, or invoice number.</span></div>}
      </div> : <main className="caribex-crm-main">
        <div className="caribex-crm-profile"><div className="caribex-crm-profile-icon"><UserRound size={28} /></div><div className="caribex-crm-profile-details"><h3>{selected.nombre} <span>#{selected.numero_cliente}</span></h3><p><MapPin size={14} /> {formatPortName(selected.puerto, "Location not recorded")}</p><p className="caribex-crm-profile-contact"><Mail size={14} /><span>{selected.email || "No email"}</span></p><p className="caribex-crm-profile-contact"><Phone size={14} /><span>{selected.telefono || "No phone"}</span></p></div><div className="caribex-crm-actions"><CustomerScreenToggle customerId={selected.id} /><button type="button" className="pa-secondary-btn" onClick={() => { clearCustomerSelection(); setTab("invoices"); }}>Change customer</button><button type="button" className="pa-secondary-btn" onClick={() => setTab("notes")}>Add note</button>{selected.email && <a className="pa-secondary-btn" href={`mailto:${selected.email}`}>Email</a>}{selected.telefono && <a className="pa-secondary-btn" href={`https://wa.me/${selected.telefono.replace(/\D/g, "")}`} target="_blank" rel="noreferrer">WhatsApp</a>}</div></div>
        <div className="caribex-crm-metrics"><div><small>Owes now</small><strong className={(totals.owed ?? 0) > 0 ? "is-alert" : ""}>{maybeMoney(totals.owed)}</strong><span>{paymentBalancesReady && !paymentBalancesError ? unpaidCount : "—"} unpaid invoice{unpaidCount === 1 ? "" : "s"}</span></div><div><small>Packages</small><strong>{pedidosReady && !pedidosError ? selectedPackages.length : "—"}</strong><span>{pedidosReady && !pedidosError ? `${waitingPickup} waiting for pickup` : pedidosError ? "Shipment data unavailable" : "Loading shipment data…"}</span></div><div><small>Invoices</small><strong>{selectedInvoices.length}</strong><span>Invoiced {money(totals.invoiced)}</span></div><div><small>Open follow-ups</small><strong>{openFollowUpsError || openFollowUpsLoading ? "—" : openFollowUps.filter((task) => task.customer_id === selected.id).length}</strong><span>Paid {maybeMoney(totals.paid)}</span></div></div>
        <div className="caribex-crm-tabs" role="tablist" aria-label="Customer CRM sections">{tabOptions.map(([key, label, Icon]) => <button type="button" role="tab" aria-selected={tab === key} className={tab === key ? "is-active" : ""} key={key} onClick={() => setTab(key)}><Icon size={15} /> {label}{key === "invoices" && unpaidCount > 0 ? ` (${unpaidCount} unpaid)` : ""}</button>)}</div>

        {crmError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> {crmError}</div>}
        {crmNotice && <div className="caribex-crm-feedback is-success" role="status"><CheckCircle2 size={16} /> {crmNotice}</div>}
        {crmLoading && <div className="caribex-crm-loading" role="status">Loading customer CRM history…</div>}

        {tab === "invoices" && <div className="caribex-crm-panel caribex-crm-invoices-panel"><div className="caribex-crm-panel-heading"><div><h4>Invoices for {selected.nombre}</h4><p>Select an invoice number to open the scrollable invoice detail.</p></div><span>{selectedInvoices.length} total</span></div><div className="caribex-crm-table-wrap"><table className="caribex-crm-table"><thead><tr><th>Invoice number</th><th>Shipment</th><th>Total</th><th>Paid</th><th>Owed</th><th>Sent</th><th>Email opened (estimated)</th><th>Portal viewed</th><th>Approval</th></tr></thead><tbody>{selectedInvoices.map((invoice) => { const balance = invoiceBalance(invoice); const viewedAt = invoiceViewedAtById[invoice.id]; const emailOpenedAt = invoiceEmailOpenedAtById[invoice.id]; const viewStatus = invoiceViewTrackingAvailable === false ? "Tracking unavailable" : invoiceViewTrackingLoading || invoiceViewTrackingAvailable === null ? "Checking…" : viewedAt ? `Viewed ${dateLabel(viewedAt)}` : "Not viewed"; const emailStatus = invoiceEmailTrackingAvailable === false ? "Tracking unavailable" : invoiceViewTrackingLoading || invoiceEmailTrackingAvailable === null ? "Checking…" : emailOpenedAt ? `Opened ${dateLabel(emailOpenedAt)}` : invoice.invoice_sent_at ? "No open detected" : "Not sent"; return <tr key={invoice.id}><td><button type="button" className="caribex-crm-link" title="Open invoice details" onClick={() => void openInvoiceDetails(invoice)}>{invoice.invoice_number || `Shipment ${invoice.tracking}`}</button></td><td>{invoice.tracking}</td><td>{money(balance.total)}</td><td>{maybeMoney(balance.paid)}</td><td className={(balance.balance ?? 0) > 0 ? "is-alert" : ""}>{maybeMoney(balance.balance)}</td><td>{invoice.invoice_sent_at ? dateLabel(invoice.invoice_sent_at) : "No"}</td><td>{emailStatus}</td><td>{viewStatus}</td><td><span className={`caribex-crm-status ${String(invoice.approval_status || "").toUpperCase() === "APPROVED" ? "is-approved" : ""}`}>{statusLabel(invoice.approval_status)}</span></td></tr>; })}</tbody></table></div><p className="caribex-crm-readonly-note">Email-open tracking is an estimate: some email providers block tracking images, while privacy features may request them automatically. Portal viewed is recorded separately when the customer opens the invoice in their signed-in portal. Only invoices sent after tracking is deployed can report an email open.</p>{invoiceEmailTrackingAvailable === false && <p className="caribex-crm-readonly-note">Email-open tracking is unavailable until its database migration is applied.</p>}{invoiceViewTrackingAvailable === false && <p className="caribex-crm-readonly-note">Portal-view tracking is unavailable until its database migration is applied.</p>}{selectedInvoices.length === 0 && invoiceDataReady && !invoiceDataError && <p className="caribex-crm-empty">No invoices are associated with this customer.</p>}</div>}

        {tab === "packages" && <div className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Packages</h4><p>Shipment status, dimensions, last scan or container load, linked invoice, and notes. Click a status total to filter shipments.</p></div><span>{pedidosReady && !pedidosError ? `${selectedPackages.length} total` : "—"}</span></div>
          {!pedidosReady && !pedidosError && <p className="caribex-crm-loading" role="status">Loading shipment data…</p>}
          {pedidosError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Shipment data could not be refreshed: {pedidosError}. {selectedPackages.length > 0 ? "Showing previously loaded package data, which may be stale." : "No package results can be confirmed."} {onRetryPedidos && <button type="button" className="pa-secondary-btn" onClick={onRetryPedidos}>Retry shipment load</button>}</div>}
          {pedidosReady && (
            <>
              <div className="caribex-crm-package-stats" role="group" aria-label="Filter packages by shipment status">
                {(["FLORIDA", "WAITING_CONTAINER", "ON_CONTAINER", "ROATAN_PICKUP", "PICKED_UP"] as CrmPackageStage[]).map((stage) => {
                  const stageCount = selectedPackages.filter((shipment) => crmPackageStage(shipment) === stage).length;
                  const active = packageStageFilter === stage;
                  return (
                    <button
                      type="button"
                      className={`caribex-crm-package-stat is-${stage.toLowerCase()}${active ? " is-selected" : ""}`}
                      key={stage}
                      aria-pressed={active}
                      title={`Show ${stageCount} shipments: ${packageStageLabel(stage)}`}
                      onClick={() => setPackageStageFilter((current) => current === stage ? "ALL" : stage)}
                    >
                      <small>{packageStageLabel(stage)}</small>
                      <strong>{stageCount}</strong>
                    </button>
                  );
                })}
              </div>
              {filteredPackages.length > 0 ? (
                <div className="caribex-crm-table-wrap caribex-crm-package-table-wrap">
                  <table id="crm-package-table" className="caribex-crm-table caribex-crm-package-table">
                    <thead><tr><th>Tracking</th><th>Box / package</th><th>Size</th><th>Current location / status</th><th>Last scan / container load</th><th>Invoice number</th><th>Note</th></tr></thead>
                    <tbody>{filteredPackages.map((shipment) => {
                      const stage = crmPackageStage(shipment);
                      const lastScan = latestShipmentScan(shipment);
                      const invoice = selectedInvoices.find((item) => item.id === shipment.id);
                      const note = [shipment.notas, shipment.problema_notas].map((value) => String(value || "").trim()).filter(Boolean).join(" · ") || (shipment.problema ? "Review needed" : "—");
                      return <tr key={shipment.id}><td><button type="button" className="caribex-crm-link" disabled={!onOpenShipmentDetails} title={onOpenShipmentDetails ? "Open shipment details" : "Shipment detail is available in the warehouse workspace"} onClick={() => onOpenShipmentDetails?.(shipment.id)}>{shipment.tracking}</button></td><td>{packageKind(shipment)}</td><td>{packageDimensions(shipment)}</td><td><strong>{packageStageLabel(stage)}</strong><small>{formatPortName(selected.puerto, "Location not recorded")}{shipment.containerLabels?.length ? ` · ${shipment.containerLabels.join(", ")}` : ""}</small></td><td>{lastScan ? dateLabel(lastScan) : "Date not recorded"}<small>{stage === "ON_CONTAINER" ? "Last loaded / in container" : "Last recorded scan"}</small></td><td>{invoice?.invoice_number || shipment.invoice_number || "—"}</td><td>{note}</td></tr>;
                    })}</tbody>
                  </table>
                </div>
              ) : selectedPackages.length > 0 ? (
                <p className="caribex-crm-empty">No shipments currently match this status. <button type="button" className="pa-secondary-btn" onClick={() => setPackageStageFilter("ALL")}>Show all packages</button></p>
              ) : (
                <p className="caribex-crm-empty">No packages are associated with this customer.</p>
              )}
            </>
          )}
        </div>}

        {tab === "payments" && <div className="caribex-crm-panel">
          <div className="caribex-crm-panel-heading"><div><h4>Payments</h4><p>Payment totals by invoice. Open payment history to see each transaction’s amount, date, method, and reference/notes.</p></div><div style={{ display: "flex", alignItems: "center", gap: ".6rem", flexWrap: "wrap", justifyContent: "flex-end" }}>{isAdmin && <><label style={{ display: "inline-flex", alignItems: "center", gap: ".3rem", fontSize: ".78rem" }}>From <input type="date" value={globalPaymentReportFrom} onChange={(event) => setGlobalPaymentReportFrom(event.target.value)} aria-label="Global payment report start date" /></label><label style={{ display: "inline-flex", alignItems: "center", gap: ".3rem", fontSize: ".78rem" }}>To <input type="date" value={globalPaymentReportTo} onChange={(event) => setGlobalPaymentReportTo(event.target.value)} aria-label="Global payment report end date" /></label><select value={globalPaymentReportStatus} onChange={(event) => setGlobalPaymentReportStatus(event.target.value as "ALL" | "PAYMENT" | "REVERSAL")} aria-label="Global payment report status"><option value="ALL">All statuses</option><option value="PAYMENT">Payments only</option><option value="REVERSAL">Reversals only</option></select><button type="button" className="pa-secondary-btn" onClick={() => void printAllPaymentsReport()} disabled={globalPaymentReportLoading}>{globalPaymentReportLoading ? "Preparing PDF…" : "All payments PDF report"}</button><button type="button" className="pa-secondary-btn" onClick={() => void exportAllPayments("csv")} disabled={globalPaymentReportLoading}>CSV</button><button type="button" className="pa-secondary-btn" onClick={() => void exportAllPayments("xlsx")} disabled={globalPaymentReportLoading}>Excel</button></>}<span>{maybeMoney(totals.paid)} paid</span></div></div>
          <div className="caribex-crm-payment-summary"><div><small>Invoiced</small><strong>{money(totals.invoiced)}</strong></div><div><small>Paid</small><strong>{maybeMoney(totals.paid)}</strong></div><div><small>Outstanding</small><strong className={(totals.owed ?? 0) > 0 ? "is-alert" : ""}>{maybeMoney(totals.owed)}</strong></div></div>
          <div className="caribex-crm-table-wrap"><table className="caribex-crm-table"><thead><tr><th>Invoice / shipment</th><th>Total</th><th>Paid</th><th>Outstanding</th><th>Payment details</th></tr></thead><tbody>{selectedInvoices.map((invoice) => { const balance = invoiceBalance(invoice); return <tr key={invoice.id}><td><strong>{invoice.invoice_number || `Shipment ${invoice.tracking}`}</strong><small style={{ display: "block" }}>{invoice.tracking}</small></td><td>{money(balance.total)}</td><td>{maybeMoney(balance.paid)}</td><td className={(balance.balance ?? 0) > 0 ? "is-alert" : ""}>{maybeMoney(balance.balance)}</td><td><button type="button" className="pa-secondary-btn" onClick={() => setPaymentHistoryInvoice(invoice)}>View payment history</button></td></tr>; })}</tbody></table></div>
          {selectedInvoices.length === 0 && invoiceDataReady && !invoiceDataError && <p className="caribex-crm-empty">No invoices are associated with this customer.</p>}
          <p className="caribex-crm-readonly-note">CRM does not change payment records. The ledger stores payment references and notes, but it does not currently store uploaded receipt files.</p>
        </div>}

        {tab === "contact" && <div className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Contact details</h4><p>Contact fields only. Account number, portal access, and billing settings are not editable here.</p></div>{!contactEditing && <button type="button" className="pa-secondary-btn" onClick={() => setContactEditing(true)}><Pencil size={14} /> Edit contact</button>}</div>{contactEditing ? <form className="caribex-crm-form" onSubmit={submitContact}><div className="caribex-crm-form-grid"><label>Customer name<input required maxLength={160} autoComplete="name" value={contactDraft.nombre} onChange={(event) => setContactDraft((current) => ({ ...current, nombre: event.target.value }))} /></label><label>Email<input type="email" maxLength={254} autoComplete="email" value={contactDraft.email} onChange={(event) => setContactDraft((current) => ({ ...current, email: event.target.value }))} /></label><label>Phone<input type="tel" maxLength={60} autoComplete="tel" value={contactDraft.telefono} onChange={(event) => setContactDraft((current) => ({ ...current, telefono: event.target.value }))} /></label><label>Location / port<input maxLength={120} value={contactDraft.puerto} onChange={(event) => setContactDraft((current) => ({ ...current, puerto: event.target.value }))} /></label></div><div className="caribex-crm-form-actions"><button type="button" className="pa-secondary-btn" onClick={() => { setContactDraft({ nombre: selected.nombre || "", email: selected.email || "", telefono: selected.telefono || "", puerto: selected.puerto || "" }); setContactEditing(false); }}>Cancel</button><button type="submit" className="pa-primary-btn" disabled={crmBusy}><Save size={15} /> {crmBusy ? "Saving…" : "Save contact"}</button></div></form> : <dl className="caribex-crm-contact-grid"><div><dt>Customer</dt><dd>{selected.nombre}</dd></div><div><dt>Account number</dt><dd>#{selected.numero_cliente}</dd></div><div><dt>Email</dt><dd>{selected.email || "Not provided"}</dd></div><div><dt>Phone</dt><dd>{selected.telefono || "Not provided"}</dd></div><div><dt>Location</dt><dd>{formatPortName(selected.puerto, "Not recorded")}</dd></div><div><dt>Account type</dt><dd>{selected.tipo_cuenta || "Personal"}</dd></div><div><dt>Portal access</dt><dd>{selected.auth_user_id ? "Provisioned" : "Not provisioned"}</dd></div><div><dt>Customer since</dt><dd>{dateLabel(selected.creado_en)}</dd></div></dl>}</div>}

        {tab === "notes" && <div className="caribex-crm-workspace">
          <section className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Customer notes</h4><p>Private CRM history, separate from shipment and invoice notes. Administrators can archive a note; archived notes remain in history but stop appearing in scanner notices.</p></div><span>{records.notes.length} loaded{sectionPages.notes.total > records.notes.length ? ` of ${sectionPages.notes.total}` : ""}</span></div><form className="caribex-crm-form" onSubmit={submitNote}><label>New note<textarea required maxLength={5000} rows={3} value={noteDraft} onChange={(event) => setNoteDraft(event.target.value)} placeholder="Record a customer preference, conversation, or context for the next contact…" /></label><div className="caribex-crm-form-actions"><small>{noteDraft.trim().length}/5,000 characters</small><button type="submit" className="pa-primary-btn" disabled={crmBusy || !noteDraft.trim()}><Plus size={15} /> {crmBusy ? "Saving…" : "Add note"}</button></div></form><div className="caribex-crm-record-list">{sectionErrors.notes && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Notes could not be loaded: {sectionErrors.notes} {onRetryInvoices && <button type="button" className="pa-secondary-btn" onClick={() => setRefreshSequence((value) => value + 1)}>Retry</button>}</div>}{records.notes.map((note) => <article className="caribex-crm-note" key={note.id}><div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", alignItems: "flex-start" }}><p style={{ margin: 0 }}>{note.body}</p>{isAdmin && !note.archived_at && <button type="button" className="pa-secondary-btn" disabled={crmBusy} onClick={() => void archiveNote(note)} title="Archive this CRM note"><Archive size={14} /> Archive note</button>}</div><small>{note.created_by_name} · {dateLabel(note.created_at)}{note.created_by_email ? ` · ${note.created_by_email}` : ""}{note.archived_at ? ` · Archived ${dateLabel(note.archived_at)}${note.archived_by_name ? ` by ${note.archived_by_name}` : ""}${note.archive_reason ? ` · ${note.archive_reason}` : ""}` : ""}</small></article>)}{sectionLoading.notes && <p className="caribex-crm-loading" role="status">Loading notes…</p>}{!sectionLoading.notes && !sectionErrors.notes && records.notes.length === 0 && <p className="caribex-crm-empty">No CRM notes yet.</p>}{sectionPages.notes.hasMore && <button type="button" className="pa-secondary-btn" disabled={sectionLoading.notes} onClick={() => void loadOlder("notes")}>{sectionLoading.notes ? "Loading…" : "Load older notes"}</button>}</div></section>

          <section className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Follow-up tasks</h4><p>Create a dated action and update its status; every change is retained in the task history.</p></div><span>{openFollowUpsError || openFollowUpsLoading ? "Open count unavailable" : `${openFollowUps.filter((task) => task.customer_id === selected.id).length} open`} · {records.followups.length} loaded{sectionPages.followups.total > records.followups.length ? ` of ${sectionPages.followups.total}` : ""}</span></div><form className="caribex-crm-form" onSubmit={submitFollowUp}><label>Task title<input required minLength={2} maxLength={160} value={taskDraft.title} onChange={(event) => setTaskDraft((current) => ({ ...current, title: event.target.value }))} placeholder="Call to confirm delivery window" /></label><label>Details<textarea maxLength={5000} rows={2} value={taskDraft.details} onChange={(event) => setTaskDraft((current) => ({ ...current, details: event.target.value }))} placeholder="Optional context or next action" /></label><div className="caribex-crm-form-grid"><label>Due date<input type="date" value={taskDraft.due_date} onChange={(event) => setTaskDraft((current) => ({ ...current, due_date: event.target.value }))} /></label><label>Priority<select value={taskDraft.priority} onChange={(event) => setTaskDraft((current) => ({ ...current, priority: event.target.value as FollowUpPriority }))}><option value="LOW">Low</option><option value="NORMAL">Normal</option><option value="HIGH">High</option></select></label></div><label>Owner<select value={taskDraft.assignee_id} onChange={(event) => setTaskDraft((current) => ({ ...current, assignee_id: event.target.value }))}><option value="">Unassigned</option>{assignees.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label><div className="caribex-crm-form-actions"><span /><button type="submit" className="pa-primary-btn" disabled={crmBusy || taskDraft.title.trim().length < 2}><Plus size={15} /> {crmBusy ? "Saving…" : "Create follow-up"}</button></div></form><div className="caribex-crm-record-list">{sectionErrors.followups && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Follow-up tasks could not be loaded: {sectionErrors.followups} <button type="button" className="pa-secondary-btn" onClick={() => setRefreshSequence((value) => value + 1)}>Retry</button></div>}{records.followups.map((task) => <article className="caribex-crm-task" key={task.id}><div className="caribex-crm-task-top"><div><strong>{task.title}</strong><small><Clock3 size={12} /> Due {dateOnlyLabel(task.due_date)} · {statusLabel(task.priority)} priority · Created by {task.created_by_name}</small><small>Owner: {task.assignee_name || "Unassigned"}</small></div><label className="caribex-crm-task-status">Status<select value={task.status} disabled={crmBusy} onChange={(event) => void changeFollowUpStatus(task.id, event.target.value as FollowUpStatus)}><option value="OPEN">Open</option><option value="IN_PROGRESS">In progress</option><option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option></select></label><label className="caribex-crm-task-status">Owner<select aria-label={`Owner for ${task.title}`} value={task.assignee_id || ""} disabled={crmBusy || Boolean(assigneesError)} onChange={(event) => void assignFollowUp(task.id, event.target.value)}><option value="">Unassigned</option>{assignees.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label></div>{task.details && <p>{task.details}</p>}</article>)}{sectionLoading.followups && <p className="caribex-crm-loading" role="status">Loading follow-up tasks…</p>}{!sectionLoading.followups && !sectionErrors.followups && records.followups.length === 0 && <p className="caribex-crm-empty">No follow-up tasks yet.</p>}{sectionPages.followups.hasMore && <button type="button" className="pa-secondary-btn" disabled={sectionLoading.followups} onClick={() => void loadOlder("followups")}>{sectionLoading.followups ? "Loading…" : "Load older follow-ups"}</button>}</div></section>

          <section className="caribex-crm-panel caribex-crm-history-panel"><div className="caribex-crm-panel-heading"><div><h4>Customer activity history</h4><p>Contact edits, notes, and follow-up task events.</p></div><span>{activityLoadedCount} loaded{activityTotalCount > activityLoadedCount ? ` of ${activityTotalCount}` : ""}</span></div><div className="caribex-crm-timeline">{(sectionErrors.notes || sectionErrors.followupEvents || sectionErrors.contactHistory) && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Some activity history could not be loaded. {onRetryInvoices && <button type="button" className="pa-secondary-btn" onClick={() => setRefreshSequence((value) => value + 1)}>Retry activity load</button>}</div>}{activity.map((item) => <article className="caribex-crm-timeline-item" key={item.id}><span className={`caribex-crm-timeline-marker is-${item.kind}`} /> <div><strong>{item.title}</strong><p>{item.text}</p><small>{item.actor} · {dateLabel(item.createdAt)}</small></div></article>)}{CRM_SECTIONS.filter((section) => ["notes", "followupEvents", "contactHistory"].includes(section) && sectionPages[section].hasMore).length > 0 && <button type="button" className="pa-secondary-btn" disabled={sectionLoading.notes || sectionLoading.followupEvents || sectionLoading.contactHistory} onClick={() => { ( ["notes", "followupEvents", "contactHistory"] as SectionKey[]).filter((section) => sectionPages[section].hasMore).forEach((section) => { void loadOlder(section); }); }}>{sectionLoading.notes || sectionLoading.followupEvents || sectionLoading.contactHistory ? "Loading older activity…" : "Load older activity"}</button>}{(sectionLoading.notes || sectionLoading.followupEvents || sectionLoading.contactHistory) && <p className="caribex-crm-loading" role="status">Loading activity history…</p>}{!sectionLoading.notes && !sectionLoading.followupEvents && !sectionLoading.contactHistory && !sectionErrors.notes && !sectionErrors.followupEvents && !sectionErrors.contactHistory && activity.length === 0 && <p className="caribex-crm-empty">No CRM activity recorded yet.</p>}</div></section>
        </div>}

        {tab === "message" && <div className="caribex-crm-message-workspace">
          <section className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Send a message</h4><p>Messages are sent from the shared Caribex address through Resend. The recipient is the email currently saved on this customer’s account.</p></div></div>
            <form className="caribex-crm-form" onSubmit={(event) => void submitMessage(event)}>
              <div className="caribex-crm-message-language" role="group" aria-label="Message language">
                <strong>Message language:</strong>
                <button type="button" className={messageLanguage === "EN" ? "is-active" : ""} disabled={messageSending || messageRetryPending} onClick={() => { setMessageLanguage("EN"); if (messageTemplate !== "CUSTOM") applyMessagePreset(messageTemplate, messageTemplateOptions, "EN"); }}>English</button>
                <button type="button" className={messageLanguage === "ES" ? "is-active" : ""} disabled={messageSending || messageRetryPending} onClick={() => { setMessageLanguage("ES"); if (messageTemplate !== "CUSTOM") applyMessagePreset(messageTemplate, messageTemplateOptions, "ES"); }}>Español</button>
              </div>
              <p className="caribex-crm-email-hint">When Resend accepts an email, a sender-attributed note is added to Notes; the full message and provider status remain in Email history.</p>
              <label>From<input readOnly value="info@caribexlogisticsgroup.com" /></label>
              <label>To<input readOnly value={selected.email || ""} placeholder="No email address on file" /></label>
              {!selected.email && <p className="caribex-crm-email-hint">Add an email address in Contact details before sending.</p>}
              <div className="caribex-crm-email-presets" role="group" aria-label="Email presets">
                <button type="button" className={messageTemplate === "THANK_YOU_PAYMENT" ? "is-active" : ""} disabled={messageSending || messageRetryPending} onClick={() => applyMessagePreset("THANK_YOU_PAYMENT", { include_unpaid_invoices: false, include_pickup_boxes: false })}>Thank you for your payment</button>
                <button type="button" className={messageTemplate === "UNPAID_INVOICE" ? "is-active" : ""} disabled={messageSending || messageRetryPending} onClick={() => applyMessagePreset("UNPAID_INVOICE", { include_unpaid_invoices: canIncludeUnpaidEmailData, include_pickup_boxes: false })}>You owe these invoices</button>
                <button type="button" className={messageTemplate === "BOXES_READY" ? "is-active" : ""} disabled={messageSending || messageRetryPending} onClick={() => applyMessagePreset("BOXES_READY", { include_unpaid_invoices: false, include_pickup_boxes: false })}>Boxes waiting for pickup</button>
                <button type="button" className={messageTemplate === "CUSTOM" ? "is-active" : ""} disabled={messageSending || messageRetryPending} onClick={selectCustomMessage}>Blank message</button>
              </div>
              {(messageTemplate === "THANK_YOU_PAYMENT" || messageTemplate === "UNPAID_INVOICE") && <fieldset className="caribex-crm-message-options" disabled={messageSending || messageRetryPending}>
                <legend>Include in this message</legend>
                <label><input type="checkbox" checked={messageTemplateOptions.include_unpaid_invoices} disabled={!canIncludeUnpaidEmailData && !messageTemplateOptions.include_unpaid_invoices} onChange={(event) => applyMessagePreset(messageTemplate as Exclude<CrmMessageTemplate, "CUSTOM">, { ...messageTemplateOptions, include_unpaid_invoices: event.target.checked })} /> Unpaid invoices and current balances</label>
                <label><input type="checkbox" checked={messageTemplateOptions.include_pickup_boxes} disabled={!canIncludePickupEmailData && !messageTemplateOptions.include_pickup_boxes} onChange={(event) => applyMessagePreset(messageTemplate as Exclude<CrmMessageTemplate, "CUSTOM">, { ...messageTemplateOptions, include_pickup_boxes: event.target.checked })} /> Boxes still ready for pickup</label>
                {!canIncludeUnpaidEmailData && <small>Invoice details are unavailable until invoice and payment balances finish loading successfully.</small>}
                {!canIncludePickupEmailData && <small>Pickup details are unavailable until shipment data finishes loading successfully.</small>}
              </fieldset>}
              {messageTemplate === "BOXES_READY" && !canIncludePickupEmailData && <p className="caribex-crm-email-hint">Pickup details are unavailable until shipment data finishes loading successfully.</p>}
              {messageTemplate === "BOXES_READY" && canIncludePickupEmailData && selectedReadyPickupBoxes.length === 0 && <p className="caribex-crm-email-hint">No boxes are currently classified as ready for pickup for this customer.</p>}
              <label>Subject<input required maxLength={200} value={messageSubject} disabled={messageSending || messageRetryPending} onChange={(event) => setMessageSubject(event.target.value)} /></label>
              <label>Message<textarea required maxLength={10000} rows={8} value={messageDraft} disabled={messageSending || messageRetryPending} onChange={(event) => setMessageDraft(event.target.value)} placeholder="Write your message to the customer…" /></label>
              {messageRetryPending && <p className="caribex-crm-email-hint" role="note">Resend did not confirm this attempt. Keep the message unchanged and retry safely; duplicate requests use the same idempotency key for 24 hours.</p>}
              <div className="caribex-crm-form-actions"><small>{messageDraft.length.toLocaleString()}/10,000 characters</small><button type="submit" className="pa-primary-btn" disabled={messageSending || !selected.email || !messageSubject.trim() || !messageDraft.trim() || !messageDataReady}><Send size={15} /> {messageSending ? "Sending…" : messageRetryPending ? "Retry same attempt" : "Send email"}</button></div>
            </form>
            <p className="caribex-crm-readonly-note">A successful Resend response means the provider accepted the email; it does not confirm delivery to the customer’s inbox.</p>
          </section>
          <section className="caribex-crm-panel caribex-crm-message-history"><div className="caribex-crm-panel-heading"><div><h4>Email history</h4><p>CRM send attempts for this customer, including who sent them and the provider status.</p></div><span>{records.messages.length} loaded{sectionPages.messages.total > records.messages.length ? ` of ${sectionPages.messages.total}` : ""}</span></div>
            {sectionErrors.messages && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Email history could not be loaded: {sectionErrors.messages} <button type="button" className="pa-secondary-btn" onClick={() => setRefreshSequence((value) => value + 1)}>Retry</button></div>}
            <div className="caribex-crm-record-list">{records.messages.map((message) => { const isExpanded = expandedMessageId === message.id; return <article className="caribex-crm-message-record" key={message.id}>
              <button type="button" className="caribex-crm-message-record-toggle" aria-expanded={isExpanded} onClick={() => setExpandedMessageId(isExpanded ? null : message.id)}><span className="caribex-crm-message-record-heading"><span><strong>{message.subject}</strong><small>{message.template_key === "THANK_YOU_PAYMENT" ? "Thank-you preset" : message.template_key === "UNPAID_INVOICE" ? "Unpaid-invoice preset" : message.template_key === "BOXES_READY" ? "Pickup-ready preset" : "Blank/custom message"} · {message.language_code === "ES" ? "Spanish" : "English"} · To {message.recipient_email} · {message.created_by_name}{message.created_by_email ? ` (${message.created_by_email})` : ""} · {dateLabel(message.created_at)}</small></span><span className={`caribex-crm-status is-message-${message.status.toLowerCase()}`}>{message.status === "SENT" ? "Accepted by Resend" : message.status === "FAILED" ? "Failed" : "Pending"}</span></span><span className="caribex-crm-message-record-action">{isExpanded ? "Hide email" : "Open email"}</span></button>
              {isExpanded && <div className="caribex-crm-message-content"><p><strong>Subject:</strong> {message.subject}</p><p><strong>To:</strong> {message.recipient_email}</p><p className="caribex-crm-message-body">{message.body}</p></div>}
              {message.status === "SENT" && <small className={message.opened_at ? "caribex-crm-message-opened" : "caribex-crm-email-hint"}>{message.opened_at ? `Opened ${dateLabel(message.opened_at)}` : "No open detected yet (email providers may block or prefetch tracking images)."}</small>}
              {message.provider_error && <small className="caribex-crm-message-error">{message.provider_error}</small>}
              {message.status === "PENDING" && <small className="caribex-crm-message-error">Check the Resend dashboard before composing a replacement; this attempt may have been accepted.</small>}
            </article>; })}
              {sectionLoading.messages && <p className="caribex-crm-loading" role="status">Loading email history…</p>}
              {!sectionLoading.messages && !sectionErrors.messages && records.messages.length === 0 && <p className="caribex-crm-empty">No CRM emails have been sent to this customer yet.</p>}
              {sectionPages.messages.hasMore && <button type="button" className="pa-secondary-btn" disabled={sectionLoading.messages} onClick={() => void loadOlder("messages")}>{sectionLoading.messages ? "Loading…" : "Load older messages"}</button>}
            </div>
          </section>
        </div>}
      </main>}
    </div>
    {paymentHistoryInvoice && <PaymentLedgerDialog invoice={{ id: paymentHistoryInvoice.id, tracking: paymentHistoryInvoice.invoice_number || paymentHistoryInvoice.tracking, total: invoiceDisplayAmounts(paymentHistoryInvoice).total, clienteNombre: paymentHistoryInvoice.clienteNombre, clienteNumero: paymentHistoryInvoice.clienteNumero }} mode="history" onClose={() => setPaymentHistoryInvoice(null)} onChanged={() => undefined} canReverse={false} />}
    {invoiceDetailInvoice && <div className="caribex-crm-modal-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setInvoiceDetailInvoice(null); }}><section className="caribex-crm-invoice-dialog" role="dialog" aria-modal="true" aria-label="Invoice details"><header className="caribex-crm-invoice-dialog-header"><div><h2>Invoice details</h2><p>{invoiceDetailInvoice.invoice_number || `Shipment ${invoiceDetailInvoice.tracking}`} · {invoiceDetailInvoice.clienteNombre || selected?.nombre || "Customer"}</p></div><button type="button" className="pa-close-btn" onClick={() => setInvoiceDetailInvoice(null)} aria-label="Close invoice details">×</button></header><div className="caribex-crm-invoice-dialog-actions"><button type="button" className="pa-primary-btn" onClick={() => void resendInvoice()} disabled={invoiceResending || !invoiceDetailInvoice.clienteEmail || String(invoiceDetailInvoice.invoice_status || "").toUpperCase() === "PAID"}><Send size={15} /> {invoiceResending ? "Sending…" : "Resend invoice"}</button>{isAdmin && !showDeleteInvoicePassword && <button type="button" className="pa-secondary-btn is-danger" onClick={() => { setInvoiceActionError(null); setShowDeleteInvoicePassword(true); }}><Trash2 size={15} /> Delete invoice</button>}</div><section className="caribex-crm-invoice-staff-notes" aria-label="Staff notes"><div className="caribex-crm-invoice-staff-notes-heading"><strong>Staff notes</strong><span>Staff only · never shown to the customer</span></div>{invoiceStaffNotes.length > 0 ? <div className="caribex-crm-invoice-staff-notes-list">{invoiceStaffNotes.map((note, index) => <p className={note.source === "Customer account" ? "is-account-note" : "is-shipment-note"} key={`${note.source}-${index}`}><span>{note.source}</span>{note.body}</p>)}</div> : <p className="caribex-crm-invoice-staff-notes-empty">No staff notes on this account or on any package in this invoice.</p>}</section>{invoiceActionError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> {invoiceActionError}</div>}{invoiceActionNotice && <div className="caribex-crm-feedback is-success" role="status"><CheckCircle2 size={16} /> {invoiceActionNotice}</div>}{showDeleteInvoicePassword && isAdmin && <form className="caribex-crm-delete-invoice-form" onSubmit={(event) => void deleteInvoice(event)}><div><strong>Admin confirmation required</strong><p>This clears the invoice from the shipment but keeps the shipment record. Invoices with payment history cannot be deleted.</p></div><label>Enter your administrator password<input required type="password" autoComplete="current-password" value={deleteInvoicePassword} onChange={(event) => setDeleteInvoicePassword(event.target.value)} /></label><div className="caribex-crm-invoice-dialog-actions"><button type="button" className="pa-secondary-btn" onClick={() => { setShowDeleteInvoicePassword(false); setDeleteInvoicePassword(""); setInvoiceActionError(null); }}>Cancel</button><button type="submit" className="pa-secondary-btn is-danger" disabled={deleteInvoiceBusy || !deleteInvoicePassword}>{deleteInvoiceBusy ? "Verifying…" : "Confirm delete"}</button></div></form>}{invoiceDetailLoading && <p className="caribex-crm-loading" role="status">Loading saved invoice details…</p>}{!invoiceDetailLoading && !invoiceActionError && invoiceDetailPreview && <div className="caribex-crm-invoice-preview"><InvoicePreview {...invoiceDetailPreview} /></div>}</section></div>}
  </section>;
}
