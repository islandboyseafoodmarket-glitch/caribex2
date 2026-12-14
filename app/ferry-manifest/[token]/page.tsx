"use client";

import Image from "next/image";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, ClipboardList, Download, Loader2, Printer, Send, Ship, XCircle } from "lucide-react";
import { downloadFerryManifestExcel, formatFerryAccountNumber, FERRY_MANIFEST_COLUMNS, getFerryManifestExportRows, type FerryManifestEntry } from "../../../lib/ferry-manifest-export";

type Entry = FerryManifestEntry;
type ManifestData = {
  manifest: { semana_inicio: string; semana_fin: string; estado: string; ubicacion?: string; container_codigo: string | null; container_creado_en?: string | null };
  entries: Entry[];
};
type Draft = { booking: string };

function dateLabel(value: string) {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(new Date(value));
}

function locationLabel(value: string | undefined) {
  if (value === "la_ceiba_utila") return "La Ceiba + Utila";
  if (value === "guanaja") return "Guanaja";
  if (value === "trujillo") return "Trujillo";
  if (value === "san_pedro_sula") return "San Pedro Sula";
  if (value === "tegucigalpa") return "Tegucigalpa";
  return "Existing combined report";
}

export default function FerryManifestPage({ params }: { params: { token: string } }) {
  const [data, setData] = useState<ManifestData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [submitting, setSubmitting] = useState(false);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/ferry-manifests/${params.token}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Manifest not found");
      setData(body);
      setDrafts(Object.fromEntries((body.entries || []).map((entry: Entry) => [entry.id, {
        booking: entry.numero_reserva || "",
      }])));
    } catch (err: any) {
      setError(err.message || "Could not load this manifest");
    } finally {
      setLoading(false);
    }
  }, [params.token]);

  useEffect(() => { void load(); }, [load]);

  const grouped = useMemo(() => ({
    la_ceiba: data?.entries.filter((entry) => entry.puerto === "la_ceiba") || [],
    utila: data?.entries.filter((entry) => entry.puerto === "utila") || [],
    guanaja: data?.entries.filter((entry) => entry.puerto === "guanaja") || [],
    trujillo: data?.entries.filter((entry) => entry.puerto === "trujillo") || [],
    san_pedro_sula: data?.entries.filter((entry) => entry.puerto === "san_pedro_sula") || [],
    tegucigalpa: data?.entries.filter((entry) => entry.puerto === "tegucigalpa") || [],
  }), [data]);

  const updateDraft = (id: string, field: keyof Draft, value: string) => {
    setDrafts((current) => ({ ...current, [id]: { ...(current[id] || { booking: "" }), [field]: value } }));
  };

  const submitAll = async (event: FormEvent) => {
    event.preventDefault();
    if (!data || data.manifest.estado !== "active") return;
    const pending = data.entries.filter((entry) => !entry.enviado_en && drafts[entry.id]?.booking.trim());
    if (!pending.length) {
      setError("Enter at least one booking number before submitting.");
      return;
    }
    if (!window.confirm(`Submit ${pending.length} booking number${pending.length === 1 ? "" : "s"}? Submitted rows will be locked.`)) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const results = await Promise.all(pending.map(async (entry) => {
        const draft = drafts[entry.id];
        const response = await fetch(`/api/ferry-manifests/${params.token}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entry_id: entry.id, numero_reserva: draft.booking, notify: true }),
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || `Could not submit ${entry.nombre_cliente}`);
        return body;
      }));
      setNotice(`${results.length} booking${results.length === 1 ? "" : "s"} saved successfully. Submitted rows are now locked.`);
      await load();
    } catch (err: any) {
      setError(err.message || "Could not submit the ferry manifest");
      await load();
    } finally {
      setSubmitting(false);
    }
  };

  const exportCsv = () => {
    if (!data) return;
    const rows = [
      Array.from(FERRY_MANIFEST_COLUMNS),
      ...getFerryManifestExportRows(data.entries, data.manifest).map((row) => row.values),
    ];
    const csv = "\uFEFF" + rows.map((row) => row.map((value) => {
      const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value;
      return '"' + safe.replace(/"/g, '""') + '"';
    }).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `caribex-ferry-manifest-${(data.manifest.container_codigo || "export").replace(/[^a-zA-Z0-9._-]+/g, "-")}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const exportExcel = async () => {
    if (!data || exporting) return;
    setExporting(true);
    setError(null);
    try {
      await downloadFerryManifestExcel(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export the ferry manifest.");
    } finally {
      setExporting(false);
    }
  };

  if (loading) return <main className="ferry-page ferry-centered"><Loader2 className="ferry-spin" size={32} /><p>Loading ferry manifest…</p></main>;
  if (error && !data) return <main className="ferry-page ferry-centered"><XCircle size={40} color="#b91c1c" /><h1>Manifest unavailable</h1><p>{error}</p></main>;
  if (!data) return null;

  const readOnly = data.manifest.estado !== "active";
  const submittedCount = data.entries.filter((entry) => Boolean(entry.enviado_en)).length;
  const renderSection = (port: Entry["puerto"], title: string) => {
    const entries = grouped[port];
    if (!entries.length) return null;
    return <section className="ferry-section" key={port}>
      <div className="ferry-section-heading"><h2>{title}</h2><span>{entries.length} shipment{entries.length === 1 ? "" : "s"}</span></div>
      <div className="ferry-table-wrap"><table className="ferry-table"><thead><tr><th>No.</th><th>Acct</th><th>Customer Name</th><th>Quantity</th><th className="ferry-booking-column">Booking #</th><th className="ferry-print-only">Receiver Name</th></tr></thead><tbody>
        {entries.map((entry, index) => {
          const locked = Boolean(entry.enviado_en) || readOnly;
          const draft = drafts[entry.id] || { booking: "" };
          return <tr className={locked ? "ferry-row-locked" : ""} key={entry.id}>
            <td>{index + 1}</td><td className={`ferry-acct ferry-acct-${entry.puerto}`}>{formatFerryAccountNumber(entry.numero_cuenta, entry.puerto)}</td><td><strong>{entry.nombre_cliente}</strong></td><td>{entry.etiqueta_cantidad}</td>
            <td className="ferry-booking-column"><span className="ferry-booking-screen">{locked ? <span className="ferry-booking-saved">{entry.numero_reserva || "—"} <CheckCircle2 size={15} /></span> : <input value={draft.booking} maxLength={100} placeholder="Booking #" onChange={(event) => updateDraft(entry.id, "booking", event.target.value)} />}</span><span className="ferry-booking-print">{entry.numero_reserva || "—"}</span></td>
            <td className="ferry-print-only">{entry.nombre_receptor || <span className="ferry-print-signature-line" aria-hidden="true" />}</td>
          </tr>;
        })}
      </tbody></table></div>
    </section>;
  };

  return <main className="ferry-page">
    <div className="ferry-print-heading"><Image className="ferry-print-logo" src="/imagenes/logo-pages.png" alt="Caribex Logistics Group" width={140} height={60} priority unoptimized /><h1>Caribex Ferry Report</h1><p>Location: <strong>{locationLabel(data.manifest.ubicacion)}</strong></p><p>Container: <strong>{data.manifest.container_codigo || "—"}</strong></p><p>Date created: {data.manifest.container_creado_en ? dateLabel(data.manifest.container_creado_en) : "Not recorded"}</p></div>
    <header className="ferry-header"><div className="ferry-brand"><Image src="/imagenes/logo-pages.png" alt="Caribex Logistics Group" width={190} height={81} /><span>Ferry manifest</span></div><div className={`ferry-status ${readOnly ? "ferry-status-locked" : ""}`}>{readOnly ? "Read-only" : `${submittedCount} of ${data.entries.length} submitted`}</div></header>
    <div className="ferry-hero"><div className="ferry-icon"><Ship size={25} /></div><div><p className="ferry-eyebrow">Ferry operations</p><h1>Weekly shipment manifest</h1><p>Enter the booking number for each customer who has shipped. Blank rows remain open for the next ferry.</p></div></div>
    <div className="ferry-meta"><span><ClipboardList size={16} /> Location: <strong>{locationLabel(data.manifest.ubicacion)}</strong></span><span>Week: {dateLabel(data.manifest.semana_inicio)} – {dateLabel(data.manifest.semana_fin)}</span><span>Container: <strong>{data.manifest.container_codigo || "—"}</strong></span><div className="ferry-export-actions"><button type="button" onClick={exportCsv}><Download size={15} /> Export CSV</button><button type="button" onClick={() => void exportExcel()} disabled={exporting}><Download size={15} /> {exporting ? "Exporting…" : "Export Excel"}</button><button type="button" onClick={() => window.print()}><Printer size={15} /> Print receiver sheet</button></div></div>
    {error && <div className="ferry-error"><XCircle size={18} />{error}</div>}
    {notice && <div className="ferry-notice"><CheckCircle2 size={18} />{notice}</div>}
    <form onSubmit={submitAll}>
      {renderSection("la_ceiba", "La Ceiba Customers")}
      {renderSection("utila", "Utila Customers")}
      {renderSection("guanaja", "Guanaja Customers")}
      {renderSection("trujillo", "Trujillo Customers")}
      {renderSection("san_pedro_sula", "San Pedro Sula Customers")}
      {renderSection("tegucigalpa", "Tegucigalpa Customers")}
      {!readOnly && <div className="ferry-actions"><p>Submitted rows turn grey and lock automatically. Blank rows can be completed later using this same link.</p><button type="submit" className="ferry-submit-all" disabled={submitting}>{submitting ? <Loader2 className="ferry-spin" size={18} /> : <Send size={18} />} {submitting ? "Saving…" : "Submit to Caribex"}</button></div>}
    </form>
    <footer className="ferry-footer">Caribex Logistics Group · The submitted list is visible to anyone with this manifest link.</footer>
  </main>;
}
