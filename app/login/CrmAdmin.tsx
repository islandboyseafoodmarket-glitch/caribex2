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
type CrmView = "customers" | "worklist";
type HistoryKind = "note" | "followup" | "contact";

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
  assigned_to: string | null;
  assigned_to_name_snapshot: string | null;
  created_by_name: string;
  created_by_email: string | null;
  created_at: string;
  updated_at: string;
};

type CrmFollowUpEvent = {
  id: string;
  follow_up_id: string;
  event_type: "CREATED" | "STATUS_CHANGED" | "ASSIGNEE_CHANGED";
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
  customer_id: string | null;
  customer_name_snapshot?: string;
  customer_account_number?: number | null;
  title: string;
  details?: string;
  due_date: string | null;
  priority: FollowUpPriority;
  status: FollowUpStatus;
  assigned_to?: string | null;
  assigned_to_name_snapshot?: string | null;
  created_by_name?: string;
};

type CrmAssignee = { id: string; name: string; role: string };
type CrmActivityItem = {
  id: string;
  kind: HistoryKind;
  title: string;
  text: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  created_at: string;
};
type CrmMessage = {
  id: string;
  recipient_email: string;
  subject: string;
  body: string;
  status: "PENDING" | "ACCEPTED" | "FAILED" | "UNKNOWN";
  provider_error: string | null;
  sent_by_name: string;
  created_at: string;
};

type ContactDraft = { nombre: string; email: string; telefono: string; puerto: string };

const EMPTY_CONTACT: ContactDraft = { nombre: "", email: "", telefono: "", puerto: "" };
const EMPTY_RECORDS = { notes: [] as CrmNote[], followups: [] as CrmFollowUp[], followupEvents: [] as CrmFollowUpEvent[], contactHistory: [] as ContactHistory[] };

async function crmFetch(path: string, method = "GET", body?: Record<string, unknown>) {
  const { data, error } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (error || !token) throw new Error("Your Admin session has expired. Sign in again and retry.");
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

function isFollowUpOverdue(task: { due_date: string | null; status: FollowUpStatus }) {
  return Boolean(task.due_date && task.due_date < getLocalDateInputValue() && (task.status === "OPEN" || task.status === "IN_PROGRESS"));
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

export default function CrmAdmin({
  clientes,
  pedidos,
  facturas,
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
  const [crmView, setCrmView] = useState<CrmView>("customers");
  const [queue, setQueue] = useState<Queue>("ONE");
  const [selectedId, setSelectedId] = useState("");
  const [tab, setTab] = useState<CrmTab>("invoices");
  const [records, setRecords] = useState(EMPTY_RECORDS);
  const [openFollowUps, setOpenFollowUps] = useState<OpenFollowUp[]>([]);
  const [openFollowUpsError, setOpenFollowUpsError] = useState<string | null>(null);
  const [crmLoading, setCrmLoading] = useState(false);
  const [crmError, setCrmError] = useState<string | null>(null);
  const [crmNotice, setCrmNotice] = useState<string | null>(null);
  const [crmBusy, setCrmBusy] = useState(false);
  const [refreshSequence, setRefreshSequence] = useState(0);
  const [contactEditing, setContactEditing] = useState(false);
  const [contactDraft, setContactDraft] = useState<ContactDraft>(EMPTY_CONTACT);
  const [noteDraft, setNoteDraft] = useState("");
  const [taskDraft, setTaskDraft] = useState({ title: "", details: "", due_date: getLocalDateInputValue(), priority: "NORMAL" as FollowUpPriority, assigned_to: "" });
  const [assignees, setAssignees] = useState<CrmAssignee[]>([]);
  const [assigneesLoaded, setAssigneesLoaded] = useState(false);
  const [assigneeError, setAssigneeError] = useState<string | null>(null);
  const [historyFilters, setHistoryFilters] = useState({ q: "", type: "all", from: "", to: "", actor_id: "" });
  const [historyItems, setHistoryItems] = useState<CrmActivityItem[]>([]);
  const [historyActors, setHistoryActors] = useState<Array<{ id: string; name: string; email: string | null }>>([]);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyMoreLoading, setHistoryMoreLoading] = useState(false);
  const [historyRefreshSequence, setHistoryRefreshSequence] = useState(0);
  const [worklistFilters, setWorklistFilters] = useState({ q: "", status: "OPEN,IN_PROGRESS", priority: "all", owner_id: "", due_from: "", due_to: "" });
  const [worklistItems, setWorklistItems] = useState<OpenFollowUp[]>([]);
  const [worklistPage, setWorklistPage] = useState(0);
  const [worklistHasMore, setWorklistHasMore] = useState(false);
  const [worklistLoading, setWorklistLoading] = useState(false);
  const [worklistError, setWorklistError] = useState<string | null>(null);
  const [worklistBusyId, setWorklistBusyId] = useState<string | null>(null);
  const [worklistRefreshSequence, setWorklistRefreshSequence] = useState(0);
  const [messageDraft, setMessageDraft] = useState({ subject: "", body: "" });
  const [messages, setMessages] = useState<CrmMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [providerConfigured, setProviderConfigured] = useState<boolean | null>(null);
  const [messagesRefreshSequence, setMessagesRefreshSequence] = useState(0);
  const messageAttemptId = useRef<string | null>(null);
  const historyVersion = useRef(0);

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
    setOpenFollowUpsError(null);
    void crmFetch("/api/admin/crm?view=open_followups")
      .then((payload) => { if (active) setOpenFollowUps(Array.isArray(payload.followups) ? payload.followups : []); })
      .catch((error) => { if (active) setOpenFollowUpsError(error instanceof Error ? error.message : "Follow-up queue could not be loaded"); });
    return () => { active = false; };
  }, [refreshSequence]);

  useEffect(() => {
    if (assigneesLoaded || (crmView !== "worklist" && tab !== "notes")) return;
    let active = true;
    void crmFetch("/api/admin/crm?view=assignees")
      .then((payload) => {
        if (!active) return;
        setAssignees(Array.isArray(payload.assignees) ? payload.assignees : []);
        setAssigneeError(null);
      })
      .catch((error) => {
        if (active) setAssigneeError(error instanceof Error ? error.message : "Task owners could not be loaded");
      })
      .finally(() => { if (active) setAssigneesLoaded(true); });
    return () => { active = false; };
  }, [assigneesLoaded, crmView, tab]);

  useEffect(() => {
    if (crmView !== "worklist") return;
    let active = true;
    setWorklistLoading(true);
    setWorklistError(null);
    const params = new URLSearchParams({ view: "worklist", page: String(worklistPage), limit: "30", status: worklistFilters.status });
    if (worklistFilters.q.trim().length >= 2) params.set("q", worklistFilters.q.trim());
    if (worklistFilters.priority !== "all") params.set("priority", worklistFilters.priority);
    if (worklistFilters.owner_id) params.set("owner_id", worklistFilters.owner_id);
    if (worklistFilters.due_from) params.set("due_from", worklistFilters.due_from);
    if (worklistFilters.due_to) params.set("due_to", worklistFilters.due_to);
    void crmFetch(`/api/admin/crm?${params.toString()}`)
      .then((payload) => {
        if (!active) return;
        setWorklistItems(Array.isArray(payload.followups) ? payload.followups : []);
        setWorklistHasMore(payload.has_more === true);
      })
      .catch((error) => {
        if (active) {
          setWorklistItems([]);
          setWorklistHasMore(false);
          setWorklistError(error instanceof Error ? error.message : "Follow-up worklist could not be loaded");
        }
      })
      .finally(() => { if (active) setWorklistLoading(false); });
    return () => { active = false; };
  }, [crmView, worklistPage, worklistFilters, worklistRefreshSequence, refreshSequence]);

  useEffect(() => {
    setContactDraft(selected ? { nombre: selected.nombre || "", email: selected.email || "", telefono: selected.telefono || "", puerto: selected.puerto || "" } : EMPTY_CONTACT);
    setContactEditing(false);
  }, [selected?.id, selected?.nombre, selected?.email, selected?.telefono, selected?.puerto]);

  useEffect(() => {
    if (!selected?.id) {
      setRecords(EMPTY_RECORDS);
      setCrmLoading(false);
      return;
    }
    let active = true;
    setCrmLoading(true);
    setRecords(EMPTY_RECORDS);
    setCrmError(null);
    setCrmNotice(null);
    setNoteDraft("");
    setTaskDraft({ title: "", details: "", due_date: getLocalDateInputValue(), priority: "NORMAL", assigned_to: "" });
    void crmFetch(`/api/admin/crm?customer_id=${encodeURIComponent(selected.id)}`)
      .then((payload) => {
        if (!active) return;
        setRecords({
          notes: Array.isArray(payload.notes) ? payload.notes : [],
          followups: Array.isArray(payload.followups) ? payload.followups : [],
          followupEvents: Array.isArray(payload.followupEvents) ? payload.followupEvents : [],
          contactHistory: Array.isArray(payload.contactHistory) ? payload.contactHistory : [],
        });
      })
      .catch((error) => {
        if (!active) return;
        setRecords(EMPTY_RECORDS);
        setCrmError(error instanceof Error ? error.message : "CRM history could not be loaded");
      })
      .finally(() => { if (active) setCrmLoading(false); });
    return () => { active = false; };
  }, [selected?.id, refreshSequence]);

  useEffect(() => {
    if (!selected?.id || tab !== "notes") return;
    let active = true;
    const requestVersion = ++historyVersion.current;
    setHistoryItems([]);
    setHistoryActors([]);
    setHistoryCursor(null);
    setHistoryHasMore(false);
    setHistoryLoading(true);
    const params = new URLSearchParams({ view: "activity", customer_id: selected.id, limit: "50", type: historyFilters.type });
    if (historyFilters.q.trim().length >= 2) params.set("q", historyFilters.q.trim());
    if (historyFilters.from) params.set("from", historyFilters.from);
    if (historyFilters.to) params.set("to", historyFilters.to);
    if (historyFilters.actor_id) params.set("actor_id", historyFilters.actor_id);
    void crmFetch(`/api/admin/crm?${params.toString()}`)
      .then((payload) => {
        if (!active) return;
        setHistoryItems(Array.isArray(payload.items) ? payload.items : []);
        setHistoryActors(Array.isArray(payload.actors) ? payload.actors : []);
        setHistoryCursor(typeof payload.next_cursor === "string" ? payload.next_cursor : null);
        setHistoryHasMore(payload.has_more === true);
      })
      .catch((error) => {
        if (active) setCrmError(error instanceof Error ? error.message : "Customer activity history could not be loaded");
      })
      .finally(() => { if (active) setHistoryLoading(false); });
    return () => { active = false; if (historyVersion.current === requestVersion) historyVersion.current += 1; };
  }, [selected?.id, tab, historyFilters, refreshSequence, historyRefreshSequence]);

  useEffect(() => {
    if (!selected?.id || tab !== "message") return;
    let active = true;
    setMessagesLoading(true);
    const params = new URLSearchParams({ view: "messages", customer_id: selected.id });
    void crmFetch(`/api/admin/crm?${params.toString()}`)
      .then((payload) => {
        if (!active) return;
        setMessages(Array.isArray(payload.messages) ? payload.messages : []);
        setProviderConfigured(payload.provider_configured === true);
      })
      .catch((error) => { if (active) setCrmError(error instanceof Error ? error.message : "Message history could not be loaded"); })
      .finally(() => { if (active) setMessagesLoading(false); });
    return () => { active = false; };
  }, [selected?.id, tab, messagesRefreshSequence]);

  const selectCustomer = (id: string) => {
    setCrmView("customers");
    setSelectedId(id);
    setTab("invoices");
    setCrmError(null);
    setCrmNotice(null);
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
      setCrmNotice("Contact details saved and added to Admin activity history.");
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
        assigned_to: taskDraft.assigned_to || null,
      });
      setTaskDraft({ title: "", details: "", due_date: getLocalDateInputValue(), priority: "NORMAL", assigned_to: "" });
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

  const loadMoreHistory = async () => {
    if (!selected || !historyCursor || historyMoreLoading) return;
    const requestVersion = historyVersion.current;
    setHistoryMoreLoading(true);
    try {
      const params = new URLSearchParams({ view: "activity", customer_id: selected.id, limit: "50", cursor: historyCursor, type: historyFilters.type });
      if (historyFilters.q.trim().length >= 2) params.set("q", historyFilters.q.trim());
      if (historyFilters.from) params.set("from", historyFilters.from);
      if (historyFilters.to) params.set("to", historyFilters.to);
      if (historyFilters.actor_id) params.set("actor_id", historyFilters.actor_id);
      const payload = await crmFetch(`/api/admin/crm?${params.toString()}`);
      if (requestVersion !== historyVersion.current) return;
      setHistoryItems((items) => [...items, ...(Array.isArray(payload.items) ? payload.items : [])]);
      setHistoryCursor(typeof payload.next_cursor === "string" ? payload.next_cursor : null);
      setHistoryHasMore(payload.has_more === true);
    } catch (error) {
      if (requestVersion === historyVersion.current) setCrmError(error instanceof Error ? error.message : "More activity could not be loaded");
    } finally {
      if (requestVersion === historyVersion.current) setHistoryMoreLoading(false);
    }
  };

  const updateWorklistStatus = async (followUpId: string, status: FollowUpStatus) => {
    setWorklistBusyId(followUpId);
    setWorklistError(null);
    try {
      await crmFetch("/api/admin/crm", "PATCH", { action: "update_followup_status", follow_up_id: followUpId, status });
      setRefreshSequence((value) => value + 1);
      setWorklistRefreshSequence((value) => value + 1);
    } catch (error) {
      setWorklistError(error instanceof Error ? error.message : "Task status could not be updated");
    } finally {
      setWorklistBusyId(null);
    }
  };

  const assignWorklistOwner = async (followUpId: string, assignedTo: string) => {
    setWorklistBusyId(followUpId);
    setWorklistError(null);
    try {
      await crmFetch("/api/admin/crm", "PATCH", { action: "assign_followup", follow_up_id: followUpId, assigned_to: assignedTo || null });
      setRefreshSequence((value) => value + 1);
      setWorklistRefreshSequence((value) => value + 1);
    } catch (error) {
      setWorklistError(error instanceof Error ? error.message : "Task owner could not be updated");
    } finally {
      setWorklistBusyId(null);
    }
  };

  const submitMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected?.email) return;
    const subject = messageDraft.subject.trim();
    const body = messageDraft.body.trim();
    if (!subject || !body) return;
    if (!window.confirm(`Send this email to ${selected.email}?\n\nSubject: ${subject}`)) return;
    setCrmBusy(true);
    setCrmError(null);
    setCrmNotice(null);
    messageAttemptId.current ||= crypto.randomUUID();
    try {
      const payload = await crmFetch("/api/admin/crm", "POST", {
        action: "send_message",
        customer_id: selected.id,
        subject,
        message_body: body,
        idempotency_key: messageAttemptId.current,
      });
      if (payload.provider_accepted) {
        setCrmNotice(payload.history_updated === false
          ? "Email accepted by the provider, but its final CRM status could not be recorded. Do not resend it."
          : "Email accepted by the provider. Delivery confirmation is not available here.");
      } else {
        setCrmNotice("Email attempt already appears in message history; no duplicate email was sent.");
      }
      setMessageDraft({ subject: "", body: "" });
      messageAttemptId.current = null;
    } catch (error) {
      setCrmError(error instanceof Error ? error.message : "The email could not be sent");
    } finally {
      setCrmBusy(false);
      setMessagesRefreshSequence((value) => value + 1);
    }
  };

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
    {openFollowUpsError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Follow-up queue could not be loaded; Follow-ups results and counts may be incomplete. <button type="button" className="pa-secondary-btn" onClick={() => setRefreshSequence((value) => value + 1)}>Retry follow-up load</button></div>}
    <div className="caribex-crm-queuebar">
      <button type="button" className={crmView === "customers" ? "is-active" : ""} onClick={() => { setCrmView("customers"); setSelectedId(""); }}>Customer search</button>
      <button type="button" className={crmView === "worklist" ? "is-active" : ""} onClick={() => { setCrmView("worklist"); setSelectedId(""); }}>Global follow-up worklist</button>
      {crmView === "customers" && <>
        <button type="button" className={queue === "ONE" ? "is-active" : ""} onClick={() => { setQueue("ONE"); setSelectedId(""); }}>One customer</button>
        <button type="button" className={queue === "UNPAID" ? "is-active" : ""} onClick={() => { setQueue("UNPAID"); setSelectedId(""); }}>Unpaid invoices <span>{paymentBalancesReady && !paymentBalancesError ? facturas.filter(invoiceIsUnpaid).length : "—"}</span></button>
        <button type="button" className={queue === "FOLLOW_UP" ? "is-active" : ""} onClick={() => { setQueue("FOLLOW_UP"); setSelectedId(""); }}>Follow-ups <span>{openFollowUpsError ? "—" : customersNeedingFollowUp}</span></button>
      </>}
    </div>

    {crmView === "worklist" ? <section className="caribex-crm-worklist-panel">
      <div className="caribex-crm-panel-heading"><div><h4>Global follow-up worklist</h4><p>Open and historical CRM tasks across customers. CRM access remains limited to Admin users.</p></div><button type="button" className="pa-secondary-btn" onClick={() => setWorklistRefreshSequence((value) => value + 1)}>Refresh</button></div>
      {worklistError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> {worklistError}</div>}
      {assigneeError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> Task owners could not be loaded. <button type="button" className="pa-secondary-btn" onClick={() => { setAssigneesLoaded(false); setAssigneeError(null); }}>Retry</button></div>}
      <div className="caribex-crm-worklist-filters">
        <label>Task search<input value={worklistFilters.q} onChange={(event) => { setWorklistPage(0); setWorklistFilters((current) => ({ ...current, q: event.target.value })); }} placeholder="Search task title" /></label>
        <label>Status<select value={worklistFilters.status} onChange={(event) => { setWorklistPage(0); setWorklistFilters((current) => ({ ...current, status: event.target.value })); }}><option value="OPEN,IN_PROGRESS">Open and in progress</option><option value="OPEN">Open</option><option value="IN_PROGRESS">In progress</option><option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option><option value="all">All statuses</option></select></label>
        <label>Priority<select value={worklistFilters.priority} onChange={(event) => { setWorklistPage(0); setWorklistFilters((current) => ({ ...current, priority: event.target.value })); }}><option value="all">All priorities</option><option value="HIGH">High</option><option value="NORMAL">Normal</option><option value="LOW">Low</option></select></label>
        <label>Task owner<select value={worklistFilters.owner_id} onChange={(event) => { setWorklistPage(0); setWorklistFilters((current) => ({ ...current, owner_id: event.target.value })); }}><option value="">All owners</option><option value="unassigned">Unassigned</option>{assignees.map((owner) => <option key={owner.id} value={owner.id}>{owner.name}</option>)}</select></label>
        <label>Due from<input type="date" value={worklistFilters.due_from} onChange={(event) => { setWorklistPage(0); setWorklistFilters((current) => ({ ...current, due_from: event.target.value })); }} /></label>
        <label>Due through<input type="date" value={worklistFilters.due_to} onChange={(event) => { setWorklistPage(0); setWorklistFilters((current) => ({ ...current, due_to: event.target.value })); }} /></label>
      </div>
      {worklistLoading && <p className="caribex-crm-loading" role="status">Loading tasks…</p>}
      <div className="caribex-crm-worklist">
        {worklistItems.map((task) => <article className="caribex-crm-task caribex-crm-worklist-task" key={task.id}>
          <div className="caribex-crm-task-top"><div><strong>{task.title}</strong><small>{task.customer_name_snapshot || "Customer unavailable"}{task.customer_account_number ? ` · Account #${task.customer_account_number}` : ""} · <span className={isFollowUpOverdue(task) ? "is-overdue" : ""}>Due {dateOnlyLabel(task.due_date)}</span> · <span className={`caribex-crm-status is-priority-${task.priority.toLowerCase()}`}>{statusLabel(task.priority)} priority</span> · Owner: {task.assigned_to_name_snapshot || "Unassigned"}</small>{task.details && <p>{task.details}</p>}</div>
            <div className="caribex-crm-worklist-controls">
              <label>Owner<select value={task.assigned_to || ""} disabled={worklistBusyId === task.id || !assigneesLoaded} onChange={(event) => void assignWorklistOwner(task.id, event.target.value)}><option value="">Unassigned</option>{assignees.map((owner) => <option key={owner.id} value={owner.id}>{owner.name}</option>)}</select></label>
              <label>Status<select value={task.status} disabled={worklistBusyId === task.id} onChange={(event) => void updateWorklistStatus(task.id, event.target.value as FollowUpStatus)}><option value="OPEN">Open</option><option value="IN_PROGRESS">In progress</option><option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option></select></label>
            </div>
          </div>
        </article>)}
        {!worklistLoading && worklistItems.length === 0 && <p className="caribex-crm-empty">No follow-up tasks match these filters.</p>}
      </div>
      <div className="caribex-crm-pagination"><button type="button" className="pa-secondary-btn" disabled={worklistPage === 0 || worklistLoading} onClick={() => setWorklistPage((page) => Math.max(0, page - 1))}>Previous</button><span>Page {worklistPage + 1}</span><button type="button" className="pa-secondary-btn" disabled={!worklistHasMore || worklistLoading} onClick={() => setWorklistPage((page) => page + 1)}>Next</button></div>
    </section> : <>
    <div className="caribex-crm-searchbar">
      <label className="caribex-crm-invoice-search"><FileText size={17} /><span>Invoice number</span><input value={invoiceSearch} onChange={(event) => { setInvoiceSearch(event.target.value); setSelectedId(""); }} placeholder="Search invoice number" /></label>
      <label className="caribex-crm-customer-search"><Search size={17} /><span>Customer search</span><input value={customerSearch} onChange={(event) => { setCustomerSearch(event.target.value); setSelectedId(""); }} placeholder="Name, account, tracking, phone, or email" /></label>
      <small>Enter at least 2 characters. Results appear only after you search.</small>
    </div>

    <div className="caribex-crm-layout">
      {!selected ? <div className={`caribex-crm-results ${hasSearchQuery ? "" : "is-idle"}`}>
        {hasSearchQuery ? <>
          <div className="caribex-crm-list-heading"><ContactRound size={16} /> Customer results ({filteredCustomers.length})</div>
          <div className="caribex-crm-results-grid">{filteredCustomers.map((customer) => <button type="button" key={customer.id} className="caribex-crm-list-item" onClick={() => selectCustomer(customer.id)}><span className="caribex-crm-avatar"><UserRound size={16} /></span><span><strong>{customer.nombre}</strong><small>#{customer.numero_cliente} · {formatPortName(customer.puerto, "Location not recorded")}</small></span></button>)}</div>
          {!invoiceDataReady && <p className="caribex-crm-loading" role="status">Searching customer and invoice records…</p>}
          {filteredCustomers.length === 0 && invoiceDataReady && !invoiceDataError && <p className="caribex-crm-empty">No customers match these search terms and filters.</p>}
        </> : <div className="caribex-crm-placeholder"><Search size={30} /><strong>Search for a customer</strong><span>Use the fields above to find a customer by name, account number, tracking, phone, email, or invoice number. The CRM will not list customers until you search.</span></div>}
      </div> : <main className="caribex-crm-main">
        <div className="caribex-crm-profile"><div className="caribex-crm-profile-icon"><UserRound size={28} /></div><div><h3>{selected.nombre} <span>#{selected.numero_cliente}</span></h3><p><MapPin size={14} /> {formatPortName(selected.puerto, "Location not recorded")}</p><p><Mail size={14} /> {selected.email || "No email"} · <Phone size={14} /> {selected.telefono || "No phone"}</p></div><div className="caribex-crm-actions"><button type="button" className="pa-secondary-btn" onClick={() => { setSelectedId(""); setTab("invoices"); }}>Change customer</button><button type="button" className="pa-secondary-btn" onClick={() => setTab("notes")}>Add note</button>{selected.email && <a className="pa-secondary-btn" href={`mailto:${selected.email}`}>Email</a>}{selected.telefono && <a className="pa-secondary-btn" href={`https://wa.me/${selected.telefono.replace(/\D/g, "")}`} target="_blank" rel="noreferrer">WhatsApp</a>}</div></div>
        <div className="caribex-crm-metrics"><div><small>Owes now</small><strong className={(totals.owed ?? 0) > 0 ? "is-alert" : ""}>{maybeMoney(totals.owed)}</strong><span>{paymentBalancesReady && !paymentBalancesError ? unpaidCount : "—"} unpaid invoice{unpaidCount === 1 ? "" : "s"}</span></div><div><small>Packages</small><strong>{selectedPackages.length}</strong><span>{waitingPickup} waiting for pickup</span></div><div><small>Invoices</small><strong>{selectedInvoices.length}</strong><span>Invoiced {money(totals.invoiced)}</span></div><div><small>Open follow-ups</small><strong>{openFollowUpsError ? "—" : openFollowUps.filter((task) => task.customer_id === selected.id).length}</strong><span>Paid {maybeMoney(totals.paid)}</span></div></div>
        <div className="caribex-crm-tabs" role="tablist" aria-label="Customer CRM sections">{tabOptions.map(([key, label, Icon]) => <button type="button" role="tab" aria-selected={tab === key} className={tab === key ? "is-active" : ""} key={key} onClick={() => setTab(key)}><Icon size={15} /> {label}{key === "invoices" && unpaidCount > 0 ? ` (${unpaidCount} unpaid)` : ""}</button>)}</div>

        {crmError && <div className="caribex-crm-feedback is-error" role="alert"><AlertCircle size={16} /> {crmError}</div>}
        {crmNotice && <div className="caribex-crm-feedback is-success" role="status"><CheckCircle2 size={16} /> {crmNotice}</div>}
        {crmLoading && <div className="caribex-crm-loading" role="status">Loading customer CRM history…</div>}

        {tab === "invoices" && <div className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Invoices for {selected.nombre}</h4><p>Select an invoice number to open the actual invoice.</p></div><span>{selectedInvoices.length} total</span></div><div className="caribex-crm-table-wrap"><table className="caribex-crm-table"><thead><tr><th>Invoice number</th><th>Container / shipment</th><th>Total</th><th>Paid</th><th>Owed</th><th>Emailed</th><th>Approval</th></tr></thead><tbody>{selectedInvoices.map((invoice) => { const balance = invoiceBalance(invoice); return <tr key={invoice.id}><td><button type="button" className="caribex-crm-link" onClick={() => onOpenInvoice?.(invoice.id)}>{invoice.invoice_number || `Shipment ${invoice.tracking}`}</button></td><td>{invoice.tracking}</td><td>{money(balance.total)}</td><td>{maybeMoney(balance.paid)}</td><td className={(balance.balance ?? 0) > 0 ? "is-alert" : ""}>{maybeMoney(balance.balance)}</td><td>{invoice.invoice_sent_at ? dateLabel(invoice.invoice_sent_at) : "No"}</td><td><span className={`caribex-crm-status ${String(invoice.approval_status || "").toUpperCase() === "APPROVED" ? "is-approved" : ""}`}>{statusLabel(invoice.approval_status)}</span></td></tr>; })}</tbody></table></div>{selectedInvoices.length === 0 && invoiceDataReady && !invoiceDataError && <p className="caribex-crm-empty">No invoices are associated with this customer.</p>}</div>}

        {tab === "packages" && <div className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Packages</h4><p>Open the existing shipment-detail view for operational actions.</p></div><span>{selectedPackages.length} total</span></div><div className="caribex-crm-table-wrap"><table className="caribex-crm-table"><thead><tr><th>Tracking</th><th>Status</th><th>Carrier</th><th>Type</th><th>Recorded</th><th>Issue</th></tr></thead><tbody>{selectedPackages.map((shipment) => <tr key={shipment.id}><td><button type="button" className="caribex-crm-link" onClick={() => onOpenShipmentDetails?.(shipment.id)}>{shipment.tracking}</button></td><td>{shipment.estado || "-"}</td><td>{shipment.carrier || "-"}</td><td>{shipment.tipo_paquete || "-"}</td><td>{dateLabel(shipment.hora_fecha)}</td><td>{shipment.problema ? <span className="caribex-crm-status is-alert">Review needed</span> : "-"}</td></tr>)}</tbody></table></div>{selectedPackages.length === 0 && <p className="caribex-crm-empty">No packages are associated with this customer.</p>}</div>}

        {tab === "payments" && <div className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Payments</h4><p>Verified payment totals from the existing ledger.</p></div><span>{maybeMoney(totals.paid)} paid</span></div><div className="caribex-crm-payment-summary"><div><small>Invoiced</small><strong>{money(totals.invoiced)}</strong></div><div><small>Paid</small><strong>{maybeMoney(totals.paid)}</strong></div><div><small>Outstanding</small><strong className={(totals.owed ?? 0) > 0 ? "is-alert" : ""}>{maybeMoney(totals.owed)}</strong></div></div><p className="caribex-crm-readonly-note">Payment recording remains in the protected Payments workflow. CRM does not change payment or invoice records.</p></div>}

        {tab === "contact" && <div className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Contact details</h4><p>Contact fields only. Account number, portal access, and billing settings are not editable here.</p></div>{!contactEditing && <button type="button" className="pa-secondary-btn" onClick={() => setContactEditing(true)}><Pencil size={14} /> Edit contact</button>}</div>{contactEditing ? <form className="caribex-crm-form" onSubmit={submitContact}><div className="caribex-crm-form-grid"><label>Customer name<input required maxLength={160} autoComplete="name" value={contactDraft.nombre} onChange={(event) => setContactDraft((current) => ({ ...current, nombre: event.target.value }))} /></label><label>Email<input type="email" maxLength={254} autoComplete="email" value={contactDraft.email} onChange={(event) => setContactDraft((current) => ({ ...current, email: event.target.value }))} /></label><label>Phone<input type="tel" maxLength={60} autoComplete="tel" value={contactDraft.telefono} onChange={(event) => setContactDraft((current) => ({ ...current, telefono: event.target.value }))} /></label><label>Location / port<input maxLength={120} value={contactDraft.puerto} onChange={(event) => setContactDraft((current) => ({ ...current, puerto: event.target.value }))} /></label></div><div className="caribex-crm-form-actions"><button type="button" className="pa-secondary-btn" onClick={() => { setContactDraft({ nombre: selected.nombre || "", email: selected.email || "", telefono: selected.telefono || "", puerto: selected.puerto || "" }); setContactEditing(false); }}>Cancel</button><button type="submit" className="pa-primary-btn" disabled={crmBusy}><Save size={15} /> {crmBusy ? "Saving…" : "Save contact"}</button></div></form> : <dl className="caribex-crm-contact-grid"><div><dt>Customer</dt><dd>{selected.nombre}</dd></div><div><dt>Account number</dt><dd>#{selected.numero_cliente}</dd></div><div><dt>Email</dt><dd>{selected.email || "Not provided"}</dd></div><div><dt>Phone</dt><dd>{selected.telefono || "Not provided"}</dd></div><div><dt>Location</dt><dd>{formatPortName(selected.puerto, "Not recorded")}</dd></div><div><dt>Account type</dt><dd>{selected.tipo_cuenta || "Personal"}</dd></div><div><dt>Portal access</dt><dd>{selected.auth_user_id ? "Provisioned" : "Not provisioned"}</dd></div><div><dt>Customer since</dt><dd>{dateLabel(selected.creado_en)}</dd></div></dl>}</div>}

        {tab === "notes" && <div className="caribex-crm-workspace">
          <section className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Customer notes</h4><p>Private Admin CRM history, separate from shipment and invoice notes. Saved notes cannot be edited or deleted.</p></div><span>{records.notes.length} notes</span></div><form className="caribex-crm-form" onSubmit={submitNote}><label>New note<textarea required maxLength={5000} rows={3} value={noteDraft} onChange={(event) => setNoteDraft(event.target.value)} placeholder="Record a customer preference, conversation, or context for the next contact…" /></label><div className="caribex-crm-form-actions"><small>{noteDraft.trim().length}/5,000 characters</small><button type="submit" className="pa-primary-btn" disabled={crmBusy || !noteDraft.trim()}><Plus size={15} /> {crmBusy ? "Saving…" : "Add note"}</button></div></form><div className="caribex-crm-record-list">{records.notes.map((note) => <article className="caribex-crm-note" key={note.id}><p>{note.body}</p><small>{note.created_by_name} · {dateLabel(note.created_at)}{note.created_by_email ? ` · ${note.created_by_email}` : ""}</small></article>)}{!crmLoading && records.notes.length === 0 && <p className="caribex-crm-empty">No CRM notes yet.</p>}</div></section>

          <section className="caribex-crm-panel"><div className="caribex-crm-panel-heading"><div><h4>Follow-up tasks</h4><p>Create a dated action and update its status; every change is retained in the task history.</p></div><span>{records.followups.filter((task) => task.status === "OPEN" || task.status === "IN_PROGRESS").length} open</span></div><form className="caribex-crm-form" onSubmit={submitFollowUp}><label>Task title<input required minLength={2} maxLength={160} value={taskDraft.title} onChange={(event) => setTaskDraft((current) => ({ ...current, title: event.target.value }))} placeholder="Call to confirm delivery window" /></label><label>Details<textarea maxLength={5000} rows={2} value={taskDraft.details} onChange={(event) => setTaskDraft((current) => ({ ...current, details: event.target.value }))} placeholder="Optional context or next action" /></label><div className="caribex-crm-form-grid"><label>Due date<input type="date" value={taskDraft.due_date} onChange={(event) => setTaskDraft((current) => ({ ...current, due_date: event.target.value }))} /></label><label>Priority<select value={taskDraft.priority} onChange={(event) => setTaskDraft((current) => ({ ...current, priority: event.target.value as FollowUpPriority }))}><option value="LOW">Low</option><option value="NORMAL">Normal</option><option value="HIGH">High</option></select></label><label>Task owner<select value={taskDraft.assigned_to} disabled={!assigneesLoaded} onChange={(event) => setTaskDraft((current) => ({ ...current, assigned_to: event.target.value }))}><option value="">Unassigned</option>{assignees.map((owner) => <option key={owner.id} value={owner.id}>{owner.name}</option>)}</select></label></div>{assigneeError && <p className="caribex-crm-feedback is-error" role="alert">Task owners could not be loaded. Assign an owner later from the global worklist.</p>}<div className="caribex-crm-form-actions"><span /><button type="submit" className="pa-primary-btn" disabled={crmBusy || taskDraft.title.trim().length < 2}><Plus size={15} /> {crmBusy ? "Saving…" : "Create follow-up"}</button></div></form><div className="caribex-crm-record-list">{records.followups.map((task) => <article className="caribex-crm-task" key={task.id}><div className="caribex-crm-task-top"><div><strong>{task.title}</strong><small><Clock3 size={12} /> <span className={isFollowUpOverdue(task) ? "is-overdue" : ""}>Due {dateOnlyLabel(task.due_date)}</span> · <span className={`caribex-crm-status is-priority-${task.priority.toLowerCase()}`}>{statusLabel(task.priority)} priority</span> · Owner: {task.assigned_to_name_snapshot || "Unassigned"} · Created by {task.created_by_name}</small></div><label className="caribex-crm-task-status">Status<select value={task.status} disabled={crmBusy} onChange={(event) => void changeFollowUpStatus(task.id, event.target.value as FollowUpStatus)}><option value="OPEN">Open</option><option value="IN_PROGRESS">In progress</option><option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option></select></label></div>{task.details && <p>{task.details}</p>}</article>)}{!crmLoading && records.followups.length === 0 && <p className="caribex-crm-empty">No follow-up tasks yet.</p>}</div></section>

          <section className="caribex-crm-panel caribex-crm-history-panel">
            <div className="caribex-crm-panel-heading"><div><h4>Customer activity history</h4><p>Search, filter, and page through contact edits, notes, and follow-up events. Date filters use the local calendar day.</p></div><span>{historyItems.length} loaded</span></div>
            <div className="caribex-crm-history-filters">
              <label>Search activity<input value={historyFilters.q} onChange={(event) => setHistoryFilters((current) => ({ ...current, q: event.target.value }))} placeholder="Search text or actor" /></label>
              <label>Activity type<select value={historyFilters.type} onChange={(event) => setHistoryFilters((current) => ({ ...current, type: event.target.value }))}><option value="all">All activity</option><option value="note">Notes</option><option value="followup">Follow-ups</option><option value="contact">Contact edits</option></select></label>
              <label>From<input type="date" value={historyFilters.from} onChange={(event) => setHistoryFilters((current) => ({ ...current, from: event.target.value }))} /></label>
              <label>Through<input type="date" value={historyFilters.to} onChange={(event) => setHistoryFilters((current) => ({ ...current, to: event.target.value }))} /></label>
              <label>Actor<select value={historyFilters.actor_id} onChange={(event) => setHistoryFilters((current) => ({ ...current, actor_id: event.target.value }))}><option value="">All actors</option>{historyActors.map((actor) => <option key={actor.id} value={actor.id}>{actor.name || actor.email || "Admin or staff"}{actor.email && actor.name ? ` · ${actor.email}` : ""}</option>)}</select></label>
            </div>
            {historyLoading && <p className="caribex-crm-loading" role="status">Loading customer activity…</p>}
            <div className="caribex-crm-timeline">{historyItems.map((item) => <article className="caribex-crm-timeline-item" key={`${item.kind}-${item.id}`}><span className={`caribex-crm-timeline-marker is-${item.kind}`} /> <div><strong>{item.title}</strong><p>{item.text}</p><small>{item.actor_name || item.actor_email || "Admin"} · {dateLabel(item.created_at)}{item.actor_email && item.actor_name ? ` · ${item.actor_email}` : ""}</small></div></article>)}{!historyLoading && historyItems.length === 0 && <p className="caribex-crm-empty">No activity matches these filters.</p>}</div>
            {historyHasMore && <div className="caribex-crm-pagination"><button type="button" className="pa-secondary-btn" disabled={historyMoreLoading || historyLoading} onClick={() => void loadMoreHistory()}>{historyMoreLoading ? "Loading…" : "Load more activity"}</button></div>}
          </section>
        </div>}

        {tab === "message" && <div className="caribex-crm-panel">
          <div className="caribex-crm-panel-heading"><div><h4>Send a message</h4><p>One-to-one email via Resend. Messages go only to the customer’s saved email address.</p></div><span>{selected.email || "No saved email"}</span></div>
          {providerConfigured === false && <div className="caribex-crm-feedback is-error" role="status"><AlertCircle size={16} /> Email provider credentials are not configured on this server. The compose form is available, but sending will remain disabled until RESEND_API_KEY is set.</div>}
          {!selected.email ? <div className="caribex-crm-feedback is-error" role="status"><AlertCircle size={16} /> Add a valid customer email in Contact details before sending.</div> : <form className="caribex-crm-form" onSubmit={submitMessage}>
            <label>To<input value={selected.email} readOnly aria-readonly="true" /></label>
            <label>Subject<input required maxLength={160} value={messageDraft.subject} onChange={(event) => setMessageDraft((current) => ({ ...current, subject: event.target.value }))} /></label>
            <label>Message<textarea required maxLength={10000} rows={7} value={messageDraft.body} onChange={(event) => setMessageDraft((current) => ({ ...current, body: event.target.value }))} /></label>
            <div className="caribex-crm-form-actions"><small>{messageDraft.body.length}/10,000 characters · Sending asks for confirmation.</small><button type="submit" className="pa-primary-btn" disabled={crmBusy || providerConfigured !== true || !messageDraft.subject.trim() || !messageDraft.body.trim()}><Mail size={15} /> {crmBusy ? "Sending…" : providerConfigured === false ? "Email setup needed" : "Send email"}</button></div>
          </form>}
          <div className="caribex-crm-message-history"><div className="caribex-crm-panel-heading"><div><h4>Message history</h4><p>“Accepted” means the provider accepted the request; it does not confirm delivery.</p></div><button type="button" className="pa-secondary-btn" onClick={() => setMessagesRefreshSequence((value) => value + 1)}>Refresh</button></div>
            {messagesLoading && <p className="caribex-crm-loading" role="status">Loading message history…</p>}
            {messages.map((message) => <article className="caribex-crm-message" key={message.id}><div><strong>{message.subject}</strong><span className={`caribex-crm-status is-message-${message.status.toLowerCase()}`}>{message.status === "ACCEPTED" ? "Accepted by provider" : statusLabel(message.status)}</span></div><p>{message.body}</p><small>To {message.recipient_email} · {message.sent_by_name} · {dateLabel(message.created_at)}{message.provider_error ? ` · ${message.provider_error}` : ""}</small></article>)}
            {!messagesLoading && messages.length === 0 && <p className="caribex-crm-empty">No messages have been recorded for this customer.</p>}
          </div>
        </div>}
      </main>}
    </div>
    </>}
  </section>;
}
