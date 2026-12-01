"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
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

const emailStatusLabel = (row: Pick<Dispatch, "email_status" | "email_error">) => {
  if (row.email_status === "sent") return "Sent";
  if (row.email_status === "no_email") return "No email address";
  if (row.email_status === "failed") return row.email_error ? `Failed: ${row.email_error}` : "Failed";
  if (row.email_status === "unknown") return "Unknown (legacy)";
  if (row.email_status === "not_applicable") return "Not applicable";
  return "Not sent";
};

export default function DispatchesAdmin() {
  const [rows, setRows] = useState<Dispatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("Your session has expired. Please sign in again.");
      const response = await fetch(`/api/ferry-dispatches?refresh=${Date.now()}`, {
        cache: "no-store",
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not load dispatches");
      setRows(body.dispatches || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load dispatches");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredRows = useMemo(() => {
    const term = searchable(filter);
    if (!term) return rows;
    return rows.filter((row) =>
      [row.numero_cuenta, showId(row.numero_cuenta, row.puerto), row.numero_reserva].some((value) => searchable(value).includes(term)),
    );
  }, [filter, rows]);

  return (
    <section className="dispatches-workspace">
      <style>{`
        .dispatches-workspace { width: 100%; min-width: 0; color: #0f172a; }
        .dispatches-toolbar { display: flex; justify-content: space-between; gap: 1rem; align-items: flex-start; margin-bottom: 1rem; }
        .dispatches-toolbar h2 { margin: 0; }
        .dispatches-toolbar p { color: #64748b; margin: .3rem 0 0; }
        .dispatches-controls { display: flex; gap: .65rem; align-items: center; flex-wrap: wrap; margin-bottom: 1rem; }
        .dispatches-filter { flex: 1 1 320px; min-width: 0; min-height: 2.45rem; padding: .55rem .75rem; border: 1px solid #bfd2df; border-radius: .55rem; background: #fff; color: #0f172a; }
        .dispatches-result-count { color: #64748b; font-size: .84rem; }
        .dispatches-refresh { display: inline-flex; align-items: center; gap: .4rem; border: 1px solid #93c5fd; border-radius: .55rem; background: #eff6ff; color: #1d4ed8; padding: .55rem .75rem; font-weight: 700; cursor: pointer; }
        .dispatches-table-wrap { width: 100%; max-width: 100%; overflow-x: auto; overflow-y: hidden; border: 1px solid #dbe4ed; border-radius: .8rem; background: #fff; }
        .dispatches-workspace table { width: 100%; min-width: 980px; table-layout: auto; border-collapse: collapse; }
        .dispatches-workspace th, .dispatches-workspace td { min-width: 0; padding: .65rem .55rem; border-bottom: 1px solid #eef2f7; text-align: left; white-space: normal; overflow-wrap: anywhere; word-break: break-word; font-size: .78rem; line-height: 1.35; }
        .dispatches-workspace th { background: #f8fafc; color: #475569; font-size: .68rem; }
        .dispatches-tracking { color: #1d4ed8; font-weight: 800; }
        .dispatches-booking { font-weight: 700; }
        .dispatches-booking.sent { color: #166534; }
        .dispatches-booking.pending { color: #b45309; }
        .dispatches-empty { padding: 2rem; text-align: center; color: #64748b; }
        @media (max-width: 900px) {
          .dispatches-toolbar { flex-direction: column; }
          .dispatches-refresh { align-self: flex-start; }
          .dispatches-workspace th, .dispatches-workspace td { padding: .55rem .35rem; font-size: .7rem; }
          .dispatches-workspace th { font-size: .61rem; }
        }
      `}</style>

      <div className="dispatches-toolbar">
        <div>
          <h2><Truck size={19} style={{ verticalAlign: "-3px", marginRight: 7 }} />Dispatches</h2>
          <p>Ferry Manifest shipments, including rows awaiting a booking number. Email status confirms whether the booking number was sent to the customer.</p>
        </div>
        <button type="button" className="dispatches-refresh" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={15} />{loading ? "Loading…" : "Refresh"}
        </button>
      </div>

      <div className="dispatches-controls">
        <input
          className="dispatches-filter"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Search by Show ID or booking number"
          aria-label="Search dispatches by Show ID or booking number"
        />
        <span className="dispatches-result-count">{filteredRows.length} of {rows.length} dispatches</span>
      </div>

      {error ? (
        <div className="dispatches-empty" role="alert">{error}</div>
      ) : (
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
                  <td>{row.package_type || "Package"}</td>
                  <td className={`dispatches-booking ${row.numero_reserva ? "sent" : "pending"}`}>{row.numero_reserva ? `Submitted: ${row.numero_reserva}` : "Awaiting booking number"}</td>
                  <td className={`dispatches-booking ${row.email_status === "sent" ? "sent" : "pending"}`} title={row.email_error || undefined}>{emailStatusLabel(row)}</td>
                </tr>
              )) : (
                <tr><td colSpan={9} className="dispatches-empty">{rows.length ? "No dispatches match this filter." : "No Ferry Manifest entries are available yet."}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
