"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Truck } from "lucide-react";
import { supabase } from "../../lib/supabaseClient";
import { formatCustomerName } from "../../lib/customer-format";

type Dispatch = {
  id: string;
  tracking: string;
  despachado_en: string | null;
  nombre_cliente: string;
  numero_cuenta: string;
  puerto: string;
  container_code: string;
  ferry_location: string;
  numero_reserva: string | null;
  enviado_en: string | null;
  email_status: string;
  email_sent_at: string | null;
  email_error: string | null;
  booking_status: string;
  package_type: string | null;
};

const routeLabel = (value: string) =>
  ({
    guanaja: "Guanaja",
    san_pedro_sula: "San Pedro Sula",
    tegucigalpa: "Tegucigalpa",
    la_ceiba: "La Ceiba",
    utila: "Utila",
  } as Record<string, string>)[value] || value;

const showId = (account: string, port: string) => {
  const normalized = String(port || "").toLowerCase().replace(/[–—\s-]+/g, "_");
  const prefix = normalized.includes("roatan") || normalized.includes("roatán")
    ? "R"
    : normalized.includes("utila")
      ? "U"
      : normalized.includes("guanaja")
        ? "G"
        : normalized.includes("ceiba")
          ? "L"
          : "";
  return account ? (prefix ? `${prefix}-${account}` : account) : "—";
};

const searchable = (value: unknown) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");

const dateLabel = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "America/Tegucigalpa",
      }).format(new Date(value))
    : "—";

const bookingNumber = (value: string | null) => String(value || "").trim();

const emailStatusLabel = (row: Pick<Dispatch, "email_status" | "email_error" | "email_sent_at" | "numero_reserva">) => {
  if (row.email_status === "sent") return row.email_sent_at ? `Sent ${dateLabel(row.email_sent_at)}` : "Sent";
  if (row.email_status === "no_email") return "Not sent — no customer email";
  if (row.email_status === "failed") return row.email_error ? `Failed: ${row.email_error}` : "Failed";
  if (row.email_status === "unknown") return "Not verified (older record)";
  if (row.email_status === "not_applicable") return "Not emailed (booking marked NO)";
  if (!bookingNumber(row.numero_reserva)) return "Not attempted — no booking number";
  return "Not sent";
};

const bookingStatusLabel = (row: Pick<Dispatch, "numero_reserva" | "despachado_en">) => {
  const number = bookingNumber(row.numero_reserva);
  if (number) return `Submitted: ${number}`;
  if (row.despachado_en) return "Dispatched — booking number not recorded";
  return "Awaiting booking number";
};

export default function DispatchesAdmin() {
  const [rows, setRows] = useState<Dispatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const refreshInProgress = useRef(false);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    if (!mountedRef.current || refreshInProgress.current) return;
    refreshInProgress.current = true;
    setLoading(true);
    setError("");
    try {
      const { data, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      const token = data.session?.access_token;
      if (!token) throw new Error("Your session has expired. Please sign in again.");
      const response = await fetch(`/api/ferry-dispatches?refresh=${Date.now()}`, {
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${token}`,
          "Cache-Control": "no-cache",
          Pragma: "no-cache",
        },
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || "Could not load dispatches");
      if (!Array.isArray(body?.dispatches)) throw new Error("The Dispatches response did not contain a valid list.");
      if (!mountedRef.current) return;
      setRows(body.dispatches as Dispatch[]);
      setLastUpdated(new Date());
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : "Could not load dispatches");
    } finally {
      refreshInProgress.current = false;
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    const interval = window.setInterval(() => void load(), 30_000);
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      mountedRef.current = false;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [load]);

  const filteredRows = useMemo(() => {
    const term = searchable(filter);
    if (!term) return rows;
    return rows.filter((row) =>
      [
        row.numero_cuenta,
        showId(row.numero_cuenta, row.puerto),
        row.numero_reserva,
        row.tracking,
        row.nombre_cliente,
        row.container_code,
        row.package_type,
        row.puerto,
      ].some((value) => searchable(value).includes(term)),
    );
  }, [filter, rows]);

  return (
    <section className="dispatches-workspace">
      <style>{`
        .dispatches-workspace { width: 100%; min-width: 0; color: #0f172a; }
        .dispatches-toolbar { display: flex; justify-content: space-between; gap: 1rem; align-items: flex-start; margin-bottom: 1rem; }
        .dispatches-toolbar h2 { margin: 0; }
        .dispatches-toolbar p { color: #64748b; margin: .3rem 0 0; }
        .dispatches-email-note { font-size: .78rem; }
        .dispatches-controls { display: flex; gap: .65rem; align-items: center; flex-wrap: wrap; margin-bottom: 1rem; }
        .dispatches-filter { flex: 1 1 320px; min-width: 0; min-height: 2.45rem; padding: .55rem .75rem; border: 1px solid #bfd2df; border-radius: .55rem; background: #fff; color: #0f172a; }
        .dispatches-result-count, .dispatches-last-updated { color: #64748b; font-size: .84rem; }
        .dispatches-refresh { display: inline-flex; align-items: center; gap: .4rem; border: 1px solid #93c5fd; border-radius: .55rem; background: #eff6ff; color: #1d4ed8; padding: .55rem .75rem; font-weight: 700; cursor: pointer; }
        .dispatches-refresh:disabled { opacity: .7; cursor: wait; }
        .dispatches-table-wrap { width: 100%; max-width: 100%; overflow-x: auto; overflow-y: hidden; -webkit-overflow-scrolling: touch; border: 1px solid #dbe4ed; border-radius: .8rem; background: #fff; }
        .dispatches-workspace table { width: 100%; min-width: 1200px; table-layout: fixed; border-collapse: collapse; }
        .dispatches-workspace th, .dispatches-workspace td { min-width: 0; padding: .7rem .55rem; border-bottom: 1px solid #eef2f7; text-align: left; white-space: normal; overflow-wrap: anywhere; word-break: break-word; vertical-align: top; font-size: .8rem; line-height: 1.4; }
        .dispatches-workspace th { background: #f8fafc; color: #475569; font-size: .7rem; }
        .dispatches-workspace th:nth-child(1), .dispatches-workspace td:nth-child(1) { width: 10%; }
        .dispatches-workspace th:nth-child(2), .dispatches-workspace td:nth-child(2) { width: 11%; }
        .dispatches-workspace th:nth-child(3), .dispatches-workspace td:nth-child(3) { width: 8%; }
        .dispatches-workspace th:nth-child(4), .dispatches-workspace td:nth-child(4) { width: 9%; }
        .dispatches-workspace th:nth-child(5), .dispatches-workspace td:nth-child(5) { width: 10%; }
        .dispatches-workspace th:nth-child(6), .dispatches-workspace td:nth-child(6) { width: 14%; }
        .dispatches-workspace th:nth-child(7), .dispatches-workspace td:nth-child(7) { width: 7%; }
        .dispatches-workspace th:nth-child(8), .dispatches-workspace td:nth-child(8) { width: 15%; }
        .dispatches-workspace th:nth-child(9), .dispatches-workspace td:nth-child(9) { width: 16%; }
        .dispatches-package-cell { white-space: nowrap !important; overflow-wrap: normal !important; }
        .dispatches-tracking { color: #1d4ed8; font-weight: 800; white-space: normal !important; overflow-wrap: anywhere !important; word-break: break-all; }
        .dispatches-booking { font-weight: 700; }
        .dispatches-booking.sent { color: #166534; }
        .dispatches-booking.pending { color: #92400e; }
        .dispatches-booking.failed { color: #b91c1c; }
        .dispatches-error { margin-bottom: .75rem; border: 1px solid #fecaca; border-radius: .6rem; background: #fef2f2; color: #991b1b; padding: .7rem .85rem; }
        .dispatches-empty { padding: 2rem; text-align: center; color: #64748b; }
        @media (max-width: 900px) {
          .dispatches-toolbar { flex-direction: column; }
          .dispatches-refresh { align-self: flex-start; }
          .dispatches-workspace th, .dispatches-workspace td { padding: .6rem .45rem; font-size: .74rem; }
          .dispatches-workspace th { font-size: .64rem; }
        }
      `}</style>

      <div className="dispatches-toolbar">
        <div>
          <h2><Truck size={19} style={{ verticalAlign: "-3px", marginRight: 7 }} />Dispatches</h2>
          <p className="dispatches-email-note">Email status shows the email service’s response, not inbox delivery. A sent status includes the send time. On smaller screens, scroll the table horizontally to view all columns.</p>
        </div>
        <button type="button" className="dispatches-refresh" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={15} />{loading ? lastUpdated ? "Refreshing…" : "Loading…" : "Refresh"}
        </button>
      </div>

      <div className="dispatches-controls">
        <input
          className="dispatches-filter"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Search by tracking, client, container, Show ID, or booking number"
          aria-label="Search dispatches by tracking, client, container, Show ID, or booking number"
        />
        <span className="dispatches-result-count">{filteredRows.length} of {rows.length} dispatches</span>
        <span className="dispatches-last-updated" role="status" aria-live="polite">
          {lastUpdated ? `Updated ${dateLabel(lastUpdated.toISOString())}` : loading ? "Loading latest data…" : "Not refreshed yet"}
        </span>
      </div>

      {error && <div className="dispatches-error" role="alert">Refresh failed: {error}. The list below is the last successfully loaded data.</div>}
      <div className="dispatches-table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Client</th>
              <th>Show ID</th>
              <th>Route</th>
              <th>Container</th>
              <th>Tracking</th>
              <th>Packages</th>
              <th>Booking number status</th>
              <th>Email status</th>
            </tr>
          </thead>
          <tbody>
            {filteredRows.length ? filteredRows.map((row) => (
              <tr key={row.id}>
                <td>{dateLabel(row.despachado_en || row.enviado_en)}</td>
                <td>{formatCustomerName(row.nombre_cliente, "Unassigned")}</td>
                <td>{showId(row.numero_cuenta, row.puerto)}</td>
                <td>{routeLabel(row.puerto)}</td>
                <td>{row.container_code}</td>
                <td className="dispatches-tracking">{row.tracking}</td>
                <td className="dispatches-package-cell">{row.package_type || "Package"}</td>
                <td className={`dispatches-booking ${bookingNumber(row.numero_reserva) ? "sent" : row.despachado_en ? "failed" : "pending"}`}>{bookingStatusLabel(row)}</td>
                <td className={`dispatches-booking ${row.email_status === "sent" ? "sent" : row.email_status === "failed" || row.email_status === "no_email" ? "failed" : "pending"}`} title={row.email_error || undefined}>{emailStatusLabel(row)}</td>
              </tr>
            )) : (
              <tr><td colSpan={9} className="dispatches-empty">{rows.length ? "No dispatches match this filter." : error ? "Dispatches could not be loaded." : "No Ferry Manifest entries are available yet."}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
