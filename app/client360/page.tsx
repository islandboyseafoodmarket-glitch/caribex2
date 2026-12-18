"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Client360Admin from "../login/Client360Admin";
import { supabase } from "../../lib/supabaseClient";
import { applyShipmentVisibility, visibleShipments } from "../../lib/shipment-visibility";

const SHIPMENT_PAGE_SIZE = 500;
const SHIPMENT_FIELDS = "id, tracking, estado, nombre_paqueteria, tipo_paquete, contenido, notas, notas_imagenes, numero_cliente_id, registro, hora_fecha, fecha_entregado, cubic_feet, prepaid_review_required, prepaid_review_status, billing_subtotal, billing_tax, billing_total, approval_status, invoice_status, numero_cliente:numero_cliente_id(numero_cliente, nombre)";

async function loadVisibleShipments() {
  const rows: any[] = [];
  for (let offset = 0; ; offset += SHIPMENT_PAGE_SIZE) {
    const { data, error } = await applyShipmentVisibility(
      supabase.from("paquetes_registro").select(SHIPMENT_FIELDS),
    ).order("registro", { ascending: false }).order("id", { ascending: false })
      .range(offset, offset + SHIPMENT_PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...visibleShipments<any>(data));
    if (!data || data.length < SHIPMENT_PAGE_SIZE) return rows;
  }
}

export default function Client360Page() {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [data, setData] = useState<any>({ clientes: [], pedidos: [], facturas: [] });
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data: session } = await supabase.auth.getSession();
        if (!session.session) { window.location.href = "/login"; return; }
        const userId = session.session.user.id;
        const [{ data: admin }, { data: staff }] = await Promise.all([
          supabase.from("administradores").select("id").eq("id", userId).maybeSingle(),
          supabase.from("personal").select("id").eq("id", userId).maybeSingle(),
        ]);
        if (!admin && !staff) { if (!cancelled) setAllowed(false); return; }
        const [clientResult, packages, loginResult] = await Promise.all([
          supabase.from("numero_cliente").select("id, nombre, numero_cliente, email, telefono, puerto, tipo_cuenta, prepaid_allowance_cubic_feet, prepaid_used_cubic_feet, creado_en, auth_user_id").order("creado_en", { ascending: false }),
          loadVisibleShipments(),
          supabase.from("customer_portal_login_events").select("email, success, created_at").eq("success", true).order("created_at", { ascending: false }).limit(1000),
        ]);
        if (clientResult.error) throw clientResult.error;
        const packageIds = packages.map((shipment) => shipment.id);
        const [linkResult, checkinResult] = packageIds.length ? await Promise.all([
          supabase.from("contenedor_paquetes").select("paquete_id, contenedor_id").in("paquete_id", packageIds).limit(5000),
          supabase.from("paquetes_checkin").select("paquete_id, problema, problema_notas, creado_en").in("paquete_id", packageIds).order("creado_en", { ascending: false }).limit(5000),
        ]) : [{ data: [], error: null }, { data: [], error: null }];
        if (linkResult.error) throw linkResult.error;
        if (checkinResult.error) throw checkinResult.error;
        const containerIds = Array.from(new Set((linkResult.data || []).map((link) => link.contenedor_id).filter(Boolean)));
        const containerResult = containerIds.length
          ? await supabase.from("contenedores").select("id, codigo").in("id", containerIds).limit(5000)
          : { data: [], error: null };
        if (containerResult.error) throw containerResult.error;
        const containerById = new Map((containerResult.data || []).map((container: any) => [container.id, container.codigo || container.id]));
        const containersByPackage = new Map<string, string[]>();
        (linkResult.data || []).forEach((link: any) => {
          const code = containerById.get(link.contenedor_id);
          if (!code) return;
          const current = containersByPackage.get(link.paquete_id) || [];
          if (!current.includes(code)) current.push(code);
          containersByPackage.set(link.paquete_id, current);
        });
        const checkinByPackage = new Map<string, any>();
        (checkinResult.data || []).forEach((checkin: any) => {
          if (!checkinByPackage.has(checkin.paquete_id)) checkinByPackage.set(checkin.paquete_id, checkin);
        });
        const latestPortalLogins = Object.fromEntries((loginResult.data || []).reduce((entries: Array<[string, string]>, event: any) => {
          const email = String(event.email || "").trim().toLowerCase();
          if (email && !entries.some(([key]) => key === email)) entries.push([email, event.created_at]);
          return entries;
        }, []));
        const pedidos = packages.map((shipment: any) => {
          const customer = Array.isArray(shipment.numero_cliente) ? shipment.numero_cliente[0] : shipment.numero_cliente;
          const checkin = checkinByPackage.get(shipment.id);
          return { ...shipment, clienteNumero: customer?.numero_cliente ?? null, clienteNombre: customer?.nombre ?? null, carrier: shipment.nombre_paqueteria, containerCode: containersByPackage.get(shipment.id)?.join(", ") || null, problema: checkin?.problema ?? null, problema_notas: checkin?.problema_notas ?? null };
        });
        const facturas = pedidos.filter((shipment: any) => shipment.billing_total != null).map((shipment: any) => ({ ...shipment, subtotal: shipment.billing_subtotal, tax: shipment.billing_tax, total: shipment.billing_total }));
        if (!cancelled) {
          setData({ clientes: clientResult.data || [], pedidos, facturas, latestPortalLogins });
          setAllowed(true);
        }
      } catch (failure) {
        if (!cancelled) {
          setError(failure instanceof Error ? failure.message : (failure as { message?: string })?.message || "Client 360 data could not be loaded.");
          setAllowed(false);
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);
  if (allowed === null) return <main className="portal-page portal-centered">Loading Client 360…</main>;
  if (!allowed) return <main className="portal-page portal-centered"><h1>Client 360 unavailable</h1><p>{error || "Admin or staff access is required."}</p><Link href="/login" className="portal-button">Back to login</Link></main>;
  return <main className="portal-page" style={{ padding: "2rem" }}><div style={{ maxWidth: 1200, margin: "0 auto" }}><Link href="/gestion-almacen" className="pa-secondary-btn">← Back to warehouse</Link><Client360Admin clientes={data.clientes} pedidos={data.pedidos} facturas={data.facturas} latestPortalLogins={data.latestPortalLogins} /></div></main>;
}
