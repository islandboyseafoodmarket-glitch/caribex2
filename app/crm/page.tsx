"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import CrmAdmin from "../login/CrmAdmin";
import type { PaymentBalance } from "../login/PaymentsAdmin";
import CrmAccessGuard from "./CrmAccessGuard";
import { supabase } from "../../lib/supabaseClient";
import { CRM_TAB_VERSION } from "../../lib/crm-version";
import { isInvoiceOnlyShipment } from "../../lib/shipment-eligibility";
import { applyShipmentVisibility, visibleShipments } from "../../lib/shipment-visibility";
import { resolveOperationsWorkspaceRoute } from "../../lib/workspace-routing";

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
  carrier: string | null;
  tipo_paquete: string | null;
  contenido: string | null;
  numero_cliente_id: string | null;
  hora_fecha: string | null;
  registro?: string | null;
  fecha_transito?: string | null;
  fecha_descargado?: string | null;
  hora_descargado?: string | null;
  fecha_entregado?: string | null;
  hora_entregado?: string | null;
  checkin_created_at?: string | null;
  largo?: number | null;
  ancho?: number | null;
  alto?: number | null;
  invoice_number?: string | null;
  notas?: string | null;
  containerLabels?: string[];
  problema: boolean;
  problema_notas: string | null;
};

type Invoice = {
  id: string;
  tracking: string;
  invoice_number: string | null;
  numero_cliente_id: string | null;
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
  invoice_sent_at: string | null;
  payment_method?: string | null;
  payment_reference?: string | null;
  payment_notes?: string | null;
  payment_date?: string | null;
  customer_invoice_note?: string | null;
};

const INVOICE_CHECKIN_BATCH_SIZE = 200;
const INVOICE_CHECKIN_PAGE_SIZE = 500;

async function loadLatestInvoiceParents(invoiceIds: string[]): Promise<Map<string, string | null>> {
  const parentByPackage = new Map<string, string | null>();
  for (let offset = 0; offset < invoiceIds.length; offset += INVOICE_CHECKIN_BATCH_SIZE) {
    const batch = invoiceIds.slice(offset, offset + INVOICE_CHECKIN_BATCH_SIZE);
    for (let pageOffset = 0; ; pageOffset += INVOICE_CHECKIN_PAGE_SIZE) {
      const { data, error } = await supabase
        .from("paquetes_checkin")
        .select("paquete_id, parent_box_id, creado_en, id")
        .in("paquete_id", batch)
        .order("creado_en", { ascending: false })
        .order("id", { ascending: false })
        .range(pageOffset, pageOffset + INVOICE_CHECKIN_PAGE_SIZE - 1);
      if (error) throw error;
      for (const row of data || []) {
        const packageId = String(row.paquete_id || "");
        if (!packageId || parentByPackage.has(packageId)) continue;
        parentByPackage.set(packageId, row.parent_box_id == null ? null : String(row.parent_box_id));
      }
      if (!data || data.length < INVOICE_CHECKIN_PAGE_SIZE) break;
    }
  }
  return parentByPackage;
}

function CrmWorkspace() {
  const router = useRouter();
  const [clientes, setClientes] = useState<Customer[]>([]);
  const [clientesReady, setClientesReady] = useState(false);
  const [clientesError, setClientesError] = useState<string | null>(null);
  const [pedidos, setPedidos] = useState<Shipment[]>([]);
  const [pedidosReady, setPedidosReady] = useState(false);
  const [pedidosError, setPedidosError] = useState<string | null>(null);
  const [facturas, setFacturas] = useState<Invoice[]>([]);
  const [invoiceDataReady, setInvoiceDataReady] = useState(false);
  const [invoiceDataError, setInvoiceDataError] = useState<string | null>(null);
  const [paymentBalances, setPaymentBalances] = useState<Record<string, PaymentBalance>>({});
  const [paymentBalancesReady, setPaymentBalancesReady] = useState(false);
  const [paymentBalancesError, setPaymentBalancesError] = useState<string | null>(null);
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

  const loadCustomers = useCallback(async () => {
    setClientesReady(false);
    setClientesError(null);
    try {
      const initial = await supabase
        .from("numero_cliente")
        .select("id, nombre, numero_cliente, email, telefono, puerto, tipo_cuenta, creado_en, auth_user_id")
        .order("creado_en", { ascending: false });
      let rows = initial.data as unknown[] | null;
      let error = initial.error;
      if (error && /auth_user_id|column .* does not exist|schema cache/i.test(error.message || "")) {
        const fallback = await supabase
          .from("numero_cliente")
          .select("id, nombre, numero_cliente, email, telefono, puerto, tipo_cuenta, creado_en")
          .order("creado_en", { ascending: false });
        rows = fallback.data as unknown[] | null;
        error = fallback.error;
      }
      if (error) throw error;
      setClientes((rows || []) as Customer[]);
    } catch (error) {
      setClientesError(error instanceof Error ? error.message : "Customer data could not be loaded.");
    } finally {
      setClientesReady(true);
    }
  }, []);

  const loadShipments = useCallback(async () => {
    setPedidosReady(false);
    setPedidosError(null);
    try {
      const { data, error } = await applyShipmentVisibility(
        supabase
          .from("paquetes_registro")
          .select("id, tracking, nombre_paqueteria, tipo_paquete, contenido, notas, estado, issue_status, numero_cliente_id, hora_fecha, registro, fecha_transito, fecha_descargado, hora_descargado, fecha_entregado, hora_entregado, invoice_number, numero_cliente:numero_cliente_id (id, numero_cliente, nombre)"),
      ).order("creado_en", { ascending: false });
      if (error) throw error;
      const rows = visibleShipments<any>(data).filter((row: any) => !isInvoiceOnlyShipment(row));
      const packageIds = rows.map((row) => String(row.id)).filter(Boolean);
      const checkinResult = packageIds.length
        ? await supabase.from("paquetes_checkin").select("paquete_id, problema, problema_notas, creado_en, largo, ancho, alto").in("paquete_id", packageIds).order("creado_en", { ascending: false }).limit(10000)
        : { data: [], error: null };
      if (checkinResult.error) throw checkinResult.error;
      const checkinByPackage = new Map<string, { problema?: boolean | null; problema_notas?: string | null; creado_en?: string | null; largo?: number | null; ancho?: number | null; alto?: number | null }>();
      (checkinResult.data || []).forEach((row: any) => {
        const id = String(row.paquete_id);
        if (!checkinByPackage.has(id)) checkinByPackage.set(id, row);
      });
      const containerLinkResult = packageIds.length
        ? await supabase.from("contenedor_paquetes").select("paquete_id, contenedor_id").in("paquete_id", packageIds).limit(10000)
        : { data: [], error: null };
      if (containerLinkResult.error) throw containerLinkResult.error;
      const containerIds = Array.from(new Set((containerLinkResult.data || []).map((row: any) => String(row.contenedor_id)).filter(Boolean)));
      const containerResult = containerIds.length
        ? await supabase.from("contenedores").select("id, codigo").in("id", containerIds).limit(10000)
        : { data: [], error: null };
      if (containerResult.error) throw containerResult.error;
      const containerById = new Map((containerResult.data || []).map((row: any) => [String(row.id), String(row.codigo || row.id)]));
      const containersByPackage = new Map<string, string[]>();
      (containerLinkResult.data || []).forEach((row: any) => {
        const packageId = String(row.paquete_id);
        const label = containerById.get(String(row.contenedor_id));
        if (label) containersByPackage.set(packageId, [...(containersByPackage.get(packageId) || []), label]);
      });
      setPedidos(rows.map((row) => ({
        id: String(row.id),
        tracking: String(row.tracking || "-"),
        clienteNumero: row.numero_cliente?.numero_cliente ?? null,
        clienteNombre: row.numero_cliente?.nombre ?? null,
        estado: row.estado ?? null,
        carrier: row.nombre_paqueteria ?? null,
        tipo_paquete: row.tipo_paquete ?? null,
        contenido: row.contenido ?? null,
        notas: row.notas ?? null,
        numero_cliente_id: row.numero_cliente_id ?? row.numero_cliente?.id ?? null,
        hora_fecha: row.hora_fecha ?? null,
        registro: row.registro ?? null,
        fecha_transito: row.fecha_transito ?? null,
        fecha_descargado: row.fecha_descargado ?? null,
        hora_descargado: row.hora_descargado ?? null,
        fecha_entregado: row.fecha_entregado ?? null,
        hora_entregado: row.hora_entregado ?? null,
        checkin_created_at: checkinByPackage.get(String(row.id))?.creado_en ?? null,
        largo: checkinByPackage.get(String(row.id))?.largo ?? null,
        ancho: checkinByPackage.get(String(row.id))?.ancho ?? null,
        alto: checkinByPackage.get(String(row.id))?.alto ?? null,
        invoice_number: row.invoice_number ?? null,
        containerLabels: containersByPackage.get(String(row.id)) || [],
        problema: Boolean(checkinByPackage.get(String(row.id))?.problema),
        problema_notas: checkinByPackage.get(String(row.id))?.problema_notas ?? null,
      })));
    } catch (error) {
      setPedidosError(error instanceof Error ? error.message : "Shipment data could not be loaded.");
    } finally {
      setPedidosReady(true);
    }
  }, []);

  const loadPaymentBalances = useCallback(async (invoiceIds: string[]) => {
    setPaymentBalancesReady(false);
    setPaymentBalancesError(null);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (sessionError || !token) throw new Error("Your session has expired. Sign in again and retry.");
      if (invoiceIds.length === 0) {
        setPaymentBalances({});
        return;
      }
      const summaries: Record<string, PaymentBalance> = {};
      for (let index = 0; index < invoiceIds.length; index += 200) {
        const batch = invoiceIds.slice(index, index + 200);
        const response = await fetch(`/api/admin/payments?invoice_ids=${encodeURIComponent(batch.join(","))}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Payment balances could not be verified.");
        Object.assign(summaries, payload.summaries || {});
      }
      setPaymentBalances(summaries);
    } catch (error) {
      setPaymentBalancesError(error instanceof Error ? error.message : "Payment balances could not be verified.");
    } finally {
      setPaymentBalancesReady(true);
    }
  }, []);

  const loadInvoices = useCallback(async () => {
    setInvoiceDataReady(false);
    setInvoiceDataError(null);
    try {
      const { data, error } = await supabase
        .from("paquetes_registro")
        .select("id, tracking, estado, invoice_number, nombre_paqueteria, tipo_paquete, contenido, billing_subtotal, billing_tax, billing_total, approval_status, invoice_status, invoice_sent_at, payment_method, payment_reference, payment_notes, payment_date, customer_invoice_note, creado_en, numero_cliente_id, numero_cliente:numero_cliente_id (id, numero_cliente, nombre, email)")
        .or("estado.ilike.%descargado%,estado.ilike.%entregado%")
        .not("billing_total", "is", null)
        .order("creado_en", { ascending: false });
      if (error) throw error;
      const invoiceRows = visibleShipments<any>(data);
      const invoiceIds = invoiceRows.map((row: any) => String(row.id)).filter(Boolean);
      const parentByPackage = await loadLatestInvoiceParents(invoiceIds);
      const mapped: Invoice[] = invoiceRows.filter((row: any) => !parentByPackage.get(String(row.id))).map((row: any) => ({
        id: String(row.id),
        tracking: String(row.tracking || "-"),
        invoice_number: row.invoice_number ?? null,
        numero_cliente_id: row.numero_cliente?.id ?? row.numero_cliente_id ?? null,
        clienteNumero: row.numero_cliente?.numero_cliente ?? null,
        clienteNombre: row.numero_cliente?.nombre ?? null,
        clienteEmail: row.numero_cliente?.email ?? null,
        carrier: row.nombre_paqueteria ?? null,
        tipo_paquete: row.tipo_paquete ?? null,
        contenido: row.contenido ?? null,
        subtotal: row.billing_subtotal == null || !Number.isFinite(Number(row.billing_subtotal)) ? null : Number(row.billing_subtotal),
        tax: row.billing_tax == null || !Number.isFinite(Number(row.billing_tax)) ? null : Number(row.billing_tax),
        total: row.billing_total == null || !Number.isFinite(Number(row.billing_total)) ? null : Number(row.billing_total),
        invoice_status: row.invoice_status ?? null,
        approval_status: row.approval_status ?? null,
        creado_en: row.creado_en ?? null,
        invoice_sent_at: row.invoice_sent_at ?? null,
        payment_method: row.payment_method ?? null,
        payment_reference: row.payment_reference ?? null,
        payment_notes: row.payment_notes ?? null,
        payment_date: row.payment_date ?? null,
        customer_invoice_note: row.customer_invoice_note ?? null,
      }));
      setFacturas(mapped);
      await loadPaymentBalances(mapped.map((invoice) => invoice.id));
    } catch (error) {
      setFacturas([]);
      setInvoiceDataError(error instanceof Error ? error.message : "Invoice data could not be loaded.");
      await loadPaymentBalances([]);
    } finally {
      setInvoiceDataReady(true);
    }
  }, [loadPaymentBalances]);

  useEffect(() => {
    void Promise.all([loadCustomers(), loadShipments(), loadInvoices()]);
  }, [loadCustomers, loadShipments, loadInvoices]);

  const retryPaymentBalances = () => void loadPaymentBalances(facturas.map((invoice) => invoice.id));
  const returnToPreviousWorkspace = async () => {
    router.replace(await resolveOperationsWorkspaceRoute());
  };

  return (
    <main style={{ minHeight: "100vh", padding: "1.25rem", background: "#f1f5f9" }}>
      <div style={{ maxWidth: 1500, margin: "0 auto" }}>
        <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap", marginBottom: "1rem" }}>
          <div>
            <h1 style={{ margin: 0, color: "#123554", fontSize: "1.6rem" }}>Customer CRM</h1>
            <p style={{ margin: ".3rem 0 0", color: "#64748b" }}>Search customers, review history, manage follow-ups, and update contact details.</p>
          </div>
          <div style={{ display: "flex", gap: ".5rem", flexWrap: "wrap" }}>
            <span style={{ display: "inline-flex", alignItems: "center", border: "1px solid #bfdbfe", borderRadius: "999px", background: "#eff6ff", color: "#1d4ed8", padding: ".3rem .65rem", fontSize: ".74rem", fontWeight: 800 }}>CRM v{CRM_TAB_VERSION}</span>
            <button type="button" className="pa-secondary-btn" onClick={returnToPreviousWorkspace}>Back to Admin</button>
            <a className="pa-primary-btn" href="/crm/follow-ups" style={{ display: "inline-flex", alignItems: "center", textDecoration: "none" }}>Global follow-up worklist</a>
          </div>
        </header>
        <CrmAdmin
          clientes={clientes}
          pedidos={pedidos}
          facturas={facturas}
          clientesReady={clientesReady}
          clientesError={clientesError}
          onRetryClientes={() => void loadCustomers()}
          pedidosReady={pedidosReady}
          pedidosError={pedidosError}
          onRetryPedidos={() => void loadShipments()}
          paymentBalances={paymentBalances}
          paymentBalancesReady={paymentBalancesReady}
          paymentBalancesError={paymentBalancesError}
          invoiceDataReady={invoiceDataReady}
          invoiceDataError={invoiceDataError}
          onRetryPayments={retryPaymentBalances}
          onRetryInvoices={() => void loadInvoices()}
          isAdmin={isAdmin}
          onCustomerUpdated={(customerId, contact) => setClientes((current) => current.map((customer) => customer.id === customerId ? { ...customer, ...contact } : customer))}
        />
      </div>
    </main>
  );
}

export default function CrmPage() {
  return <CrmAccessGuard><CrmWorkspace /></CrmAccessGuard>;
}
