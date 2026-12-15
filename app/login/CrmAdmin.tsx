"use client";

import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  Clock3,
  ContactRound,
  FileText,
  Mail,
  MapPin,
  MessageCircle,
  PackageOpen,
  Pencil,
  Phone,
  Plus,
  Save,
  Search,
  UserRound,
  WalletCards,
} from "lucide-react";
import { formatPortName } from "../../lib/port-format";
import { formatStaffDateTime } from "../../lib/staff-date-format";
import { createCrmSearchTerms, hasCrmSearchTerms, matchesCrmSearch, resolveCrmInvoiceCustomerId } from "../../lib/crm-data";
import { supabase } from "../../lib/supabaseClient";
import type { PaymentBalance } from "./PaymentsAdmin";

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
  total: number | null;
  invoice_status: string | null;
  approval_status: string | null;
  creado_en: string | null;
  invoice_sent_at?: string | null;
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
};

type ContactDraft = { nombre: string; email: string; telefono: string; puerto: string };

const EMPTY_CONTACT: ContactDraft = { nombre: "", email: "", telefono: "", puerto: "" };
const EMPTY_RECORDS = { notes: [] as CrmNote[], followups: [] as CrmFollowUp[], followupEvents: [] as CrmFollowUpEvent[], contactHistory: [] as ContactHistory[] };
type SectionKey = keyof typeof EMPTY_RECORDS;
type PageMeta = { total: number; offset: number; limit: number; hasMore: boolean; nextOffset: number | null };
const emptyPage = (): PageMeta => ({ total: 0, offset: 0, limit: 50, hasMore: false, nextOffset: null });
const CRM_SECTIONS: SectionKey[] = ["notes", "followups", "followupEvents", "contactHistory"];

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
  if (!response.ok) throw new Error(result.error || "CRM request could not be completed");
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

function detailsObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export default function CrmAdmin({
  clientes,
  pedidos,
  facturas,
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
  onOpenInvoice,
  onCustomerUpdated,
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
  onOpenInvoice?: (id: string) => void;
  onCustomerUpdated?: (customerId: string, contact: ContactDraft) => void;
}) {
  const [customerSearch, setCustomerSearch] = useState("");
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [queue, setQueue] = useState<Queue>("ONE");
  const [selectedId, setSelectedId] = useState("");
  const [tab, setTab] = useState<CrmTab>("invoices");
  const [records, setRecords] = useState(EMPTY_RECORDS);
  const [sectionPages, setSectionPages] = useState<Record<SectionKey, PageMeta>>({ notes: emptyPage(), followups: emptyPage(), followupEvents: emptyPage(), contactHistory: emptyPage() });
  const [sectionLoading, setSectionLoading] = useState<Record<SectionKey, boolean>>({ notes: false, followups: false, followupEvents: false, contactHistory: false });
  const [sectionErrors, setSectionErrors] = useState<Record<SectionKey, string | null>>({ notes: null, followups: null, followupEvents: null, contactHistory: null });
  const [openFollowUps, setOpenFollowUps] = useState<OpenFollowUp[]>([]);
  const [openFollowUpsLoading, setOpenFollowUpsLoading] = useState(false);
  const [openFollowUpsError, setOpenFollowUpsError] = useState<string | null>(null);
  const [crmLoading, setCrmLoading] = useState(false);
  const [crmError, setCrmError] = useState<string | null>(null);
  const [crmNotice, setCrmNotice] = useState<string | null>(null);
  const [crmBusy, setCrmBusy] = useState(false);
  const [refreshSequence, setRefreshSequence] = useState(0);
  const [contactEditing, setContactEditing] = useState(false);
  const [contactDraft, setContactDraft] = useState<ContactDraft>(EMPTY_CONTACT);
  const [noteDraft, setNoteDraft] = useState("");
  const [taskDraft, setTaskDraft] = useState({ title: "", details: "", due_date: getLocalDateInputValue(), priority: "NORMAL" as FollowUpPriority });
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const requestGeneration = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const invoiceBalance = (invoice: Invoice) => {
    const ledger = paymentBalances[invoice.id];
    const total = Number(invoice.total || 0);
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
      const customerId = resolveCrmInvoiceCustomerId({ customerId: invoice.numero_cliente_id, accountNumber: invoice.clienteNumero, customerName: invoice.clienteNombre }, identities);
      if (!customerId) continue;
      map.set(customerId, [...(map.get(customerId) || []), invoice]);
    }
    return map;
  }, [clientes, facturas]);

  const packagesByCustomer = useMemo(() => {
    const map = new Map<string, Shipment[]>();
    for (const shipment of pedidos) {
      if (!shipment.numero_cliente_id) continue;
      map.set(shipment.numero_cliente_id, [...(map.get(shipment.numero_cliente_id) || []), shipment]);
    }
    return map;
  }, [pedidos]);

  const customersWithFollowUps = useMemo(() => new Set(openFollowUps.map((task) => task.customer_id)), [openFollowUps]);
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
      const followUp = unpaid || customersWithFollowUps.has(customer.id) || packages.some((item) => item.problema || String(item.estado || "").toLowerCase().includes("descargado"));
      const queueMatch = queue === "ONE" || (queue === "UNPAID" && unpaid) || (queue === "FOLLOW_UP" && followUp);
      return customerMatch && queueMatch;
    });
  }, [clientes, searchTerms, invoicesByCustomer, packagesByCustomer, queue, paymentBalances, paymentBalancesReady, paymentBalancesError, customersWithFollowUps]);

  const selected = clientes.find((customer) => customer.id === selectedId) || null;
  const selectedInvoices = selected ? invoicesByCustomer.get(selected.id) || [] : [];
  const selectedPackages = selected ? packagesByCustomer.get(selected.id) || [] : [];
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
  const customersNeedingFollowUp = clientes.filter((customer) => {
    const unpaid = (invoicesByCustomer.get(customer.id) || []).some(invoiceIsUnpaid);
    const problem = (packagesByCustomer.get(customer.id) || []).some((item) => item.problema || String(item.estado || "").toLowerCase().includes("descargado"));
    return unpaid || problem || customersWithFollowUps.has(customer.id);
  }).length;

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
    setContactDraft(selected ? { nombre: selected.nombre || "", email: selected.email || "", telefono: selected.telefono || "", puerto: selected.puerto || "" } : EMPTY_CONTACT);
    setContactEditing(false);
  }, [selected?.id, selected?.nombre, selected?.email, selected?.telefono, selected?.puerto]);

  useEffect(() => {
    if (!selected?.id) {
      setRecords(EMPTY_RECORDS);
      setSectionPages({ notes: emptyPage(), followups: emptyPage(), followupEvents: emptyPage(), contactHistory: emptyPage() });
      setSectionErrors({ notes: null, followups: null, followupEvents: null, contactHistory: null });
      setSectionLoading({ notes: false, followups: false, followupEvents: false, contactHistory: false });
      setCrmLoading(false);
      return;
    }
    let active = true;
    const generation = ++requestGeneration.current;
    setCrmLoading(true);
    setSectionLoading({ notes: true, followups: true, followupEvents: true, contactHistory: true });
    setSectionErrors({ notes: null, followups: null, followupEvents: null, contactHistory: null });
    setNoteDraft("");
    setTaskDraft({ title: "", details: "", due_date: getLocalDateInputValue(), priority: "NORMAL" });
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
    setRecords(EMPTY_RECORDS);
    setSectionPages({ notes: emptyPage(), followups: emptyPage(), followupEvents: emptyPage(), contactHistory: emptyPage() });
    setSectionErrors({ notes: null, followups: null, followupEvents: null, contactHistory: null });
    setSectionLoading({ notes: false, followups: false, followupEvents: false, contactHistory: false });
    setTab("invoices");
    setCrmError(null);
    setCrmNotice(null);
  };

  const clearCustomerSelection = () => {
    requestGeneration.current += 1;
    setSelectedId("");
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
      });
      setTaskDraft({ title: "", details: "", due_date: getLocalDateInputValue(), priority: "NORMAL" });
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
  const followUpCountReady = clientesReady && !clientesError && invoiceDataReady && !invoiceDataError
    && pedidosReady && !pedidosError && paymentBalancesReady && !paymentBalancesError
    && !openFollowUpsLoading && !openFollowUpsError;
  const searchRequiresPaymentBalances = queue === "UNPAID" || queue === "FOLLOW_UP";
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
    {paymentBalancesError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Payment balances could not be verified. {onRetryPayments && <button type="button" className="pa-secondary-btn" onClick={onRetryPayments}>Retry payment load</button>}</div>}
    {!paymentBalancesReady && !paymentBalancesError && <div className="caribex-crm-loading" role="status">Verifying payment balances…</div>}
    {openFollowUpsLoading && <div className="caribex-crm-loading" role="status">Loading all open follow-up pages… Counts and Follow-ups results will be complete when loading finishes.</div>}
    {openFollowUpsError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Follow-up queue could not be loaded; Follow-ups results and counts may be incomplete. <button type="button" className="pa-secondary-btn" onClick={() => setRefreshSequence((value) => value + 1)}>Retry follow-up load</button></div>}
    <div className="caribex-crm-worklist-launch"><a className="pa-secondary-btn" href="/crm/follow-ups">Open global follow-up worklist</a></div>
    <div className="caribex-crm-queuebar">
      <button type="button" className={queue === "ONE" ? "is-active" : ""} onClick={() => { setQueue("ONE"); clearCustomerSelection(); }}>One customer</button>
      <button type="button" className={queue === "UNPAID" ? "is-active" : ""} onClick={() => { setQueue("UNPAID"); clearCustomerSelection(); }}>Unpaid invoices <span>{paymentBalancesReady && !paymentBalancesError ? facturas.filter(invoiceIsUnpaid).length : "—"}</span></button>
      <button type="button" className={queue === "FOLLOW_UP" ? "is-active" : ""} onClick={() => { setQueue("FOLLOW_UP"); clearCustomerSelection(); }}>Follow-ups <span>{followUpCountReady ? customersNeedingFollowUp : "—"}</span></button>
    </div>

    <div className="caribex-crm-searchbar">
      <label className="caribex-crm-invoice-search"><FileText size={17} /><span>Invoice number</span><input value={invoiceSearch} onChange={(event) => { setInvoiceSearch(event.target.value); clearCustomerSelection(); }} placeholder="Search invoice number" /></label>
      <label className="caribex-crm-customer-search"><Search size={17} /><span>Customer search</span><input value={customerSearch} onChange={(event) => { setCustomerSearch(event.target.value); clearCustomerSelection(); }} placeholder="Name, account, tracking, phone, or email" /></label>
      <small>Enter at least 2 characters. Results appear only after you search.</small>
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
        </> : <div className="caribex-crm-placeholder"><Search size={30} /><strong>Search for a customer</strong><span>Use the fields above to find a customer by name, account number, tracking, phone, email, or invoice number. The CRM will not list customers until you search.</span></div>}
      </div> : <main className="caribex-crm-main">
        <div className="caribex-crm-profile"><div className="caribex-crm-profile-icon"><UserRound size={28} /></div><div><h3>{selected.nombre} <span>#{selected.numero_cliente}</span></h3><p><MapPin size={14} /> {formatPortName(selected.puerto, "Location not recorded")}</p><p><Mail size={14} /> {selected.email || "No email"} · <Phone size={14} /> {selected.telefono || "No phone"}</p></div><div className="caribex-crm-actions"><button type="button" className="pa-secondary-btn" onClick={() => { clearCustomerSelection(); setTab("invoices"); }}>Change customer</button><button type="button" className="pa-secondary-btn" onClick={() => setTab("notes")}>Add note</button>{selected.email && <a className="pa-secondary-btn" href={`mailto:${selected.email}`}>Email</a>}{selected.telefono && <a className="pa-secondary-btn" href={`https://wa.me/${selected.telefono.replace(/\D/g, "")}`} target="_blank" rel="noreferrer">WhatsApp</a>}</div></div>
        <div className="caribex-crm-metrics"><div><small>Owes now</small><strong className={(totals.owed ?? 0) > 0 ? "is-alert" : ""}>{maybeMoney(totals.owed)}</strong><span>{paymentBalancesReady && !paymentBalancesError ? unpaidCount : "—"} unpaid invoice{unpaidCount === 1 ? "" : "s"}</span></div><div><small>Packages</small><strong>{pedidosReady && !pedidosError ? selectedPackages.length : "—"}</strong><span>{pedidosReady && !pedidosError ? `${waitingPickup} waiting for pickup` : pedidosError ? "Shipment data unavailable" : "Loading shipment data…"}</span></div><div><small>Invoices</small><strong>{selectedInvoices.length}</strong><span>Invoiced {money(totals.invoiced)}</span></div><div><small>Open follow-ups</small><strong>{openFollowUpsError || openFollowUpsLoading ? "—" : openFollowUps.filter((task) => task.customer_id === selected.id).length}</strong><span>Paid {maybeMoney(totals.paid)}</span></div></div>
        <div className="caribex-crm-tabs" role="tablist" aria-label="Customer CRM sections">{tabOptions.map(([key, label, Icon]) => <button type="button" role="tab" aria-selected={tab === key} className={tab === key ? "is-active" : ""} key={key} onClick={() => setTab(key)}><Icon size={15} /> {label}{key === "invoices" && unpaidCount > 0 ? ` (${unpaidCount} unpaid)` : ""}</button>)}</div>

        {crmError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> {crmError}</div>}
        {crmNotice && <div className="caribex-crm-feedback is-success" role="status"><CheckCircle2 size={16} /> {crmNotice}</div>}
        {crmLoading && <div className="caribex-crm-loading" role="status">Loading customer CRM history…</div>}

        {tab === "invoices" && <div className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Invoices for {selected.nombre}</h4><p>Select an invoice number to open the actual invoice.</p></div><span>{selectedInvoices.length} total</span></div><div className="caribex-crm-table-wrap"><table className="caribex-crm-table"><thead><tr><th>Invoice number</th><th>Container / shipment</th><th>Total</th><th>Paid</th><th>Owed</th><th>Emailed</th><th>Approval</th></tr></thead><tbody>{selectedInvoices.map((invoice) => { const balance = invoiceBalance(invoice); return <tr key={invoice.id}><td><button type="button" className="caribex-crm-link" disabled={!onOpenInvoice} title={onOpenInvoice ? "Open invoice" : "Invoice preview is not available in this workspace"} onClick={() => onOpenInvoice?.(invoice.id)}>{invoice.invoice_number || `Shipment ${invoice.tracking}`}</button></td><td>{invoice.tracking}</td><td>{money(balance.total)}</td><td>{maybeMoney(balance.paid)}</td><td className={(balance.balance ?? 0) > 0 ? "is-alert" : ""}>{maybeMoney(balance.balance)}</td><td>{invoice.invoice_sent_at ? dateLabel(invoice.invoice_sent_at) : "No"}</td><td><span className={`caribex-crm-status ${String(invoice.approval_status || "").toUpperCase() === "APPROVED" ? "is-approved" : ""}`}>{statusLabel(invoice.approval_status)}</span></td></tr>; })}</tbody></table></div>{selectedInvoices.length === 0 && invoiceDataReady && !invoiceDataError && <p className="caribex-crm-empty">No invoices are associated with this customer.</p>}</div>}

        {tab === "packages" && <div className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Packages</h4><p>Open the existing shipment-detail view for operational actions.</p></div><span>{pedidosReady && !pedidosError ? `${selectedPackages.length} total` : "—"}</span></div>
          {!pedidosReady && !pedidosError && <p className="caribex-crm-loading" role="status">Loading shipment data…</p>}
          {pedidosError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Shipment data could not be refreshed: {pedidosError}. {selectedPackages.length > 0 ? "Showing previously loaded package data, which may be stale." : "No package results can be confirmed."} {onRetryPedidos && <button type="button" className="pa-secondary-btn" onClick={onRetryPedidos}>Retry shipment load</button>}</div>}
          {pedidosReady && !pedidosError && <><div className="caribex-crm-table-wrap"><table className="caribex-crm-table"><thead><tr><th>Tracking</th><th>Status</th><th>Carrier</th><th>Type</th><th>Recorded</th><th>Issue</th></tr></thead><tbody>{selectedPackages.map((shipment) => <tr key={shipment.id}><td><button type="button" className="caribex-crm-link" disabled={!onOpenShipmentDetails} title={onOpenShipmentDetails ? "Open shipment details" : "Shipment details are available in the warehouse workspace"} onClick={() => onOpenShipmentDetails?.(shipment.id)}>{shipment.tracking}</button></td><td>{shipment.estado || "-"}</td><td>{shipment.carrier || "-"}</td><td>{shipment.tipo_paquete || "-"}</td><td>{dateLabel(shipment.hora_fecha)}</td><td>{shipment.problema ? <span className="caribex-crm-status is-alert">Review needed</span> : "-"}</td></tr>)}</tbody></table></div>{selectedPackages.length === 0 && <p className="caribex-crm-empty">No packages are associated with this customer.</p>}</>}
          {pedidosError && selectedPackages.length > 0 && <div className="caribex-crm-table-wrap"><table className="caribex-crm-table"><thead><tr><th>Tracking</th><th>Status</th><th>Carrier</th><th>Type</th><th>Recorded</th><th>Issue</th></tr></thead><tbody>{selectedPackages.map((shipment) => <tr key={shipment.id}><td><button type="button" className="caribex-crm-link" disabled={!onOpenShipmentDetails} title={onOpenShipmentDetails ? "Open shipment details" : "Shipment details are available in the warehouse workspace"} onClick={() => onOpenShipmentDetails?.(shipment.id)}>{shipment.tracking}</button></td><td>{shipment.estado || "-"}</td><td>{shipment.carrier || "-"}</td><td>{shipment.tipo_paquete || "-"}</td><td>{dateLabel(shipment.hora_fecha)}</td><td>{shipment.problema ? <span className="caribex-crm-status is-alert">Review needed</span> : "-"}</td></tr>)}</tbody></table></div>}
        </div>}

        {tab === "payments" && <div className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Payments</h4><p>Verified payment totals from the existing ledger.</p></div><span>{maybeMoney(totals.paid)} paid</span></div><div className="caribex-crm-payment-summary"><div><small>Invoiced</small><strong>{money(totals.invoiced)}</strong></div><div><small>Paid</small><strong>{maybeMoney(totals.paid)}</strong></div><div><small>Outstanding</small><strong className={(totals.owed ?? 0) > 0 ? "is-alert" : ""}>{maybeMoney(totals.owed)}</strong></div></div><p className="caribex-crm-readonly-note">Payment recording remains in the protected Payments workflow. CRM does not change payment or invoice records.</p></div>}

        {tab === "contact" && <div className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Contact details</h4><p>Contact fields only. Account number, portal access, and billing settings are not editable here.</p></div>{!contactEditing && <button type="button" className="pa-secondary-btn" onClick={() => setContactEditing(true)}><Pencil size={14} /> Edit contact</button>}</div>{contactEditing ? <form className="caribex-crm-form" onSubmit={submitContact}><div className="caribex-crm-form-grid"><label>Customer name<input required maxLength={160} autoComplete="name" value={contactDraft.nombre} onChange={(event) => setContactDraft((current) => ({ ...current, nombre: event.target.value }))} /></label><label>Email<input type="email" maxLength={254} autoComplete="email" value={contactDraft.email} onChange={(event) => setContactDraft((current) => ({ ...current, email: event.target.value }))} /></label><label>Phone<input type="tel" maxLength={60} autoComplete="tel" value={contactDraft.telefono} onChange={(event) => setContactDraft((current) => ({ ...current, telefono: event.target.value }))} /></label><label>Location / port<input maxLength={120} value={contactDraft.puerto} onChange={(event) => setContactDraft((current) => ({ ...current, puerto: event.target.value }))} /></label></div><div className="caribex-crm-form-actions"><button type="button" className="pa-secondary-btn" onClick={() => { setContactDraft({ nombre: selected.nombre || "", email: selected.email || "", telefono: selected.telefono || "", puerto: selected.puerto || "" }); setContactEditing(false); }}>Cancel</button><button type="submit" className="pa-primary-btn" disabled={crmBusy}><Save size={15} /> {crmBusy ? "Saving…" : "Save contact"}</button></div></form> : <dl className="caribex-crm-contact-grid"><div><dt>Customer</dt><dd>{selected.nombre}</dd></div><div><dt>Account number</dt><dd>#{selected.numero_cliente}</dd></div><div><dt>Email</dt><dd>{selected.email || "Not provided"}</dd></div><div><dt>Phone</dt><dd>{selected.telefono || "Not provided"}</dd></div><div><dt>Location</dt><dd>{formatPortName(selected.puerto, "Not recorded")}</dd></div><div><dt>Account type</dt><dd>{selected.tipo_cuenta || "Personal"}</dd></div><div><dt>Portal access</dt><dd>{selected.auth_user_id ? "Provisioned" : "Not provisioned"}</dd></div><div><dt>Customer since</dt><dd>{dateLabel(selected.creado_en)}</dd></div></dl>}</div>}

        {tab === "notes" && <div className="caribex-crm-workspace">
          <section className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Customer notes</h4><p>Private CRM history, separate from shipment and invoice notes. Saved notes cannot be edited or deleted.</p></div><span>{records.notes.length} loaded{sectionPages.notes.total > records.notes.length ? ` of ${sectionPages.notes.total}` : ""}</span></div><form className="caribex-crm-form" onSubmit={submitNote}><label>New note<textarea required maxLength={5000} rows={3} value={noteDraft} onChange={(event) => setNoteDraft(event.target.value)} placeholder="Record a customer preference, conversation, or context for the next contact…" /></label><div className="caribex-crm-form-actions"><small>{noteDraft.trim().length}/5,000 characters</small><button type="submit" className="pa-primary-btn" disabled={crmBusy || !noteDraft.trim()}><Plus size={15} /> {crmBusy ? "Saving…" : "Add note"}</button></div></form><div className="caribex-crm-record-list">{sectionErrors.notes && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Notes could not be loaded: {sectionErrors.notes} {onRetryInvoices && <button type="button" className="pa-secondary-btn" onClick={() => setRefreshSequence((value) => value + 1)}>Retry</button>}</div>}{records.notes.map((note) => <article className="caribex-crm-note" key={note.id}><p>{note.body}</p><small>{note.created_by_name} · {dateLabel(note.created_at)}{note.created_by_email ? ` · ${note.created_by_email}` : ""}</small></article>)}{sectionLoading.notes && <p className="caribex-crm-loading" role="status">Loading notes…</p>}{!sectionLoading.notes && !sectionErrors.notes && records.notes.length === 0 && <p className="caribex-crm-empty">No CRM notes yet.</p>}{sectionPages.notes.hasMore && <button type="button" className="pa-secondary-btn" disabled={sectionLoading.notes} onClick={() => void loadOlder("notes")}>{sectionLoading.notes ? "Loading…" : "Load older notes"}</button>}</div></section>

          <section className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Follow-up tasks</h4><p>Create a dated action and update its status; every change is retained in the task history.</p></div><span>{openFollowUpsError || openFollowUpsLoading ? "Open count unavailable" : `${openFollowUps.filter((task) => task.customer_id === selected.id).length} open`} · {records.followups.length} loaded{sectionPages.followups.total > records.followups.length ? ` of ${sectionPages.followups.total}` : ""}</span></div><form className="caribex-crm-form" onSubmit={submitFollowUp}><label>Task title<input required minLength={2} maxLength={160} value={taskDraft.title} onChange={(event) => setTaskDraft((current) => ({ ...current, title: event.target.value }))} placeholder="Call to confirm delivery window" /></label><label>Details<textarea maxLength={5000} rows={2} value={taskDraft.details} onChange={(event) => setTaskDraft((current) => ({ ...current, details: event.target.value }))} placeholder="Optional context or next action" /></label><div className="caribex-crm-form-grid"><label>Due date<input type="date" value={taskDraft.due_date} onChange={(event) => setTaskDraft((current) => ({ ...current, due_date: event.target.value }))} /></label><label>Priority<select value={taskDraft.priority} onChange={(event) => setTaskDraft((current) => ({ ...current, priority: event.target.value as FollowUpPriority }))}><option value="LOW">Low</option><option value="NORMAL">Normal</option><option value="HIGH">High</option></select></label></div><div className="caribex-crm-form-actions"><span /><button type="submit" className="pa-primary-btn" disabled={crmBusy || taskDraft.title.trim().length < 2}><Plus size={15} /> {crmBusy ? "Saving…" : "Create follow-up"}</button></div></form><div className="caribex-crm-record-list">{sectionErrors.followups && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Follow-up tasks could not be loaded: {sectionErrors.followups} <button type="button" className="pa-secondary-btn" onClick={() => setRefreshSequence((value) => value + 1)}>Retry</button></div>}{records.followups.map((task) => <article className="caribex-crm-task" key={task.id}><div className="caribex-crm-task-top"><div><strong>{task.title}</strong><small><Clock3 size={12} /> Due {dateOnlyLabel(task.due_date)} · {statusLabel(task.priority)} priority · Created by {task.created_by_name}</small></div><label className="caribex-crm-task-status">Status<select value={task.status} disabled={crmBusy} onChange={(event) => void changeFollowUpStatus(task.id, event.target.value as FollowUpStatus)}><option value="OPEN">Open</option><option value="IN_PROGRESS">In progress</option><option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option></select></label></div>{task.details && <p>{task.details}</p>}</article>)}{sectionLoading.followups && <p className="caribex-crm-loading" role="status">Loading follow-up tasks…</p>}{!sectionLoading.followups && !sectionErrors.followups && records.followups.length === 0 && <p className="caribex-crm-empty">No follow-up tasks yet.</p>}{sectionPages.followups.hasMore && <button type="button" className="pa-secondary-btn" disabled={sectionLoading.followups} onClick={() => void loadOlder("followups")}>{sectionLoading.followups ? "Loading…" : "Load older follow-ups"}</button>}</div></section>

          <section className="caribex-crm-panel caribex-crm-history-panel"><div className="caribex-crm-panel-heading"><div><h4>Customer activity history</h4><p>Contact edits, notes, and follow-up task events.</p></div><span>{activityLoadedCount} loaded{activityTotalCount > activityLoadedCount ? ` of ${activityTotalCount}` : ""}</span></div><div className="caribex-crm-timeline">{(sectionErrors.notes || sectionErrors.followupEvents || sectionErrors.contactHistory) && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Some activity history could not be loaded. {onRetryInvoices && <button type="button" className="pa-secondary-btn" onClick={() => setRefreshSequence((value) => value + 1)}>Retry activity load</button>}</div>}{activity.map((item) => <article className="caribex-crm-timeline-item" key={item.id}><span className={`caribex-crm-timeline-marker is-${item.kind}`} /> <div><strong>{item.title}</strong><p>{item.text}</p><small>{item.actor} · {dateLabel(item.createdAt)}</small></div></article>)}{CRM_SECTIONS.filter((section) => ["notes", "followupEvents", "contactHistory"].includes(section) && sectionPages[section].hasMore).length > 0 && <button type="button" className="pa-secondary-btn" disabled={sectionLoading.notes || sectionLoading.followupEvents || sectionLoading.contactHistory} onClick={() => { ( ["notes", "followupEvents", "contactHistory"] as SectionKey[]).filter((section) => sectionPages[section].hasMore).forEach((section) => { void loadOlder(section); }); }}>{sectionLoading.notes || sectionLoading.followupEvents || sectionLoading.contactHistory ? "Loading older activity…" : "Load older activity"}</button>}{(sectionLoading.notes || sectionLoading.followupEvents || sectionLoading.contactHistory) && <p className="caribex-crm-loading" role="status">Loading activity history…</p>}{!sectionLoading.notes && !sectionLoading.followupEvents && !sectionLoading.contactHistory && !sectionErrors.notes && !sectionErrors.followupEvents && !sectionErrors.contactHistory && activity.length === 0 && <p className="caribex-crm-empty">No CRM activity recorded yet.</p>}</div></section>
        </div>}

        {tab === "message" && <div className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Send a message</h4><p>Messaging and delivery history are not part of this CRM implementation.</p></div></div><div className="caribex-crm-placeholder"><MessageCircle size={24} /><strong>Messaging is not enabled</strong><span>{selected.email ? `The customer email is ${selected.email}.` : "This customer has no email address on file."} No message has been sent.</span></div></div>}
      </main>}
    </div>
  </section>;
}
