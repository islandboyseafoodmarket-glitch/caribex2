"use client";

import { useEffect, useMemo, useState } from "react";
import { Download, Minus, Plus } from "lucide-react";
import { supabase } from "../../lib/supabaseClient";
import { isReferralSource, REFERRAL_SOURCE_LABELS } from "../../lib/referral-source";
import { adminPackageTypeLabel, adminShipmentStatusLabel } from "../../lib/admin-ui-labels";

type ReportRow = {
  id: string;
  nombre: string;
  account: number | null;
  tracking: string;
  estado: string | null;
  item: string;
  creado_en: string | null;
  numero_cliente_id: string | null;
  container_id: string | null;
  parent_box_id: string | null;
};

type ReferralReportRow = {
  id: string;
  nombre: string;
  account: number | null;
  email: string | null;
  telefono: string | null;
  source: string | null;
  details: string | null;
  created_at: string | null;
};

type ReportFilter = "container" | "received" | "checkin" | "pickup" | "customer" | "referral";

const monthLabel = (value: string) => {
  const [year, month] = value.split("-").map(Number);
  return new Date(year, (month || 1) - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
};

const normalize = (value: string | null | undefined) => (value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const isArchived = (status: string) => status.includes("archiv");
const isReceived = (status: string) => status === "recibido" || status === "received";
const isRegistered = (status: string) => status === "registrado" || status === "registered" || status === "check in" || status === "checkin";
const isUnloaded = (status: string) => status.includes("descargado") || status.includes("unloaded");
const isPickedUp = (status: string) => status.includes("entregado") || status.includes("recogido") || status.includes("picked");
const reportStatusLabel = (value: unknown) => adminShipmentStatusLabel(value, "—");

const auditActionLabel = (action: unknown) => {
  const value = String(action || "Activity");
  const labels: Record<string, string> = {
    workflow_status_change: "Workflow Status Change",
    bulk_workflow_status_change: "Bulk Workflow Status Change",
    receiving_package_created: "Receiving Package Created",
    receiving_package_updated: "Receiving Package Updated",
    package_problem_noted: "Package Problem Noted",
    package_internal_note_added: "Package Note Added",
    package_issue_photo_uploaded: "Package Issue Photo Uploaded",
    send_invoice: "Invoice Sent",
    manual_invoice_created: "Manual Invoice Created",
  };
  return labels[value] || value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
};

const auditChanges = (log: any) => {
  const details = log?.details || {};
  const current = details.new && typeof details.new === "object" ? details.new : {};
  const previous = details.old && typeof details.old === "object" ? details.old : {};
  const fromStatus = details.from_status ?? previous.estado;
  const toStatus = details.to_status ?? current.estado;
  const lines: string[] = [];
  if (fromStatus !== undefined && toStatus !== undefined && String(fromStatus) !== String(toStatus)) {
    lines.push(`Stage: ${reportStatusLabel(fromStatus || "Empty")} → ${reportStatusLabel(toStatus || "Empty")}`);
  }
  if (details.report_message) lines.push(`Report: ${String(details.report_message)}`);
  if (details.signature_id) lines.push(`Pickup Signature: Saved for ${Number(details.shipment_count || 1)} scanned shipment${Number(details.shipment_count || 1) === 1 ? "" : "s"}`);
  const fields: Record<string, string> = {
    tracking: "Tracking",
    tipo_paquete: "Package Type",
    nombre_paqueteria: "Carrier",
    contenido: "Contents",
    notas: "Notes",
    registro: "Received By",
    numero_cliente_id: "Customer",
    contenedor_id: "Container",
    billing_subtotal: "Subtotal",
    billing_tax: "Handling fee",
    billing_total: "Total",
    approval_status: "Invoice Approval",
    invoice_status: "Invoice Status",
    payment_method: "Payment Method",
    payment_date: "Payment Date",
    payment_reference: "Payment Reference",
    problema: "Problem Flag",
    problema_notas: "Problem Note",
    cargos_adicionales: "Charges",
  };
  for (const [field, label] of Object.entries(fields)) {
    if (JSON.stringify(current[field] ?? null) !== JSON.stringify(previous[field] ?? null) && (current[field] !== undefined || previous[field] !== undefined)) {
      lines.push(`${label}: ${String(previous[field] ?? "Empty")} → ${String(current[field] ?? "Empty")}`);
    }
  }
  if (details.invoice_reason) lines.push(`Invoice: ${String(details.invoice_reason)}`);
  if (details.container_code) lines.push(`Container: ${String(details.container_code)}`);
  if (details.changed_fields?.length) lines.push(`Updated fields: ${details.changed_fields.join(", ")}`);
  return lines;
};

const isMeaningfulShipmentActivity = (log: any) => {
  const action = String(log?.action || "").toLowerCase();
  const changes = auditChanges(log);
  const operation = String(log?.details?.operation || "").toUpperCase();
  if (String(log?.details?.source || "").toLowerCase() === "database_trigger" && (operation === "INSERT" || action === "insert")) return false;
  if (action === "receiving_package_created") return false;
  if (log?.details?.source === "database_trigger" && changes.length === 0) return false;
  if (changes.length > 0) return true;
  return action.includes("workflow") || action.includes("status") || action.includes("problem") || action.includes("issue") || action.includes("note");
};

const auditActorLabel = (log: any) => {
  const name = log?.actor_name || log?.actor_email || "Unknown staff";
  const role = log?.actor_role ? String(log.actor_role).replace(/^./, (letter: string) => letter.toUpperCase()) : "Unknown role";
  return `${name} (${role})`;
};

export default function ReportsAdmin() {
  const today = new Date();
  const currentMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}`;
  const [fromMonth, setFromMonth] = useState(`${today.getFullYear()}-06`);
  const [toMonth, setToMonth] = useState(currentMonth);
  const [containerCount, setContainerCount] = useState(1);
  const [filter, setFilter] = useState<ReportFilter>("container");
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [referralRows, setReferralRows] = useState<ReferralReportRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<{ loading: boolean; error: string; row: ReportRow | null; shipment: any | null; checkins: any[]; logs: any[]; pickupSignatures: any[] } | null>(null);
  const [previewPhoto, setPreviewPhoto] = useState<string | null>(null);
  const [previewSignature, setPreviewSignature] = useState<{ id: string; paths: string[]; tracking: string } | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const [{ data: packages, error: packageError }, { data: links, error: linkError }, { data: customers, error: customerError }, { data: checkins, error: checkinError }] = await Promise.all([
        supabase.from("paquetes_registro").select("id, tracking, estado, creado_en, registro, numero_cliente_id, tipo_paquete, contenido").order("creado_en", { ascending: false }),
        supabase.from("contenedor_paquetes").select("paquete_id, contenedor_id"),
        supabase.from("numero_cliente").select("id, nombre, numero_cliente, email, telefono, heard_about_us, heard_about_us_details, creado_en").order("creado_en", { ascending: false }),
        supabase.from("paquetes_checkin").select("paquete_id, alto, ancho, largo, parent_box_id, creado_en").order("creado_en", { ascending: false }),
      ]);
      if (packageError || linkError || customerError || checkinError) throw packageError || linkError || customerError || checkinError;
      const customerById = new Map((customers || []).map((customer: any) => [customer.id, customer]));
      const containerByPackage = new Map((links || []).map((link: any) => [link.paquete_id, link.contenedor_id]));
      const checkinByPackage = new Map((checkins || []).map((checkin: any) => [checkin.paquete_id, checkin]));
      const mapped = (packages || []).map((pkg: any) => ({
        id: pkg.id,
        nombre: customerById.get(pkg.numero_cliente_id)?.nombre || "",
        account: customerById.get(pkg.numero_cliente_id)?.numero_cliente ?? null,
        tracking: pkg.tracking || "",
        estado: pkg.estado || null,
        item: (() => {
          const checkin = checkinByPackage.get(pkg.id);
          const type = adminPackageTypeLabel(pkg.tipo_paquete, checkin ? "Package" : "Item");
          const dimensions = checkin && [checkin.largo, checkin.ancho, checkin.alto].some((value: number | null) => value != null)
            ? ` ${checkin.largo || "—"}x${checkin.ancho || "—"}x${checkin.alto || "—"}`
            : "";
          return `${type}${dimensions}`;
        })(),
        creado_en: pkg.creado_en || pkg.registro || null,
        numero_cliente_id: pkg.numero_cliente_id || null,
        container_id: containerByPackage.get(pkg.id) || null,
        parent_box_id: checkinByPackage.get(pkg.id)?.parent_box_id || null,
      }));
      const mappedReferrals = (customers || []).map((customer: any) => ({
        id: customer.id,
        nombre: customer.nombre || "",
        account: customer.numero_cliente ?? null,
        email: customer.email || null,
        telefono: customer.telefono || null,
        source: customer.heard_about_us || null,
        details: customer.heard_about_us_details || null,
        created_at: customer.creado_en || null,
      }));
      if (mounted) { setRows(mapped); setReferralRows(mappedReferrals); setLoading(false); }
    })().catch((err) => { if (mounted) { setError(err.message || "Could not load reports"); setLoading(false); } });
    return () => { mounted = false; };
  }, []);

  const filteredRows = useMemo(() => rows.filter((row) => {
    const date = row.creado_en ? new Date(row.creado_en) : null;
    const month = date && !Number.isNaN(date.getTime()) ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}` : "";
    const inRange = (!fromMonth || month >= fromMonth) && (!toMonth || month <= toMonth);
    if (!inRange) return false;
    const status = normalize(row.estado);
    if (isArchived(status)) return false;
    if (filter === "container") return Boolean(row.container_id) && !isUnloaded(status) && !isPickedUp(status);
    if (filter === "received") return isReceived(status);
    if (filter === "checkin") return isRegistered(status);
    if (filter === "pickup") return isUnloaded(status) && !isPickedUp(status) && !row.parent_box_id;
    return !row.nombre.trim();
  }), [filter, fromMonth, rows, toMonth]);

  const grouped = useMemo(() => {
    const map = new Map<string, ReportRow[]>();
    for (const row of filteredRows) {
      const date = row.creado_en ? new Date(row.creado_en) : null;
      const key = date && !Number.isNaN(date.getTime()) ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}` : "Unknown date";
      map.set(key, [...(map.get(key) || []), row]);
    }
    return Array.from(map.entries()).sort(([a], [b]) => b.localeCompare(a));
  }, [filteredRows]);

  const filteredReferralRows = useMemo(() => referralRows.filter((row) => {
    const date = row.created_at ? new Date(row.created_at) : null;
    const month = date && !Number.isNaN(date.getTime()) ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}` : "";
    return (!fromMonth || month >= fromMonth) && (!toMonth || month <= toMonth);
  }), [fromMonth, referralRows, toMonth]);

  const referralGroups = useMemo(() => {
    const groups = new Map<string, ReferralReportRow[]>();
    for (const row of filteredReferralRows) {
      const key = row.source || "not_provided";
      groups.set(key, [...(groups.get(key) || []), row]);
    }
    return Array.from(groups.entries()).sort(([, a], [, b]) => b.length - a.length);
  }, [filteredReferralRows]);

  const referralLabel = (source: string) => isReferralSource(source) ? REFERRAL_SOURCE_LABELS[source].en : source === "not_provided" ? "Not provided" : source;

  const exportCsv = () => {
    if (filter === "referral") {
      const header = ["How They Heard About Us", "Signup Count", "Customer Name", "Account", "Email", "Phone", "Referral Detail", "Signup Date"];
      const body = referralGroups.flatMap(([source, group]) => group.map((row) => [referralLabel(source), group.length, row.nombre, row.account ?? "", row.email || "", row.telefono || "", row.details || "", row.created_at || ""]));
      const csv = [header, ...body].map((line) => line.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `caribex-report-referrals-${fromMonth}-${toMonth}.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
      return;
    }
    const header = ["Client Name", "Account", "Tracking Number", "Item"];
    const body = filteredRows.map((row) => [row.nombre, row.account ?? "", row.tracking, row.item]);
    const csv = [header, ...body].map((line) => line.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `caribex-report-${filter}-${fromMonth}-${toMonth}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const openTrackingDetail = async (row: ReportRow) => {
    setDetail({ loading: true, error: "", row, shipment: null, checkins: [], logs: [], pickupSignatures: [] });
    try {
      const [{ data: shipment, error: shipmentError }, { data: checkins, error: checkinError }, { data: logs, error: logsError }, { data: pickupSignatures, error: signatureError }] = await Promise.all([
        supabase.from("paquetes_registro").select("*").eq("id", row.id).maybeSingle(),
        supabase.from("paquetes_checkin").select("*").eq("paquete_id", row.id).order("creado_en", { ascending: false }),
        supabase.from("staff_action_logs").select("id, actor_name, actor_email, actor_role, action, success, error_message, details, created_at").eq("entity_id", row.id).order("created_at", { ascending: false }).limit(50),
        supabase.from("pickup_signatures").select("id, numero_cliente_id, shipment_ids, trackings, signature_paths, signed_at, captured_by, captured_by_role").contains("shipment_ids", [row.id]).order("signed_at", { ascending: false }).limit(20),
      ]);
      if (shipmentError || checkinError || logsError) throw shipmentError || checkinError || logsError;
      if (!shipment) throw new Error("Shipment details could not be found.");
      if (signatureError) console.warn("Pickup signature history is unavailable until its migration is applied.", signatureError.message);
      setDetail({ loading: false, error: "", row, shipment, checkins: checkins || [], logs: logs || [], pickupSignatures: pickupSignatures || [] });
    } catch (err: any) {
      setDetail({ loading: false, error: err?.message || "Could not load shipment details.", row, shipment: null, checkins: [], logs: [], pickupSignatures: [] });
    }
  };

  if (loading) return <div className="container-dashboard-state">Loading reports…</div>;
  if (error) return <div className="container-dashboard-state container-dashboard-error">{error}</div>;

  const filters: [ReportFilter, string][] = [
    ["container", "Never made it off a container"],
    ["received", "Never made it from Received"],
    ["checkin", "Never made it from Check In"],
    ["pickup", "Never picked up"],
    ["customer", "No customer name"],
    ["referral", "How Did You Hear About Us"],
  ];

  return <section className="caribex-reports">
    <style>{`.caribex-reports{background:#064a73;color:#fff;border-radius:12px;overflow:hidden}.caribex-reports-header{padding:22px 24px 18px}.caribex-reports h2{margin:0 0 14px;font-size:1.35rem}.caribex-report-code{display:inline-block;background:#fbbf24;color:#172554;border-radius:7px;padding:7px 14px;font-weight:800}.caribex-report-filters{display:flex;flex-wrap:wrap;gap:10px;padding:0 24px 18px}.caribex-report-filter{border:1px solid #bfdbfe;background:#e0f2fe;color:#1e293b;border-radius:8px;padding:9px 14px;font-weight:700;cursor:pointer;transition:background .15s ease,border-color .15s ease,box-shadow .15s ease,transform .15s ease}.caribex-report-filter:hover{border-color:#fbbf24;background:#fef3c7}.caribex-report-filter.active{background:#fbbf24;color:#172554;border-color:#f59e0b;box-shadow:0 0 0 3px rgba(251,191,36,.22);transform:translateY(-1px)}.caribex-report-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:0 24px 20px}.caribex-report-controls label{display:flex;align-items:center;gap:6px}.caribex-report-controls select{min-height:38px;border:0;border-radius:7px;padding:0 12px;color:#334155}.caribex-report-counter{display:flex;align-items:center;gap:8px;background:#fff;color:#334155;border-radius:999px;padding:4px 8px;font-weight:700}.caribex-report-counter button{border:0;background:transparent;color:#0f4c81;cursor:pointer}.caribex-report-export{border:1px solid #93c5fd;border-radius:999px;background:transparent;color:#fff;padding:9px 15px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:6px}.caribex-report-table{background:#fff;color:#334155;overflow:auto}.caribex-report-table table{width:100%;min-width:760px;border-collapse:collapse}.caribex-report-table th,.caribex-report-table td{padding:11px 14px;border-bottom:1px solid #e2e8f0;text-align:left}.caribex-report-table th{font-size:.78rem}.caribex-report-month{background:#f1f5f9;color:#334155;font-weight:800}.caribex-report-empty{padding:30px;text-align:center;color:#64748b}.caribex-report-tracking{border:0;background:transparent;color:#075985;text-decoration:underline;font:inherit;font-weight:800;cursor:pointer;padding:0}.caribex-report-modal-backdrop{position:fixed;inset:0;z-index:70;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(15,23,42,.65)}.caribex-report-modal{width:min(900px,100%);max-height:92vh;overflow-y:auto;background:#fff;color:#334155;border-radius:16px;padding:22px;box-shadow:0 20px 60px rgba(15,23,42,.35)}.caribex-report-modal-header{display:flex;justify-content:space-between;gap:16px;align-items:flex-start}.caribex-report-modal-header h3{margin:0;color:#0f4c81}.caribex-report-close{border:0;border-radius:8px;padding:8px 11px;background:#e2e8f0;color:#0f172a;font-weight:800;cursor:pointer}.caribex-report-detail-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:18px 0}.caribex-report-detail-card{border:1px solid #e2e8f0;border-radius:10px;padding:11px;background:#f8fafc}.caribex-report-detail-card strong{display:block;color:#0f4c81;font-size:.75rem;text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px}.caribex-report-detail-section{margin-top:18px}.caribex-report-detail-section h4{margin:0 0 8px;color:#0f4c81}.caribex-report-photo-grid{display:flex;flex-wrap:wrap;gap:10px}.caribex-report-photo-grid img{width:150px;height:110px;object-fit:cover;border-radius:8px;border:1px solid #cbd5e1}.caribex-report-detail-table{width:100%;border-collapse:collapse;font-size:.82rem}.caribex-report-detail-table th,.caribex-report-detail-table td{padding:8px;border-bottom:1px solid #e2e8f0;text-align:left;vertical-align:top}@media(max-width:620px){.caribex-report-detail-grid{grid-template-columns:1fr}.caribex-report-modal{padding:16px}}`}</style>
    <div className="caribex-reports-header"><h2>Shipment Exception Reports <span style={{fontWeight:400}}>Never made it off a container</span></h2></div>
    <div className="caribex-report-filters">{filters.map(([value, label]) => <button type="button" key={value} className={`caribex-report-filter ${filter === value ? "active" : ""}`} onClick={() => setFilter(value)}>{label}</button>)}</div>
    <div className="caribex-report-controls"><label>From <input type="month" value={fromMonth} onChange={(event) => setFromMonth(event.target.value)} /></label><label>To <input type="month" value={toMonth} onChange={(event) => setToMonth(event.target.value)} /></label><span>Later containers that must have gone</span><span className="caribex-report-counter"><button type="button" onClick={() => setContainerCount((value) => Math.max(1, value - 1))}><Minus size={16} /></button>{containerCount} containers<button type="button" onClick={() => setContainerCount((value) => value + 1)}><Plus size={16} /></button></span><button type="button" className="caribex-report-export" onClick={exportCsv}><Download size={16} /> Export CSV</button></div>
    {filter === "referral" ? <div className="caribex-report-table">{referralGroups.length ? <table><thead><tr><th>How They Heard About Us</th><th>Signups</th><th>Customer</th><th>Account</th><th>Contact</th><th>Referral Detail</th><th>Signup Date</th></tr></thead><tbody>{referralGroups.map(([source, group]) => <><tr className="caribex-report-month" key={`${source}-heading`}><td>{referralLabel(source)}</td><td>{group.length}</td><td colSpan={5}>All signups in this source</td></tr>{group.map((row) => <tr key={row.id}><td>{referralLabel(source)}</td><td>{group.length}</td><td>{row.nombre || "—"}</td><td>{row.account || "—"}</td><td>{[row.email, row.telefono].filter(Boolean).join(" · ") || "—"}</td><td>{row.details || "—"}</td><td>{row.created_at ? new Date(row.created_at).toLocaleDateString("en-US") : "—"}</td></tr>)}</>)}</tbody></table> : <div className="caribex-report-empty">No customer signups match this date range.</div>}</div> : <div className="caribex-report-table">{grouped.length ? <table><thead><tr><th>Client Name</th><th>Account</th><th>Tracking Number</th><th>Item</th></tr></thead><tbody>{grouped.map(([month, monthRows]) => <><tr className="caribex-report-month" key={`${month}-heading`}><td colSpan={4}>{month === "Unknown date" ? month : monthLabel(month)}</td></tr>{monthRows.map((row) => <tr key={row.id}><td>{row.nombre || "—"}</td><td>{row.account || "—"}</td><td><button type="button" className="caribex-report-tracking" onClick={() => void openTrackingDetail(row)} title={`View details for ${row.tracking}`}>{row.tracking || "—"}</button></td><td>{row.item}</td></tr>)}</>)}</tbody></table> : <div className="caribex-report-empty">No shipments match this report.</div>}</div>}
    {detail && <div className="caribex-report-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetail(null); }}>
      <section className="caribex-report-modal" role="dialog" aria-modal="true" aria-labelledby="report-tracking-detail-title">
        <div className="caribex-report-modal-header"><div><h3 id="report-tracking-detail-title">Shipment details</h3>{detail.shipment && <div>{detail.shipment.tracking || "—"} · {adminPackageTypeLabel(detail.shipment.tipo_paquete)}</div>}</div><button type="button" className="caribex-report-close" onClick={() => setDetail(null)}>Close</button></div>
        {detail.loading && <p>Loading shipment details…</p>}
        {detail.error && <p style={{ color: "#b91c1c", fontWeight: 700 }}>{detail.error}</p>}
        {!detail.loading && !detail.error && detail.shipment && <>
          <div className="caribex-report-detail-grid">
            <div className="caribex-report-detail-card"><strong>Customer</strong>{detail.shipment.numero_cliente_id || "Unknown owner"}</div>
            <div className="caribex-report-detail-card"><strong>Current status</strong>{reportStatusLabel(detail.shipment.estado)}</div>
            <div className="caribex-report-detail-card"><strong>Scanned in by</strong>{detail.shipment.registro || "Not recorded"}</div>
            <div className="caribex-report-detail-card"><strong>Carrier</strong>{detail.shipment.nombre_paqueteria || "—"}</div>
            <div className="caribex-report-detail-card"><strong>Received date</strong>{detail.shipment.hora_fecha || detail.shipment.creado_en || "—"}</div>
            <div className="caribex-report-detail-card"><strong>Check In records</strong>{detail.checkins.length}</div>
            <div className="caribex-report-detail-card"><strong>Original intake</strong>{detail.logs.some((log: any) => log.action === "receiving_package_created" && log.details?.owner_unknown === true) ? "Received as unknown owner" : "Customer known at receipt"}</div>
          </div>
          <div className="caribex-report-detail-section"><h4>Notes</h4><p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{detail.shipment.notas || "No notes recorded."}</p></div>
          <div className="caribex-report-detail-section"><h4>Photos</h4>{(Array.isArray(detail.shipment.notas_imagenes) ? detail.shipment.notas_imagenes : typeof detail.shipment.notas_imagenes === "string" ? [detail.shipment.notas_imagenes] : []).length ? <div className="caribex-report-photo-grid">{(Array.isArray(detail.shipment.notas_imagenes) ? detail.shipment.notas_imagenes : [detail.shipment.notas_imagenes]).filter(Boolean).map((url: string, index: number) => <button type="button" key={url} onClick={() => setPreviewPhoto(url)} aria-label={`Enlarge problem photo ${index + 1}`} style={{ padding: 0, border: 0, background: "transparent", cursor: "zoom-in" }}><img src={url} alt={`Photo for ${detail.shipment.tracking || "shipment"}`} /></button>)}</div> : <p style={{ margin: 0 }}>No photos recorded.</p>}</div>
          <div className="caribex-report-detail-section"><h4>Pickup Signatures</h4>{detail.pickupSignatures.length ? detail.pickupSignatures.map((signature: any) => { const paths = Array.isArray(signature.signature_paths) ? signature.signature_paths.filter((path: unknown): path is string => typeof path === "string" && path.length > 0) : []; return <div key={signature.id} style={{ border: "1px solid #cbd5e1", borderRadius: 10, padding: 10, background: "#f8fafc", marginBottom: 8 }}><div><strong>Signed:</strong> {new Date(signature.signed_at).toLocaleString()} · <strong>Captured By:</strong> {String(signature.captured_by_role || "staff").replace(/^./, (letter) => letter.toUpperCase())}</div><div style={{ marginTop: 4 }}><strong>Scanned Tracking:</strong> {Array.isArray(signature.trackings) && signature.trackings.length ? signature.trackings.join(", ") : detail.shipment.tracking}</div>{paths.length ? <div className="caribex-report-photo-grid" style={{ marginTop: 8 }}><button type="button" onClick={() => setPreviewSignature({ id: String(signature.id), paths, tracking: detail.shipment.tracking })} aria-label="Enlarge pickup signature" style={{ display: "grid", justifyItems: "center", gap: "0.2rem", padding: 0, border: 0, background: "transparent", cursor: "zoom-in" }}><svg viewBox="0 0 340 250" role="img" aria-label="Customer pickup signature" style={{ width: 150, height: 110, background: "#fff", border: "1px solid #cbd5e1", borderRadius: 8 }}>{paths.map((path: string, index: number) => <path key={`${signature.id}-${index}`} d={path} stroke="#21395c" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />)}</svg><span style={{ color: "#2563eb", fontSize: "0.7rem", fontWeight: 700 }}>Click to enlarge</span></button></div> : <p style={{ margin: "8px 0 0" }}>Signature record saved, but no drawing image was stored.</p>}</div>; }) : <p style={{ margin: 0 }}>No pickup signature has been saved for this shipment.</p>}</div>
          <div className="caribex-report-detail-section"><h4>Staff activity for this shipment</h4><p style={{ margin: "0 0 0.65rem", color: "#475569" }}><strong>{detail.row?.nombre || "Unknown customer"}</strong> · Tracking: <strong>{detail.row?.tracking || detail.shipment.tracking || "—"}</strong>{detail.row?.account != null && <> · Account #{detail.row.account}</>}</p>{detail.logs.filter(isMeaningfulShipmentActivity).length ? <table className="caribex-report-detail-table"><thead><tr><th>Date</th><th>Who</th><th>Action</th><th>What Changed</th><th>Result</th></tr></thead><tbody>{detail.logs.filter(isMeaningfulShipmentActivity).map((log) => { const changes = auditChanges(log); return <tr key={log.id}><td>{new Date(log.created_at).toLocaleString()}</td><td><strong>{auditActorLabel(log)}</strong><br /><small>{log.actor_email || ""}</small></td><td>{auditActionLabel(log.action)}</td><td>{changes.length ? changes.map((change) => <div key={change}>{change}</div>) : "No tracked field changes"}</td><td>{log.success ? "Success" : log.error_message || "Failed"}</td></tr>; })}</tbody></table> : <p style={{ margin: 0 }}>No shipment updates, workflow changes, or problems have been recorded.</p>}</div>
        </>}
      </section>
    </div>}
    {previewPhoto && <div className="caribex-report-modal-backdrop" role="dialog" aria-modal="true" onMouseDown={(event) => { if (event.target === event.currentTarget) setPreviewPhoto(null); }}><section className="caribex-report-modal" aria-label="Enlarged problem photo"><div className="caribex-report-modal-header"><h3>Problem photo</h3><button type="button" className="caribex-report-close" onClick={() => setPreviewPhoto(null)}>Close</button></div><div style={{ display: "flex", justifyContent: "center", padding: "1rem 0" }}><img src={previewPhoto} alt="Enlarged problem photo" style={{ maxWidth: "100%", maxHeight: "72vh", objectFit: "contain", borderRadius: 10 }} /></div></section></div>}
    {previewSignature && <div className="caribex-report-modal-backdrop" role="dialog" aria-modal="true" onMouseDown={(event) => { if (event.target === event.currentTarget) setPreviewSignature(null); }}><section className="caribex-report-modal" aria-label="Enlarged pickup signature"><div className="caribex-report-modal-header"><h3>Pickup signature</h3><button type="button" className="caribex-report-close" onClick={() => setPreviewSignature(null)}>Close</button></div><div style={{ display: "flex", justifyContent: "center", padding: "1rem 0" }}><svg viewBox="0 0 340 250" role="img" aria-label={`Enlarged pickup signature for ${previewSignature.tracking}`} style={{ width: "min(680px, 86vw)", height: "min(500px, 62vh)", background: "#fff", border: "1px solid #cbd5e1", borderRadius: 10 }}>{previewSignature.paths.map((path, index) => <path key={`${previewSignature.id}-${index}`} d={path} stroke="#21395c" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />)}</svg></div></section></div>}
  </section>;
}
